import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { unwrapAgentGet, fetchAgentGet } from './read.mjs';
import { fetchAgentPrompt } from './prompt.mjs';
import { HerdrAxiError } from './errors.mjs';
import { serialize } from '../../util/toon.mjs';

const WORKER_PATH = fileURLToPath(new URL('./scheduled-prompt-worker.mjs', import.meta.url));
const MAX_TIMER_MS = 2_147_483_647;

export function schedulePrompt(target, seconds, text) {
  const agent = unwrapAgentGet(fetchAgentGet(target));
  if (!agent.pane_id) {
    throw new HerdrAxiError('Herdr agent response has no pane_id', { code: 'bad_agent_shape' });
  }

  const directory = mkdtempSync(join(tmpdir(), 'herdr-axi-schedule-'));
  const jobPath = join(directory, 'job.json');

  try {
    writeFileSync(jobPath, JSON.stringify({
      target: agent.pane_id,
      agentSessionId: agent.agent_session && agent.agent_session.value,
      terminalId: agent.terminal_id,
      seconds,
      text,
    }), { mode: 0o600 });
    const worker = spawn(process.execPath, [WORKER_PATH, jobPath], {
      detached: true,
      stdio: 'ignore',
    });
    worker.once('error', () => rmSync(directory, { recursive: true, force: true }));
    if (!worker.pid) throw new Error('scheduled prompt worker did not start');
    worker.unref();
  } catch (err) {
    rmSync(directory, { recursive: true, force: true });
    throw new HerdrAxiError(err.message || 'could not start scheduled prompt worker', {
      code: 'schedule_start_failed',
    });
  }

  return serialize({
    target,
    in_seconds: seconds,
    status: 'scheduled',
  });
}

export async function runScheduledPromptWorker(jobPath) {
  const directory = dirname(jobPath);
  try {
    const { target, agentSessionId, terminalId, seconds, text } = JSON.parse(readFileSync(jobPath, 'utf8'));
    const deadline = performance.now() + seconds * 1000;
    while (performance.now() < deadline) {
      const remaining = deadline - performance.now();
      await new Promise((resolve) => setTimeout(resolve, Math.min(remaining, MAX_TIMER_MS)));
    }
    const agent = unwrapAgentGet(fetchAgentGet(target));
    if ((agentSessionId && agent.agent_session?.value !== agentSessionId)
      || (terminalId && agent.terminal_id !== terminalId)) {
      throw new HerdrAxiError('scheduled agent has changed; follow-up prompt was not sent', {
        code: 'scheduled_agent_changed',
      });
    }
    fetchAgentPrompt(target, text);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
