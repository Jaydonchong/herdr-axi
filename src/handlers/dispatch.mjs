import { runHerdrCli, fetchHerdrJson } from '../adapters/herdr-cli.mjs';
import { HerdrAxiError } from './errors.mjs';
import { serialize } from '../../util/toon.mjs';
import { unwrapAgentGet } from './read.mjs';
import { fetchPaneLayout, fetchPaneSplit, unwrapPaneLayout, unwrapPaneSplit } from './pane.mjs';
import {
  fetchWorkspaceCreate,
  unwrapWorkspaceCreate,
  fetchWorkspaceRename,
  fetchWorkspaceGet,
  unwrapWorkspaceGet,
  fetchPaneList,
  unwrapPaneList,
  pickActivePane,
} from './workspace.mjs';

// A pane wide enough to split side by side rather than stack. The one live
// data point (BASELINE.md:42) is 233 cols -> right; 160 is a defensible
// judgment call between that and a conventional 80-column terminal doubled,
// pending more live samples.
const DISPATCH_WIDE_WIDTH_THRESHOLD = 160;

// chooseDirection(layout) -> 'right' | 'down'. Pure: takes the unwrapped pane
// layout area (has .width), so tests call it with hand-built objects.
export function chooseDirection(layout) {
  return layout.width >= DISPATCH_WIDE_WIDTH_THRESHOLD ? 'right' : 'down';
}

// Fetches the raw pane-layout envelope: {id, result:{layout:{area:{width,...}}}}.
// Always passed an explicit --pane: --current/optional flags can default to
// the globally-focused workspace, not the caller's own pane.


// Renames an explicit pane, never the globally focused pane.








// Sends literal text to an explicit pane ID, including panes without agents.


// Sends key presses to an explicit pane ID, including keys used by interactive dialogs.


// Unwraps .result.layout.area, the geometry chooseDirection() reads.


// Fetches the raw pane-split envelope: {id, result:{pane:{pane_id,...}}}.
// Splits the caller's own pane (--current) by default; an explicit paneId
// (dispatch --workspace's scope) splits that pane instead. The sole caller
// that omits paneId (acquirePaneViaSplit) keeps getting --current unchanged.


// Unwraps .result.pane, the new pane the agent gets started in.


// Fetches the raw workspace-create envelope: {id, result:{workspace, tab,
// root_pane:{pane_id,...}}} (live-confirmed shape, herdr 0.8.0). --no-focus
// mirrors fetchPaneSplit: dispatch-workspace never steals focus either.


// Unwraps .result.root_pane and .result.workspace, the two raw sub-structures
// the caller needs (ABS-2): the pane the agent gets started in, and the
// workspace fetchWorkspaceRename() targets when dispatch-workspace --label is
// set. Like every sibling unwrap*, returns the raw sub-structures unmodified
// and leaves field extraction to the call site. Guards both root_pane.pane_id
// and workspace.workspace_id, since the caller needs both fields.


// Renames a workspace to a mixed-case human label, decoupled from the
// lowercase-constrained agent name (dispatch-workspace --label). Live-
// confirmed (herdr 0.8.0): a single argv label round-trips unmodified,
// mixed case and punctuation preserved, so no escaping is needed here.


// Fetches the raw workspace-get envelope: {id, result:{workspace:{...}}}
// (live-confirmed shape, herdr 0.8.0).


// Unwraps .result.workspace. `workspace get` never returns a pane id
// (live-confirmed), only active_tab_id; resolving a pane needs a follow-up
// fetchPaneList/pickActivePane call, unlike fetchWorkspaceCreate's root_pane.


// Fetches the raw pane-list envelope: {id, result:{panes:[...]}}
// (live-confirmed shape, herdr 0.8.0).


// Unwraps .result.panes, the array pickActivePane() picks from.


// pickActivePane(panes, activeTabId) -> pane_id. Pure: takes the unwrapped
// pane list and the workspace's active tab id, so tests call it with
// hand-built arrays (mirrors chooseDirection's pure/exported shape). Two
// panes sharing one tab_id is normal (a split within the tab; live sample:
// wK:p1 and wK:p2 both under wK:t1) - the first match is deterministic,
// since ordering beyond that is not guaranteed.


// Starts the agent. `agent start` has its own --timeout for interactive
// readiness AFTER launch, but checks "is the pane an available shell?" only
// ONCE, immediately, and fails instantly with agent_pane_busy if a freshly
// split pane has not yet reached its interactive shell prompt (BASELINE.md:
// 44-47; live-confirmed this session: split->start succeeded only on retry,
// after ~4.1s). startAgentWhenReady() below retries this call while it fails
// with agent_pane_busy; any other code is a genuine failure and surfaces as-is.
export function fetchAgentStart(name, kind, paneId) {
  return fetchHerdrJson(
    ['agent', 'start', name, '--kind', kind, '--pane', paneId],
    'HERDR_AXI_AGENT_START',
    'herdr agent start failed',
  );
}

// A pane freshly split by `pane split` is not immediately an available shell
// (BASELINE.md:44-47; live-confirmed: split->start succeeded on the 3rd
// attempt after ~4.1s). 30s gives generous headroom over both data points, on
// the same order as agent start's own default --timeout for post-launch
// readiness.
export const DISPATCH_SHELL_READY_TIMEOUT_MS = 30000;
// Poll interval between agent_pane_busy retries; short enough not to overshoot
// the ~3-4s observed wait by much.
export const DISPATCH_SHELL_READY_POLL_MS = 500;

// settleAgents's poll interval, and also the one-tick confirmation window its
// UNCONFIRMED-trust-baseline branch waits out before trusting a baseline
// idle/done/blocked as already-genuinely-settled. Chosen as a safety margin
// over the fresh-dispatch pickup latency (BASELINE.md's "Settle race
// measurement": the pre-work race window closed at 0.523s in that one live
// observation) - 2000ms is roughly a 4x margin over that data point.
// Default overall deadline for `settle` when --timeout is not passed. The
// harness that runs this tool kills a foreground blocking call past roughly
// 90-120 seconds and loses its return value; 60s leaves headroom under that
// ceiling for this process's own overhead and for a caller who wants to retry.

// Retries `attempt` while it fails with agent_pane_busy, until the pane
// becomes an available shell or timeoutMs elapses. Any other HerdrAxiError
// code is a genuine failure and rethrows immediately, unretried. attempt,
// sleep, and now are injected so this is unit-testable without real delays or
// a live herdr session (the fixture env-var seam returns a fixed value every
// call, so it cannot simulate "busy then ready" on its own).
export function startAgentWhenReady({
  attempt, sleep, now,
  timeoutMs = DISPATCH_SHELL_READY_TIMEOUT_MS,
  pollMs = DISPATCH_SHELL_READY_POLL_MS,
}) {
  const deadline = now() + timeoutMs;
  for (;;) {
    try {
      return attempt();
    } catch (err) {
      if (!(err instanceof HerdrAxiError) || err.code !== 'agent_pane_busy') throw err;
      if (now() >= deadline) throw err;
      sleep(pollMs);
    }
  }
}

// ---------------------------------------------------------------------------
// settle <name>...: blocks until each named agent reaches a settled outcome
// (idle, done, or blocked), race-safe against a status-only poll.
// ---------------------------------------------------------------------------

export function computeSettleHelp(target, { status, waitingOn }) {
  if (status === 'blocked') {
    return waitingOn
      ? [`Run \`herdr-axi read ${target}\` for the full dialog`]
      : [`Run \`herdr-axi read ${target}\` to see what ${target} is waiting on`];
  }
  return [`Run \`herdr-axi read ${target}\` for the full pane content`];
}

// renderDispatch(pane, promptEnvelope, opts) -> TOON string. Pure: no I/O, so
// tests call it directly with hand-built envelopes. `pane` is the already-
// resolved pane id string (ABS-2: the caller resolves it via whichever
// acquirePaneVia* ran, never a raw split/workspace-create envelope). A
// blocked settle is exit 0 (herdr 0.8.0, live-confirmed) and reaches this
// function like any other settle: its status and waiting_on render as
// top-level headline fields, never summarised away under help[] (the
// dispatch unit's non-negotiable rule). waitingOn is best-effort and may be
// null even on a blocked settle, when the follow-up pane read failed.
export function renderDispatch(pane, promptEnvelope, { name, kind, direction, wait, waitingOn } = {}) {
  const doc = { name, pane, kind };
  // dispatch-workspace has no direction to report.
  if (direction) doc.direction = direction;

  if (!wait) {
    doc.status = 'sent, not waited for';
    doc.help = [`Run \`herdr-axi read ${name}\` to check on ${name}`];
    return serialize(doc);
  }

  const status = unwrapAgentGet(promptEnvelope).agent_status;
  doc.status = status;
  if (status === 'blocked' && waitingOn) doc.waiting_on = waitingOn;
  doc.help = computeSettleHelp(name, { status, waitingOn });
  return serialize(doc);
}

// ---------------------------------------------------------------------------
// prompt <target> "<text>": send a follow-up message to an already-existing
// agent. Thin wrapper over fetchAgentPrompt (reused unchanged from dispatch);
// v1 is prompt-only, with no folded read after (see AGENT.md's thesis).
// ---------------------------------------------------------------------------

// renderPrompt(target, promptEnvelope, opts) -> TOON string. Pure: no I/O, so
// tests call it directly with hand-built envelopes. Mirrors renderDispatch's
// settle rendering (ABS-2: takes the raw promptEnvelope and unwraps it here,
// matching that existing choice) but for a target that already exists - no
// pane/kind/direction to report, since nothing was split or started.
