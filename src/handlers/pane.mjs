import { fetchPaneRead, renderPaneRead } from './read.mjs';
import { fetchHerdrJson } from '../adapters/herdr-cli.mjs';
import { HerdrAxiError } from './errors.mjs';

// Fetches the raw pane-layout envelope: {id, result:{layout:{area:{width,...}}}}.
// Always passed an explicit --pane: --current/optional flags can default to
// the globally-focused workspace, not the caller's own pane.
export function fetchPaneLayout(paneId) {
  return fetchHerdrJson(['pane', 'layout', '--pane', paneId], 'HERDR_AXI_PANE_LAYOUT', 'herdr pane layout failed');
}

// Renames an explicit pane, never the globally focused pane.
export function fetchPaneRename(paneId, label) {
  return fetchHerdrJson(
    ['pane', 'rename', paneId, label],
    'HERDR_AXI_PANE_RENAME',
    'herdr pane rename failed',
  );
}

export function fetchPaneClose(paneId) {
  return fetchHerdrJson(['pane', 'close', paneId], 'HERDR_AXI_PANE_CLOSE', 'herdr pane close failed');
}

// Sends literal text to an explicit pane ID, including panes without agents.
export function fetchPaneSendText(paneId, text) {
  return fetchHerdrJson(
    ['pane', 'send-text', paneId, text],
    'HERDR_AXI_PANE_SEND_TEXT',
    'herdr pane send-text failed',
  );
}

// Sends key presses to an explicit pane ID, including keys used by interactive dialogs.
export function fetchPaneSendKeys(paneId, keys) {
  return fetchHerdrJson(
    ['pane', 'send-keys', paneId, ...keys],
    'HERDR_AXI_PANE_SEND_KEYS',
    'herdr pane send-keys failed',
  );
}

// Unwraps .result.layout.area, the geometry chooseDirection() reads.
export function unwrapPaneLayout(envelope) {
  const area = envelope && envelope.result && envelope.result.layout && envelope.result.layout.area;
  if (!area || typeof area.width !== 'number') {
    throw new HerdrAxiError('herdr response has no .result.layout.area; the herdr API shape may have changed', {
      code: 'bad_layout_shape',
      help: ['Run `herdr-axi doctor` to compare the live schema against the one this tool expects'],
    });
  }
  return area;
}

// Fetches the raw pane-split envelope: {id, result:{pane:{pane_id,...}}}.
// Splits the caller's own pane (--current) by default; an explicit paneId
// (dispatch --workspace's scope) splits that pane instead. The sole caller
// that omits paneId (acquirePaneViaSplit) keeps getting --current unchanged.
export function fetchPaneSplit({ direction, cwd, pane }) {
  const target = pane ? ['--pane', pane] : ['--current'];
  return fetchHerdrJson(
    ['pane', 'split', ...target, '--direction', direction, '--cwd', cwd, '--no-focus'],
    'HERDR_AXI_PANE_SPLIT',
    'herdr pane split failed',
  );
}

// Unwraps .result.pane, the new pane the agent gets started in.
export function unwrapPaneSplit(envelope) {
  const pane = envelope && envelope.result && envelope.result.pane;
  if (!pane || typeof pane.pane_id !== 'string') {
    throw new HerdrAxiError('herdr response has no .result.pane; the herdr API shape may have changed', {
      code: 'bad_split_shape',
      help: ['Run `herdr-axi doctor` to compare the live schema against the one this tool expects'],
    });
  }
  return pane;
}

export { fetchPaneRead, renderPaneRead };
