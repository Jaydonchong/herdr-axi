'use strict';

const { READ_SOURCES, DEFAULT_READ_LINES } = require('../read-config.cjs');
const READ_FLAGS = ['--source', '--lines', '--full', '--via-file', '--help'];
const LARGER_LINES_MULTIPLIER = 4;
let herdr, parseFlags, usageError, reportOrRethrow, emitError;
function configure(context) {
  ({ herdr, parseFlags, usageError, reportOrRethrow, emitError } = context);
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

module.exports = { configure, handleRead };
