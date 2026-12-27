# Working on PixelForge

Rust does what must be exact and fast: parsing designs, geometry, CSS translation and
image comparison. TypeScript does the rest and starts the core as a child process, which
answers JSON lines. TypeScript runs directly on Node, so only the dashboard, the Figma
plugin and the installable package have a build.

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
packages/visual-testing     pairs nodes with elements; findings, verdicts, baselines
packages/project-analyzer   stack, components, tokens, matching
packages/code-generator     a design as React, Vue, Svelte or HTML
packages/agent-workflows    plans, file changes with rollback, dev servers, correction
packages/agent-runtime      the loop, limits and checks around a model
packages/platform           settings, and every tool, for all apps below

apps/mcp-server   apps/api   apps/dashboard   apps/figma-plugin   apps/cli
```

A new tool goes in `packages/platform/src/tools.ts`. It then exists in the MCP server and
the API. Run `pnpm schemas` afterwards.

## Checks

```sh
pnpm typecheck
pnpm test                          # needs the core and Chromium
pnpm test:rust
pnpm lint:rust
pnpm lint:dashboard                # oxlint and oxfmt; pnpm format:dashboard rewrites the files
pnpm bench                         # see benchmarks/README.md
node scripts/package.ts --check    # builds the package, installs it in an empty folder and uses it
```

The tests imitate Figma and the model provider with local servers, so they need no
accounts. They prove PixelForge's side only. `.github/workflows/ci.yml` runs the same
checks on Linux and macOS.

## Rules worth knowing

- Facts, inferences and warnings stay separate. A property that cannot be translated is
  reported, never dropped.
- No metric is improved by shifting or resizing an image.
- Text from a design is untrusted. `tests/security.test.ts` holds a hostile design; extend
  it when design content reaches a new place.
