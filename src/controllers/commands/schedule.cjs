'use strict';

let herdr, parseFlags, usageError, reportOrRethrow;
function configure(context) {
  ({ herdr, parseFlags, usageError, reportOrRethrow } = context);
}

async function handleSchedule(argv) {
  const opts = parseScheduleArgs(argv);
  if (opts.help) { process.stdout.write(scheduleHelp()); return; }

  let result;
  try {
    result = herdr.schedulePrompt(opts.target, opts.seconds, opts.text);
  } catch (err) {
    reportOrRethrow(err);
  }
  process.stdout.write(`${result}\n`);
}

function scheduleHelp() {
  return `herdr-axi schedule <target> <seconds> "<prompt>" - send a follow-up prompt after a delay

usage:
  herdr-axi schedule <target> <seconds> "<prompt>"

flags:
  --help                         this text

exit: 0 scheduled, 1 error, 2 usage error.
`;
}

function parseScheduleArgs(argv) {
  const opts = parseFlags(argv, [], {
    positionals: ['target', 'seconds', { dest: 'text', freeform: true }],
    validFlags: ['--help'],
    allowHelpAsFreeform: true,
  });
  if (!opts.help) {
    const usage = ['usage: herdr-axi schedule <target> <seconds> "<prompt>"'];
    if (!opts.target) usageError('schedule requires a target', 'missing_target', { help: usage });
    if (!opts.seconds || !/^[1-9]\d*$/.test(opts.seconds) || !Number.isSafeInteger(Number(opts.seconds))) {
      usageError('seconds must be a positive integer', 'bad_seconds', { help: usage });
    }
    opts.seconds = Number(opts.seconds);
    if (!opts.text) usageError('schedule requires prompt text', 'missing_text', { help: usage });
  }
  return opts;
}

module.exports = { configure, handleSchedule };
