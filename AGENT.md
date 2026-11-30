# AGENT.md - herdr-axi

Instructions for an agent working in this repo.

## What this is

`herdr-axi` is a token-lean **AXI (Agent eXperience Interface)** CLI over the `herdr` binary
(a terminal multiplexer for coding agents). It shells out to `herdr`, collapses `herdr`'s
multi-call rituals into single commands, and prints TOON on stdout instead of raw JSON.

See [README.md](README.md) for the user-facing pitch (why it exists, the measured savings) and
credits. This file is for navigating and extending the code.

## Layout

```
herdr-axi                         # CommonJS executable shim
src/controllers/cli.cjs           # argument parsing, command routing, stdout and exit codes
src/handlers/herdr.mjs            # application logic and Herdr result shaping
src/adapters/herdr-cli.mjs        # process invocation for the herdr CLI
util/toon.mjs                     # vendored TOON serializer
lib/herdr.mjs                     # compatibility re-export for tests and local imports
lib/herdr.test.mjs                # node --test suite for handlers and CLI behavior
fixtures/                         # test fixtures - snapshot.json, home.golden, VERSION.txt
```

The root executable stays CommonJS and delegates to the controller so the command remains
compatible with Node versions that do not auto-detect an extensionless ESM entry point.
Controllers own command parsing, routing, and process output. Handlers own application behavior
and Herdr result shaping. The Herdr CLI adapter owns child-process invocation and captured stdio;
handlers use it for every call to the Herdr binary.
Keep TOON serialization in `util/toon.mjs`; do not reimplement the vendored serializer.

## Command paths

Commands fetch from `herdr` or a fixture, unwrap JSON envelopes when Herdr returns them, and
render TOON on stdout. Pane and agent reads receive terminal text directly, so they have no
envelope to unwrap.

- `home` - `fetchSnapshot` -> `renderHome`.
- `read <target>` - `fetchAgentGet`/`fetchAgentRead`(`Larger`)/`fetchViaFile` -> `renderRead`.
- `pane read <pane-id>` - `fetchPaneRead` -> `renderPaneRead`, without an agent lookup.
- `pane open` - `acquirePaneViaSplit` or `acquirePaneViaWorkspaceSplit` (CLI controller) -> TOON
  containing the new pane ID and direction. It does not start an agent.
- `dispatch` / `dispatch-workspace` - `acquirePaneViaSplit` / `acquirePaneViaWorkspace` (CLI
  controller) resolve a target pane by two different means, then both feed the **same** shared
  pipeline: `fetchAgentStart` -> `startAgentWhenReady` -> `fetchAgentPrompt` -> `renderDispatch`.
  `renderDispatch` takes an already-resolved pane id string, never a raw envelope (a layer-
  boundary rule - see `packs/writing/integration.md`'s ABS-2 if you use `/code-loop` here).
- `doctor` - `fetchVersion`/`fetchSchemaHash` + `readExpectedVersion` -> `compareVersion` ->
  `renderDoctor`.

Other pane and workspace commands use the same fixture-injected fetches and structured TOON
results.

## The fixture-injection seam

Every `fetch*` function in `src/handlers/herdr.mjs` reads its own `HERDR_AXI_<NAME>` env var first and
only shells out to the real `herdr` binary if that env var is unset. This is what lets the
whole test suite run with **no live `herdr` session** - `src/handlers/herdr.mjs`'s own header comment
lists every current seam and its env var name; keep that comment current when you add one.

For a JSON-returning `fetch*`, follow `fetchPaneSplit`: use `fetchHerdrJson`, unwrap the
expected shape, and preserve Herdr's error code. For a terminal-text read, follow
`fetchPaneRead`: use `readTerminalOutput` and pass the text to a render function.

## Testing

```bash
node --test lib/*.test.mjs   # = npm test
```

No live `herdr` required - everything runs against fixtures and env-seam injection. Test helper
conventions to match when adding cases: `splitEnvelope`/`promptEnvelope`/`workspaceCreateEnvelope`
(one-line envelope-builder fixtures), `tempFile`/`fakeHerdrOnPath` (filesystem/PATH fixtures),
the `cli()` runner (spawns the actual executable), and the table-driven `CASES` block near the
end of the file for exit-code/stderr-empty checks shared across commands.

## Conventions this repo has already settled

- **TOON only, on stdout.** Every render function returns a TOON string via `util/toon.mjs`'s
  `serialize()`. Never print raw JSON to the caller.
- **stderr carries progress only, and this tool emits none** (see the controller's own header
  comment for the full AXI contract: exit 0/1/2, stdout carries errors too).
- **Domain types cross layer boundaries, not envelopes.** A `render*` function never unwraps a
  raw `herdr` envelope itself - unwrapping happens in `src/handlers/herdr.mjs`'s `unwrap*` functions, and
  what crosses into a `render*` function is the already-extracted value.
- **`util/toon.mjs` is vendored, not reimplemented.** It was copied in from `~/jaygents/bin/lib/toon.mjs`
  when this repo was extracted from jaygents (see git history at the initial commit) - if a bug
  is found in it, consider whether the fix belongs upstream too; do not fork its behavior here
  without a reason specific to this tool.
- **No `~/jaygents` dependency.** This repo was deliberately extracted to stand alone - never add
  an import, a relative path, or a doc reference that assumes the `~/jaygents` tree exists.

## Companion skill

`SKILL.md` is the agent-facing usage doc (when to reach for this CLI instead of raw `herdr`,
what each command replaces). Keep its command descriptions aligned with the implementation and
confirm every command/flag it documents against a real `--help` run of the built CLI (never trust
a comment or this file's own text over the actual `--help` output). This repository's `SKILL.md` is the canonical command guide.

## Global install

`npm link` in this directory registers `herdr-axi` on `PATH` globally (see this repo's own
history for how that was set up - there is no npm registry publish, and no CI). Re-run `npm link`
after structural changes (new files added to `lib/`) if the global command starts behaving
oddly; a plain code edit needs no re-link since `npm link` symlinks the whole directory tree.
