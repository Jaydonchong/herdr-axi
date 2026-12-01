import { readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { runHerdrCli } from '../adapters/herdr-cli.mjs';
import { HerdrAxiError } from './errors.mjs';
import { serialize } from '../../util/toon.mjs';

const DISPATCH_CMD = 'herdr-axi dispatch <name> --kind claude --prompt "<text>"';

// Fetches the raw snapshot envelope: {id, result:{type, snapshot:{...}}}.
// LIB-1: a missing/renamed herdr binary or a reshaped envelope must surface as
// a structured error, never a crash or a silent empty projection.
export function fetchSnapshot() {
  const fixture = process.env.HERDR_AXI_SNAPSHOT;
  let text;
  if (fixture) {
    try {
      text = readFileSync(fixture, 'utf8');
    } catch (err) {
      throw new HerdrAxiError(`cannot read HERDR_AXI_SNAPSHOT (${err.code || 'read failed'})`, {
        code: 'fixture_read_failed',
      });
    }
  } else {
    try {
      // stdio captures herdr's stderr into err.stderr instead of inheriting it
      // to ours (AXI contract, src/controllers/main.cjs:10-13: stderr is progress only).
      text = runHerdrCli(['api', 'snapshot'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      const reason = err.code === 'ENOENT' ? 'herdr binary not found on PATH' : (err.message || 'herdr api snapshot failed');
      throw new HerdrAxiError(reason, {
        code: 'herdr_call_failed',
        help: ['Confirm `herdr` is installed and on PATH, or set HERDR_AXI_SNAPSHOT to a fixture file'],
      });
    }
  }
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    throw new HerdrAxiError('herdr returned output that is not valid JSON', { code: 'bad_json' });
  }
  return envelope;
}

// Unwraps .result.snapshot, the SessionSnapshot. A renamed upstream field must
// not silently produce empty columns; this is the one seam where that would
// happen, so it errors loudly instead.
export function unwrapSnapshot(envelope) {
  const snapshot = envelope && envelope.result && envelope.result.snapshot;
  if (!snapshot || typeof snapshot !== 'object') {
    throw new HerdrAxiError('herdr response has no .result.snapshot; the herdr API shape may have changed', {
      code: 'bad_snapshot_shape',
      help: ['Run `herdr-axi doctor` to compare the live schema against the one this tool expects'],
    });
  }
  return snapshot;
}

// Nameless-agent fallback (SETTLED): an agent with no `name` displays its
// pane_id instead, everywhere a name is shown, including the attention line.
const displayName = (agent) => agent.name || agent.pane_id;

function projectWorkspace(w) {
  return { id: w.workspace_id, label: w.label, tabs: w.tab_count, panes: w.pane_count };
}

export function projectAgent(a) {
  return { name: displayName(a), pane: a.pane_id, kind: a.agent, status: a.agent_status, cwd: a.cwd };
}

function projectPane(pane, focusedPaneId, agentsByPane) {
  const agent = agentsByPane.get(pane.pane_id);
  return {
    pane: pane.pane_id,
    workspace: pane.workspace_id,
    tab: pane.tab_id,
    focused: pane.pane_id === focusedPaneId,
    cwd: pane.cwd,
    agent: agent ? displayName(agent) : '',
    status: agent ? agent.agent_status : '',
  };
}

// One source of truth for the "blocked" attention wording (DRY-11): shared by
// computeAttention (raw agent rows, home view) and computeSettleAttention
// (settle results), which differ only in how they name the blocked agent.
export function blockedAttentionLine(who) {
  return `${who} is blocked at an approval or question dialog`;
}

function computeAttention(rawAgents) {
  return rawAgents
    .filter((a) => a.agent_status === 'blocked')
    .map((a) => blockedAttentionLine(displayName(a)));
}

function computeHelp(rawAgents, attention) {
  const help = [];
  if (attention.length > 0) {
    const first = displayName(rawAgents.find((a) => a.agent_status === 'blocked'));
    help.push(`Run \`herdr-axi read ${first} --lines 40\` to see what ${first} is waiting on`);
  }
  help.push(`Run \`${DISPATCH_CMD}\` to start an agent beside you`);
  return help;
}

// Realpath of the invoked script, home-dir prefix collapsed to "~". Reflects
// where herdr-axi actually lives (tools/), not a hardcoded bin/ path.
// Matches only a full path segment boundary, so "/Users/jaydon2/..." is not
// mistaken for a path under "/Users/jaydon".
export function binPath(realPath, home) {
  if (realPath === home || realPath.startsWith(home + sep)) {
    return `~${realPath.slice(home.length)}`;
  }
  return realPath;
}

// The cwd of the pane the caller is focused on. No matching pane is treated as
// "no cwd known" rather than a crash, since the identity block must still print.
function focusedCwd(panes, focusedPaneId) {
  const pane = panes.find((p) => p.pane_id === focusedPaneId);
  return pane ? pane.cwd : '';
}

// renderHome(rawEnvelope, opts) -> TOON string. Pure: no I/O, so tests call it
// directly with hand-built envelopes.
export function renderHome(envelope, { bin, callerPaneId } = {}) {
  const snapshot = unwrapSnapshot(envelope);
  const { agents, panes, workspaces, focused_pane_id: focusedPaneId, version } = snapshot;

  const counts = `${agents.length} of ${agents.length} agents, ${panes.length} panes, ${workspaces.length} workspaces`;

  const attention = computeAttention(agents);
  const help = agents.length > 0 ? computeHelp(agents, attention) : [`Run \`${DISPATCH_CMD}\` to start one`];
  const agentsByPane = new Map(agents.map((agent) => [agent.pane_id, agent]));

  // Omit the version suffix entirely when absent, rather than print
  // "herdr undefined"; a missing version is not worth a placeholder.
  const description = version
    ? `token-lean control surface over herdr ${version}`
    : 'token-lean control surface over herdr';

  const doc = {
    bin,
    description,
    session: 'default',
    focused: focusedPaneId,
    cwd: focusedCwd(panes, focusedPaneId),
    caller_pane: callerPaneId || 'unset',
    caller_pane_status: callerPaneId
      ? (panes.some((pane) => pane.pane_id === callerPaneId) ? 'live' : 'stale')
      : 'unset',
    workspaces: workspaces.map(projectWorkspace),
    panes: panes.map((pane) => projectPane(pane, focusedPaneId, agentsByPane)),
    agents: agents.map(projectAgent),
    counts,
  };
  if (attention.length > 0) doc.attention = attention;
  doc.help = help;

  return serialize(doc);
}
