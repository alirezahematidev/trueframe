import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodesResponse } from '../../fixtures/feature/design.ts';
import { list, type ListOptions } from '../../fixtures/feature/page.ts';
import { BrowserRunner } from '../../packages/browser-runner/src/index.ts';
import { writeFiles } from './project.ts';
import { mockApp, mockFigma, serve, tempDir } from './servers.ts';

/** The sheet that explains the listing tile. */
export const LINK = 'https://www.figma.com/design/abcDEF1234567890/Market?node-id=40-1';
const PHONE = /Mobile/;

/** A shop with a history in git, the design of one of its features, and a site that shows what `pages` says. */
export async function market() {
  const dir = tempDir();
  const shop = join(dir.path, 'market');
  mkdirSync(shop);
  const TILE = `export function ListingTile({ item, sale }) {\n  return <li className="tile"><Photo src={item.photo} />{sale && <Badge>Sale</Badge>}<Heart /><p>{item.title}</p><b>{item.price}</b></li>;\n}\n`;
  writeFiles(shop, {
    'package.json': '{"name":"market","dependencies":{"next":"16","react":"19"}}',
    'src/pages/search.tsx': `import { SearchResults } from '../features/search';\nexport default function Search() { return <SearchResults />; }\n`,
    'src/pages/checkout/[step].tsx': `import { PaymentCard } from '../../features/checkout/PaymentCard';\nexport default function Checkout() { return <PaymentCard />; }\n`,
    // Everything goes through files that only hand on. They must not make everything use everything.
    'src/features/search/index.ts': `export * from './SearchResults';\n`,
    'src/features/search/SearchResults.tsx': `import { ListingTile } from './tile';\nexport function SearchResults({ items }) { return <ul>{items.map((i) => <ListingTile key={i.id} item={i} />)}</ul>; }\n`,
    'src/features/search/tile/index.ts': `export { ListingTile } from './ListingTile';\n`,
    'src/features/search/tile/ListingTile.tsx': TILE,
    'src/features/search/tile/ListingTile.test.tsx': `import { ListingTile } from './ListingTile';\n`,
    'src/features/checkout/PaymentCard.tsx': `export function PaymentCard({ price }) { return <section><h2>Full price</h2><b>{price}</b></section>; }\n`,
    'src/old/ListingTileOld.tsx': TILE.replace('ListingTile', 'ListingTileOld'),
  });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: shop, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'Start');
  writeFileSync(join(shop, 'src/features/search/tile/ListingTile.tsx'), `${TILE}// one\n`);
  git('commit', '-qam', 'feat: heart on the listing tile (SHOP-12)');

  const [figma, fonts] = await Promise.all([mockFigma(), mockApp({})]);
  figma.state.nodes = nodesResponse;
  const b = new BrowserRunner();
  fonts.pages['/x'] = '<p>x';
  figma.state.render = Buffer.from((await b.capture({ url: `${fonts.url}/x`, width: 40, height: 40 })).png);
  await b.close();
  for (const id of ['40:1', '41:1', '41:2', '41:3', '42:1', '60:1', '61:1', '61:2', '62:1', '62:2', '63:1', '63:2']) figma.state.drawable.add(id);
  // Like many apps, it looks at who asks, not at how wide the window is.
  const pages: Record<string, ListOptions> = {};
  const site = await serve(async (req, res) => {
    if (figma.state.hold) await figma.state.hold;
    const u = new URL(req.url!, 'http://x');
    if (u.pathname.startsWith('/fonts/')) return void res.writeHead(200, { 'content-type': 'font/woff2' }).end(Buffer.from(await (await fetch(fonts.url + u.pathname)).arrayBuffer()));
    const o = pages[u.pathname];
    res.writeHead(o ? 200 : 404, { 'content-type': 'text/html' }).end(PHONE.test(req.headers['user-agent'] ?? '') ? list(o) : '<meta name="viewport" content="width=device-width"><h1>For large screens</h1>');
  });
  return {
    dir: dir.path, shop, figma, site, pages, git,
    /** Neither Figma nor the site answers until the returned function is called. */
    hold() { const { promise, resolve } = Promise.withResolvers<void>(); figma.state.hold = promise; return () => { figma.state.hold = null; resolve(); }; },
    env: { FIGMA_TOKEN: 'secret', PIXELFORGE_FIGMA_BASE_URL: figma.url, PIXELFORGE_FIGMA_DESKTOP: 'off', PIXELFORGE_DATA: join(dir.path, 'data'), PIXELFORGE_HOME: join(dir.path, 'home') },
    async close() { await Promise.all([figma.close(), fonts.close(), site.close()]); dir.remove(); },
  };
}
