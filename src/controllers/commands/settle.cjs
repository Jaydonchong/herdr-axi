'use strict';

const SETTLE_FLAGS = ['--all', '--timeout', '--help'];
let herdr, Exit, reportOrRethrow, parseFlags, usageError, fetchLiveAgents, readBestEffortHeadline;
function configure(context) {
  ({ herdr, Exit, reportOrRethrow, parseFlags, usageError, fetchLiveAgents, readBestEffortHeadline } = context);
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

module.exports = { configure, resolveAllNames, resolveSettleWaitingOn, handleSettle };
