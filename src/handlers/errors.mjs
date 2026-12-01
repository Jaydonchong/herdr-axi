

// Parses herdr's own {"error":{"code","message"}} JSON off a failed call's
// stderr (execFileSync puts it there, never in err.message). Returns null
// when stderr is empty or does not match, so the caller falls back to a
// generic error instead of fabricating a code herdr never reported.
export function parseHerdrError(err) {
  if (!err || typeof err.stderr !== 'string' || !err.stderr) return null;
  let parsed;
  try {
    parsed = JSON.parse(err.stderr);
  } catch {
    return null;
  }
  const error = parsed && parsed.error;
  if (!error || typeof error.code !== 'string' || typeof error.message !== 'string') return null;
  return { code: error.code, message: error.message };
}

// Next-step help for every herdr error code this tool has live-confirmed or
// found documented upstream (agent_blocked was documented but not observed
// live this session). A code missing from this map still gets HERDR_ERROR_HELP_FALLBACK,
// so a renamed or future herdr code surfaces cleanly instead of a blank help[].
// Shared between the two codes each describes (DRY-9): agent_not_ready and
// agent_pane_busy are both "not a shell prompt yet"; agent_prompt_stalled and
// timeout are both "no response within the deadline".
const PANE_NOT_READY_HELP = ['The pane has not reached its shell prompt yet; retry'];
const NO_RESPONSE_HELP = ['The agent did not respond in time; run `herdr-axi read <target>` to see its pane'];

const HERDR_ERROR_HELP = {
  pane_not_found: ['Run `herdr-axi` for the home view to see live pane IDs'],
  agent_not_found: ['Run `herdr-axi` for the home view to see the live agent name'],
  agent_not_ready: PANE_NOT_READY_HELP,
  agent_pane_busy: PANE_NOT_READY_HELP,
  agent_prompt_stalled: NO_RESPONSE_HELP,
  timeout: NO_RESPONSE_HELP,
  agent_not_idle: ['The agent is busy or blocked; run `herdr-axi read <target> --source visible` to see it'],
  agent_blocked: ['The agent is blocked; run `herdr-axi read <target> --source visible` to see it'],
  agent_name_taken: ['Run `herdr-axi` for the home view to see names already in use, then pick another'],
};
const HERDR_ERROR_HELP_FALLBACK = ['Run `herdr-axi read <target>` to see the agent\'s current state'];

// help[] for a parsed herdr error, by code (DRY-9/DRY-10: one lookup shared by
// every fetch* site that constructs a HerdrAxiError from parseHerdrError()).
export function herdrErrorHelp(code) {
  return HERDR_ERROR_HELP[code] || HERDR_ERROR_HELP_FALLBACK;
}

export class HerdrAxiError extends Error {
  constructor(message, { code = 'herdr_axi_error', help = null } = {}) {
    super(message);
    this.name = 'HerdrAxiError';
    this.code = code;
    this.help = help;
  }
}
