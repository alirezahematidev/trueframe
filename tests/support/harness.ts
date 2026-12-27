import { page } from '../../fixtures/product-card/page.ts';
import { FigmaClient } from '../../integrations/figma-rest/src/index.ts';
import { BrowserRunner } from '../../packages/browser-runner/src/index.ts';
import { CoreClient } from '../../packages/core-client/src/index.ts';
import { DesignSource } from '../../packages/design-source/src/index.ts';
import { Store } from '../../packages/storage/src/index.ts';
import { VisualTester, type Finding } from '../../packages/visual-testing/src/index.ts';
import { mockApp, mockFigma, tempDir } from './servers.ts';

/** Everything needed to compare variants of the product card with its design. */
export async function visualHarness() {
  const dir = tempDir();
  const core = new CoreClient();
  const store = new Store(dir.path);
  const browser = new BrowserRunner();
  const [figma, app] = await Promise.all([mockFigma(), mockApp({ '/truth': page() })]);
  const designs = new DesignSource({ core, store, rest: new FigmaClient({ token: 'secret', baseUrl: figma.url, extraAssetHosts: [figma.host] }) });
  const tester = new VisualTester({ core, store, designs, browser });
  const [design, truth] = await Promise.all([
    designs.open('https://www.figma.com/design/abcDEF1234567890/Shop?node-id=10-1'),
    browser.capture({ url: `${app.url}/truth`, width: 360, height: 352 }),
  ]);
  figma.state.render = Buffer.from(truth.png);
  let n = 0;
  return {
    core, store, browser, figma, app, tester, designs,
    async check(o: Parameters<typeof page>[0], sessionId?: string) {
      const path = `/p${n++}`;
      app.pages[path] = page(o);
      return (await tester.compareFrame({ designId: design.id, nodeId: '10:1', capture: { url: app.url + path }, sessionId })).report;
    },
    async close() {
      core.close();
      await Promise.all([browser.close(), figma.close(), app.close()]);
      store.close();
      dir.remove();
    },
  };
}
export const brief = (f: Finding[]) => f.map((x) => `${x.nodeId} ${x.category} ${x.property}`);
