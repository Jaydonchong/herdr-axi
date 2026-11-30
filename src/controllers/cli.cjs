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

const FLAGS = ['--help'];

const HELP = `herdr-axi - token-lean control surface over herdr

usage:
  herdr-axi                      home view: workspaces, agents, counts, attention
  herdr-axi kinds                list supported agent kinds
  herdr-axi read <target>        agent status + pane content, merged into one call
  herdr-axi dispatch <name> --kind <k> --prompt "<text>"   split, start, prompt, one call
  herdr-axi dispatch-workspace <name> --kind <k> --prompt "<text>"   workspace, start, prompt, one call
  herdr-axi prompt <target> "<text>" [--wait]   send a follow-up message to an existing agent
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

// Deferred: a `--wait` flag on `read` that blocks until the agent settles,
// mirroring dispatch's --wait/--no-wait, is out of Phase 4's scope.
const READ_SOURCES = ['visible', 'recent', 'recent-unwrapped', 'detection'];
const READ_FLAGS = ['--source', '--lines', '--full', '--via-file', '--help'];
const DEFAULT_READ_LINES = 120;
// The larger read used only to run detectAlternateScreen(); a multiple large
// enough to distinguish a real cap from a short buffer's padding (BASELINE.md
// scenario 3 used 120 -> 400, bp-09 used 120 -> 480).
const LARGER_LINES_MULTIPLIER = 4;

// Built as a function, not a module-const like HELP: READ_HELP needs
// herdr.BODY_CHAR_LIMIT (DRY-9), and `herdr` is only set once main() has
// imported the ESM lib, unlike DEFAULT_READ_LINES which is local to this file.
function readHelp() {
  return `herdr-axi read <target> - agent status + pane content, one call

usage:
  herdr-axi read <target>

flags:
  --source {visible,recent,recent-unwrapped,detection}   default recent-unwrapped
  --lines <N>                    default ${DEFAULT_READ_LINES}
  --full                         skip the ${herdr.BODY_CHAR_LIMIT}-character body truncation
  --via-file                     ask the agent to write Markdown to a file, then read it back (mutates)
  --help                         this text

exit: 0 success, 1 error, 2 usage error.
`;
}

const DISPATCH_DIRECTIONS = ['right', 'down'];
const DISPATCH_FLAGS = ['--kind', '--prompt', '--direction', '--cwd', '--workspace', '--no-wait', '--help'];

function dispatchHelp() {
  return `herdr-axi dispatch <name> --kind <k> --prompt "<text>" - split, start, prompt, one call

usage:
  herdr-axi dispatch <name> --kind <k> --prompt "<text>"

flags:
  --kind <k>                     required; agent kind (claude, codex, gemini, ...)
  --prompt "<text>"              required; text to prompt the new agent with
  --direction {right,down}       default: chosen from the width of the pane being split
  --cwd <path>                   default: the caller's cwd
  --workspace <id>               split into this existing workspace's active pane, not your own
  --no-wait                      submit the prompt without waiting for it to settle
  --help                         this text

exit: 0 success, 1 error, 2 usage error.
`;
}

const DISPATCH_WORKSPACE_FLAGS = ['--kind', '--prompt', '--cwd', '--label', '--no-wait', '--help'];

// No --direction: a workspace has no split direction to choose, and the
// unknown-flag rejection in parseFlags refuses it automatically (no special
// case needed here).
function dispatchWorkspaceHelp() {
  return `herdr-axi dispatch-workspace <name> --kind <k> --prompt "<text>" - workspace, start, prompt, one call

usage:
  herdr-axi dispatch-workspace <name> --kind <k> --prompt "<text>"

flags:
  --kind <k>                     required; agent kind (claude, codex, gemini, ...)
  --prompt "<text>"              required; text to prompt the new agent with
  --cwd <path>                   default: the caller's cwd
  --label <text>                 mixed-case human label for the new workspace, decoupled from <name>
  --no-wait                      submit the prompt without waiting for it to settle
  --help                         this text

exit: 0 success, 1 error, 2 usage error.
`;
}

const PROMPT_FLAGS = ['--wait', '--help'];

function promptHelp() {
  return `herdr-axi prompt <target> "<text>" - send a follow-up message to an existing agent

usage:
  herdr-axi prompt <target> "<text>"

flags:
  --wait                         wait for the agent to settle before reporting
  --help                         this text

exit: 0 success, 1 error, 2 usage error.
`;
}

function paneHelp() {
  return `herdr-axi pane - pane commands

usage:
  herdr-axi pane rename <pane-id> <label>
  herdr-axi pane open [--workspace <id>] [--direction right|down] [--cwd <path>]
  herdr-axi pane read <pane-id> [--source S] [--lines N] [--full]
  herdr-axi pane close <pane-id>
  herdr-axi pane send-text <pane-id> "<text>"
  herdr-axi pane send-keys <pane-id> <key>...

flags:
  --help                         this text

exit: 0 success, 1 error, 2 usage error.
`;
}

const PANE_OPEN_FLAGS = ['--workspace', '--direction', '--cwd', '--help'];

function paneOpenHelp() {
  return `herdr-axi pane open - split a pane without starting an agent

usage:
  herdr-axi pane open [--workspace <id>] [--direction right|down] [--cwd <path>]

flags:
  --workspace <id>               split the active pane in this workspace; default: caller's pane
  --direction {right,down}       default: chosen from the target pane's width
  --cwd <path>                   default: caller's cwd
  --help                         this text

exit: 0 success, 1 error, 2 usage error.
`;
}

const PANE_READ_FLAGS = ['--source', '--lines', '--full', '--help'];

function paneReadHelp() {
  return `herdr-axi pane read <pane-id> - read terminal output from any pane

usage:
  herdr-axi pane read <pane-id> [--source S] [--lines N] [--full]

flags:
  --source {visible,recent,recent-unwrapped,detection}   default visible
  --lines <N>                    default ${DEFAULT_READ_LINES}
  --full                         skip the ${herdr.BODY_CHAR_LIMIT}-character body truncation
  --help                         this text

exit: 0 success, 1 error, 2 usage error.
`;
}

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

const SETTLE_FLAGS = ['--all', '--timeout', '--help'];

// Built as a function, not a module-const (mirrors readHelp): needs
// herdr.SETTLE_DEFAULT_TIMEOUT_MS (DRY-9), only available once main() has
// imported the ESM lib.
function settleHelp() {
  return `herdr-axi settle <name>... [--all] [--timeout <ms>] - block until each named agent settles, race-safe

usage:
  herdr-axi settle <name>...
  herdr-axi settle --all

flags:
  --all                          settle every named live agent instead of a specific list
  --timeout <ms>                 overall deadline; default ${herdr.SETTLE_DEFAULT_TIMEOUT_MS}
  --help                         this text

exit: 0 all settled, 1 one or more still open at the deadline, 2 usage error.
`;
}

function doctorHelp() {
  return `herdr-axi doctor - compare live herdr's version and API schema against the fixture this tool expects

usage:
  herdr-axi doctor

flags:
  --help                         this text

exit: 0 match, 1 mismatch, 2 usage error.
`;
}

function handleKinds(argv) {
  const opts = parseFlags(argv, [], { validFlags: ['--help'] });
  if (opts.help) {
    process.stdout.write('herdr-axi kinds - list supported agent kinds\n\nusage:\n  herdr-axi kinds\n\nflags:\n  --help                         this text\n\nexit: 0 success, 1 error, 2 usage error.\n');
    return;
  }
  let kinds;
  try {
    kinds = herdr.fetchAgentKinds();
  } catch (err) {
    reportOrRethrow(err);
  }
  process.stdout.write(`${herdr.renderKinds(kinds)}\n`);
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

function parseReadArgs(argv) {
  const spec = [
    { flag: '--source', kind: 'enum', dest: 'source', values: READ_SOURCES, code: 'bad_source', default: 'recent-unwrapped' },
    { flag: '--lines', kind: 'int', dest: 'lines', code: 'bad_lines', default: DEFAULT_READ_LINES },
    { flag: '--full', kind: 'boolean', dest: 'full', default: false },
    { flag: '--via-file', kind: 'boolean', dest: 'viaFile', default: false },
  ];
  const opts = parseFlags(argv, spec, { positionals: ['target'], validFlags: READ_FLAGS });
  if (!opts.target && !opts.help) {
    usageError('read requires a target', 'missing_target', { help: ['usage: herdr-axi read <target>'] });
  }
  return opts;
}

function parseDispatchArgs(argv) {
  const spec = [
    { flag: '--kind', kind: 'value', dest: 'kind', default: null },
    // freeform: --prompt carries arbitrary text that may legitimately start
    // with "--" ("--fix the login bug"); it must not be swallow-guarded like
    // --kind/--cwd/--direction, which never legitimately start with "--".
    { flag: '--prompt', kind: 'value', dest: 'prompt', default: null, freeform: true },
    { flag: '--direction', kind: 'enum', dest: 'direction', values: DISPATCH_DIRECTIONS, code: 'bad_direction', default: null },
    { flag: '--cwd', kind: 'value', dest: 'cwd', default: undefined },
    { flag: '--workspace', kind: 'value', dest: 'workspace', default: null },
    { flag: '--no-wait', kind: 'boolean', dest: 'noWait', default: false },
  ];
  const opts = parseFlags(argv, spec, { positionals: ['name'], validFlags: DISPATCH_FLAGS });
  const cwd = opts.cwd !== undefined ? opts.cwd : process.cwd();
  const wait = !opts.noWait;
  if (!opts.help) {
    const usage = ['usage: herdr-axi dispatch <name> --kind <k> --prompt "<text>"'];
    if (!opts.name) usageError('dispatch requires a name', 'missing_name', { help: usage });
    if (!opts.kind) usageError('dispatch requires --kind', 'missing_kind', { help: usage });
    if (!opts.prompt) usageError('dispatch requires --prompt', 'missing_prompt', { help: usage });
    if (opts.workspace === '') usageError('dispatch --workspace cannot be empty', 'empty_workspace', { help: usage });
  }
  return {
    name: opts.name, kind: opts.kind, prompt: opts.prompt, direction: opts.direction,
    cwd, workspace: opts.workspace, wait, help: opts.help,
  };
}

function parseDispatchWorkspaceArgs(argv) {
  const spec = [
    { flag: '--kind', kind: 'value', dest: 'kind', default: null },
    // freeform: see parseDispatchArgs's --prompt comment above; the same
    // arbitrary-text-may-start-with-"--" reasoning applies here.
    { flag: '--prompt', kind: 'value', dest: 'prompt', default: null, freeform: true },
    { flag: '--cwd', kind: 'value', dest: 'cwd', default: undefined },
    // Not freeform: a label is a short human-facing name, not arbitrary text
    // like --prompt, so it keeps the standard --xxx-swallow guard.
    { flag: '--label', kind: 'value', dest: 'label', default: null },
    { flag: '--no-wait', kind: 'boolean', dest: 'noWait', default: false },
  ];
  const opts = parseFlags(argv, spec, { positionals: ['name'], validFlags: DISPATCH_WORKSPACE_FLAGS });
  const cwd = opts.cwd !== undefined ? opts.cwd : process.cwd();
  const wait = !opts.noWait;
  if (!opts.help) {
    const usage = ['usage: herdr-axi dispatch-workspace <name> --kind <k> --prompt "<text>"'];
    if (!opts.name) usageError('dispatch-workspace requires a name', 'missing_name', { help: usage });
    if (!opts.kind) usageError('dispatch-workspace requires --kind', 'missing_kind', { help: usage });
    if (!opts.prompt) usageError('dispatch-workspace requires --prompt', 'missing_prompt', { help: usage });
    if (opts.label === '') usageError('dispatch-workspace --label cannot be empty', 'empty_label', { help: usage });
  }
  return { name: opts.name, kind: opts.kind, prompt: opts.prompt, cwd, label: opts.label, wait, help: opts.help };
}

function parsePromptArgs(argv) {
  const spec = [
    { flag: '--wait', kind: 'boolean', dest: 'wait', default: false },
  ];
  // text is freeform: a follow-up prompt commonly starts with "--" ("--fix the
  // bug"); target stays non-freeform, so a target starting with "--" still errors.
  const opts = parseFlags(argv, spec, {
    positionals: ['target', { dest: 'text', freeform: true }],
    validFlags: PROMPT_FLAGS,
  });
  if (!opts.help) {
    const usage = ['usage: herdr-axi prompt <target> "<text>"'];
    if (!opts.target) usageError('prompt requires a target', 'missing_target', { help: usage });
    if (!opts.text) usageError('prompt requires text', 'missing_text', { help: usage });
  }
  return opts;
}

function parsePaneRenameArgs(argv) {
  const opts = parseFlags(argv, [], {
    positionals: ['paneId', { dest: 'label', freeform: true }],
    validFlags: ['--help'],
    allowHelpAsFreeform: true,
  });
  if (!opts.help) {
    const usage = ['usage: herdr-axi pane rename <pane-id> <label>'];
    if (!opts.paneId) usageError('pane rename requires a pane ID', 'missing_pane_id', { help: usage });
    if (!opts.label) usageError('pane rename requires a label', 'missing_pane_label', { help: usage });
  }
  return opts;
}

function parsePaneOpenArgs(argv) {
  const spec = [
    { flag: '--workspace', kind: 'value', dest: 'workspace', default: null },
    { flag: '--direction', kind: 'enum', dest: 'direction', values: DISPATCH_DIRECTIONS, code: 'bad_direction', default: null },
    { flag: '--cwd', kind: 'value', dest: 'cwd', default: undefined },
  ];
  const opts = parseFlags(argv, spec, { validFlags: PANE_OPEN_FLAGS });
  if (!opts.help && opts.workspace === '') {
    usageError('pane open --workspace cannot be empty', 'empty_workspace', { help: ['usage: herdr-axi pane open [--workspace <id>]'] });
  }
  return { ...opts, cwd: opts.cwd !== undefined ? opts.cwd : process.cwd() };
}

function parsePaneReadArgs(argv) {
  const spec = [
    { flag: '--source', kind: 'enum', dest: 'source', values: READ_SOURCES, code: 'bad_source', default: 'visible' },
    { flag: '--lines', kind: 'int', dest: 'lines', code: 'bad_lines', default: DEFAULT_READ_LINES },
    { flag: '--full', kind: 'boolean', dest: 'full', default: false },
  ];
  const opts = parseFlags(argv, spec, { positionals: ['paneId'], validFlags: PANE_READ_FLAGS });
  if (!opts.paneId && !opts.help) {
    usageError('pane read requires a pane ID', 'missing_pane_id', { help: ['usage: herdr-axi pane read <pane-id>'] });
  }
  return opts;
}

function parsePaneSendTextArgs(argv) {
  const opts = parseFlags(argv, [], {
    positionals: ['paneId', { dest: 'text', freeform: true }],
    validFlags: ['--help'],
    allowHelpAsFreeform: true,
  });
  if (!opts.help) {
    const usage = ['usage: herdr-axi pane send-text <pane-id> "<text>"'];
    if (!opts.paneId) usageError('pane send-text requires a pane ID', 'missing_pane_id', { help: usage });
    if (!opts.text) usageError('pane send-text requires text', 'missing_text', { help: usage });
  }
  return opts;
}

function parsePaneSendKeysArgs(argv) {
  const opts = parseFlags(argv, [], {
    positionals: ['paneId', { dest: 'keys', variadic: true }],
    validFlags: ['--help'],
  });
  if (!opts.help) {
    const usage = ['usage: herdr-axi pane send-keys <pane-id> <key>...'];
    if (!opts.paneId) usageError('pane send-keys requires a pane ID', 'missing_pane_id', { help: usage });
    if (opts.keys.length === 0) usageError('pane send-keys requires at least one key', 'missing_keys', { help: usage });
  }
  return opts;
}

// Uses parseFlags's variadic positional (DRY-8): names is "one or more",
// unlike every other command's fixed-arity target, so it opts into the
// { dest, variadic: true } slot rather than a bespoke parser.
function parseSettleArgs(argv) {
  const spec = [
    { flag: '--all', kind: 'boolean', dest: 'all', default: false },
    { flag: '--timeout', kind: 'int', dest: 'timeout', code: 'bad_timeout', default: herdr.SETTLE_DEFAULT_TIMEOUT_MS },
  ];
  const opts = parseFlags(argv, spec, {
    positionals: [{ dest: 'names', variadic: true }],
    validFlags: SETTLE_FLAGS,
  });
  if (!opts.help) {
    const usage = ['usage: herdr-axi settle <name>... [--all] [--timeout <ms>]'];
    if (opts.names.length === 0 && !opts.all) {
      usageError('settle requires at least one name, or --all', 'missing_names', { help: usage });
    }
    if (opts.names.length > 0 && opts.all) {
      usageError('settle cannot take both names and --all', 'names_and_all', { help: usage });
    }
  }
  return opts;
}

function parseDoctorArgs(argv) {
  return parseFlags(argv, [], { validFlags: ['--help'] });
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

async function handleRead(argv) {
  const opts = parseReadArgs(argv);
  if (opts.help) { process.stdout.write(readHelp()); return; }

  let agentEnvelope;
  try {
    agentEnvelope = herdr.fetchAgentGet(opts.target);
  } catch (err) {
    reportOrRethrow(err);
  }

  let agent;
  try {
    agent = herdr.unwrapAgentGet(agentEnvelope);
  } catch (err) {
    reportOrRethrow(err);
  }

  if (opts.viaFile) {
    if (agent.agent_status === 'blocked') {
      emitError({
        error: `${opts.target} is blocked and cannot honor --via-file`,
        code: 'via_file_blocked',
        help: ['Wait for the agent to clear its approval/question dialog, then retry'],
      }, 1);
    }
    let body;
    try {
      body = herdr.fetchViaFile(opts.target);
    } catch (err) {
      reportOrRethrow(err);
    }
    const text = herdr.renderRead(agentEnvelope, body, { source: opts.source, lines: opts.lines, full: opts.full });
    process.stdout.write(`${text}\n`);
    return;
  }

  const largerLines = opts.lines * LARGER_LINES_MULTIPLIER;
  let primaryText, largerText;
  try {
    primaryText = herdr.fetchAgentRead(opts.target, { source: opts.source, lines: opts.lines });
    largerText = herdr.fetchAgentReadLarger(opts.target, { source: opts.source, lines: largerLines });
  } catch (err) {
    reportOrRethrow(err);
  }

  const text = herdr.renderRead(agentEnvelope, primaryText, {
    source: opts.source, lines: opts.lines, full: opts.full, largerText, largerLines,
  });
  process.stdout.write(`${text}\n`);
}

// Acquires the target pane by splitting the caller's own pane (dispatch and
// pane open): resolves --direction (explicit, or chosen from the caller pane's
// width) then splits. Returns the contract runDispatch shares with
// acquirePaneViaWorkspace: { pane, direction }.
function acquirePaneViaSplit(opts) {
  let direction = opts.direction;
  const callerPaneId = process.env.HERDR_PANE_ID;
  if (!callerPaneId && !direction) {
    emitError({
      error: 'HERDR_PANE_ID is not set; pass --direction explicitly',
      code: 'missing_pane_id',
      help: ['Run inside a herdr-managed pane, or pass --direction right|down'],
    }, 1);
  }

  if (callerPaneId) {
    let layoutEnvelope;
    try {
      layoutEnvelope = herdr.fetchPaneLayout(callerPaneId);
    } catch (err) {
      reportOrRethrow(err);
    }
    let area;
    try {
      area = herdr.unwrapPaneLayout(layoutEnvelope);
    } catch (err) {
      reportOrRethrow(err);
    }
    if (!direction) direction = herdr.chooseDirection(area);
  }

  let splitEnvelope;
  try {
    splitEnvelope = herdr.fetchPaneSplit({ direction, cwd: opts.cwd });
  } catch (err) {
    reportOrRethrow(err);
  }

  let pane;
  try {
    pane = herdr.unwrapPaneSplit(splitEnvelope).pane_id;
  } catch (err) {
    reportOrRethrow(err);
  }

  return { pane, direction };
}

// Fetches the live snapshot and unwraps it to its agents array (DRY-8/
// DRY-11): shared by acquirePaneViaWorkspace (agent_name_taken pre-check) and
// resolveAllNames (settle --all), the only two call sites needing the raw
// live agent list rather than the display-projected home view.
function fetchLiveAgents() {
  let snapshotEnvelope;
  try {
    snapshotEnvelope = herdr.fetchSnapshot();
  } catch (err) {
    reportOrRethrow(err);
  }
  try {
    return herdr.unwrapSnapshot(snapshotEnvelope).agents;
  } catch (err) {
    reportOrRethrow(err);
  }
}

// Acquires the target pane by creating a workspace (dispatch-workspace's
// scope): no direction to choose or report, unlike acquirePaneViaSplit. When
// opts.label is set, renames the new workspace to it right after creation -
// the agent name stays lowercase-constrained, the label does not (u2 thesis).
// Pre-checks the name against the live snapshot before creating anything:
// herdr itself only rejects agent_name_taken at `agent start`, by which point
// the workspace and pane already exist and orphan permanently (u2 thesis).
function acquirePaneViaWorkspace(opts) {
  const agents = fetchLiveAgents();
  // Raw .name only, never displayName's pane_id fallback: a nameless agent
  // has no name to collide with.
  if (agents.some((a) => a.name === opts.name)) {
    emitError({
      error: `an agent named ${opts.name} already exists`,
      code: 'agent_name_taken',
      help: herdr.herdrErrorHelp('agent_name_taken'),
    }, 1);
  }

  let workspaceEnvelope;
  try {
    workspaceEnvelope = herdr.fetchWorkspaceCreate({ cwd: opts.cwd });
  } catch (err) {
    reportOrRethrow(err);
  }

  let pane, workspaceId;
  try {
    const { rootPane, workspace } = herdr.unwrapWorkspaceCreate(workspaceEnvelope);
    pane = rootPane.pane_id;
    workspaceId = workspace.workspace_id;
  } catch (err) {
    reportOrRethrow(err);
  }

  if (opts.label) {
    try {
      herdr.fetchWorkspaceRename(workspaceId, opts.label);
    } catch (err) {
      reportOrRethrow(err, { pane });
    }
  }

  return { pane, direction: null };
}

// Acquires the target pane by splitting an EXISTING workspace's active-tab
// pane (dispatch/pane open --workspace), unlike acquirePaneViaSplit (the
// caller's own pane) or acquirePaneViaWorkspace (a brand-new workspace).
// Resolves --direction, when not given explicitly, from the RESOLVED TARGET
// pane's own layout rather than the caller's HERDR_PANE_ID pane: the target
// pane's width governs the split it is about to receive, not the caller's.
function acquirePaneViaWorkspaceSplit(opts) {
  let workspaceEnvelope;
  try {
    workspaceEnvelope = herdr.fetchWorkspaceGet(opts.workspace);
  } catch (err) {
    reportOrRethrow(err);
  }
  let workspace;
  try {
    workspace = herdr.unwrapWorkspaceGet(workspaceEnvelope);
  } catch (err) {
    reportOrRethrow(err);
  }

  let paneListEnvelope;
  try {
    paneListEnvelope = herdr.fetchPaneList({ workspace: workspace.workspace_id });
  } catch (err) {
    reportOrRethrow(err);
  }
  let panes;
  try {
    panes = herdr.unwrapPaneList(paneListEnvelope);
  } catch (err) {
    reportOrRethrow(err);
  }

  let targetPaneId;
  try {
    targetPaneId = herdr.pickActivePane(panes, workspace.active_tab_id);
  } catch (err) {
    reportOrRethrow(err);
  }

  let direction = opts.direction;
  if (!direction) {
    let layoutEnvelope;
    try {
      layoutEnvelope = herdr.fetchPaneLayout(targetPaneId);
    } catch (err) {
      reportOrRethrow(err);
    }
    let area;
    try {
      area = herdr.unwrapPaneLayout(layoutEnvelope);
    } catch (err) {
      reportOrRethrow(err);
    }
    direction = herdr.chooseDirection(area);
  }

  let splitEnvelope;
  try {
    splitEnvelope = herdr.fetchPaneSplit({ direction, cwd: opts.cwd, pane: targetPaneId });
  } catch (err) {
    reportOrRethrow(err);
  }

  let pane;
  try {
    pane = herdr.unwrapPaneSplit(splitEnvelope).pane_id;
  } catch (err) {
    reportOrRethrow(err);
  }

  return { pane, direction };
}

// Best-effort blocked-dialog headline for `target` (DRY-8/DRY-11): shared by
// resolveWaitingOn (a freshly-submitted dispatch/prompt) and
// resolveSettleWaitingOn (settle, which has no prompt envelope to check
// status from first). A blocked agent is on the alternate screen;
// 'recent-unwrapped' fails agent_not_idle ("its alternate-screen history can
// only be captured by scrolling while idle", live-confirmed). 'visible'
// reads the current screen instead, which the dialog is on. A read failure
// must never suppress the blocked status itself (dispatch's non-negotiable
// rule), so this returns null rather than throwing.
function readBestEffortHeadline(target) {
  try {
    const paneText = herdr.fetchAgentRead(target, { source: 'visible', lines: 40 });
    return herdr.firstMeaningfulLine(paneText);
  } catch {
    return null;
  }
}

// Shared by runDispatch and handlePrompt (DRY-10/DRY-11): both need a blocked
// settle's headline waiting_on, read from the TARGET pane (opts.name for
// dispatch, opts.target for prompt), so the read target is a param rather
// than assumed from one opts shape.
function resolveWaitingOn(readTarget, promptEnvelope) {
  let settledAgent;
  try {
    settledAgent = herdr.unwrapAgentGet(promptEnvelope);
  } catch (err) {
    reportOrRethrow(err);
  }
  if (settledAgent.agent_status !== 'blocked') return null;
  return readBestEffortHeadline(readTarget);
}

// Shared by dispatch and dispatch-workspace (DRY-10): they diverge only in
// how the target pane is acquired (acquirePane), then run the same
// start-agent/prompt/wait/render pipeline.
async function runDispatch(opts, acquirePane) {
  const { pane, direction } = acquirePane(opts);

  try {
    herdr.startAgentWhenReady({
      attempt: () => herdr.fetchAgentStart(opts.name, opts.kind, pane),
      sleep: herdr.syncSleep,
      now: Date.now,
    });
  } catch (err) {
    // The pane already exists at this point (acquisition succeeded); carry
    // it so a timed-out agent_pane_busy still points the caller at the orphan.
    reportOrRethrow(err, { pane });
  }

  let promptEnvelope;
  try {
    promptEnvelope = herdr.fetchAgentPrompt(opts.name, opts.prompt, { wait: opts.wait });
  } catch (err) {
    // Unlike the start-stage failure above, the agent already exists here;
    // carry name+pane so the caller can find the half-started agent.
    reportOrRethrow(err, { name: opts.name, pane });
  }

  // resolveWaitingOn (DRY-10/DRY-11): shared with handlePrompt's own
  // blocked-settle read below.
  const waitingOn = opts.wait ? resolveWaitingOn(opts.name, promptEnvelope) : null;

  let text;
  try {
    text = herdr.renderDispatch(pane, promptEnvelope, {
      name: opts.name, kind: opts.kind, direction, wait: opts.wait, waitingOn,
    });
  } catch (err) {
    reportOrRethrow(err);
  }
  process.stdout.write(`${text}\n`);
}

async function handleDispatch(argv) {
  const opts = parseDispatchArgs(argv);
  if (opts.help) { process.stdout.write(dispatchHelp()); return; }
  const acquirePane = opts.workspace ? acquirePaneViaWorkspaceSplit : acquirePaneViaSplit;
  await runDispatch(opts, acquirePane);
}

async function handleDispatchWorkspace(argv) {
  const opts = parseDispatchWorkspaceArgs(argv);
  if (opts.help) { process.stdout.write(dispatchWorkspaceHelp()); return; }
  await runDispatch(opts, acquirePaneViaWorkspace);
}

// Thin wrapper over fetchAgentPrompt (reused unchanged from dispatch): no
// pane split or agent start, since the target already exists. On --wait, the
// blocked-pane-read for waitingOn mirrors runDispatch exactly (best-effort: a
// read failure must never suppress the blocked status).
async function handlePrompt(argv) {
  const opts = parsePromptArgs(argv);
  if (opts.help) { process.stdout.write(promptHelp()); return; }

  let promptEnvelope;
  try {
    promptEnvelope = herdr.fetchAgentPrompt(opts.target, opts.text, { wait: opts.wait });
  } catch (err) {
    reportOrRethrow(err);
  }

  // resolveWaitingOn (DRY-10/DRY-11): shared with runDispatch's own
  // blocked-settle read above.
  const waitingOn = opts.wait ? resolveWaitingOn(opts.target, promptEnvelope) : null;

  let text;
  try {
    text = herdr.renderPrompt(opts.target, promptEnvelope, { wait: opts.wait, waitingOn });
  } catch (err) {
    reportOrRethrow(err);
  }
  process.stdout.write(`${text}\n`);
}

async function handlePane(argv) {
  if (argv.length === 0 || (argv.length === 1 && ['--help', '-h'].includes(argv[0]))) {
    process.stdout.write(paneHelp());
    return;
  }
  const command = argv[0];
  if (!['rename', 'open', 'read', 'send-text', 'send-keys', 'close'].includes(command)) {
    usageError(`unknown pane command ${argv[0]}`, 'unknown_pane_command', {
      help: ['Run `herdr-axi pane --help` for pane commands'],
    });
  }
  const parse = {
    rename: parsePaneRenameArgs,
    open: parsePaneOpenArgs,
    read: parsePaneReadArgs,
    'send-text': parsePaneSendTextArgs,
    'send-keys': parsePaneSendKeysArgs,
    close: (args) => parseCloseArgs(args, 'pane'),
  }[command];
  const opts = parse(argv.slice(1));
  if (opts.help) {
    process.stdout.write(command === 'open' ? paneOpenHelp() : command === 'read' ? paneReadHelp() : paneHelp());
    return;
  }

  if (command === 'open') {
    const acquirePane = opts.workspace ? acquirePaneViaWorkspaceSplit : acquirePaneViaSplit;
    const { pane, direction } = acquirePane(opts);
    process.stdout.write(`${herdr.toon.serialize({ pane, direction, status: 'opened' })}\n`);
    return;
  }

  if (command === 'read') {
    let body;
    try {
      body = herdr.fetchPaneRead(opts.paneId, { source: opts.source, lines: opts.lines });
    } catch (err) {
      reportOrRethrow(err);
    }
    process.stdout.write(`${herdr.renderPaneRead(opts.paneId, body, opts)}\n`);
    return;
  }

  try {
    if (command === 'rename') herdr.fetchPaneRename(opts.paneId, opts.label);
    if (command === 'send-text') herdr.fetchPaneSendText(opts.paneId, opts.text);
    if (command === 'send-keys') herdr.fetchPaneSendKeys(opts.paneId, opts.keys);
    if (command === 'close') herdr.fetchPaneClose(opts.id);
  } catch (err) {
    reportOrRethrow(err);
  }
  if (command === 'close') {
    process.stdout.write(`${herdr.toon.serialize({ pane: opts.id, status: 'closed' })}\n`);
    return;
  }
  const result = command === 'rename'
    ? { pane: opts.paneId, label: opts.label }
    : command === 'send-text'
      ? { pane: opts.paneId, status: 'text sent' }
      : { pane: opts.paneId, keys: opts.keys, status: 'keys sent' };
  process.stdout.write(`${herdr.toon.serialize(result)}\n`);
}

async function handleClose(kind, argv) {
  if (argv.length === 0 || (argv.length === 1 && ['--help', '-h'].includes(argv[0]))) {
    process.stdout.write(closeHelp(kind));
    return;
  }
  const command = argv[0];
  if (command !== 'close') usageError(`unknown ${kind} command ${command}`, `unknown_${kind}_command`, {
    help: [`Run \`herdr-axi ${kind} --help\` for ${kind} commands`],
  });
  const opts = parseCloseArgs(argv.slice(1), kind);
  if (opts.help) { process.stdout.write(closeHelp(kind)); return; }
  try {
    if (kind === 'workspace') herdr.fetchWorkspaceClose(opts.id);
    if (kind === 'tab') herdr.fetchTabClose(opts.id);
  } catch (err) {
    reportOrRethrow(err);
  }
  process.stdout.write(`${herdr.toon.serialize({ [kind]: opts.id, status: 'closed' })}\n`);
}

// Resolves --all against the live snapshot: every named live agent, skipping
// a nameless one (it has no name to settle "by name"; a caller wanting it
// explicitly can still pass its pane_id as a positional, same as read/prompt
// already treat pane_id as a valid target).
function resolveAllNames() {
  const agents = fetchLiveAgents();
  return agents.filter((a) => a.name).map((a) => a.name);
}

// Best-effort waiting_on for a blocked settle result, delegating to
// readBestEffortHeadline (DRY-8/DRY-11) - not resolveWaitingOn itself, which
// is shaped around a freshly-submitted prompt envelope this command does not
// have.
function resolveSettleWaitingOn(name) {
  return readBestEffortHeadline(name);
}

async function handleSettle(argv) {
  const opts = parseSettleArgs(argv);
  if (opts.help) { process.stdout.write(settleHelp()); return; }

  const names = opts.all ? resolveAllNames() : opts.names;

  let results;
  try {
    results = herdr.settleAgents(names, { timeoutMs: opts.timeout });
  } catch (err) {
    reportOrRethrow(err);
  }

  const withWaitingOn = results.map((r) => (
    r.status === 'blocked' ? { ...r, waitingOn: resolveSettleWaitingOn(r.name) } : r
  ));

  let text;
  try {
    text = herdr.renderSettle(withWaitingOn);
  } catch (err) {
    reportOrRethrow(err);
  }
  process.stdout.write(`${text}\n`);
  // A partial settle is a normal rendered result (mirrors handleDoctor's
  // mismatch case), not routed through emitError/HerdrAxiError.
  if (withWaitingOn.some((r) => !r.settled)) throw new Exit(1);
}

async function handleDoctor(argv) {
  const opts = parseDoctorArgs(argv);
  if (opts.help) { process.stdout.write(doctorHelp()); return; }

  let expected;
  try {
    expected = herdr.readExpectedVersion();
  } catch (err) {
    reportOrRethrow(err);
  }

  let version, hash;
  try {
    version = herdr.fetchVersion();
    hash = herdr.fetchSchemaHash();
  } catch (err) {
    reportOrRethrow(err);
  }

  const cmp = herdr.compareVersion({ version, hash }, expected);
  const text = herdr.renderDoctor(cmp, { version });
  process.stdout.write(`${text}\n`);
  if (!cmp.match) throw new Exit(1);
}

async function main() {
  const [lib, toon] = await Promise.all([
    import('../handlers/herdr.mjs'),
    import('../../util/toon.mjs'),
  ]);
  herdr = { ...lib, toon };

  if (process.argv[2] === 'read') {
    await handleRead(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'dispatch') {
    await handleDispatch(process.argv.slice(3));
    return;
  }

  // A single token, not "dispatch workspace": argv[2] matches it exactly,
  // same as every other subcommand here.
  if (process.argv[2] === 'dispatch-workspace') {
    await handleDispatchWorkspace(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'prompt') {
    await handlePrompt(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'pane') {
    await handlePane(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'workspace' || process.argv[2] === 'tab') {
    await handleClose(process.argv[2], process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'settle') {
    await handleSettle(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'doctor') {
    await handleDoctor(process.argv.slice(3));
    return;
  }

  if (process.argv[2] === 'kinds') {
    handleKinds(process.argv.slice(3));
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
