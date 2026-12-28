# The Figma plugin

It sends the selected frame to PixelForge on the same computer, with its variables, which
Figma's REST API gives to Enterprise plans only, and its animations, which that API does not
give at all.

1. Run `pnpm build:plugin`. An installed package already contains it, in `figma-plugin/`.
2. In the Figma desktop app: Plugins, Development, Import plugin from manifest, and choose
   `apps/figma-plugin/manifest.json`.
3. Run `pixelforge dashboard`. The plugin only looks for it on port 4777.
4. Copy the plugin key from **Settings → Figma** in the dashboard into the plugin window.
5. Select a frame and send it. Then open it in PixelForge by its usual Figma link.

It cannot be published in Figma's plugin library as it is: it uses the private plugin API
to learn which file it is in, and it talks to a local address. If Figma does not say which
file it is, PixelForge matches a snapshot by file name and layer instead.
