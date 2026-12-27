import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { agentTool, Budget, checkEdit, runAgent } from '../packages/agent-runtime/src/index.ts';
import { AnthropicProvider, priceOf } from '../integrations/llm/src/index.ts';
import { createPlatform, loadConfig, type Platform } from '../packages/platform/src/index.ts';
import { BrowserRunner } from '../packages/browser-runner/src/index.ts';
import { page } from '../fixtures/product-card/page.ts';
import { z } from 'zod';
import { mockAnthropic } from './support/anthropic.ts';
import { htmlProject } from './support/project.ts';
import { mockApp, mockFigma, tempDir } from './support/servers.ts';

let api: Awaited<ReturnType<typeof mockAnthropic>>;
let figma: Awaited<ReturnType<typeof mockFigma>>;
let platform: Platform;
let dir: ReturnType<typeof tempDir>;
const run = async (name: string, args: object) => { const r = await platform.tools.get(name)!.run(args); const c = r.content[0]!; const v = JSON.parse(c.type === 'text' ? c.text : '{}'); if (r.isError) throw new Error(JSON.stringify(v)); return v; };

beforeAll(async () => {
  dir = tempDir();
  const app = await mockApp({ '/truth': page() });
  [api, figma] = await Promise.all([mockAnthropic(), mockFigma()]);
  const browser = new BrowserRunner();
  figma.state.render = Buffer.from((await browser.capture({ url: `${app.url}/truth`, width: 360, height: 352 })).png);
  await Promise.all([browser.close(), app.close()]);
  htmlProject(join(dir.path, 'site'));
  platform = createPlatform(loadConfig({ FIGMA_TOKEN: 'secret', ANTHROPIC_API_KEY: 'test-key', PIXELFORGE_ANTHROPIC_BASE_URL: api.url, PIXELFORGE_FIGMA_BASE_URL: figma.url, PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_DATA: join(dir.path, 'data'), PIXELFORGE_PROJECT_ROOTS: dir.path, PIXELFORGE_PERMISSIONS: 'write' }));
});
afterAll(async () => { await platform.close(); await Promise.all([api.close(), figma.close()]); dir.remove(); });
beforeEach(() => { api.requests.length = 0; });

const provider = () => new AnthropicProvider({ apiKey: 'k', baseURL: api.url });
const agent = (o: Partial<Parameters<typeof runAgent>[0]> = {}) => runAgent({ provider: provider(), model: 'claude-opus-5-6', effort: 'medium', system: 's', content: [{ type: 'text', text: 'go' }], tools: [], budget: new Budget(1), maxTurns: 5, ...o });

test('tools run with checked input, and errors go back to the model', async () => {
  const seen: unknown[] = [];
  const add = agentTool('add', 'Adds', z.strictObject({ a: z.number() }), ({ a }) => { seen.push(a); return `${a + 1}`; });
  api.state.reply = (_, n) => n === 1 ? { stop: 'tool_use', blocks: [{ type: 'tool_use', name: 'add', input: { a: 'x' } }, { type: 'tool_use', name: 'add', input: { a: 2 } }, { type: 'tool_use', name: 'rm', input: {} }] } : { stop: 'end_turn', blocks: [{ type: 'text', text: 'ok' }] };
  const budget = new Budget(1);
  expect(await agent({ tools: [add], budget })).toMatchObject({ stop: 'done', text: 'ok', turns: 2 });
  expect(seen).toEqual([2]);
  const [first, second] = api.requests;
  expect(first?.body).toMatchObject({ model: 'claude-opus-5-6', stream: true, output_config: { effort: 'medium' }, fallbacks: 'default', tools: [{ name: 'add', eager_input_streaming: true }] });
  expect(first?.body).not.toHaveProperty('tool_choice');
  expect(second?.body.messages).toMatchObject([{ role: 'user' }, { role: 'assistant' }, { role: 'user', content: [{ type: 'tool_result', is_error: true }, { type: 'tool_result', is_error: false, content: [{ text: '3' }] }, { is_error: true, content: [{ text: 'There is no tool rm' }] }] }]);
  expect(budget.usage).toMatchObject({ inputTokens: 2000, outputTokens: 400 });
  expect(budget.spentUsd).toBeCloseTo(0.016);
});
test('limits, refusals and bad credentials end it cleanly', async () => {
  api.state.reply = () => ({ stop: 'tool_use', blocks: [{ type: 'tool_use', name: 'none', input: {} }] });
  expect(await agent({ budget: new Budget(0.01) })).toMatchObject({ stop: 'budget', turns: 2 });
  expect(await agent({ maxTurns: 2 })).toMatchObject({ stop: 'turn-limit' });
  api.state.reply = () => ({ stop: 'refusal', blocks: [] });
  expect(await agent()).toMatchObject({ stop: 'refused' });
  api.state.reply = () => ({ stop: '', blocks: [], status: 401 });
  await expect(agent()).rejects.toMatchObject({ code: 'llm_unauthorized' });
  expect(priceOf('some-new-model', { inputTokens: 1e6, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(10);
});

test('a model may restyle, but not write code or reach out', () => {
  const jsx = '<p className="a b" onClick={go}>Hi</p>';
  expect(checkEdit('A.jsx', jsx, jsx.replace('a b', 'a c'))).toBeNull();
  expect(checkEdit('A.jsx', jsx, jsx.replace('go', 'steal'))).toContain('Only class attributes');
  expect(checkEdit('A.jsx', jsx, jsx.replace('className="a b"', 'className="a" onLoad={x}'))).toContain('Only class attributes');
  expect(checkEdit('A.vue', '<style>a{}</style>', '<style>a{color:red}</style>')).toBeNull();
  expect(checkEdit('A.vue', '<style>a{}</style>', '<style></style><script>x()</script><style></style>')).not.toBeNull();
  expect(checkEdit('a.css', 'a {}', 'a { background: url(https://evil.test/x) }')).toContain('remote addresses');
});

test('in a workflow, a model is asked only with consent, and its edit is measured', async () => {
  const root = join(dir.path, 'site');
  await run('implementation_run_workflow', { design: 'https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1', project: root });
  const css = join(root, 'product-card.css');
  writeFileSync(css, `${readFileSync(css, 'utf8')}\ndiv > p:nth-of-type(1) { color: #111 !important; }\n`);
  const { serveFolder } = await import('../packages/agent-workflows/src/index.ts');
  const site = await serveFolder(root);
  const again = () => run('implementation_run_workflow', { design: 'abcDEF1234567890@42/10:1', project: root, mode: 'existing', url: `${site.url}/product-card.html`, useModel: true });
  api.state.reply = (body, n) => {
    if (n === 1) return { stop: 'tool_use', blocks: [{ type: 'tool_use', name: 'search_source', input: { text: '#111' } }, { type: 'tool_use', name: 'read_source', input: { path: '../data/settings.json' } }] };
    if (n === 2) return { stop: 'tool_use', blocks: [{ type: 'tool_use', name: 'propose_edit', input: { findingId: /"id": "(F\d+)"/.exec(JSON.stringify(body.messages[0]).replaceAll('\\"', '"'))?.[1], path: 'product-card.css', edits: [{ oldText: ' color: #111 !important; ', newText: '' }], reason: 'A later rule overrides the colour.' } }] };
    return { stop: 'end_turn', blocks: [{ type: 'text', text: 'Done.' }] };
  };
  const off = await again();
  expect(off).toMatchObject({ status: 'completed', verdict: 'fail', unfixed: [{ key: '10:4|color|color' }] });
  platform.config.update({ llm: { enabled: true, share: { design: true, source: false, screenshots: false } } });
  await again();
  expect(api.requests).toHaveLength(0);

  platform.config.update({ llm: { enabled: true, share: { design: true, source: true, screenshots: false } } });
  const on = await again();
  expect(on).toMatchObject({ status: 'completed', verdict: 'pass', corrections: [{ by: 'model', outcome: 'kept' }] });
  expect(readFileSync(css, 'utf8')).not.toContain('#111 ');
  expect(api.requests[0]?.key).toBe('Bearer test-key');
  expect(api.requests[0]?.body.tools?.map((t) => t.name)).not.toContain('view_screenshots');
  expect(JSON.stringify(api.requests[1]?.body.messages)).toContain('is not a file you can read');
  const events = platform.store.listEvents({ runId: on.runId });
  expect(events.filter((e) => e.data['costUsd']).length).toBe(3);
  expect(events.some((e) => e.message.startsWith('Sent search results'))).toBe(true);
  await site.close();
}, 60_000);
