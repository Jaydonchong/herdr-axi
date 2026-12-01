import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { HerdrAxiError, herdrErrorHelp, parseHerdrError } from '../handlers/errors.mjs';

// Keep process invocation and stdio capture behind the Herdr CLI adapter.
// Callers pass argv arrays so user input never becomes shell syntax.
export function runHerdrCli(args, options = {}) {
  return execFileSync('herdr', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
}

// Shared by the four dispatch-orchestration fetches (DRY-10): each differs
// only in its herdr args, its fixture env var, and its generic-failure
// message. Mirrors fetchAgentGet's three failure modes (LIB-1): a missing
// binary, herdr's own {code,message} on a nonzero exit, or a generic
// fallback, never a fabricated code.
export function fetchHerdrJson(args, fixtureEnvVar, genericMessage) {
  const fixture = process.env[fixtureEnvVar];
  let text;
  if (fixture) {
    try {
      text = readFileSync(fixture, 'utf8');
    } catch (err) {
      throw new HerdrAxiError(`cannot read ${fixtureEnvVar} (${err.code || 'read failed'})`, {
        code: 'fixture_read_failed',
      });
    }
  } else {
    try {
      // stdio captures herdr's stderr into err.stderr instead of inheriting it
      // to ours (AXI contract, src/controllers/main.cjs:10-13: stderr is progress only, this
      // tool emits none). Live-confirmed: without this, a failed herdr call's
      // raw {"error":...} JSON printed to our stderr. readTerminalOutput above
      // shares this fix, and fetchSnapshot/fetchAgentGet/fetchViaFile now carry
      // it too (Phase 4).
      text = runHerdrCli(args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      if (err.code === 'ENOENT') {
        throw new HerdrAxiError('herdr binary not found on PATH', {
          code: 'herdr_call_failed',
          help: [`Confirm \`herdr\` is installed and on PATH, or set ${fixtureEnvVar} to a fixture file`],
        });
      }
      const herdrError = parseHerdrError(err);
      if (herdrError) throw new HerdrAxiError(herdrError.message, { code: herdrError.code, help: herdrErrorHelp(herdrError.code) });
      throw new HerdrAxiError(err.message || genericMessage, {
        code: 'herdr_call_failed',
        help: [`Confirm \`herdr\` is installed and on PATH, or set ${fixtureEnvVar} to a fixture file`],
      });
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HerdrAxiError('herdr returned output that is not valid JSON', { code: 'bad_json' });
  }
}


export { HerdrAxiError };
