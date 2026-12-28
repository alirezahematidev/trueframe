import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DesignSource } from '../../packages/design-source/src/index.ts';
import type { Store } from '../../packages/storage/src/index.ts';
import { findComponents, findTokens, inspectProject, ProjectFiles } from '../../packages/project-analyzer/src/index.ts';
import { generate, type GenerateInput } from '../../packages/code-generator/src/index.ts';

const inter = fileURLToPath(new URL('../../node_modules/@fontsource/inter/files/', import.meta.url));
export const FONT_CSS = `@font-face { font-family: Inter; font-weight: 400; src: url(./fonts/inter-latin-400-normal.woff2); }\n@font-face { font-family: Inter; font-weight: 700; src: url(./fonts/inter-latin-700-normal.woff2); }\n`;

export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content); }
}
/** A plain HTML site that has the Inter font. */
export function htmlProject(root: string, extra: Record<string, string> = {}): void {
  writeFiles(root, { 'index.html': '<!doctype html><title>Site</title><link rel="stylesheet" href="./site.css"><p>Home</p>', 'site.css': FONT_CSS, ...extra });
  mkdirSync(join(root, 'fonts'), { recursive: true });
  for (const w of [400, 700]) copyFileSync(`${inter}inter-latin-${w}-normal.woff2`, join(root, `fonts/inter-latin-${w}-normal.woff2`));
}
export async function generateFor(o: { root: string; designs: DesignSource; designId: string; nodeId: string; store?: Store } & Partial<GenerateInput>) {
  const files = new ProjectFiles(o.root);
  const graph = await o.designs.graph(o.designId);
  return generate({ graph, files, profile: inspectProject(files), components: findComponents(files).components, tokens: findTokens(files), tokenReport: await graph.tokens(o.nodeId), fileKey: 'FILE', links: new Map(), exportAssets: async () => new Map(), ...o });
}
