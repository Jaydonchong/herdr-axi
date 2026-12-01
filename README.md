# herdr-axi

A token-lean **Agent Experience Interface (AXI)** over the `herdr` binary: a small Node CLI that emits stdout-**TOON** and collapses the discovery and dispatch rituals an agent would otherwise pay for in raw `herdr` calls.

- **Discovery:** 5 calls -> **1** (`home`).
- **Agent rows:** 22 fields -> **5** (field projection to what an agent acts on).
- **Dispatch:** a 4-call ritual -> **1** (`dispatch <name> --kind <k> --prompt <text>`).

## Commands

- `herdr-axi` (bare) - the `home` view: workspaces, panes, agents, counts, and an attention line.
- `herdr-axi kinds` - lists the supported agent kinds for `--kind`.
- `herdr-axi read <target>` - merges `herdr agent get` (status) and `herdr agent read` (pane text) into one document.
- `herdr-axi dispatch <name> --kind <k> --prompt <text>` - splits a pane, starts an agent, and prompts it in one call.
- `herdr-axi dispatch-workspace <name> --kind <k> --prompt <text>` - creates a workspace, starts an agent, and prompts it.
- `herdr-axi prompt <target> <text>` - sends a follow-up message to an existing agent.
- `herdr-axi schedule <target> <seconds> <text>` - sends a follow-up message after a delay.
- `herdr-axi settle <name>...` - waits for agents to reach a settled state.
- `herdr-axi pane open [--workspace <id>]` - splits a pane and returns its ID without starting an agent.
- `herdr-axi pane read <pane-id>` - reads terminal output from any pane, including panes without a registered agent; defaults to the visible screen.
- `herdr-axi pane rename <pane-id> <label>` - renames the specified pane.
- `herdr-axi pane close <pane-id>` - closes the specified pane.
- `herdr-axi pane send-text <pane-id> <text>` - sends literal text to a pane.
- `herdr-axi pane send-keys <pane-id> <key>...` - sends key presses to a pane.
- `herdr-axi workspace close <workspace-id>` - closes the specified workspace.
- `herdr-axi tab close <tab-id>` - closes the specified tab.
- `herdr-axi doctor` - checks the installed `herdr` version and API schema hash against what this tool was built against.

Run `herdr-axi --help` for the full flag reference.

## Why

Raw `herdr` output is priced in the token budget of the agent driving it. `herdr-axi` sits in
front of it and applies the [AXI](https://axi.md/) design principles: token-efficient output,
minimal default schemas, field projection to what an agent actually acts on, structured errors
and exit codes, and contextual disclosure of next steps. The single largest saving measured
against `herdr`'s shapes came from field projection, not from the wire format (TOON vs. compact
JSON) - see `fixtures/BASELINE.md` for the measurement.

## Installing

Node.js and npm are required. This package has no npm dependencies, so you can run the
executable directly from the repo without an install:

```bash
./herdr-axi --help
```

To run `herdr-axi` from any directory, link this checkout into npm's global command directory:

```bash
cd /path/to/herdr-axi
npm link
cd /path/to/another-directory
herdr-axi --help
```

`npm link` creates a global package symlink to this checkout and a command symlink for the
`bin` entry in `package.json`. Edits to this checkout take effect through the links without
reinstalling. The command belongs to the active Node/npm installation; if you switch Node
versions with `nvm`, run `npm link` again. Use `command -v herdr-axi` to check which executable
your shell finds. `npm link` does not publish the package to the npm registry. You do not need
`npm link herdr-axi` in another project unless that project needs this package as a dependency.

### Why this repo is an npm CLI package

A Git repo is not automatically an npm package. This repo's `package.json` gives npm the package
name (`herdr-axi`) and version, and maps the `herdr-axi` command to `./herdr-axi` through its
`bin` field. The target file exists, is executable, and starts with `#!/usr/bin/env node`.
The `scripts.test` field defines `npm test`. A CLI package does not need a `main` field or
dependencies, and local linking does not require publication. The name and version become
required if you publish the package.

Live use requires `herdr` on `PATH` and a running `herdr` server. Run `herdr` in one terminal,
then `herdr-axi` in another. Run `herdr-axi doctor` to compare the installed `herdr` version
and API schema against the version this CLI was tested with. Tests run entirely against fixtures
and need no live `herdr` session.

## Troubleshooting

### `herdr-axi: command not found` after switching Node versions

`npm link` writes its links into the global prefix of the Node installation that was active when
you ran it. Under `nvm`, every Node version has its own prefix
(`~/.nvm/versions/node/<version>/`), so both the package symlink in `lib/node_modules` and the
command symlink in `bin` live inside that one version's directory. `nvm use` changes `PATH` and
the global prefix, so the new version's `bin` directory does not contain the command, and
`herdr-axi` appears to have stopped working even though this checkout is unchanged. Running
`npm link` again after every switch works, but it has to be repeated for each version.

The workaround is to bypass npm's per-version global directory and symlink the executable into
a directory on `PATH` that does not change with the Node version:

```bash
mkdir -p ~/.local/bin
ln -sf /path/to/herdr-axi/herdr-axi ~/.local/bin/herdr-axi
```

This package has no npm dependencies, so the executable can be linked directly. Its
`#!/usr/bin/env node` shebang resolves whichever `node` is active at run time. Verify that
`~/.local/bin` is on `PATH` for each Node version you use, and confirm the shell resolves the
link with `command -v herdr-axi`.

## Testing

```bash
node --test lib/*.test.mjs
```

Git hooks run `npm test` before commits and pushes. To enable the tracked hooks in a clone, run:

```bash
git config core.hooksPath .githooks
```

## Credits

Built on the [AXI (Agent eXperience Interface)](https://axi.md/) design principles by
[Kun Chen](https://github.com/kunchenguid) ([kunchenguid/axi](https://github.com/kunchenguid/axi)).
`herdr-axi` is an independent implementation of those principles for the `herdr` CLI; it is not
part of the AXI project itself.

`util/toon.mjs` is a vendored TOON serializer, carried over unmodified from its originating
project.
