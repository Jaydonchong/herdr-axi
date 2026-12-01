import { fetchHerdrJson } from '../adapters/herdr-cli.mjs';
import { HerdrAxiError } from './errors.mjs';

// Fetches the raw workspace-create envelope: {id, result:{workspace, tab,
// root_pane:{pane_id,...}}} (live-confirmed shape, herdr 0.8.0). --no-focus
// mirrors fetchPaneSplit: dispatch-workspace never steals focus either.
export function fetchWorkspaceCreate({ cwd }) {
  return fetchHerdrJson(
    ['workspace', 'create', '--cwd', cwd, '--no-focus'],
    'HERDR_AXI_WORKSPACE_CREATE',
    'herdr workspace create failed',
  );
}

// Unwraps .result.root_pane and .result.workspace, the two raw sub-structures
// the caller needs (ABS-2): the pane the agent gets started in, and the
// workspace fetchWorkspaceRename() targets when dispatch-workspace --label is
// set. Like every sibling unwrap*, returns the raw sub-structures unmodified
// and leaves field extraction to the call site. Guards both root_pane.pane_id
// and workspace.workspace_id, since the caller needs both fields.
export function unwrapWorkspaceCreate(envelope) {
  const rootPane = envelope && envelope.result && envelope.result.root_pane;
  if (!rootPane || typeof rootPane.pane_id !== 'string') {
    throw new HerdrAxiError('herdr response has no .result.root_pane; the herdr API shape may have changed', {
      code: 'bad_workspace_create_shape',
      help: ['Run `herdr-axi doctor` to compare the live schema against the one this tool expects'],
    });
  }
  const workspace = envelope.result.workspace;
  if (!workspace || typeof workspace.workspace_id !== 'string') {
    throw new HerdrAxiError('herdr response has no .result.workspace.workspace_id; the herdr API shape may have changed', {
      code: 'bad_workspace_create_shape',
      help: ['Run `herdr-axi doctor` to compare the live schema against the one this tool expects'],
    });
  }
  return { rootPane, workspace };
}

// Renames a workspace to a mixed-case human label, decoupled from the
// lowercase-constrained agent name (dispatch-workspace --label). Live-
// confirmed (herdr 0.8.0): a single argv label round-trips unmodified,
// mixed case and punctuation preserved, so no escaping is needed here.
export function fetchWorkspaceRename(workspaceId, label) {
  return fetchHerdrJson(
    ['workspace', 'rename', workspaceId, label],
    'HERDR_AXI_WORKSPACE_RENAME',
    'herdr workspace rename failed',
  );
}

// Fetches the raw workspace-get envelope: {id, result:{workspace:{...}}}
// (live-confirmed shape, herdr 0.8.0).
export function fetchWorkspaceGet(id) {
  return fetchHerdrJson(['workspace', 'get', id], 'HERDR_AXI_WORKSPACE_GET', 'herdr workspace get failed');
}

// Unwraps .result.workspace. `workspace get` never returns a pane id
// (live-confirmed), only active_tab_id; resolving a pane needs a follow-up
// fetchPaneList/pickActivePane call, unlike fetchWorkspaceCreate's root_pane.
export function unwrapWorkspaceGet(envelope) {
  const workspace = envelope && envelope.result && envelope.result.workspace;
  if (!workspace || typeof workspace.active_tab_id !== 'string' || typeof workspace.workspace_id !== 'string') {
    throw new HerdrAxiError('herdr response has no .result.workspace.active_tab_id; the herdr API shape may have changed', {
      code: 'bad_workspace_shape',
      help: ['Run `herdr-axi doctor` to compare the live schema against the one this tool expects'],
    });
  }
  return workspace;
}

// Fetches the raw pane-list envelope: {id, result:{panes:[...]}}
// (live-confirmed shape, herdr 0.8.0).
export function fetchPaneList({ workspace }) {
  return fetchHerdrJson(['pane', 'list', '--workspace', workspace], 'HERDR_AXI_PANE_LIST', 'herdr pane list failed');
}

// Unwraps .result.panes, the array pickActivePane() picks from.
export function unwrapPaneList(envelope) {
  const panes = envelope && envelope.result && envelope.result.panes;
  if (!Array.isArray(panes)) {
    throw new HerdrAxiError('herdr response has no .result.panes array; the herdr API shape may have changed', {
      code: 'bad_pane_list_shape',
      help: ['Run `herdr-axi doctor` to compare the live schema against the one this tool expects'],
    });
  }
  return panes;
}

// pickActivePane(panes, activeTabId) -> pane_id. Pure: takes the unwrapped
// pane list and the workspace's active tab id, so tests call it with
// hand-built arrays (mirrors chooseDirection's pure/exported shape). Two
// panes sharing one tab_id is normal (a split within the tab; live sample:
// wK:p1 and wK:p2 both under wK:t1) - the first match is deterministic,
// since ordering beyond that is not guaranteed.
export function pickActivePane(panes, activeTabId) {
  const match = panes.find((p) => p.tab_id === activeTabId);
  if (!match) {
    throw new HerdrAxiError(`no pane in the workspace belongs to its active tab ${activeTabId}`, {
      code: 'no_pane_in_workspace',
      help: ['Run `herdr pane list --workspace <id>` to inspect the workspace\'s panes'],
    });
  }
  if (typeof match.pane_id !== 'string') {
    throw new HerdrAxiError('herdr response has no .result.panes array; the herdr API shape may have changed', {
      code: 'bad_pane_list_shape',
      help: ['Run `herdr-axi doctor` to compare the live schema against the one this tool expects'],
    });
  }
  return match.pane_id;
}
