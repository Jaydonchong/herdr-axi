import { fetchHerdrJson } from '../adapters/herdr-cli.mjs';

export function fetchWorkspaceClose(workspaceId) {
  return fetchHerdrJson(['workspace', 'close', workspaceId], 'HERDR_AXI_WORKSPACE_CLOSE', 'herdr workspace close failed');
}

export function fetchTabClose(tabId) {
  return fetchHerdrJson(['tab', 'close', tabId], 'HERDR_AXI_TAB_CLOSE', 'herdr tab close failed');
}
