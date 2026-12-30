# Trueframe

Gives your coding agent what it needs to go from a Figma link to the right change in your app.
It says what the link is about, finds the code that it belongs to, and measures the result on
the running page. Which component to change, and how, is decided by the agent, with evidence
instead of guesses.

It can also build a new component from a frame by itself, run it, and correct what differs.

It runs on your machine. Agents use it as an MCP server; people can use the command line or
the dashboard. All of them share the same tools and data.

## Set up

**In VS Code or Cursor**, install the extension [Trueframe](apps/vscode/README.md). It connects your agent by itself,
needs no Node, and opens the dashboard beside your code when an agent starts to work on a design.

**From the command line**, which is also the way for CI. Needs Node 24 or newer, on macOS or Linux. In your app:

```sh
npm install -D trueframe
npx playwright install --only-shell chromium
npx trueframe init         # writes trueframe.config.json, adds Trueframe to Claude Code, says what is missing
npx trueframe dashboard    # to enter your Figma token, and to look at results
```

What Trueframe stores about the app goes into `.trueframe` in its folder, which Git leaves out.
Started outside an app, the dashboard asks which project to open. You can change it there at
any time.

### Access to Figma

There are three ways, and they can be combined:

| Way | Gives | Needs |
| --- | --- | --- |
| Token | Everything except names of variables and animations | A personal access token with `file_content:read`. Names of variables also need `file_variables:read`, which Figma offers on Enterprise plans only. |
| [Plugin](docs/figma-plugin.md) | A selected frame, with its variables and animations | The Figma desktop app, and the dashboard running |
| Desktop app | Together with a token: names of variables, and animations. Alone: names, boxes and screenshots, so a verdict is `inconclusive` at best. | Figma's own MCP server turned on, and the file open |

Enter the token in the dashboard's settings, or set `FIGMA_TOKEN`. Trueframe never reads
the `.env` of a project it works on.

Figma limits how often it may be asked, per person and plan. Trueframe keeps count for all
your apps and agents together and waits before a limit is reached. Set your plan under
**Settings › Figma** to use more than the smallest one allows. When Figma still refuses, for
example because a View seat has used up its month, designs that were read before keep working.

## Use

**With a coding agent.** `init` adds Trueframe to the app's `.mcp.json`. Start Claude Code in
the app and approve it once. For other agents, `npx trueframe connect --print` shows what to
add to their settings. Keep your app running, so that results can be checked.

Then paste the link of a feature and say what you want, or let one command go through every
step:

```
/mcp__trueframe__design https://www.figma.com/design/…?node-id=1-2
```

What happens then:

1. **What is it about?** `design_read_link` tells a screen from a component, and both from a sheet
   that explains a component in several states. It lists the states, what the designer wrote
   beside them, and shows the picture.
2. **Where does it belong?** `project_locate_design` searches the app and gives the files that may
   be meant, each with what speaks for it: names, texts, the page it is on, recent commits,
   work that is not committed yet, and which components the running page draws. The agent reads
   them, decides, and tells you.
3. **The change.** The agent writes it, in the way of the code around it.
4. **Is it right?** `visual_check_component` takes the link and a page of the running app. Nobody
   has to say where the component is: it is found on the page by what it is made of, and each
   state of the design is compared with the element that shows it. The page may show real texts
   and pictures. What is compared is type, colours, corners, sizes and the space between things,
   and each difference is named with its element. See
   [checking a component](docs/visual-testing.md#a-component-with-real-data).

All of it can be watched. Open the app in the dashboard before you start: the agent's work
appears there as a workflow that grows while it works. You see what it understood, the files it
chose and why, what changed, and every state with its last check, side by side with the design.
When the agent says that it is done, the page also says what still differs and what was never
checked. See [watching an agent](docs/configuration.md#watching-an-agent).

An agent is offered the 14 tools that this takes. There are over 80, listed in
[schemas/tools.json](schemas/tools.json): `"mcp": { "tools": "all" }` in the settings file offers
all of them.

Starting the dashboard also reconnects agents that already run in the app, so they follow
the current settings.
See [agents](docs/configuration.md#agents).

**From the command line.**

```sh
npx trueframe run "https://www.figma.com/design/…?node-id=1-2" . --allow write,run
```

It exits with 0 if the page matches, 1 if it does not or could not be verified, and 2 if
it failed. `--url http://localhost:3000/page` checks a page that exists instead.

**As a test.** `npx trueframe test` compares a project's pages with approved pictures that
are kept in the project. It works in CI, without Figma. See
[visual regression tests](docs/regression-tests.md).

**Your own components.** Trueframe reuses a component of your app where a Figma component
has the same name and props. For the rest, open **Project › Link components**. There you say
which component stands for which, and where each property goes. If the names say nothing,
give a page of your running app: Trueframe shows the components on it that look like the
one in Figma, side by side, and you choose. The links hold in every Figma file that uses the
same component, and are used by agents too.

**Your design system.** If your app uses a library of web components that ships a
`custom-elements.json`, its elements are used the same way: with their own names for
variants, sizes, colours and spacing, and with icons and text in the slots they belong in.
A value that the library or your theme has no name for is written exactly as the design has
it, and listed.

**Prototypes and animations.** What a frame does in Figma when it is hovered, pressed or
clicked, and how it moves, is written as code and tried in a browser. In the dashboard you can
play the prototype, slowly if you like. Notes of the designers are shown beside it. See
[notes, prototypes and animations](docs/prototypes.md).

**Code like the rest of your app.** A new component goes next to the ones about the same
subject, and follows their file names, quotes, imports and styling. If you allow `run`, your
own formatter tidies it and your `typecheck` script checks it. A component that the check
refuses is replaced by plain markup, and the run says so. While it works, Trueframe marks
elements with `data-trueframe-node`, and takes the marks out at the end. Keep them
(`keepMarkers`) if you want to have the same code corrected again later.

## What it may do

Everything that changes something is off until you allow it, in the settings or with
`TRUEFRAME_PERMISSIONS`:

| Permission | Allows |
| --- | --- |
| `write` | Writing files inside a project. A checkpoint is saved first. |
| `run` | Running a script from the project's `package.json`, and the formatter it has set up |
| `approve-changes` | Letting an agent approve uncertain changes. Otherwise a person decides. |
| `approve-baselines` | Letting an agent approve visual baselines |
| `delete` | Letting an agent delete workflows and designs. You can always do so in the dashboard, and there projects too. |

A language model is optional and off. If you turn it on, you choose separately whether
design facts, screenshots and source code may be sent to it, and what a run may cost.

## Settings

`trueframe.config.json` in your app holds what everyone who works on it should have:

```json
{
  "$schema": "./node_modules/trueframe/schemas/config.schema.json",
  "port": 4777,
  "browser": { "colorScheme": "light" },
  "criteria": { "maxVisibleDifferencePercent": 0.5 },
  "permissions": ["write", "run"]
}
```

The dashboard changes everything else, and shows what the file fixes. A file can only ask
for permissions: each person allows them once, on their own machine.
[All settings, folders and variables](docs/configuration.md)

## From the sources

Needs pnpm and Rust too.

```sh
pnpm install
pnpm build:core                                    # the Rust core
npx playwright install --only-shell chromium
pnpm build:dashboard
node apps/cli/src/main.ts doctor                   # says what is missing
```

Then `node /path/to/trueframe/apps/cli/src/main.ts dashboard`, run inside your app, does
what `npx trueframe dashboard` does. Run in the folder of the sources, it asks for your project. The sources also read a `.env` file in their own folder.

## More

- [Settings, folders and agents](docs/configuration.md)
- [How a comparison is judged](docs/visual-testing.md)
- [Notes, prototypes and animations](docs/prototypes.md)
- [What is built, what was verified, and known limits](docs/status.md)
- [The extension for editors](apps/vscode/README.md)
- [How the code is organised, and how to work on it](docs/development.md)
- [Benchmarks](benchmarks/README.md)
