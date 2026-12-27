# Status

All ten milestones are built. This page says how far each was verified.

| Milestone | Verified by |
| --- | --- |
| 1 Figma ingestion | One real file through api.figma.com, and tests against an imitation of it. Reading variables was only tested against the imitation, as it needs an Enterprise plan. |
| 2 Design intelligence | The same real frame, and the benchmark designs |
| 3 Visual intelligence | Reference renders, asset export and regions on the real frame. Images are not compared across designs. |
| 4 Visual testing | Seeded mistakes, and the real frame |
| 5 Project intelligence | Sample projects. Components are matched by name, props and use, not by appearance. |
| 6 MCP server | A whole session through the protocol only |
| 7 Implementation | Complete runs in real Vite projects with React, Vue and Svelte, in new Next.js, Nuxt and SvelteKit apps, and in plain HTML |
| 8 Correction | Seeded mistakes in CSS, CSS Modules and Tailwind, including fixes that must be undone |
| 9 Dashboard | A whole session in a real browser |
| 10 Hardening | Security tests, benchmarks, and the installed package used from an empty folder on macOS |

`pixelforge test`, for visual regression tests in CI, was verified on macOS only.

## Not verified

- **The Figma plugin inside Figma.** It was tested with its real window and a real server,
  but an imitation of Figma's plugin API.
- **The language model with a real account.** It was tested against an imitation.
- **The CI workflow.** It has not run on GitHub yet, so Linux is untested too.
- **Angular.** Such projects are recognised, but no code is generated for them;
  PixelForge says so.
- **Windows.** Not supported by the package.

## Not built

- LPIPS, a learned measure of similarity. The other metrics do not depend on it.
- Several cooperating models. Reading, planning, generating and checking are fixed steps.
  A model is only asked for corrections that the rules cannot make.
- Tailwind configurations that must be executed to be understood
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
- File changes stay inside the project, cannot follow links out of it, and cannot touch
  `.git`, `.env`, `node_modules` or lockfiles.
- Only scripts already in `package.json` can be run, by name, and without your keys.
- Pages are captured from this machine only, unless a host is allowed.
- The dashboard listens on this machine only, needs its sign-in link, and refuses requests
  from other sites.
- Text from a design cannot become code in what is generated. Agents and models are told
  that it is data. For them that is guidance, not a guarantee.
