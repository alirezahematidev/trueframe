import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { FigmaClient, normalizeNodeId, parseFigmaUrl } from '../integrations/figma-rest/src/index.ts';
import { mockFigma } from './support/servers.ts';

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
