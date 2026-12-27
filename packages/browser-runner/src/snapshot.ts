import type { Rect } from '@pixelforge/shared-types';

export interface ElementInfo {
  index: number;
  parent: number | null;
  tag: string;
  selector: string;
  /** Values of `data-pixelforge-node`; several nodes may share one element. */
  figmaIds: string[];
  /** Border box, in CSS px relative to the captured area. */
  rect: Rect;
  /** Text directly inside the element, whitespace collapsed as rendered. */
  text: string;
  /** The same with the text of inline elements in between, when there are any. */
  fullText?: string;
  /** Tight box around that text. */
  textRect: Rect | null;
  lines: number;
  styles: Record<string, string>;
  /** Fonts the browser really used, most glyphs first. Chromium only. */
  renderedFonts: string[];
}

export const STYLE_PROPERTIES = [
  'display', 'position', 'color', 'background-color', 'background-image', 'opacity', 'box-shadow', 'filter', 'overflow-x', 'overflow-y',
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'direction',
  'text-decoration-line', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'row-gap', 'column-gap', 'flex-direction',
  'outline-width', 'outline-style', 'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-color', 'border-top-style',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius', 'object-fit', 'transform',
] as const;

/** Runs in the page. Must not refer to anything outside its own body. */
export function collectElements({ root, props, limit }: { root: string | null; props: readonly string[]; limit: number }) {
  const start = root ? document.querySelector(root) : document.documentElement;
  if (!start) return null;
  const origin = root ? start.getBoundingClientRect() : new DOMRect(-scrollX, -scrollY, 0, 0);
  const elements: Element[] = [];
  const index = new Map<Element, number>();
  const out: Omit<ElementInfo, 'renderedFonts'>[] = [];
  const rel = (r: DOMRect) => ({ x: r.x - origin.x, y: r.y - origin.y, width: r.width, height: r.height });
  const selectorOf = (e: Element): string => {
    if (e.id && document.querySelectorAll(`#${CSS.escape(e.id)}`).length === 1) return `#${CSS.escape(e.id)}`;
    const p = e.parentElement;
    if (!p) return e.localName;
    const same = [...p.children].filter((c) => c.localName === e.localName);
    const nth = same.length > 1 ? `:nth-of-type(${same.indexOf(e) + 1})` : '';
    return `${p === document.documentElement ? '' : `${selectorOf(p)} > `}${e.localName}${nth}`;
  };
  let truncated = false;
  const visit = (e: Element, parent: number | null) => {
    if (out.length >= limit) { truncated = true; return; }
    const cs = getComputedStyle(e);
    if (cs.display === 'none') return;
    let self = parent;
    const r = e.getBoundingClientRect();
    const shown = cs.visibility !== 'hidden' && (r.width > 0 || r.height > 0);
    if (shown || cs.display === 'contents') {
      let text = '';
      let box: DOMRect | null = null;
      const tops = new Set<number>();
      for (const n of e.childNodes) {
        if (n.nodeType !== Node.TEXT_NODE || !n.textContent?.trim()) continue;
        text += n.textContent;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const q of range.getClientRects()) {
          if (q.width === 0) continue;
          tops.add(Math.round(q.top));
          const x = Math.min(box?.left ?? q.left, q.left);
          const y = Math.min(box?.top ?? q.top, q.top);
          box = new DOMRect(x, y, Math.max(box?.right ?? q.right, q.right) - x, Math.max(box?.bottom ?? q.bottom, q.bottom) - y);
        }
      }
      if (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) text = e.value || e.placeholder;
      const inline = text.trim() && [...e.children].some((c) => c.textContent?.trim()) && [...e.querySelectorAll('*')].every((c) => c.localName === 'br' || getComputedStyle(c).display.startsWith('inline'));
      const flat = (v: string) => v.replace(/[ \t\n\r\f]+/g, ' ').trim();
      self = out.length;
      index.set(e, self);
      elements.push(e);
      out.push({
        index: self, parent, tag: e.localName, selector: selectorOf(e),
        figmaIds: (e.getAttribute('data-pixelforge-node') ?? '').split(/\s+/).filter(Boolean),
        rect: rel(r), text: flat(text), ...(inline ? { fullText: flat(e.textContent ?? '') } : {}), textRect: box && rel(box), lines: tops.size,
        styles: Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)])),
      });
    }
    // The inside of an SVG is one picture as far as a design is concerned.
    if (e.localName !== 'svg') for (const c of e.shadowRoot?.children ?? e.children) visit(c, self);
  };
  visit(start, null);
  // Read back over CDP to ask which fonts were used.
  (globalThis as unknown as { __pixelforge: Element[] }).__pixelforge = elements;
  const doc = document.documentElement;
  return { elements: out, truncated, documentSize: { width: doc.scrollWidth, height: doc.scrollHeight } };
}
