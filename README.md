# PixelForge

Turns a Figma frame into code in your project, runs it, and measures how closely the page
matches the design. It corrects what differs, keeps only corrections that measurably help,
and reports what remains.

It runs on your machine. A coding agent uses it as an MCP server; people can use the
command line or the dashboard. All three share the same tools and data.

## Set up

Needs Node 24 or newer, pnpm and Rust.

```sh
pnpm install
pnpm build:core                                    # the Rust core
npx playwright install --only-shell chromium
pnpm build:dashboard                               # only for the dashboard
pnpm run doctor                                    # says what is missing
```

`pnpm run package` builds one installable file for this kind of machine in `dist/`. Then
`npm install -g dist/pixelforge-*.tgz` gives you a `pixelforge` command that needs neither
pnpm nor Rust. Without installing, use `node apps/cli/src/main.ts` in its place.

### Access to Figma

There are three ways, and they can be combined:

| Way | Gives | Needs |
| --- | --- | --- |
| Token | Everything except variables | A personal access token with `file_content:read`. Variables also need `file_variables:read`, which Figma offers on Enterprise plans only. |
| [Plugin](docs/figma-plugin.md) | A selected frame, with its variables | The Figma desktop app, and the dashboard running |
| Desktop app | Names, boxes and screenshots | Figma's own MCP server turned on. Text and styles stay unchecked, so a verdict is `inconclusive` at best. |

Enter the token in the dashboard's settings, or set `FIGMA_TOKEN`. When run from its
sources, PixelForge also reads a `.env` file in its own folder. It never reads the `.env`
of a project it works on.

## Use

**With a coding agent.** For Claude Code:

```sh
claude mcp add pixelforge -e PIXELFORGE_PROJECT_ROOTS=/path/to/app -e PIXELFORGE_PERMISSIONS=write,run -- pixelforge mcp
```

Then ask it to implement a Figma link. `implementation_run_workflow` does the whole job;
the other tools do single steps. All of them are listed in [schemas/tools.json](schemas/tools.json).

**From the command line.**

```sh
pixelforge run "https://www.figma.com/design/…?node-id=1-2" ./my-app --allow write,run
```

It exits with 0 if the page matches, 1 if it does not or could not be verified, and 2 if
it failed. `--url http://localhost:3000/page` checks a page that exists instead.

**As a test.** `pixelforge test` compares a project's pages with approved pictures that are
kept in the project. It works in CI, without Figma. See
[visual regression tests](docs/regression-tests.md).

**In the dashboard.** `pixelforge dashboard` prints a link that signs you in.

## What it may do

Everything that changes something is off until you allow it, in the settings or with
`PIXELFORGE_PERMISSIONS`:

| Permission | Allows |
| --- | --- |
| `write` | Writing files inside a project. A checkpoint is saved first. |
| `run` | Running a script from the project's `package.json` |
| `approve-changes` | Letting an agent approve uncertain changes. Otherwise a person decides. |
| `approve-baselines` | Letting an agent approve visual baselines |

A language model is optional and off. If you turn it on, you choose separately whether
design facts, screenshots and source code may be sent to it, and what a run may cost.

## Settings

The dashboard changes most of these. An environment variable wins over a saved setting.

| Variable | Meaning |
| --- | --- |
| `FIGMA_TOKEN` | See above. `FIGMA_TOKEN_TYPE=oauth` if it is an OAuth token. |
| `ANTHROPIC_API_KEY` | For the optional model |
| `PIXELFORGE_PROJECT_ROOTS` | Folders that may be used, separated by `:`. Default: the working directory. |
| `PIXELFORGE_PERMISSIONS` | Permissions, separated by commas. Default: none. |
| `PIXELFORGE_ALLOWED_HOSTS` | Hosts whose pages may be captured, besides this machine |
| `PIXELFORGE_FIGMA_DESKTOP` | Address of Figma's desktop MCP server, or `off` |
| `PIXELFORGE_DATA` | Designs, screenshots, reports, settings and keys. Default: `~/.pixelforge`. Only you can read it. |

## More

- [How a comparison is judged](docs/visual-testing.md)
- [What is built, what was verified, and known limits](docs/status.md)
- [How the code is organised, and how to work on it](docs/development.md)
- [Benchmarks](benchmarks/README.md)
