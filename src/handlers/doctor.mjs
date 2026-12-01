import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHerdrCli } from '../adapters/herdr-cli.mjs';
import { HerdrAxiError } from './errors.mjs';
import { serialize } from '../../util/toon.mjs';

export function fetchVersion() {
  const fixture = process.env.HERDR_AXI_VERSION;
  if (fixture) {
    try {
      return readFileSync(fixture, 'utf8').trim();
    } catch (err) {
      throw new HerdrAxiError(`cannot read HERDR_AXI_VERSION (${err.code || 'read failed'})`, {
        code: 'fixture_read_failed',
      });
    }
  }
  try {
    return runHerdrCli(['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (err) {
    const reason = err.code === 'ENOENT' ? 'herdr binary not found on PATH' : (err.message || 'herdr --version failed');
    throw new HerdrAxiError(reason, {
      code: 'herdr_call_failed',
      help: ['Confirm `herdr` is installed and on PATH, or set HERDR_AXI_VERSION to a fixture file'],
    });
  }
}

// Fetches the sha256 of herdr's own API schema. `herdr api schema --json`
// is unusable live (live-confirmed this session); `--output <path>` is the
// only working form, so this writes to a temp file and hashes it, mirroring
// fetchSnapshot's three failure modes (LIB-1).
export function fetchSchemaHash() {
  const fixture = process.env.HERDR_AXI_SCHEMA_HASH;
  if (fixture) {
    try {
      return readFileSync(fixture, 'utf8').trim();
    } catch (err) {
      throw new HerdrAxiError(`cannot read HERDR_AXI_SCHEMA_HASH (${err.code || 'read failed'})`, {
        code: 'fixture_read_failed',
      });
    }
  }
  const tmpDir = mkdtempSync(join(tmpdir(), 'herdr-axi-doctor-'));
  const schemaPath = join(tmpDir, 'schema.json');
  try {
    try {
      runHerdrCli(['api', 'schema', '--output', schemaPath], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      const reason = err.code === 'ENOENT' ? 'herdr binary not found on PATH' : (err.message || 'herdr api schema failed');
      throw new HerdrAxiError(reason, {
        code: 'herdr_call_failed',
        help: ['Confirm `herdr` is installed and on PATH, or set HERDR_AXI_SCHEMA_HASH to a fixture file'],
      });
    }
    let bytes;
    try {
      bytes = readFileSync(schemaPath);
    } catch (err) {
      throw new HerdrAxiError(`cannot read the schema herdr wrote (${err.code || 'read failed'})`, {
        code: 'fixture_read_failed',
      });
    }
    return createHash('sha256').update(bytes).digest('hex');
  } finally {
    // Cleaned on both the success and the failure path; nothing else uses
    // this directory.
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

// Path to the committed VERSION.txt fixture, resolved relative to this module
// (mirrors the test's own fixture resolution) so doctor works from any cwd.
const VERSION_FIXTURE_PATH = fileURLToPath(new URL('../../fixtures/VERSION.txt', import.meta.url));

// Reads the two-line VERSION.txt fixture: line1 version, line2 schema hash
// (Phase 0's recording). A missing/malformed fixture is a structured error
// (LIB-1), never a crash. HERDR_AXI_EXPECTED_VERSION_PATH overrides the path,
// so a test can point this at a malformed fixture without touching the
// committed one.
export function readExpectedVersion() {
  const path = process.env.HERDR_AXI_EXPECTED_VERSION_PATH || VERSION_FIXTURE_PATH;
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new HerdrAxiError(`cannot read the VERSION.txt fixture (${err.code || 'read failed'})`, {
      code: 'fixture_read_failed',
    });
  }
  const [version, hash] = text.split('\n');
  if (!version || !hash) {
    throw new HerdrAxiError('VERSION.txt fixture is malformed; expected two lines (version, hash)', {
      code: 'bad_fixture_shape',
    });
  }
  return { version: version.trim(), hash: hash.trim() };
}

// Pure comparison of the live {version, hash} against the fixture-recorded
// expected pair (LIB-1 pattern: testable without a live herdr session, like
// chooseDirection/detectAlternateScreen). Both fields must match: a schema
// change under an unchanged version string is still a mismatch.
export function compareVersion(actual, expected) {
  return {
    match: actual.version === expected.version && actual.hash === expected.hash,
    actualVersion: actual.version,
    expectedVersion: expected.version,
    actualHash: actual.hash,
    expectedHash: expected.hash,
  };
}

// renderDoctor(comparison, opts) -> TOON string. Pure: no I/O, so tests call
// it directly with a hand-built compareVersion() result, matching
// renderHome/renderRead/renderDispatch's pattern. `comparison` carries both
// the match flag and the actual/expected fields; `version` is the live
// version string shown on a match (equal to comparison.actualVersion, but
// passed explicitly since the match body is a summary, not a diff).
export function renderDoctor(comparison, { version } = {}) {
  if (comparison.match) {
    return serialize({
      version,
      status: 'match',
      help: ['herdr matches the fixture this tool was tested against'],
    });
  }
  return serialize({
    error: 'herdr no longer matches the fixture this tool was tested against',
    code: 'doctor_mismatch',
    actual_version: comparison.actualVersion,
    expected_version: comparison.expectedVersion,
    actual_hash: comparison.actualHash,
    expected_hash: comparison.expectedHash,
    help: ["Re-run Phase 0's measurement to re-record VERSION.txt against the updated herdr"],
  });
}
