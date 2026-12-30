# Status

All ten milestones are built. This page says how far each was verified.

| Milestone | Verified by |
| --- | --- |
| 1 Figma ingestion | One real file through api.figma.com, and tests against an imitation of it. Reading variables was only tested against the imitation, as it needs an Enterprise plan. |
| 2 Design intelligence | The same real frame, and the benchmark designs |
| 3 Visual intelligence | Reference renders, asset export and regions on the real frame. Images are not compared across designs. |
| 4 Visual testing | Seeded mistakes, and the real frame |
| 5 Project intelligence | Sample projects. Components are matched by name, props and use, or as linked by hand. Look-alikes were found in a real React app of the tests; which component drew an element was also read in new Next.js, Vue and Svelte apps. Props are read from the types of the project itself. Of packages, only web components that ship a `custom-elements.json` are read. |
| 6 MCP server | A whole session through the protocol only |
| 7 Implementation | Complete runs in real Vite projects with React, Vue and Svelte, in new Next.js, Nuxt and SvelteKit apps, in plain HTML, and in a copy of a real Next.js repository with a design system of web components. There, the code passed the type check and format check of the repository, and 4.6% of the pixels differed visibly, mostly where the library itself draws something else than its Figma file. |
| 8 Correction | Seeded mistakes in CSS, CSS Modules and Tailwind, including fixes that must be undone |
| 9 Dashboard | A whole session in a real browser, and changes by an agent and an editor that open pages show by themselves |
| 10 Hardening | Security tests, benchmarks, and the installed packages used from an empty app on macOS (Apple silicon) |

`trueframe test`, for visual regression tests in CI, was verified on macOS only.

Notes, prototypes and animations came later. Reading interactions and naming variables were
verified on the real frame, which has two hover states and 86 variables that got their names from
the desktop app. The generated code, its check in a browser and the player were verified with a
frame made for the tests, where seeded mistakes were found. The player was also tried on the real frame.

Telling the device from the design was verified with screens made for the tests, built and
compared in a real browser, and on the real frame. There the status bar was also found with all
names removed, and the screen was also found with a phone drawn around it. It is inferred, so
a part that is drawn in an unusual way can be missed.

Reading a link, finding the code and checking a component came last. They were tried with a real
sheet of 34 examples and the running Next.js app it belongs to. The file that implements it came
first of all, and the component that the page still showed came second. Of 122 checks of one state,
120 passed, and both differences were real. In the tests, the same is done with an invented sheet,
and nine seeded mistakes are found and nothing else.

Watching an agent was verified with an agent made for the tests, which reads a link, changes
files and checks them, in a process of its own. The dashboard was open in a real browser and
followed it, also after the server of the agent was started again in the middle.

## Not verified

- **Finding the code in other apps.** One real app and one of the tests say little about how often
  the right file comes first. It is a search, and the agent is told to read before it decides.
- **What agents make of it.** The tools were called through the protocol, not judged by how well an
  agent does with them over many designs.
- **Watching a real agent through a whole feature.** How often it says where it is, is up to the
  agent. What its tools do is recorded either way.
- **Finding a component by what it is made of, in other apps.** Beside the tests, it ran on one
  real handover sheet (40 examples in 7 boards) and one real page with 20 product cards, opened
  as a phone. The card, its heart button and its price were paired with the right elements, each
  pair checked by eye in the pictures. 37 examples were not compared, each with its reason. On
  the way there, pieces were paired with the wrong element several times, which is why a piece
  is now only compared where its component has it. One page says little about others.
- **Mock-up files of others.** The phones around the screens of the tests were drawn for the
  tests, as such files usually have them.
- **Notes and animations of a real file.** The real frame has none. Both were tested with
  answers as Figma documents them.
- **Where Figma's own player opens an overlay**, and the exact numbers of its named curves.
  Figma does not publish them.
- **The Figma plugin inside Figma.** It was tested with its real window and a real server,
  but an imitation of Figma's plugin API.
- **The language model with a real account.** It was tested against an imitation.
- **The extension.** It was installed in VS Code 1.151 and Cursor on one Mac, each with an empty profile. An
  imitated agent was started with the entry that the extension had written with the real Claude Code. The panel
  opened at its work, and links to a second design, the theme and the clipboard were tried in VS Code. Not tried:
  a real conversation, the agents of Cursor and VS Code themselves, Linux, and windows that work on another computer.
- **The CI and release workflows.** CI ran on GitHub. On Linux, five tests failed for two
  reasons that lay in the tests: four drew their picture of the design with a browser that was
  started otherwise than the one that captures, which on Linux gives other pixels for the same
  words, and one took a long address in a text field for something that does not fit. Both were
  changed, on a Mac: whether Linux agrees shows in the next run. The release workflow has not
  run, and nothing was published to npm. The way files are watched on Linux was only tested on
  macOS.
- **Figma's real limits.** Staying below them, waiting and refusals were tested against an
  imitation that answers as Figma documents it.
- **Reconnecting inside Claude Code.** It was tested through the protocol, with a client that
  behaves as Claude Code documents it.
- **Angular.** Such projects are recognised, but no code is generated for them;
  Trueframe says so.
- **Windows.** Not supported by the package.

## Finding components by appearance

- It only suggests. A person or their agent has to link a component.
- It needs the development server of a React, Vue or Svelte app. Production builds do not say
  which component drew what. Only components on the given pages can be found.
- A component that draws several elements side by side has no look of its own, so it is not found.
- React does not say in which file a component is. If two have the same name, both are listed.
- The score only ranks what is alike. What is the same and what differs is listed with it.

## Not built

- React, Vue and Svelte components of packages. Only components in the project itself are found,
  which includes a wrapper of its own around one.
- LPIPS, a learned measure of similarity. The other metrics do not depend on it.
- Several cooperating models. Reading, planning, generating and checking are fixed steps.
  A model is only asked for corrections that the rules cannot make.
- Tailwind configurations that must be executed to be understood
- Conditions, variables and videos of prototypes, and delays that lead to another screen
- Interaction states, animations and responsive layouts that the design does not show.
  They are listed as uncertain, not invented.

## Tools with another name than in the specification

| Specified | Here |
| --- | --- |
| `figma_get_frame_screenshot`, `visual_capture_reference` | `figma_get_node_screenshot` |
| `implementation_capture_screenshot` | `visual_capture_implementation` |
| `implementation_compare_screenshot` | `visual_compare_frame` |

`visual_approve_baseline` needs `visual_propose_baseline` first, so nothing becomes a
baseline without a second step.

## Safeguards

- The Figma token goes to api.figma.com only: not to asset hosts, projects, pages or the
  dashboard's browser. Keys are stored in a file only you can read.
- Writing files, running scripts and approving are off until permitted.
- A run replaces a file only if an earlier run for the same design wrote it and nobody has
  changed it since.
- File changes stay inside the project, cannot follow links out of it, and cannot touch
  `.git`, `.env`, `node_modules` or lockfiles.
- Only scripts already in `package.json` can be run, by name, and the formatter that the project
  has set up. Neither gets your keys.
- Pages are captured from this machine only, unless a host is allowed.
- The dashboard listens on this machine only, needs its sign-in link, and refuses requests
  from other sites.
- Text from a design cannot become code in what is generated. Agents and models are told
  that it is data. For them that is guidance, not a guarantee.
