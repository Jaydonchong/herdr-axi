#!/usr/bin/env node
'use strict';
// herdr-axi CLI controller: parse commands, route use cases, and report results.
//
// Deliberately CommonJS with a dynamic import of the ESM lib: an extensionless
// executable is only auto-detected as ESM on Node >= 20.19 / 22.7, whereas
// CommonJS + import() works on every Node that has ESM at all.
//
// Contract (Agent Experience Interface, AXI):
//   stdout carries everything the caller consumes, errors included.
//   stderr is progress only, and this tool emits none.
//   exit 0 success (no-ops included), 1 error, 2 usage error.

const fs = require('node:fs');
const os = require('node:os');
const controllers = {
  kinds: require('./commands/kinds.cjs'),
  reads: require('./commands/reads.cjs'),
  dispatch: require('./commands/dispatch.cjs'),
  prompt: require('./commands/prompt.cjs'),
  schedule: require('./commands/schedule.cjs'),
  pane: require('./commands/pane.cjs'),
  resources: require('./commands/resources.cjs'),
  settle: require('./commands/settle.cjs'),
  doctor: require('./commands/doctor.cjs'),
};

const FLAGS = ['--help'];

const HELP = `herdr-axi - token-lean control surface over herdr

usage:
  herdr-axi                      home view: workspaces, agents, counts, attention
  herdr-axi kinds                list supported agent kinds
  herdr-axi read <target>        agent status + pane content, merged into one call
  herdr-axi dispatch <name> --kind <k> --prompt "<text>"   split, start, prompt, one call
  herdr-axi dispatch-workspace <name> --kind <k> --prompt "<text>"   workspace, start, prompt, one call
  herdr-axi prompt <target> "<text>" [--wait]   send a follow-up message to an existing agent
  herdr-axi schedule <target> <seconds> "<text>"   send a follow-up message after a delay
  herdr-axi pane rename <pane-id> <label>   rename a pane
  herdr-axi pane open [--workspace <id>]   open a pane without starting an agent
  herdr-axi pane read <pane-id>   read terminal output from any pane
  herdr-axi pane close <pane-id>   close a pane
  herdr-axi workspace close <workspace-id>   close a workspace
  herdr-axi tab close <tab-id>   close a tab
  herdr-axi pane send-text <pane-id> "<text>"   send literal text to a pane
  herdr-axi pane send-keys <pane-id> <key>...   send key presses to a pane
  herdr-axi settle <name>... [--all] [--timeout <ms>]   block until each agent settles, race-safe
  herdr-axi doctor               compare live herdr against the fixture this tool expects

flags:
  --help                         this text

exit: 0 success, 1 error, 2 usage error.
`;

function parseCloseArgs(argv, kind) {
  const opts = parseFlags(argv, [], { positionals: ['id'], validFlags: ['--help'] });
  if (!opts.help && !opts.id) usageError(`${kind} close requires a ${kind} ID`, `missing_${kind}_id`, {
    help: [`usage: herdr-axi ${kind} close <${kind}-id>`],
  });
  return opts;
}

function closeHelp(kind) {
  return `herdr-axi ${kind} close <${kind}-id> - close the specified ${kind}\n\nusage:\n  herdr-axi ${kind} close <${kind}-id>\n\nflags:\n  --help                         this text\n\nexit: 0 success, 1 error, 2 usage error.\n`;
}


let herdr = null;

// A downstream that closes early (`herdr-axi | head`) is not this tool's failure.
process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') process.exit(0);
});

// Thrown instead of calling process.exit(), so Node flushes stdout before the
// process ends. process.exit() after a write to a pipe truncates the output.
class Exit extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.exitCode = code;
  }
}

// Errors are TOON on stdout, produced by the serializer itself so the payload
// is always valid TOON the caller can parse.
function emitError(fields, exitCode) {
  const body = { error: fields.error, code: fields.code };
  // name/pane locate a half-started agent from a prompt-stage failure; only
  // set when the caller already knows them (the agent settled or was started).
  if (fields.name) body.name = fields.name;
  if (fields.pane) body.pane = fields.pane;
  body.help = fields.help || ['Run `herdr-axi --help` for usage'];
  let text;
  try {
    text = herdr.toon.serialize(body);
  } catch {
    // Last-resort plain text: never let the reporter itself throw.
    text = `error: ${fields.error}\ncode: ${fields.code}`;
  }
  process.stdout.write(`${text}\n`);
  throw new Exit(exitCode);
}

const usageError = (message, code, extra) =>
  emitError({ error: message, code, ...extra }, 2);

// herdr's own subcommands take --pane <ID>/--target <ID>; this tool's read
// and dispatch take the same value as a bare positional instead. A caller
// who reaches for herdr's own flag spelling gets a hint at the mismatch,
// alongside the Valid flags list, rather than a bare "unknown flag".
const POSITIONAL_FLAG_CONFUSION = {
  '--pane': 'this command takes it as a bare positional argument, not --pane',
  '--target': 'this command takes it as a bare positional argument, not --target',
};

// The one flag parser every subcommand's parse*Args wrapper calls (DRY-10/
// DRY-11): it owns --help/-h, unknown-flag rejection (with the near-miss hint
// above), the missing-value guard, and enum/int validation, in one place.
// `spec` is a table of { flag, kind: 'boolean'|'value'|'enum'|'int', dest,
// values?, code?, default?, freeform? }. `positionals` names the
// bare-positional dest slots, in order, filled as they are encountered; an
// entry is either a dest string, or { dest, freeform: true } for a slot that
// must accept a "--"-prefixed value instead of rejecting it as an unknown
// flag (prompt's free-text <text>, which commonly starts with "--"), or
// { dest, variadic: true } for a last slot that collects every remaining
// non-flag token instead of just one (settle's <name>...). variadic is
// opt-in and must be the last positional; a caller who never passes it (all
// 6 fixed-arity callers before settle) gets byte-identical behavior, since
// the variadic-collection branch below only fires when its index is reached.
// Required-arg presence checks stay with each wrapper, since which args are
// required differs per command.
function parseFlags(argv, spec, { positionals = [], validFlags, allowHelpAsFreeform = false }) {
  const out = { help: false };
  for (const d of spec) out[d.dest] = d.default;
  // Normalize to { dest, freeform, variadic }: every existing caller passes
  // plain dest strings, so freeform/variadic default to false and their
  // rejection of a "--"-prefixed token, plus their fixed-arity positional
  // count, stays byte-identical (RCH-1).
  const posSpecs = positionals.map((p) => (typeof p === 'string' ? { dest: p, freeform: false } : p));
  const positionalValues = [];
  const helpFields = () => ({ help: [`Valid flags: ${validFlags.join(', ')}`] });
  // Index of the variadic positional, if any (must be the last entry); -1
  // when no caller opted in, which keeps every fixed-arity check below
  // unreachable for the 5 existing callers.
  const variadicIndex = posSpecs.findIndex((p) => p.variadic);

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    // --help/-h wins regardless of what follows it (e.g. a trailing bogus
    // token), except when a command opts to accept help tokens as freeform
    // positional values.
    const nextPositional = posSpecs[positionalValues.length];
    if ((arg === '--help' || arg === '-h')
      && !(allowHelpAsFreeform && nextPositional && nextPositional.freeform)) {
      out.help = true;
      posSpecs.forEach(({ dest, variadic }) => { out[dest] = variadic ? [] : null; });
      return out;
    }

    const d = spec.find((x) => x.flag === arg);
    if (d) {
      if (d.kind === 'boolean') { out[d.dest] = true; i++; continue; }
      // Missing-value guard: a value-taking flag whose next token is absent,
      // or (for a constrained flag) itself starts with "--" (one flag
      // swallowing another's value). A freeform flag (--prompt) carries
      // arbitrary text that may legitimately start with "--", so it only
      // rejects a truly absent value.
      const raw = argv[i + 1];
      const missing = d.freeform ? raw === undefined : (raw === undefined || raw.startsWith('--'));
      if (missing) {
        usageError(`${arg} needs a value`, 'missing_flag_value', helpFields());
      }
      if (d.kind === 'enum' && !d.values.includes(raw)) {
        usageError(`${arg} must be one of ${d.values.join(', ')}`, d.code, helpFields());
      }
      if (d.kind === 'int') {
        const value = Number(raw);
        if (!Number.isInteger(value) || value <= 0) {
          usageError(`${arg} must be a positive integer`, d.code, helpFields());
        }
        out[d.dest] = value; i += 2; continue;
      }
      out[d.dest] = raw; i += 2; continue;
    }

    if (arg.startsWith('--')) {
      // A freeform positional's turn to be filled: take the token as that
      // positional's value rather than rejecting it as an unknown flag.
      const nextPositional = posSpecs[positionalValues.length];
      if (nextPositional && nextPositional.freeform) { positionalValues.push(arg); i++; continue; }
      const hint = posSpecs.length > 0 ? POSITIONAL_FLAG_CONFUSION[arg] : undefined;
      usageError(`unknown flag ${arg}`, 'unknown_flag', hint
        ? { help: [hint, ...helpFields().help] }
        : helpFields());
    }
    // Once the variadic slot is reached, every further non-flag token is
    // collected into it rather than erroring as an unexpected argument.
    if (variadicIndex !== -1 && positionalValues.length >= variadicIndex) {
      positionalValues.push(arg); i++; continue;
    }
    if (positionalValues.length < posSpecs.length) { positionalValues.push(arg); i++; continue; }
    if (posSpecs.length === 0) {
      usageError(`unknown flag ${arg}`, 'unknown_flag', helpFields());
    }
    usageError(`unexpected argument ${arg}`, 'unknown_flag', helpFields());
  }

  posSpecs.forEach(({ dest, variadic }, idx) => {
    out[dest] = variadic ? positionalValues.slice(idx) : (positionalValues[idx] ?? null);
  });
  return out;
}

function parseArgs(argv) {
  const opts = parseFlags(argv, [], { validFlags: FLAGS });
  return { help: opts.help };
}

// Reports through emitError() with a HerdrAxiError, or throws the original
// error for main()'s catch-all to convert to an internal-failure report.
// extra carries fields (e.g. name/pane) known at the call site but not on the
// error itself.
function reportOrRethrow(err, extra = {}) {
  if (err instanceof herdr.HerdrAxiError) {
    emitError({ error: err.message, code: err.code, help: err.help, ...extra }, 1);
  }
  throw err;
}



async function main() {
  const [lib, toon] = await Promise.all([
    import('../handlers/herdr.mjs'),
    import('../../util/toon.mjs'),
  ]);
  herdr = { ...lib, toon };

  const context = {
    herdr, Exit, emitError, usageError, reportOrRethrow, parseFlags,
    parseCloseArgs, closeHelp,
  };
  controllers.kinds.configure(context);
  controllers.reads.configure(context);
  controllers.dispatch.configure(context);
  controllers.prompt.configure({ ...context, resolveWaitingOn: controllers.dispatch.resolveWaitingOn });
  controllers.schedule.configure(context);
  controllers.pane.configure({
    ...context,
    acquirePaneViaSplit: controllers.dispatch.acquirePaneViaSplit,
    acquirePaneViaWorkspaceSplit: controllers.dispatch.acquirePaneViaWorkspaceSplit,
  });
  controllers.resources.configure(context);
  controllers.settle.configure({
    ...context,
    fetchLiveAgents: controllers.dispatch.fetchLiveAgents,
    readBestEffortHeadline: controllers.dispatch.readBestEffortHeadline,
  });
  controllers.doctor.configure(context);

  if (process.argv[2] === 'read') {
    await controllers.reads.handleRead(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'dispatch') {
    await controllers.dispatch.handleDispatch(process.argv.slice(3));
    return;
  }

  // A single token, not "dispatch workspace": argv[2] matches it exactly,
  // same as every other subcommand here.
  if (process.argv[2] === 'dispatch-workspace') {
    await controllers.dispatch.handleDispatchWorkspace(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'prompt') {
    await controllers.prompt.handlePrompt(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'schedule') {
    await controllers.schedule.handleSchedule(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'pane') {
    await controllers.pane.handlePane(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'workspace' || process.argv[2] === 'tab') {
    await controllers.resources.handleClose(process.argv[2], process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'settle') {
    await controllers.settle.handleSettle(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'doctor') {
    await controllers.doctor.handleDoctor(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'kinds') {
    controllers.kinds.handleKinds(process.argv.slice(3));
    return;
  }

  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { process.stdout.write(HELP); return; }

  let realPath;
  try {
    realPath = fs.realpathSync(process.argv[1]);
  } catch {
    realPath = process.argv[1];
  }
  const bin = herdr.binPath(realPath, os.homedir());

  let envelope;
  try {
    envelope = herdr.fetchSnapshot();
  } catch (err) {
    reportOrRethrow(err);
  }

  let text;
  try {
    text = herdr.renderHome(envelope, { bin, callerPaneId: process.env.HERDR_PANE_ID });
  } catch (err) {
    reportOrRethrow(err);
  }
  process.stdout.write(`${text}\n`);
}

main().catch((err) => {
  if (err instanceof Exit) {
    process.exitCode = err.exitCode;
    return;
  }
  // Nothing else should reach here; if it does, it is still a structured
  // message rather than a stack trace on the caller's stdout.
  try {
    emitError({ error: err && err.message ? err.message : 'unexpected failure', code: 'internal' }, 1);
  } catch (signal) {
    process.exitCode = signal instanceof Exit ? signal.exitCode : 1;
  }
});
