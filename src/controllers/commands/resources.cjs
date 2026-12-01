'use strict';

let herdr, usageError, reportOrRethrow, parseCloseArgs, closeHelp;
function configure(context) {
  ({ herdr, usageError, reportOrRethrow, parseCloseArgs, closeHelp } = context);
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

module.exports = { configure, handleClose };
