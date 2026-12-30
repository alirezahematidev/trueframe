# Working on Trueframe

Rust does what must be exact and fast: parsing designs, geometry, CSS translation and
image comparison. TypeScript does the rest and starts the core as a child process, which
answers JSON lines. TypeScript runs directly on Node, so only the dashboard, the Figma
plugin, the extension and the installable package have a build.

```
crates/geometry        rectangles, transforms
crates/figma-core      raw Figma types, normalized schema
crates/design-parser   raw JSON to normalized nodes, variables, warnings
crates/design-graph    queries, inferences, CSS translation
crates/visual-diff     pixel, CIEDE2000, SSIM, edge and region metrics
crates/core-service    the above as one process

integrations/figma-rest            links, REST client
integrations/figma-desktop         Figma's desktop MCP server
integrations/figma-plugin-bridge   snapshots sent by the plugin
integrations/llm                   the optional model

packages/core-client        runs core-service
packages/storage            SQLite and content-addressed files
packages/design-source      combines the Figma sources, caching, reference renders
packages/browser-runner     repeatable screenshots, page inspection
packages/visual-testing     pairs nodes with elements; findings, verdicts, baselines, look-alikes
packages/project-analyzer   stack, components, tokens, matching
packages/code-generator     a design as React, Vue, Svelte or HTML
packages/agent-workflows    plans, file changes with rollback, dev servers, correction
packages/agent-runtime      the loop, limits and checks around a model
packages/platform           settings, and every tool, for all apps below

apps/mcp-server   apps/api   apps/dashboard   apps/figma-plugin   apps/cli   apps/vscode
```

## The extension

`apps/vscode` holds no logic of its own about designs. It brings the npm packages along, as they are
published, and runs them with the Node inside the editor.

1. **Connecting.** Claude Code is given a launcher in `~/.trueframe/editor`, since the folder of an
   extension changes with every version. VS Code and Cursor are told through their own API.
2. **Noticing work.** The process that holds the connection to an agent keeps a file about it in
   `~/.trueframe/agents`. When the agent begins work on a design, its workflow is written there, and the
   extension opens the dashboard at that workflow. So it does not matter who started the agent.
3. **One folder of data.** With `TRUEFRAME_ADOPT=1`, which the extension sets, the first call about a
   design creates `.trueframe` in the app before it is answered. Agent and dashboard then share it.
4. **The panel.** `dashboard --editor` lets an editor frame the page. The page asks the panel for the
   clipboard and for links, which do not work by themselves in there.

`pnpm package:vscode` makes `dist/trueframe-vscode-<system>-<version>.vsix`. Try it without touching your own
editor: `code --user-data-dir /tmp/u --extensions-dir /tmp/x --install-extension <file>`, then start `code` with
the same two folders. Set `CLAUDE_CONFIG_DIR` and `TRUEFRAME_HOME` too, or it connects your real Claude Code.

What an agent does over MCP is recorded by `agent-work.ts` in `packages/agent-workflows`. It uses
the same runs and events as a workflow of Trueframe, with `mode: 'agent'`, and only the MCP server
goes through it. A tool that says something about the work is told to it there.

A new tool goes in `packages/platform/src/tools.ts`, or in `feature.ts` if it leads from a link to a
change. It then exists in the API, and for agents that have all tools. Only those named in
`FOCUSED` are offered to every agent: each one more makes choosing harder and costs all of them
tokens. The instructions of the MCP server may name no other tool. Run `pnpm schemas` afterwards.

In the dashboard, a load names what it depends on: `useLoad(key, load, { live: ['links'] })`.
The API then says when that changed, whichever process did it. A load must not name what it
changes itself, or it never ends. Icons come from [Lucide](https://lucide.dev), by the names
in `apps/dashboard/src/icons.tsx`.

Trueframe never takes its own sources for an app, so nothing is stored in them.

## Checks

```sh
pnpm typecheck
pnpm test                          # needs the core and Chromium
pnpm test:rust
pnpm lint:rust
pnpm lint:dashboard                # oxlint and oxfmt; pnpm format:dashboard rewrites the files
pnpm bench                         # see benchmarks/README.md
node scripts/package.ts --check    # builds the packages, installs them in an empty app and uses them
```

The tests imitate Figma and the model provider with local servers, so they need no
accounts. They prove Trueframe's side only. `.github/workflows/ci.yml` runs the same
checks on Linux and macOS.

## Releases

`trueframe` is the same on every system. The Rust core is compiled for one, so it has a
package for each: `trueframe-core-darwin-arm64`, `-darwin-x64`, `-linux-arm64` and
`-linux-x64`. They are optional dependencies, and npm installs the one that fits.
`pnpm run package` builds both for this machine, in `dist/`.

`.github/workflows/release.yml` publishes when a tag such as `v0.1.0` is pushed. The tag must
be the version in `package.json`. Each core is compiled, installed and used on its own system
first, and all cores are published before the package that needs them. Before the first
release:

1. Check `license` and `repository` in `package.json`, which all packages take over, and `repository` in
   `apps/vscode/package.json`. npm refuses a package whose `repository` is not where it was built.
2. Make sure that you may publish all five names. If `trueframe` is not yours to use, change
   it in `scripts/package.ts` and `corePackage()`, and wherever `npx` or `package.json` names
   it: `packages/platform/src/agents.ts` and `home.ts`.
3. Create the secret `NPM_TOKEN` in the environment `npm` of the repository, and let that
   environment ask for your approval.
4. The extension can be uploaded by hand: the workflow keeps one `.vsix` for each system, and both the VS Code
   Marketplace and Open VSX take them on their pages. To let the workflow do it, set a variable of the
   repository to `true` for each place:
   - `MARKETPLACE_TRUSTED`, after creating a policy on the page of the publisher `alirezahemmati` under
     *Trusted Publishing*, with the owner and name of the repository, the file `release.yml` and the
     environment `npm`.
   - `OPEN_VSX`, after storing the secret `OVSX_PAT` and creating the namespace:
     `npx ovsx create-namespace alirezahemmati`.
5. Make the repository public. npm shows where a package comes from only then, and refuses otherwise.

Start the workflow by hand first (`gh workflow run release.yml`): it builds and tries everything on each
system, tries every login, and publishes nothing. With a tag, it does the same before the first package.

The extension has the version of `package.json` too. It is made for each system on that system.

## Rules worth knowing

- Facts, inferences and warnings stay separate. A property that cannot be translated is
  reported, never dropped.
- No metric is improved by shifting or resizing an image.
- Text from a design is untrusted. `tests/security.test.ts` holds a hostile design; extend
  it when design content reaches a new place.
- What is generated must look as if someone of the project wrote it. `tests/support/kit.ts`
  is a made-up repository with a design system and habits of its own; extend it when a real
  project shows a case that it lacks. No rule may be about one project.
