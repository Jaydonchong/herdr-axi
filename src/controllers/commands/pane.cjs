'use strict';

const { READ_SOURCES, DEFAULT_READ_LINES } = require('../read-config.cjs');
const PANE_DIRECTIONS = ['right', 'down'];
const PANE_OPEN_FLAGS = ['--workspace', '--direction', '--cwd', '--help'];
const PANE_READ_FLAGS = ['--source', '--lines', '--full', '--help'];
let herdr, parseFlags, parseCloseArgs, closeHelp, usageError, emitError, reportOrRethrow, acquirePaneViaSplit, acquirePaneViaWorkspaceSplit;
function configure(context) {
  ({ herdr, parseFlags, parseCloseArgs, closeHelp, usageError, emitError, reportOrRethrow, acquirePaneViaSplit, acquirePaneViaWorkspaceSplit } = context);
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
    { flag: '--direction', kind: 'enum', dest: 'direction', values: PANE_DIRECTIONS, code: 'bad_direction', default: null },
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

module.exports = { configure, handlePane };
