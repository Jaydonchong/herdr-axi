'use strict';

const DISPATCH_DIRECTIONS = ['right', 'down'];
const DISPATCH_FLAGS = ['--kind', '--prompt', '--direction', '--cwd', '--workspace', '--no-wait', '--help'];
const DISPATCH_WORKSPACE_FLAGS = ['--kind', '--prompt', '--cwd', '--label', '--no-wait', '--help'];
let herdr, emitError, reportOrRethrow, parseFlags, usageError;
function configure(context) {
  ({ herdr, emitError, reportOrRethrow, parseFlags, usageError } = context);
}

// Acquires the target pane by splitting the caller's own pane (dispatch and
// pane open): resolves --direction (explicit, or chosen from the caller pane's
// width) then splits. Returns the contract runDispatch shares with
// acquirePaneViaWorkspace: { pane, direction }.
function acquirePaneViaSplit(opts) {
  let direction = opts.direction;
  const callerPaneId = process.env.HERDR_PANE_ID;
  if (!callerPaneId && !direction) {
    emitError({
      error: 'HERDR_PANE_ID is not set; pass --direction explicitly',
      code: 'missing_pane_id',
      help: ['Run inside a herdr-managed pane, or pass --direction right|down'],
    }, 1);
  }

  if (callerPaneId) {
    let layoutEnvelope;
    try {
      layoutEnvelope = herdr.fetchPaneLayout(callerPaneId);
    } catch (err) {
      reportOrRethrow(err);
    }
    let area;
    try {
      area = herdr.unwrapPaneLayout(layoutEnvelope);
    } catch (err) {
      reportOrRethrow(err);
    }
    if (!direction) direction = herdr.chooseDirection(area);
  }

  let splitEnvelope;
  try {
    splitEnvelope = herdr.fetchPaneSplit({ direction, cwd: opts.cwd });
  } catch (err) {
    reportOrRethrow(err);
  }

  let pane;
  try {
    pane = herdr.unwrapPaneSplit(splitEnvelope).pane_id;
  } catch (err) {
    reportOrRethrow(err);
  }

  return { pane, direction };
}

// Fetches the live snapshot and unwraps it to its agents array (DRY-8/
// DRY-11): shared by acquirePaneViaWorkspace (agent_name_taken pre-check) and
// resolveAllNames (settle --all), the only two call sites needing the raw
// live agent list rather than the display-projected home view.
function fetchLiveAgents() {
  let snapshotEnvelope;
  try {
    snapshotEnvelope = herdr.fetchSnapshot();
  } catch (err) {
    reportOrRethrow(err);
  }
  try {
    return herdr.unwrapSnapshot(snapshotEnvelope).agents;
  } catch (err) {
    reportOrRethrow(err);
  }
}

// Acquires the target pane by creating a workspace (dispatch-workspace's
// scope): no direction to choose or report, unlike acquirePaneViaSplit. When
// opts.label is set, renames the new workspace to it right after creation -
// the agent name stays lowercase-constrained, the label does not (u2 thesis).
// Pre-checks the name against the live snapshot before creating anything:
// herdr itself only rejects agent_name_taken at `agent start`, by which point
// the workspace and pane already exist and orphan permanently (u2 thesis).
function acquirePaneViaWorkspace(opts) {
  const agents = fetchLiveAgents();
  // Raw .name only, never displayName's pane_id fallback: a nameless agent
  // has no name to collide with.
  if (agents.some((a) => a.name === opts.name)) {
    emitError({
      error: `an agent named ${opts.name} already exists`,
      code: 'agent_name_taken',
      help: herdr.herdrErrorHelp('agent_name_taken'),
    }, 1);
  }

  let workspaceEnvelope;
  try {
    workspaceEnvelope = herdr.fetchWorkspaceCreate({ cwd: opts.cwd });
  } catch (err) {
    reportOrRethrow(err);
  }

  let pane, workspaceId;
  try {
    const { rootPane, workspace } = herdr.unwrapWorkspaceCreate(workspaceEnvelope);
    pane = rootPane.pane_id;
    workspaceId = workspace.workspace_id;
  } catch (err) {
    reportOrRethrow(err);
  }

  if (opts.label) {
    try {
      herdr.fetchWorkspaceRename(workspaceId, opts.label);
    } catch (err) {
      reportOrRethrow(err, { pane });
    }
  }

  return { pane, direction: null };
}

// Acquires the target pane by splitting an EXISTING workspace's active-tab
// pane (dispatch/pane open --workspace), unlike acquirePaneViaSplit (the
// caller's own pane) or acquirePaneViaWorkspace (a brand-new workspace).
// Resolves --direction, when not given explicitly, from the RESOLVED TARGET
// pane's own layout rather than the caller's HERDR_PANE_ID pane: the target
// pane's width governs the split it is about to receive, not the caller's.
function acquirePaneViaWorkspaceSplit(opts) {
  let workspaceEnvelope;
  try {
    workspaceEnvelope = herdr.fetchWorkspaceGet(opts.workspace);
  } catch (err) {
    reportOrRethrow(err);
  }
  let workspace;
  try {
    workspace = herdr.unwrapWorkspaceGet(workspaceEnvelope);
  } catch (err) {
    reportOrRethrow(err);
  }

  let paneListEnvelope;
  try {
    paneListEnvelope = herdr.fetchPaneList({ workspace: workspace.workspace_id });
  } catch (err) {
    reportOrRethrow(err);
  }
  let panes;
  try {
    panes = herdr.unwrapPaneList(paneListEnvelope);
  } catch (err) {
    reportOrRethrow(err);
  }

  let targetPaneId;
  try {
    targetPaneId = herdr.pickActivePane(panes, workspace.active_tab_id);
  } catch (err) {
    reportOrRethrow(err);
  }

  let direction = opts.direction;
  if (!direction) {
    let layoutEnvelope;
    try {
      layoutEnvelope = herdr.fetchPaneLayout(targetPaneId);
    } catch (err) {
      reportOrRethrow(err);
    }
    let area;
    try {
      area = herdr.unwrapPaneLayout(layoutEnvelope);
    } catch (err) {
      reportOrRethrow(err);
    }
    direction = herdr.chooseDirection(area);
  }

  let splitEnvelope;
  try {
    splitEnvelope = herdr.fetchPaneSplit({ direction, cwd: opts.cwd, pane: targetPaneId });
  } catch (err) {
    reportOrRethrow(err);
  }

  let pane;
  try {
    pane = herdr.unwrapPaneSplit(splitEnvelope).pane_id;
  } catch (err) {
    reportOrRethrow(err);
  }

  return { pane, direction };
}

// Best-effort blocked-dialog headline for `target` (DRY-8/DRY-11): shared by
// resolveWaitingOn (a freshly-submitted dispatch/prompt) and
// resolveSettleWaitingOn (settle, which has no prompt envelope to check
// status from first). A blocked agent is on the alternate screen;
// 'recent-unwrapped' fails agent_not_idle ("its alternate-screen history can
// only be captured by scrolling while idle", live-confirmed). 'visible'
// reads the current screen instead, which the dialog is on. A read failure
// must never suppress the blocked status itself (dispatch's non-negotiable
// rule), so this returns null rather than throwing.
function readBestEffortHeadline(target) {
  try {
    const paneText = herdr.fetchAgentRead(target, { source: 'visible', lines: 40 });
    return herdr.firstMeaningfulLine(paneText);
  } catch {
    return null;
  }
}

// Shared by runDispatch and handlePrompt (DRY-10/DRY-11): both need a blocked
// settle's headline waiting_on, read from the TARGET pane (opts.name for
// dispatch, opts.target for prompt), so the read target is a param rather
// than assumed from one opts shape.
function resolveWaitingOn(readTarget, promptEnvelope) {
  let settledAgent;
  try {
    settledAgent = herdr.unwrapAgentGet(promptEnvelope);
  } catch (err) {
    reportOrRethrow(err);
  }
  if (settledAgent.agent_status !== 'blocked') return null;
  return readBestEffortHeadline(readTarget);
}

// Shared by dispatch and dispatch-workspace (DRY-10): they diverge only in
// how the target pane is acquired (acquirePane), then run the same
// start-agent/prompt/wait/render pipeline.
async function runDispatch(opts, acquirePane) {
  const { pane, direction } = acquirePane(opts);

  try {
    herdr.startAgentWhenReady({
      attempt: () => herdr.fetchAgentStart(opts.name, opts.kind, pane),
      sleep: herdr.syncSleep,
      now: Date.now,
    });
  } catch (err) {
    // The pane already exists at this point (acquisition succeeded); carry
    // it so a timed-out agent_pane_busy still points the caller at the orphan.
    reportOrRethrow(err, { pane });
  }

  let promptEnvelope;
  try {
    promptEnvelope = herdr.fetchAgentPrompt(opts.name, opts.prompt, { wait: opts.wait });
  } catch (err) {
    // Unlike the start-stage failure above, the agent already exists here;
    // carry name+pane so the caller can find the half-started agent.
    reportOrRethrow(err, { name: opts.name, pane });
  }

  // resolveWaitingOn (DRY-10/DRY-11): shared with handlePrompt's own
  // blocked-settle read below.
  const waitingOn = opts.wait ? resolveWaitingOn(opts.name, promptEnvelope) : null;

  let text;
  try {
    text = herdr.renderDispatch(pane, promptEnvelope, {
      name: opts.name, kind: opts.kind, direction, wait: opts.wait, waitingOn,
    });
  } catch (err) {
    reportOrRethrow(err);
  }
  process.stdout.write(`${text}\n`);
}

async function handleDispatch(argv) {
  const opts = parseDispatchArgs(argv);
  if (opts.help) { process.stdout.write(dispatchHelp()); return; }
  const acquirePane = opts.workspace ? acquirePaneViaWorkspaceSplit : acquirePaneViaSplit;
  await runDispatch(opts, acquirePane);
}

async function handleDispatchWorkspace(argv) {
  const opts = parseDispatchWorkspaceArgs(argv);
  if (opts.help) { process.stdout.write(dispatchWorkspaceHelp()); return; }
  await runDispatch(opts, acquirePaneViaWorkspace);
}


function dispatchHelp() {
  return `herdr-axi dispatch <name> --kind <k> --prompt "<text>" - split, start, prompt, one call

usage:
  herdr-axi dispatch <name> --kind <k> --prompt "<text>"

flags:
  --kind <k>                     required; agent kind (claude, codex, gemini, ...)
  --prompt "<text>"              required; text to prompt the new agent with
  --direction {right,down}       default: chosen from the width of the pane being split
  --cwd <path>                   default: the caller's cwd
  --workspace <id>               split into this existing workspace's active pane, not your own
  --no-wait                      submit the prompt without waiting for it to settle
  --help                         this text

exit: 0 success, 1 error, 2 usage error.
`;
}

function dispatchWorkspaceHelp() {
  return `herdr-axi dispatch-workspace <name> --kind <k> --prompt "<text>" - workspace, start, prompt, one call

usage:
  herdr-axi dispatch-workspace <name> --kind <k> --prompt "<text>"

flags:
  --kind <k>                     required; agent kind (claude, codex, gemini, ...)
  --prompt "<text>"              required; text to prompt the new agent with
  --cwd <path>                   default: the caller's cwd
  --label <text>                 mixed-case human label for the new workspace, decoupled from <name>
  --no-wait                      submit the prompt without waiting for it to settle
  --help                         this text

exit: 0 success, 1 error, 2 usage error.
`;
}

function parseDispatchArgs(argv) {
  const spec = [
    { flag: '--kind', kind: 'value', dest: 'kind', default: null },
    // freeform: --prompt carries arbitrary text that may legitimately start
    // with "--" ("--fix the login bug"); it must not be swallow-guarded like
    // --kind/--cwd/--direction, which never legitimately start with "--".
    { flag: '--prompt', kind: 'value', dest: 'prompt', default: null, freeform: true },
    { flag: '--direction', kind: 'enum', dest: 'direction', values: DISPATCH_DIRECTIONS, code: 'bad_direction', default: null },
    { flag: '--cwd', kind: 'value', dest: 'cwd', default: undefined },
    { flag: '--workspace', kind: 'value', dest: 'workspace', default: null },
    { flag: '--no-wait', kind: 'boolean', dest: 'noWait', default: false },
  ];
  const opts = parseFlags(argv, spec, { positionals: ['name'], validFlags: DISPATCH_FLAGS });
  const cwd = opts.cwd !== undefined ? opts.cwd : process.cwd();
  const wait = !opts.noWait;
  if (!opts.help) {
    const usage = ['usage: herdr-axi dispatch <name> --kind <k> --prompt "<text>"'];
    if (!opts.name) usageError('dispatch requires a name', 'missing_name', { help: usage });
    if (!opts.kind) usageError('dispatch requires --kind', 'missing_kind', { help: usage });
    if (!opts.prompt) usageError('dispatch requires --prompt', 'missing_prompt', { help: usage });
    if (opts.workspace === '') usageError('dispatch --workspace cannot be empty', 'empty_workspace', { help: usage });
  }
  return {
    name: opts.name, kind: opts.kind, prompt: opts.prompt, direction: opts.direction,
    cwd, workspace: opts.workspace, wait, help: opts.help,
  };
}

function parseDispatchWorkspaceArgs(argv) {
  const spec = [
    { flag: '--kind', kind: 'value', dest: 'kind', default: null },
    // freeform: see parseDispatchArgs's --prompt comment above; the same
    // arbitrary-text-may-start-with-"--" reasoning applies here.
    { flag: '--prompt', kind: 'value', dest: 'prompt', default: null, freeform: true },
    { flag: '--cwd', kind: 'value', dest: 'cwd', default: undefined },
    // Not freeform: a label is a short human-facing name, not arbitrary text
    // like --prompt, so it keeps the standard --xxx-swallow guard.
    { flag: '--label', kind: 'value', dest: 'label', default: null },
    { flag: '--no-wait', kind: 'boolean', dest: 'noWait', default: false },
  ];
  const opts = parseFlags(argv, spec, { positionals: ['name'], validFlags: DISPATCH_WORKSPACE_FLAGS });
  const cwd = opts.cwd !== undefined ? opts.cwd : process.cwd();
  const wait = !opts.noWait;
  if (!opts.help) {
    const usage = ['usage: herdr-axi dispatch-workspace <name> --kind <k> --prompt "<text>"'];
    if (!opts.name) usageError('dispatch-workspace requires a name', 'missing_name', { help: usage });
    if (!opts.kind) usageError('dispatch-workspace requires --kind', 'missing_kind', { help: usage });
    if (!opts.prompt) usageError('dispatch-workspace requires --prompt', 'missing_prompt', { help: usage });
    if (opts.label === '') usageError('dispatch-workspace --label cannot be empty', 'empty_label', { help: usage });
  }
  return { name: opts.name, kind: opts.kind, prompt: opts.prompt, cwd, label: opts.label, wait, help: opts.help };
}

module.exports = { configure, acquirePaneViaSplit, fetchLiveAgents, acquirePaneViaWorkspace, acquirePaneViaWorkspaceSplit, readBestEffortHeadline, resolveWaitingOn, runDispatch, handleDispatch, handleDispatchWorkspace };
