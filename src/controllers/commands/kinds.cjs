'use strict';

let herdr, parseFlags, reportOrRethrow;
function configure(context) {
  ({ herdr, parseFlags, reportOrRethrow } = context);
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

module.exports = { configure, handleKinds };
