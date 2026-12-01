import { fetchHerdrJson } from '../adapters/herdr-cli.mjs';
import { HerdrAxiError } from './errors.mjs';
import { serialize } from '../../util/toon.mjs';
import { unwrapAgentGet } from './read.mjs';
import { computeSettleHelp } from './dispatch.mjs';

export function fetchAgentPrompt(name, text, { wait } = {}) {
  const args = ['agent', 'prompt', name, text];
  if (wait) args.push('--wait');
  return fetchHerdrJson(args, 'HERDR_AXI_AGENT_PROMPT', 'herdr agent prompt failed');
}

// The first line with actual content in a blocked agent's pane read, shown as
// the waiting_on headline. A real approval/question dialog (herdr 0.8.0, live)
// opens with a box-drawing separator ("──────"), which carries no meaning;
// skip blank and separator-only lines and return the first with a letter or
// digit, trimmed. Null when no such line exists (best-effort: a null
// waiting_on must still leave status:blocked as the headline).
export function firstMeaningfulLine(text) {
  const lines = String(text).split('\n');
  const line = lines.find((l) => /[\p{L}\p{N}]/u.test(l));
  return line !== undefined ? line.trim() : null;
}

// help[] for a settled agent's follow-up read, matching computeHelp's
// pattern: the message depends on how the settle landed, one constant line
// either way. Shared by renderDispatch and renderPrompt
// (DRY-10/DRY-11): both point at `herdr-axi read <target>` and phrase a
// blocked settle identically, differing only in the name they read as a
// freshly-dispatched agent vs. an already-existing target.

export function renderPrompt(target, promptEnvelope, { wait, waitingOn } = {}) {
  const doc = { target };

  if (!wait) {
    doc.status = 'sent, not waited for';
    doc.help = [`Run \`herdr-axi read ${target}\` to check on ${target}`];
    return serialize(doc);
  }

  const status = unwrapAgentGet(promptEnvelope).agent_status;
  doc.status = status;
  if (status === 'blocked' && waitingOn) doc.waiting_on = waitingOn;
  doc.help = computeSettleHelp(target, { status, waitingOn });
  return serialize(doc);
}

// Row projection for renderSettle's table: name/status/waiting_on only
// (narrower than projectAgent - settle reports an outcome, not identity, so
// no pane/kind/cwd). waitingOn is best-effort (resolved by the caller, not
// settleAgents itself) and is null whenever it was never resolved.
