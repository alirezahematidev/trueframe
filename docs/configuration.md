# Settings, folders and agents

## The file in your app

`pixelforge.config.json` belongs in the folder of the app, next to its `package.json`, and
into Git. In a repository with several apps, put one in the folder you start your agent in.
Every setting is optional. Your editor explains them if the file names its
[schema](../schemas/config.schema.json).

| Setting | Meaning | Default |
| --- | --- | --- |
| `port` | Port of the dashboard | 4777, or the next free one |
| `mcp.autoConnect` | Whether opening the app in the dashboard adds PixelForge to `.mcp.json` and reconnects running agents | `true` |
| `mcp.tools` | Which tools agents are offered. `focused`: the 14 that lead from a link to a checked change. `all`: every tool, for agents that build whole frames or work through a comparison step by step. The dashboard always has all. | `focused` |
| `permissions` | `write`, `run`, `approve-changes`, `approve-baselines`, `delete` | none |
| `projectRoots` | Folders that may be used besides the app | none |
| `allowedHosts` | Hosts whose pages may be captured, besides this machine | none |
| `browser.name`, `browser.colorScheme` | `chromium`, `firefox` or `webkit`; `light` or `dark` | `chromium`, `light` |
| `criteria` | What a page must reach, see [the verdict](visual-testing.md#verdict) | see there |
| `images` | `placeholder`: pictures are [covered with the same gray](visual-testing.md#pictures) in the design and on the page. `exact`: the page must show the design's. | `placeholder` |
| `deviceParts` | `leave-out`: what only shows a design on a device is not built, such as a phone around the screen and its status bar. `build`: it is. See [what only shows the device](visual-testing.md#what-only-shows-the-device). | `leave-out` |
| `maxIterations` | Corrections per workflow | 12 |
| `figmaPlan` | `starter`, `professional`, `organization` or `enterprise`. Decides how many requests a minute Figma gets. | `starter` |
| `figmaDesktopUrl` | Address of Figma's desktop MCP server, or `off`. It is asked for [names of variables and animations](prototypes.md#what-is-read-and-from-where), once for each version of a file. | Figma's own |
| `llm` | The optional model: `enabled`, `model`, `effort`, `share`, `maxCostUsdPerRun` | off |
| `cacheLimitMb` | Room for pictures and designs | 5000 |

Keys do not belong in this file, and it is refused if it holds one. Agents cannot change it.

An environment variable wins over the file, the file wins over what was saved in the
dashboard, and that wins over the default. The dashboard shows what it cannot change, and why.

### What a file may only ask for

The file can come from someone else. So it cannot grant what could do harm: permissions,
folders outside the app, hosts, and anything about the model. The dashboard lists these, and
nothing of it holds until you allow it. What you allowed is remembered for this app on this
machine, and new wishes are asked for again.

## The open project

The dashboard works in one project at a time, and everything on its pages belongs to that
project. It opens, in this order:

1. the app it was started in,
2. otherwise the project you opened last,
3. otherwise nothing, and it asks you to choose.

Click the project's name to open another. Choosing a folder allows PixelForge to work in it
and creates `.pixelforge` there. Only a person can choose; agents have no tool for it. If
`PIXELFORGE_PROJECT_ROOTS` is set, only folders inside those can be chosen.

The pages follow the project while they are open. They show what changes in its files, its
settings and its data, whether you, an editor or an agent changed it.

## Folders

| Folder | Holds |
| --- | --- |
| `.pixelforge` in the app | Designs, screenshots, reports, workflows, component links, saved settings, and keys you entered for this app. Safe to delete: only links, history and keys are lost. |
| `~/.pixelforge` | What belongs to you, not to an app: the projects you opened, what you allowed each of them, how often Figma was asked, connected agents |

The dashboard can also delete a single workflow or design, or take a project out of its list,
with or without its `.pixelforge`. It says first what goes and what stays. Code that was
written into your app always stays.

Both can be read by you only, and `.pixelforge` tells Git to leave it out. **Docker and other
tools do not know that:** add `.pixelforge` to `.dockerignore`, and to the ignored files of
anything else that copies the folder of your app.

If you used PixelForge before it had a folder per app, your settings for the app are taken
over once. Designs and runs stay in `~/.pixelforge`; start with `PIXELFORGE_DATA=~/.pixelforge`
to see them.

## Agents

An agent starts PixelForge as its MCP server. In the app, that is this entry in `.mcp.json`:

```json
{ "mcpServers": { "pixelforge": { "type": "stdio", "command": "npx", "args": ["--no", "--", "pixelforge", "mcp"] } } }
```

`npx pixelforge connect` writes it, and `connect --print` shows it for other agents. Claude
Code asks you once whether to trust it. If you added PixelForge to Claude Code yourself, that
entry stays in use and nothing is written.

Agents work in the app that they were started in, and need not name it. That holds before the app
is set up too: PixelForge then keeps its data in `~/.pixelforge` and leaves nothing in the app.

When you start the dashboard, open another project in it, or press **Reconnect** under
**Settings › Agents**, PixelForge is started again behind each agent in the app. Work in progress is finished first, and the
agent keeps its connection. The same happens by itself if PixelForge crashes.

An agent that was started in a folder above the project belongs to the project you opened
last, if it lies in that folder.

This reaches agents whose PixelForge is running. A server that Claude Code has already given
up on can only be started from there: type `/mcp` and choose Reconnect.

### Letting an agent fix differences

Every difference in the dashboard has a **Fix** button, and every list of them a **Fix all**.
They start Claude Code on this machine, with your own account, and give it what was measured. It
changes the code, measures again the same way, and what became of each difference is taken from
that measurement, not from what it says. Its work is a workflow of its own that you can watch
and stop.

- It can read and edit files of the project and use the tools of PixelForge. It cannot run
  commands, and it commits nothing. The first time, the dashboard asks you.
- One fix runs at a time in a project. What you press meanwhile waits, and goes together.
- The page has to answer, since nothing can be measured otherwise.
- Differences that are not certain are listed apart. **Fix all** leaves them out.
- Without Claude Code you get the request as text, for any agent that has PixelForge connected.

Claude Code is looked for in `PATH` and where its installers put it. `PIXELFORGE_CLAUDE` names
another file by its full path, or turns this off with `off`.

### Watching an agent

As soon as an agent reads a Figma link, a workflow for it appears in the dashboard, and an open
page follows it by itself:

| Step | What is shown |
| --- | --- |
| Understand | The picture, what kind of thing it is, its states, the notes beside it, and what the agent says it understood |
| Locate | The files that came up and what speaks for each, which one the agent chose, and why |
| Change | The files that changed, with the number of lines |
| Check | Each state with its last check: what differs, and both pictures side by side |
| Done | What the agent says, next to what was measured |

Everything except the words of the agent is recorded by PixelForge from what its tools did. The
agent says the rest with `implementation_report_progress`, and its words are marked as such.

- The agent leads. Such a workflow cannot be paused or continued in the dashboard, only watched
  and deleted. Deleting it leaves the code as it is.
- **Changed files** are all that differ in the project since the work began, also those that you
  or another agent changed at that time. Only names and numbers of lines are kept, not the code.
  Files that Git ignores are left out.
- A check from before the last change is marked, as it may not hold any more.
- Links that are read one after the other belong to the same work. A new link after the search
  for the code has begun starts another.
- If an agent leaves without saying that it is done, the workflow says so. One that is quiet for
  five minutes may be waiting for you.
- The app has to be open in the dashboard, so that both use the same `.pixelforge`. Work that an
  agent began before that stays in `~/.pixelforge` and is not shown.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `FIGMA_TOKEN` | Your token. `FIGMA_TOKEN_TYPE=oauth` if it is an OAuth token. |
| `ANTHROPIC_API_KEY` | For the optional model |
| `PIXELFORGE_PERMISSIONS` | Permissions, separated by commas |
| `PIXELFORGE_PROJECT_ROOTS` | Folders that may be used, separated by `:`. Default: the app. |
| `PIXELFORGE_ALLOWED_HOSTS` | Hosts, separated by commas |
| `PIXELFORGE_TOOLS` | `focused` or `all`, in place of `mcp.tools` |
| `PIXELFORGE_FIGMA_DESKTOP` | Address of Figma's desktop MCP server, or `off` |
| `PIXELFORGE_DATA` | Another folder in place of `.pixelforge` |
| `PIXELFORGE_HOME` | Another folder in place of `~/.pixelforge` |
