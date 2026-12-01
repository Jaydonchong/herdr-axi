'use strict';

let herdr, Exit, reportOrRethrow, parseFlags;
function configure(context) {
  ({ herdr, Exit, reportOrRethrow, parseFlags } = context);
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


function doctorHelp() {
  return `herdr-axi doctor - compare live herdr's version and API schema against the fixture this tool expects

usage:
  herdr-axi doctor

flags:
  --help                         this text

exit: 0 match, 1 mismatch, 2 usage error.
`;
}

function parseDoctorArgs(argv) {
  return parseFlags(argv, [], { validFlags: ['--help'] });
}

module.exports = { configure, handleDoctor };
