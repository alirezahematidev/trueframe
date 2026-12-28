import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PageTests } from '../packages/agent-workflows/src/index.ts';
import { ConfigFile, createPlatform, loadConfig } from '../packages/platform/src/index.ts';
import { z } from 'zod';

/** What callers may send, as JSON Schema, from the same definitions the tools check their input with. */
export async function schemas(): Promise<Record<string, string>> {
  const data = mkdtempSync(join(tmpdir(), 'pixelforge-schemas-'));
  const p = createPlatform(loadConfig({ PIXELFORGE_DATA: data, PIXELFORGE_FIGMA_DESKTOP: 'off' }, data));
  try {
    const tools = [...p.tools.values()].sort((a, b) => (a.name < b.name ? -1 : 1)).map((t) => {
      const { $schema: _, ...inputSchema } = z.toJSONSchema(z.strictObject(t.shape), { io: 'input' });
      return { name: t.name, description: t.description, changesThings: t.writes, inputSchema };
    });
    const text = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
    return { 'tools.json': text(tools), 'tests.schema.json': text(z.toJSONSchema(PageTests, { io: 'input' })), 'config.schema.json': text(z.toJSONSchema(ConfigFile, { io: 'input' })) };
  } finally { await p.close(); rmSync(data, { recursive: true, force: true }); }
}

export const SCHEMAS = new URL('../schemas/', import.meta.url);
if (import.meta.main) {
  mkdirSync(SCHEMAS, { recursive: true });
  for (const [name, body] of Object.entries(await schemas())) writeFileSync(new URL(name, SCHEMAS), body);
  console.log(`Wrote ${JSON.parse(readFileSync(new URL('tools.json', SCHEMAS), 'utf8')).length} tools, the settings and the page tests to schemas/`);
}
