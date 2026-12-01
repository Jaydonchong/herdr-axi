import { readFileSync } from 'node:fs';
import { runHerdrCli } from '../adapters/herdr-cli.mjs';
import { HerdrAxiError, herdrErrorHelp, parseHerdrError } from './errors.mjs';
import { projectAgent } from './home.mjs';
import { serialize } from '../../util/toon.mjs';

export const BODY_CHAR_LIMIT = 1500;

// ---------------------------------------------------------------------------
// read <target>: merges `agent get` (status) with `agent read` (pane content).
// ---------------------------------------------------------------------------

// Fetches the raw agent-get envelope: {id, result:{agent:{...}}}. Mirrors
// fetchSnapshot()'s three failure modes exactly (LIB-1: same shape as the
// mechanism this module already established).
export function fetchAgentGet(target) {
  const fixture = process.env.HERDR_AXI_AGENT_GET;
  let text;
  if (fixture) {
    try {
      text = readFileSync(fixture, 'utf8');
    } catch (err) {
      throw new HerdrAxiError(`cannot read HERDR_AXI_AGENT_GET (${err.code || 'read failed'})`, {
        code: 'fixture_read_failed',
      });
    }
  } else {
    try {
      // stdio captures herdr's stderr into err.stderr instead of inheriting it
      // to ours (AXI contract, src/controllers/main.cjs:10-13: stderr is progress only).
      text = runHerdrCli(['agent', 'get', target], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      if (err.code === 'ENOENT') {
        throw new HerdrAxiError('herdr binary not found on PATH', {
          code: 'herdr_call_failed',
          help: ['Confirm `herdr` is installed and on PATH, or set HERDR_AXI_AGENT_GET to a fixture file'],
        });
      }
      // herdr ran and exited nonzero: prefer its own {code,message} (e.g.
      // agent_not_found) over a generic failure that discards the signal.
      const herdrError = parseHerdrError(err);
      if (herdrError) throw new HerdrAxiError(herdrError.message, { code: herdrError.code, help: herdrErrorHelp(herdrError.code) });
      throw new HerdrAxiError(err.message || 'herdr agent get failed', {
        code: 'herdr_call_failed',
        help: ['Confirm `herdr` is installed and on PATH, or set HERDR_AXI_AGENT_GET to a fixture file'],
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

// Unwraps .result.agent (NOT .result: `agent get`'s envelope nests one level
// deeper than the snapshot envelope). Mirrors unwrapSnapshot()'s loud failure.
export function unwrapAgentGet(envelope) {
  const agent = envelope && envelope.result && envelope.result.agent;
  if (!agent || typeof agent !== 'object') {
    throw new HerdrAxiError('herdr response has no .result.agent; the herdr API shape may have changed', {
      code: 'bad_agent_shape',
      help: ['Run `herdr-axi doctor` to compare the live schema against the one this tool expects'],
    });
  }
  return agent;
}

// Shared by terminal reads: the command and fixture env var differ. There
// is no --json on this CLI surface, so the return value is raw terminal text.
function readTerminalOutput(kind, target, { source, lines }, fixtureEnvVar) {
  const fixture = process.env[fixtureEnvVar];
  if (fixture) {
    try {
      return readFileSync(fixture, 'utf8');
    } catch (err) {
      throw new HerdrAxiError(`cannot read ${fixtureEnvVar} (${err.code || 'read failed'})`, {
        code: 'fixture_read_failed',
      });
    }
  }
  try {
    // stdio captures herdr's stderr into err.stderr instead of inheriting it to
    // ours (AXI contract, src/controllers/main.cjs:10-13). Live-confirmed: dispatch's blocked
    // branch calls this on an agent_not_idle-prone read, and without this the
    // failed call's raw {"error":...} JSON printed to our stderr.
    return runHerdrCli(
      [kind, 'read', target, '--source', source, '--lines', String(lines)],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new HerdrAxiError('herdr binary not found on PATH', {
        code: 'herdr_call_failed',
        help: [`Confirm \`herdr\` is installed and on PATH, or set ${fixtureEnvVar} to a fixture file`],
      });
    }
    // Preserve Herdr's error code for a missing agent or pane.
    const herdrError = parseHerdrError(err);
    if (herdrError) throw new HerdrAxiError(herdrError.message, { code: herdrError.code, help: herdrErrorHelp(herdrError.code) });
    throw new HerdrAxiError(err.message || `herdr ${kind} read failed`, {
      code: 'herdr_call_failed',
      help: [`Confirm \`herdr\` is installed and on PATH, or set ${fixtureEnvVar} to a fixture file`],
    });
  }
}

// The primary read, at the requested (or default) --lines.
export function fetchAgentRead(target, opts) {
  return readTerminalOutput('agent', target, opts, 'HERDR_AXI_AGENT_READ');
}

// A second read at a larger --lines, used only to run detectAlternateScreen().
// Its own env seam lets a test inject different text than the primary read.
export function fetchAgentReadLarger(target, opts) {
  return readTerminalOutput('agent', target, opts, 'HERDR_AXI_AGENT_READ_LARGER');
}

export function fetchPaneRead(paneId, opts) {
  return readTerminalOutput('pane', paneId, opts, 'HERDR_AXI_PANE_READ');
}

// The write-to-Markdown request sent to the agent when --via-file mutates.
const VIA_FILE_PROMPT = 'Write your current context or screen to a temporary Markdown file, then reply with only the absolute file path.';

// Synchronous sleep for retry backoff: a real herdr/filesystem call already
// blocks the event loop, so this stays consistent rather than going async
// (herdr-axi is a synchronous CLI, not an async server). Shared by both
// retry helpers below (readFileWhenReady's default) and by the bin's
// startAgentWhenReady call (DRY-10/DRY-11: one sync-sleep implementation).
export function syncSleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// `agent prompt --wait` returns as soon as the agent replies with the path,
// which can be before the file is flushed to disk - the read-back races the
// write and can see ENOENT on a file that exists moments later. Unlike
// DISPATCH_SHELL_READY_* (BASELINE.md-measured pane-readiness wait), this
// flush race has no live measurement yet - the budget below is an unmeasured,
// deliberately conservative placeholder, short only because a flush race is
// expected to resolve fast. On exhaustion this degrades to exactly the prior
// behavior (via_file_read_failed), so an under-estimate here is not a
// regression, just a candidate for tightening once a real measurement exists.
export const VIA_FILE_READ_RETRY_TIMEOUT_MS = 200;
export const VIA_FILE_READ_RETRY_POLL_MS = 20;

// Retries reading `path` while it fails with ENOENT, until it succeeds or
// timeoutMs elapses (mirrors startAgentWhenReady's shape). Any other read
// error rethrows immediately, unretried. readFile/sleep/now are injected with
// real defaults so this is unit-testable without real delays or a real file,
// and fetchViaFile below needs no call-site change to use it.
export function readFileWhenReady(path, {
  readFile = readFileSync, sleep = syncSleep, now = Date.now,
  timeoutMs = VIA_FILE_READ_RETRY_TIMEOUT_MS,
  pollMs = VIA_FILE_READ_RETRY_POLL_MS,
} = {}) {
  const deadline = now() + timeoutMs;
  for (;;) {
    try {
      return readFile(path, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      if (now() >= deadline) throw err;
      sleep(pollMs);
    }
  }
}

// --via-file mechanism: no herdr subcommand writes Markdown, so this prompts
// the agent to write one and reads the path it reports back. HERDR_AXI_VIA_FILE
// short-circuits the whole round trip with fixture text, since the prompt and
// the read-back are one logical operation from this module's point of view.
export function fetchViaFile(target) {
  const fixture = process.env.HERDR_AXI_VIA_FILE;
  if (fixture) {
    try {
      return readFileSync(fixture, 'utf8');
    } catch (err) {
      throw new HerdrAxiError(`cannot read HERDR_AXI_VIA_FILE (${err.code || 'read failed'})`, {
        code: 'fixture_read_failed',
      });
    }
  }
  let pathText;
  try {
    // stdio captures herdr's stderr into err.stderr instead of inheriting it
    // to ours (AXI contract, src/controllers/main.cjs:10-13: stderr is progress only).
    pathText = runHerdrCli(['agent', 'prompt', target, VIA_FILE_PROMPT, '--wait'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const reason = err.code === 'ENOENT' ? 'herdr binary not found on PATH' : (err.message || 'herdr agent prompt --wait failed');
    throw new HerdrAxiError(reason, { code: 'via_file_prompt_failed' });
  }
  const path = pathText.trim();
  try {
    return readFileWhenReady(path);
  } catch (err) {
    throw new HerdrAxiError(`cannot read the path the agent reported (${err.code || 'read failed'})`, {
      code: 'via_file_read_failed',
    });
  }
}

export function truncateBody(text, limit = BODY_CHAR_LIMIT) {
  const totalLength = text.length;
  const truncated = totalLength > limit;
  let cutAt = limit;
  if (truncated) {
    // A high surrogate at limit-1 paired with a low surrogate at limit means
    // slice(0, limit) would split one UTF-16 code point; back off one unit.
    const high = text.charCodeAt(cutAt - 1);
    const low = text.charCodeAt(cutAt);
    if (high >= 0xD800 && high <= 0xDBFF && low >= 0xDC00 && low <= 0xDFFF) cutAt -= 1;
  }
  return { body: truncated ? text.slice(0, cutAt) : text, truncated, totalLength };
}

// A pane read pads a short scrollback buffer with trailing blank lines to
// reach the requested --lines count (BASELINE.md scenario 3). Stripping that
// padding is what makes a real-content comparison meaningful.
function normalizeLines(text) {
  const lines = String(text).split('\n');
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  return lines;
}

// A ±1-line jitter is expected between two live reads of the same pane
// (cursor/timestamp rendering), so an equality comparison needs tolerance.
const ALT_SCREEN_LINE_JITTER = 1;

// Empirical heuristic (`agent read` exposes no `truncated` field on this CLI
// surface): compares a primary read against a read at a larger --lines to
// tell three states apart, per the three BASELINE.md/live-session data
// points. Always returns an object (never null) carrying separate facts
// about the pane, not a recommendation - the caller decides what to suggest.
export function detectAlternateScreen(primaryText, largerText, { requestedLines } = {}) {
  const primaryRawLines = String(primaryText).split('\n').length;
  const largerRawLines = String(largerText).split('\n').length;
  const normPrimary = normalizeLines(primaryText);
  const normLarger = normalizeLines(largerText);
  const notFrozen = { frozen: false, widensHelp: false, message: null };

  // The larger read recovered more real content: not capped at all
  // (v1-resolvers: 120 -> 392 lines).
  if (normLarger.length > normPrimary.length + ALT_SCREEN_LINE_JITTER) {
    return { ...notFrozen, widensHelp: true };
  }

  // A frozen alt-screen frame is byte-identical and never shrinks
  // (BASELINE.md scenario 3). A shrink here proves scrollback is reachable,
  // whether it is padding coming off (bp-09 padded-short) or the buffer
  // itself unwrapping to fewer, longer lines (bp-09 live false positive) -
  // do not gate this on an exact-substring match, since a trailing prompt
  // glyph can differ line-to-line between the two reads.
  const rawShrank = largerRawLines < primaryRawLines - ALT_SCREEN_LINE_JITTER;
  const contentShrank = normLarger.length < normPrimary.length - ALT_SCREEN_LINE_JITTER;
  if (rawShrank || contentShrank) return notFrozen;

  // A frozen alternate-screen frame is a substantial, byte-identical block
  // (BASELINE.md scenario 3: dozens of lines); an empty or near-empty buffer
  // is not evidence of one, even if it did not change across --lines.
  if (normPrimary.length <= ALT_SCREEN_LINE_JITTER) return notFrozen;

  // The raw output neither grew nor shrank despite a larger --lines request:
  // the pane is frozen on an alternate screen, which does not change with
  // scrollback (BASELINE.md scenario 3: --lines 120 -> 400 is byte-identical).
  return {
    frozen: true,
    widensHelp: false,
    message: `pane appears frozen on an alternate-screen frame (raising --lines to ${requestedLines} recovered no more content)`,
  };
}

// help[] here has no unconditional line (unlike computeHelp()): each
// suggestion fires only when it is the correct next step, so an untruncated,
// non-frozen read legitimately gets help: [].
function computeReadHelp(target, { truncated, totalLength, frozen, widensHelp, full, lines }) {
  const help = [];
  if (truncated) help.push(`Run \`herdr-axi read ${target} --full\` to see the full ${totalLength}-character body`);
  if (widensHelp) help.push(`Run \`herdr-axi read ${target} --lines ${lines * 2}\` to see more scrollback`);
  if (frozen && !truncated && !full) {
    help.push(`Run \`herdr-axi read ${target} --via-file\` to recover the frozen frame's real content`);
  }
  return help;
}

// renderRead(agentEnvelope, primaryText, opts) -> TOON string. Pure: no I/O,
// so tests call it directly with hand-built envelopes and raw pane text.
export function renderRead(agentEnvelope, primaryText, { source, lines, full, largerText, largerLines } = {}) {
  const agent = unwrapAgentGet(agentEnvelope);
  const identity = projectAgent(agent);

  const { body, truncated, totalLength } = full
    ? { body: primaryText, truncated: false, totalLength: primaryText.length }
    : truncateBody(primaryText);

  // requestedLines names the larger read actually tried (FIX B): the CLI's
  // LARGER_LINES_MULTIPLIER makes this a multiple of `lines`, not `lines` itself.
  const altScreen = largerText != null
    ? detectAlternateScreen(primaryText, largerText, { requestedLines: largerLines ?? lines })
    : { frozen: false, widensHelp: false, message: null };

  const doc = {
    target: identity.name,
    pane: identity.pane,
    kind: identity.kind,
    status: identity.status,
    cwd: identity.cwd,
    source,
    lines,
    body,
  };
  if (truncated) doc.size = totalLength;
  if (altScreen.frozen) doc.alt_screen = altScreen.message;
  doc.help = computeReadHelp(identity.name, {
    truncated,
    totalLength,
    frozen: altScreen.frozen,
    widensHelp: altScreen.widensHelp,
    full,
    lines,
  });

  return serialize(doc);
}

export function renderPaneRead(paneId, text, { source, lines, full } = {}) {
  const { body, truncated, totalLength } = full
    ? { body: text, truncated: false, totalLength: text.length }
    : truncateBody(text);
  const doc = { pane: paneId, source, lines, body };
  if (truncated) {
    doc.size = totalLength;
    doc.help = [`Run \`herdr-axi pane read ${paneId} --source ${source} --lines ${lines} --full\` to see the full ${totalLength}-character body`];
  } else {
    doc.help = [];
  }
  return serialize(doc);
}

// ---------------------------------------------------------------------------
// doctor: compares live herdr's version and API schema against the fixture
// this tool was tested against (tools/fixtures/VERSION.txt).
// ---------------------------------------------------------------------------

// Fetches herdr's own --version string, trimmed. Mirrors fetchSnapshot's
// three failure modes (LIB-1): a fixture seam, a missing binary, or any other
// shell failure, never a crash.
