import { readFileSync } from 'node:fs';
import { runHerdrCli } from '../adapters/herdr-cli.mjs';
import { HerdrAxiError } from './errors.mjs';
import { serialize } from '../../util/toon.mjs';

// Herdr exposes supported agent kinds through the start command's generated
// help rather than the socket API. Keep that discovery behind AXI and parse
// only the `--kind` possible-values field.
export function fetchAgentKinds() {
  const fixture = process.env.HERDR_AXI_AGENT_KINDS;
  let text;
  if (fixture) {
    try {
      text = readFileSync(fixture, 'utf8');
    } catch (err) {
      throw new HerdrAxiError(`cannot read HERDR_AXI_AGENT_KINDS (${err.code || 'read failed'})`, {
        code: 'fixture_read_failed',
      });
    }
  } else {
    try {
      text = runHerdrCli(['agent', 'start', '--help'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      const message = err.code === 'ENOENT' ? 'herdr binary not found on PATH' : (err.message || 'herdr agent start help failed');
      throw new HerdrAxiError(message, {
        code: 'herdr_call_failed',
        help: ['Confirm `herdr` is installed and on PATH'],
      });
    }
  }
  const match = text.match(/--kind <KIND>[\s\S]*?\[possible values: ([^\]]+)\]/);
  if (!match) {
    throw new HerdrAxiError('herdr agent start help has no supported agent kinds', {
      code: 'bad_agent_kinds_shape',
      help: ['Run `herdr-axi doctor` to check whether the installed herdr version changed'],
    });
  }
  return match[1].split(',').map((kind) => kind.trim()).filter(Boolean);
}

export function renderKinds(kinds) {
  return serialize({ kinds, help: ['Use one of these values with `herdr-axi dispatch --kind`'] });
}
