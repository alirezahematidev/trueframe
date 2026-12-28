import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { connectClaude, listAgents, reconnectAgents } from '../packages/platform/src/agents.ts';
import { rememberProject } from '../packages/platform/src/home.ts';
import { tempDir } from './support/servers.ts';

const cli = fileURLToPath(new URL('../apps/cli/src/main.ts', import.meta.url));
let dir: ReturnType<typeof tempDir>;
beforeAll(() => { dir = tempDir(); });
afterAll(() => dir.remove());
const until = async <T>(f: () => T | undefined | false, ms = 15_000): Promise<T> => { for (const end = Date.now() + ms; Date.now() < end;) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error('It did not happen'); };

/** An app, and an agent that works in it. */
async function agent(name: string, from = '') {
  const [app, home] = [join(dir.path, name), join(dir.path, `${name}-home`)];
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name, devDependencies: { pixelforge: '1' } }));
  const c = new Client({ name: 'test-agent', version: '1' });
  let changes = 0;
  c.setNotificationHandler(ToolListChangedNotificationSchema, () => { changes++; });
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], stderr: 'ignore', cwd: dir.path, env: { PATH: process.env['PATH'] ?? '', HOME: join(dir.path, 'no-home'), PIXELFORGE_HOME: home, PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_TOOLS: 'all', CLAUDE_PROJECT_DIR: from || app } });
  await c.connect(transport);
  const where = { home, root: app, dataDir: join(app, '.pixelforge') };
  return { c, app, home, where, me: () => listAgents(where)[0], changes: () => changes, inspect: () => c.callTool({ name: 'project_inspect', arguments: { project: app } }) };
}

describe.concurrent('an agent stays connected', () => {
  test('its server starts anew when asked, with the settings of the app as they are then', async ({ expect, onTestFinished }) => {
    const a = await agent('asked');
    onTestFinished(() => a.c.close());
    expect(a.me()).toMatchObject({ client: 'test-agent', state: 'ready', root: expect.stringMatching(/asked$/), cwd: a.app, error: null });
    const before = a.me()!.connectedAt;
    expect((await a.inspect()).isError).toBeFalsy();
    expect(reconnectAgents(a.where)).toHaveLength(1);
    // What the agent asks for in between is answered, not lost.
    const answers = await Promise.all(Array.from({ length: 5 }, async (_, i) => { await new Promise((r) => setTimeout(r, i * 200)); return a.inspect(); }));
    expect(answers.map((r) => !r.isError)).toEqual([true, true, true, true, true]);
    await until(() => a.me()?.state === 'ready' && a.me()?.connectedAt !== before);
    await until(() => a.changes() > 0);
    expect((await a.c.listTools()).tools.length).toBeGreaterThan(55);
    // Another app's dashboard neither sees nor disturbs it.
    expect(listAgents({ home: a.home, root: join(dir.path, 'other'), dataDir: join(dir.path, 'other/.pixelforge') })).toEqual([]);
  });

  test('a server that stops is replaced, and a mistake in the settings is explained until it is corrected', async ({ expect, onTestFinished }) => {
    const a = await agent('stopped');
    onTestFinished(() => a.c.close());
    writeFileSync(join(a.app, 'pixelforge.config.json'), '{ "prot": 1 }');
    reconnectAgents(a.where);
    await until(() => a.me()?.state === 'failed');
    await expect(a.inspect()).rejects.toThrow(/pixelforge\.config\.json[\s\S]*prot/);
    writeFileSync(join(a.app, 'pixelforge.config.json'), '{ "port": 4999 }');
    // The first try may meet the server that is just failing.
    const r = await a.inspect().catch(() => a.inspect());
    expect(r.isError).toBeFalsy();
    expect(a.me()).toMatchObject({ state: 'ready', error: null });
    // Several servers start one after the other, which takes long on a busy machine.
  }, 90_000);

  test('one that works above the project follows the choice made in the dashboard', async ({ expect, onTestFinished }) => {
    const a = await agent('folder/below', join(dir.path, 'folder'));
    onTestFinished(() => a.c.close());
    // It belongs to no project yet. Whoever opens one below it reaches it.
    expect(a.me()).toMatchObject({ root: null, dataDir: a.home });
    rememberProject(a.home, { root: a.app, name: null, framework: null });
    expect(reconnectAgents(a.where)).toHaveLength(1);
    await until(() => a.me()?.root?.endsWith('below'));
    await until(() => a.me()?.state === 'ready');
    expect((await a.inspect()).isError).toBeFalsy();
    expect(existsSync(join(a.app, '.pixelforge/pixelforge.db'))).toBe(true);
    expect(existsSync(join(a.home, 'pixelforge.db'))).toBe(true);
  });

  test('nothing is left behind when the agent leaves', async ({ expect }) => {
    const a = await agent('leaves');
    await a.c.close();
    await until(() => readdirSync(join(a.home, 'agents')).length === 0);
    expect(listAgents(a.where)).toEqual([]);
  });
});

test('Claude Code is told about PixelForge once, and nothing else in its file changes', () => {
  const app = join(dir.path, 'claude');
  const env = { HOME: join(dir.path, 'claude-home') };
  mkdirSync(join(app, 'node_modules/pixelforge'), { recursive: true });
  mkdirSync(env.HOME);
  const file = join(app, '.mcp.json');
  expect(connectClaude(app, { write: true, env })).toEqual({ state: 'not-installed', file });
  writeFileSync(join(app, 'node_modules/pixelforge/package.json'), '{}');
  expect(connectClaude(app, { write: false, env })).toEqual({ state: 'available', file });
  expect(existsSync(file)).toBe(false);
  writeFileSync(file, '{\n\t"mcpServers": { "other": { "command": "x" } },\n\t"more": 1\n}');
  expect(connectClaude(app, { write: true, env })).toEqual({ state: 'added', file });
  const text = readFileSync(file, 'utf8');
  expect(JSON.parse(text)).toEqual({ mcpServers: { other: { command: 'x' }, pixelforge: { type: 'stdio', command: 'npx', args: ['--no', '--', 'pixelforge', 'mcp'] } }, more: 1 });
  expect(text).toMatch(/^\{\n\t"mcpServers"/);
  expect(connectClaude(app, { write: true, env })).toEqual({ state: 'present', file });
  expect(readFileSync(file, 'utf8')).toBe(text);
  // Broken by someone else: left alone.
  writeFileSync(file, '{ oops');
  expect(connectClaude(app, { write: true, env })).toEqual({ state: 'unreadable', file });
  expect(readFileSync(file, 'utf8')).toBe('{ oops');
  // Known to Claude Code from elsewhere.
  writeFileSync(file, '{}');
  writeFileSync(join(env.HOME, '.claude.json'), JSON.stringify({ projects: { [app]: { mcpServers: { pixelforge: {} } } } }));
  expect(connectClaude(app, { write: true, env })).toMatchObject({ state: 'present', file: expect.stringContaining('.claude.json') });
  expect(readFileSync(file, 'utf8')).toBe('{}');
});
