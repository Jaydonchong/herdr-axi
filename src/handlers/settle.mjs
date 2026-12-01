import { fetchHerdrJson } from '../adapters/herdr-cli.mjs';
import { HerdrAxiError } from './errors.mjs';
import { serialize } from '../../util/toon.mjs';
import { blockedAttentionLine } from './home.mjs';
import { fetchAgentGet, syncSleep, unwrapAgentGet } from './read.mjs';

export const SETTLE_POLL_MS = 2000;
export const SETTLE_DEFAULT_TIMEOUT_MS = 60000;

// Per-agent tracking state while settleAgents polls. ACTIVE means the
// baseline was already 'working': the next idle/done/blocked observed is
// unambiguously a real settle. UNCONFIRMED means the baseline was idle/done/
// blocked/unknown - ambiguous between "not started yet" and "already
// finished long ago" from a single snapshot, so state_change_seq (not status
// alone) is what proves a real transition happened. ERRORED (set only inside
// the poll loop below) means a later getAgent call for this name failed;
// polling for it stops there, permanently unsettled.
function initialSettleState(agent) {
  return {
    status: agent.agent_status,
    seq: agent.state_change_seq,
    state: agent.agent_status === 'working' ? 'ACTIVE' : 'UNCONFIRMED',
    settled: false,
  };
}

// Blocks until every named agent settles (idle, done, or blocked) or
// timeoutMs elapses, whichever comes first. Built on state_change_seq rather
// than a raw status check: a raw two-poll "wait for working, then wait for
// idle" check still fails a fast idle->working->idle cycle that completes
// inside one poll tick, since neither poll needs to land during the working
// window. This same fast cycle still resolves correctly here, because the
// sequence number moves even when the working moment itself is never
// sampled. getAgent/sleep/now are injected (mirrors startAgentWhenReady's
// pattern) so this is unit-testable without real delays or a live herdr
// session.
export function settleAgents(names, {
  getAgent = (name) => unwrapAgentGet(fetchAgentGet(name)),
  sleep = syncSleep,
  now = Date.now,
  timeoutMs = SETTLE_DEFAULT_TIMEOUT_MS,
  pollMs = SETTLE_POLL_MS,
} = {}) {
  const uniqueNames = [...new Set(names)];

  // Baseline fetch for EVERY name before the timed loop starts: a bad name
  // among several fails fast (agent_not_found propagates uncaught, via
  // getAgent's own fetchAgentGet/unwrapAgentGet) rather than after burning
  // timeout budget on the good ones.
  const agents = new Map(uniqueNames.map((name) => [name, initialSettleState(getAgent(name))]));

  const deadline = now() + timeoutMs;
  const isOpen = () => [...agents.values()].some((a) => !a.settled);

  while (now() < deadline && isOpen()) {
    sleep(pollMs);
    for (const [name, agent] of agents) {
      if (agent.settled || agent.state === 'ERRORED') continue;

      let status, seq;
      try {
        ({ agent_status: status, state_change_seq: seq } = getAgent(name));
      } catch {
        // A later poll-tick failure (the agent removed/killed mid-wait, or
        // any transient herdr call failure) must not abort the whole batch -
        // only the baseline fetch above does that, by design. Mark this name
        // errored and stop polling it; every other still-open name in this
        // call keeps being tracked.
        agent.status = 'error';
        agent.state = 'ERRORED';
        continue;
      }

      if (agent.state === 'ACTIVE') {
        // idle/done/blocked: a real settle. Still working, or unknown (never
        // itself a settled outcome - `herdr agent wait --help` requires
        // --until unknown explicitly): keep polling.
        if (status === 'idle' || status === 'done' || status === 'blocked') agent.settled = true;
        agent.status = status;
        agent.seq = seq;
        continue;
      }

      // UNCONFIRMED: a changed seq (or a new 'working' status) proves a real
      // transition happened since baseline, even if 'working' itself was
      // never observed.
      const changed = seq !== agent.seq || status === 'working';
      if (!changed) {
        // No change across one full poll tick: trust the baseline as
        // already-genuinely-settled (nothing happened in a window several
        // times the measured race window), whatever that baseline status
        // was - including 'unknown', which is settled-as-observed here, not
        // a fresh target to wait for.
        agent.settled = true;
        continue;
      }
      if (status === 'working') agent.state = 'ACTIVE';
      else if (status === 'idle' || status === 'done' || status === 'blocked') agent.settled = true;
      // else: changed but still 'unknown' - stays UNCONFIRMED, re-armed
      // against this new seq/status for the next tick's comparison.
      agent.status = status;
      agent.seq = seq;
    }
  }

  // Anything still open here timed out (status carries its last-observed
  // value) or errored mid-wait (status: 'error'); settled carries which is
  // which so the caller (handleSettle) can report a partial settle as a
  // normal result, never a thrown error. state_change_seq is internal
  // poll-loop bookkeeping only - nothing downstream reads it, so it is not
  // part of this return shape (YAGNI).
  return uniqueNames.map((name) => {
    const agent = agents.get(name);
    return { name, status: agent.status, settled: agent.settled };
  });
}

// Prompts the agent, optionally waiting for it to settle. A settle - idle,
// done, or blocked - returns EXIT 0 with the settled agent at .result.agent,
// the same nesting `agent get` uses (herdr 0.8.0, live-confirmed). Only
// agent_prompt_stalled (no state change observed within 5000ms) is a genuine
// nonzero-exit error, which fetchHerdrJson's parseHerdrError already surfaces
// undisguised.

function projectSettleRow(r) {
  return { name: r.name, status: r.status, waiting_on: r.waitingOn ?? null };
}

// Shares blockedAttentionLine's wording with computeAttention (DRY-11):
// dispatch/prompt already treat a blocked settle as a prominent headline, not
// something buried in help[], and this keeps one convention for "blocked is
// worth surfacing".
function computeSettleAttention(results) {
  return results.filter((r) => r.status === 'blocked').map((r) => blockedAttentionLine(r.name));
}

// Mirrors computeHelp's conditional-push-then-one-constant-line pattern, but
// (like the recent alt_screen fix) forces no line when every agent settled -
// a complete outcome gets no recovery suggestion.
function computeStillOpenHelp(results) {
  const open = results.filter((r) => !r.settled).map((r) => r.name);
  if (open.length === 0) return [];
  const plural = open.length > 1 ? 's' : '';
  return [`Run \`herdr-axi settle ${open.join(' ')}\` to keep waiting on the still-open agent${plural}`];
}

// renderSettle(results, opts) -> TOON string. Pure: no I/O, so tests call it
// directly with hand-built results arrays. `results` is settleAgents's own
// return array, each entry optionally carrying a `waitingOn` the caller
// resolved for a blocked result (settleAgents itself does no pane reads).
export function renderSettle(results) {
  const settledCount = results.filter((r) => r.settled).length;
  const attention = computeSettleAttention(results);

  const doc = {
    agents: results.map(projectSettleRow),
    counts: `${settledCount} of ${results.length} settled`,
  };
  if (attention.length > 0) doc.attention = attention;
  doc.help = computeStillOpenHelp(results);

  return serialize(doc);
}

// Truncates the body to `limit` characters. totalLength is the untruncated
// char count; the caller emits a size key only when truncated is true.
