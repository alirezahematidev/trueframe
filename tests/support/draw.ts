import { chromium, type Browser } from 'playwright';
import { STEADY } from '../../packages/browser-runner/src/index.ts';

interface Node { id: string; type: string; clipsContent?: boolean; absoluteBoundingBox: { x: number; y: number; width: number; height: number }; fills?: { color?: { r: number; g: number; b: number }; opacity?: number }[]; opacity?: number; cornerRadius?: number; characters?: string; style?: { fontWeight: number; fontSize: number; lineHeightPx: number }; children?: Node[] }
const colour = (f: NonNullable<Node['fills']>[number]) => (f.color ? `rgb(${[f.color.r, f.color.g, f.color.b].map((v) => Math.round(v * 255)).join(' ')} / ${f.opacity ?? 1})` : 'none');
const html = (n: Node, at: { x: number; y: number }): string => {
  const b = n.absoluteBoundingBox;
  const paints = (n.fills ?? []).map(colour);
  const look = n.type === 'TEXT'
    ? `color:${paints[0]};font:${n.style!.fontWeight} ${n.style!.fontSize}px/${n.style!.lineHeightPx}px Inter,sans-serif;white-space:nowrap`
    : `${n.clipsContent ? 'overflow:hidden;' : ''}border-radius:${n.cornerRadius ?? 0}px;background:${paints.toReversed().map((c) => `linear-gradient(${c},${c})`).join(',') || 'none'}`;
  return `<div style="position:absolute;left:${b.x - at.x}px;top:${b.y - at.y}px;width:${b.width}px;height:${b.height}px;opacity:${n.opacity ?? 1};${look}">${n.characters ?? ''}${(n.children ?? []).map((c) => html(c, b)).join('')}</div>`;
};
/**
 * A browser to draw with. What it draws is compared with what PixelForge captures, so it is started the same way:
 * started plainly, Chromium on Linux hints text and the same words come out as other pixels than in the capture.
 */
export const drawingBrowser = (): Promise<Browser> => chromium.launch({ args: [...STEADY] });

/** Draws layers as Figma would, each on its own, by ID and scale. `site` is a page whose `site.css` has the fonts. */
export async function draw(browser: Browser, nodes: object[], site?: string): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  await Promise.all([1, 2].map(async (scale) => {
  const page = await browser.newPage({ deviceScaleFactor: scale });
  if (site) await page.goto(site);
  for (const n of nodes as Node[]) {
    const { width, height } = n.absoluteBoundingBox;
    await page.setViewportSize({ width: Math.max(1280, Math.ceil(width)), height: Math.max(720, Math.ceil(height)) });
    await page.setContent(`${site ? '<link rel="stylesheet" href="./site.css">' : ''}<body style="margin:0;background:transparent">${html(n, n.absoluteBoundingBox)}`);
    await page.evaluate(() => document.fonts.ready);
    out.set(`${n.id}@${scale}`, await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width, height } }));
  }
  await page.close();
  }));
  return out;
}
