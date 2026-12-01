'use strict';

const PROMPT_FLAGS = ['--wait', '--help'];
let herdr, parseFlags, usageError, reportOrRethrow, resolveWaitingOn;
function configure(context) {
  ({ herdr, parseFlags, usageError, reportOrRethrow, resolveWaitingOn } = context);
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

module.exports = { configure, handlePrompt };
