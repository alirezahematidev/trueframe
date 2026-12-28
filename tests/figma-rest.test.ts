import { existsSync, readFileSync, statSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { FigmaClient, FigmaLimiter, normalizeNodeId, parseFigmaUrl, PLAN_LIMITS } from '../integrations/figma-rest/src/index.ts';
import { mockFigma, tempDir } from './support/servers.ts';

const KEY = 'abcDEF1234567890';

describe('parseFigmaUrl', () => {
  test.each([
    [`https://www.figma.com/design/${KEY}/My-File?node-id=1-2&t=x`, { fileKey: KEY, nodeId: '1:2', kind: 'design', fileName: 'My File', otherParams: { t: 'x' } }],
    [`https://figma.com/file/${KEY}`, { fileKey: KEY, nodeId: null, kind: 'file', fileName: null }],
    [`https://www.figma.com/file/${KEY}/N?node-id=1%3A2`, { nodeId: '1:2' }],
    [`https://www.figma.com/design/${KEY}/branch/BRANCHkey123/N?node-id=5-6`, { fileKey: 'BRANCHkey123', mainFileKey: KEY, nodeId: '5:6', fileName: 'N' }],
    [`https://www.figma.com/design/${KEY}/%DA%A9%D9%81%D8%B4?version-id=99`, { fileName: 'کفش', versionId: '99' }],
    [`https://www.figma.com/embed?embed_host=x&url=${encodeURIComponent(`https://www.figma.com/design/${KEY}/N?node-id=3-4`)}`, { fileKey: KEY, nodeId: '3:4' }],
  ])('%s', (url, want) => expect(parseFigmaUrl(url)).toMatchObject(want));

  test.each([
    'nonsense', `http://www.figma.com/design/${KEY}`, `https://figma.com.evil.test/design/${KEY}`, `https://evilfigma.com/design/${KEY}`,
    `https://user@figma.com/design/${KEY}`, 'https://www.figma.com/design/../../etc', `https://www.figma.com/make/${KEY}`,
    `https://www.figma.com/community/file/${KEY}`, `https://www.figma.com/design/${KEY}/N?node-id=abc`,
  ])('rejects %s', (url) => expect(() => parseFigmaUrl(url)).toThrow());

  test('node IDs', () => {
    expect(normalizeNodeId('12-34')).toBe('12:34');
    expect(normalizeNodeId('I12-34;5-6')).toBe('I12:34;5:6');
    expect(normalizeNodeId('I12:34;5:6')).toBe('I12:34;5:6');
    expect(() => normalizeNodeId('1:2,3:4')).toThrow();
  });
});

describe('FigmaClient', () => {
  let figma: Awaited<ReturnType<typeof mockFigma>>;
  beforeAll(async () => { figma = await mockFigma(); });
  afterAll(() => figma.close());
  beforeEach(() => { figma.requests.length = 0; });
  const client = (o = {}) => new FigmaClient({ token: 'secret', baseUrl: figma.url, extraAssetHosts: [figma.host], ...o });

  test('identical requests in flight are sent once', async () => {
    const c = client();
    await Promise.all([c.getNodes(KEY, ['10:1']), c.getNodes(KEY, ['10:1']), c.getNodes(KEY, ['10:1'])]);
    expect(figma.count('/nodes')).toBe(1);
    expect(figma.requests[0]?.query.get('geometry')).toBe('paths');
  });
  test('waits as long as Figma asks, then retries', async () => {
    figma.intercept.push((_, res) => figma.json(res, 429, { err: 'Rate limit' }, { 'retry-after': '1' }));
    const t = performance.now();
    expect((await client().getFileHead(KEY)).version).toBe('42');
    expect(performance.now() - t).toBeGreaterThan(950);
  });
  test('gives up at once when the wait is unreasonable', async () => {
    figma.intercept.push((_, res) => figma.json(res, 429, { err: 'Rate limit' }, { 'retry-after': '400000', 'x-figma-rate-limit-type': 'low' }));
    await expect(client().getFileHead(KEY)).rejects.toMatchObject({ code: 'figma_rate_limited', hint: expect.stringContaining('seat') });
    expect(figma.requests).toHaveLength(1);
  });
  test('server errors are retried, client errors are not', async () => {
    figma.intercept.push((_, res) => figma.json(res, 502, {}));
    await client().getFileHead(KEY);
    expect(figma.requests).toHaveLength(2);
    await expect(client().getFileHead('zzzzzzzzzzzz')).rejects.toMatchObject({ code: 'figma_not_found' });
    expect(figma.requests).toHaveLength(3);
  });
  test('falls back when the token may not read metadata', async () => {
    figma.intercept.push((_, res) => figma.json(res, 403, { err: 'Invalid scope' }));
    expect(await client().getFileHead(KEY)).toMatchObject({ name: 'Shop', version: '42' });
    expect(figma.requests[1]?.query.get('depth')).toBe('1');
  });
  test('a bad token is explained and never echoed', async () => {
    const e = await client({ token: 'figd_topsecret' }).getFileHead(KEY).catch((x: Error) => x);
    expect(e).toMatchObject({ code: 'figma_unauthorized' });
    expect(JSON.stringify([String(e), e])).not.toContain('topsecret');
  });
  test('assets come only from known hosts, without the token', async () => {
    figma.state.render = Buffer.from('png');
    await client().download(`${figma.url}/render.png`);
    expect(figma.requests[0]?.token).toBeUndefined();
    await expect(client().download('https://evil.test/x.png')).rejects.toMatchObject({ code: 'blocked_host' });
    await expect(client().download('http://s3.amazonaws.com/x.png')).rejects.toMatchObject({ code: 'blocked_host' });
  });
});

describe('rate limits', () => {
  let figma: Awaited<ReturnType<typeof mockFigma>>;
  let dir: ReturnType<typeof tempDir>;
  beforeAll(async () => { figma = await mockFigma(); dir = tempDir(); });
  afterAll(async () => { await figma.close(); dir.remove(); });
  beforeEach(() => { figma.requests.length = 0; });
  const shared = (name: string) => new FigmaLimiter({ path: `${dir.path}/${name}.db` });
  // No test waits for a free place; it is told when there is one.
  const client = (limiter: FigmaLimiter, o = {}) => new FigmaClient({ token: 'secret', baseUrl: figma.url, extraAssetHosts: [figma.host], limiter, maxRetryWaitMs: 0, ...o });
  const refused = { code: 'figma_rate_limited' };

  test('no more requests leave than a plan allows, however many are asked for and by however many programs', async () => {
    // Two limiters on one file stand for two processes.
    const [a, b] = [client(shared('budget')), client(shared('budget'))];
    const all = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => (i % 2 ? a : b).getNodes(KEY, [`10:${i}`])));
    expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(PLAN_LIMITS.starter[1]);
    expect(figma.requests).toHaveLength(PLAN_LIMITS.starter[1]);
    const no = all.find((r) => r.status === 'rejected');
    expect(no?.reason).toMatchObject({ ...refused, message: expect.stringMatching(/at most 10 such requests a minute.*room again at \d\d:\d\d:\d\d/) });
    // Another kind of request and another account have their own.
    await a.getFileHead(KEY);
    await expect(client(shared('budget'), { token: 'other' }).getNodes(KEY, ['10:1'])).rejects.toMatchObject({ code: 'figma_unauthorized' });
    expect(a.usage().tiers).toEqual([{ tier: 1, limit: 10, used: 10 }, { tier: 2, limit: 25, used: 0 }, { tier: 3, limit: 50, used: 1 }]);
  });
  test('requests that must wait are spread over the next minutes', () => {
    const l = new FigmaLimiter({ limits: { 1: 2, 2: 2, 3: 2 } });
    const waits = Array.from({ length: 6 }, () => l.take('x', 1, 'f', 600_000).waitMs);
    expect(waits.map((w) => Math.round(w / 61_000))).toEqual([0, 0, 1, 1, 2, 2]);
    // One that would not wait that long leaves no trace.
    expect(l.take('x', 1, 'f', 60_000)).toMatchObject({ taken: false, why: 'budget' });
    expect(Math.round(l.take('x', 1, 'f', 600_000).waitMs / 61_000)).toBe(3);
  });
  test('repeated attempts count too', async () => {
    const l = new FigmaLimiter({ limits: { 1: 2, 2: 2, 3: 2 } });
    for (let i = 0; i < 5; i++) figma.intercept.push((_, res) => figma.json(res, 502, {}));
    await expect(client(l).getNodes(KEY, ['10:1'])).rejects.toMatchObject(refused);
    expect(figma.requests).toHaveLength(2);
    figma.intercept.length = 0;
  });
  test('once Figma asks to wait, no program calls it before that, also after a restart', async () => {
    figma.intercept.push((_, res) => figma.json(res, 429, { err: 'Rate limit' }, { 'retry-after': '400000', 'x-figma-rate-limit-type': 'low', 'x-figma-plan-tier': 'org' }));
    const first = shared('blocked');
    await expect(client(first).getNodes(KEY, ['10:1'])).rejects.toMatchObject({ ...refused, hint: expect.stringContaining('View or Collab') });
    first.close();
    const c = client(shared('blocked'));
    for (let i = 0; i < 3; i++) await expect(c.getNodes(KEY, ['10:1'])).rejects.toMatchObject({ ...refused, message: expect.stringMatching(/not to be called before \d{4}-\d\d-\d\d/) });
    expect(figma.requests).toHaveLength(1);
    expect(c.usage()).toMatchObject({ plan: 'org', seat: 'low', blocked: [{ tier: 1, file: KEY }], tiers: [{ limit: 5 }, { limit: 5 }, { limit: 10 }] });
    // Days of waiting are about one plan. A file on another plan may still be read.
    await expect(c.getNodes('zzzzzzzzzzzz', ['1:1'])).rejects.toMatchObject({ code: 'figma_not_found' });
  });
  test('the shared file holds no token and is for its owner only', () => {
    const file = `${dir.path}/budget.db`;
    for (const f of [file, `${file}-wal`]) if (existsSync(f)) expect(readFileSync(f).toString('latin1')).not.toContain('secret');
    expect(statSync(file).mode & 0o077).toBe(0);
  });
});
