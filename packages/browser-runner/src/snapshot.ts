import type { Rect } from '@pixelforge/shared-types';

/** A component as the running page knows it. */
export interface UsedComponent { name: string; /** Vue and Svelte say so, React does not. */ file: string | null; /** Plain values only. */ props: Record<string, string | number | boolean> }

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
  /** Set when the element shows a picture. Its own size is 0 when the browser does not tell. */
  picture?: { kind: 'img' | 'video' | 'canvas' | 'svg' | 'background'; width: number; height: number; /** `null`: not known. */ loaded: boolean | null; /** A drawing in a file of its own. */ vector?: true; /** Elements without anything see-through that are painted over it. */ over?: number[] };
  /** Components of the project whose outermost element this is, outermost first. Only when asked for, and as far as the framework tells. */
  components?: UsedComponent[];
  /** Fonts the browser really used, most glyphs first. Chromium only. */
  renderedFonts: string[];
}

export const STYLE_PROPERTIES = [
  'display', 'position', 'color', 'background-color', 'background-image', 'opacity', 'box-shadow', 'filter', 'overflow-x', 'overflow-y',
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'direction',
  'text-decoration-line', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'row-gap', 'column-gap', 'flex-direction',
  'outline-width', 'outline-style', 'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-color', 'border-top-style',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius', 'object-fit', 'transform', 'mask-image', 'visibility', 'mix-blend-mode',
] as const;

/** Runs in the page. Must not refer to anything outside its own body. */
export function collectElements({ root, props, limit, components = false }: { root: string | Element | null; props: readonly string[]; limit: number; components?: boolean }) {
  const start = typeof root === 'string' ? document.querySelector(root) : root ?? document.documentElement;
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
  // Recent CSS keeps its own notation in computed values. What is drawn is sRGB, so that is what is reported.
  const brush = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const known = new Map<string, string>();
  // Also inside of a longer value, such as a shadow or a gradient.
  const srgb = (value: string): string => !brush ? value : value.replace(/\b(oklch|oklab|lch|lab|color|hwb|color-mix)\((?:[^()]|\([^()]*\))*\)/g, (v) => {
    let out = known.get(v);
    if (out === undefined) {
      brush.clearRect(0, 0, 1, 1);
      brush.fillStyle = v;
      brush.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = brush.getImageData(0, 0, 1, 1).data;
      out = a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Math.round((a! / 255) * 1000) / 1000})`;
      known.set(v, out);
    }
    return out;
  });

  // Which component drew an element is known to the framework, in development builds with the name it has in the code.
  type Bag = Record<string, unknown> | null | undefined;
  const plain = (v: unknown): UsedComponent['props'] => {
    const got: UsedComponent['props'] = {};
    if (typeof v !== 'object' || v === null) return got;
    for (const k of Object.keys(v).slice(0, 40)) {
      let x: unknown;
      try { x = (v as Record<string, unknown>)[k]; } catch { continue; }
      if (k !== 'children' && (typeof x === 'number' || typeof x === 'boolean' || (typeof x === 'string' && x.length <= 80))) got[k] = x;
    }
    return got;
  };
  /** Host elements and texts a React component draws at its top. More than one is not one thing with a look. */
  const tops = (fiber: Bag): number => {
    let n = 0;
    for (let c = fiber?.['child'] as Bag; c && n < 2; c = c['sibling'] as Bag) n += typeof c['type'] === 'string' || c['tag'] === 6 ? 1 : tops(c);
    return n;
  };
  const fromReact = (e: Element): UsedComponent[] => {
    const key = Object.keys(e).find((k) => k.startsWith('__reactFiber$'));
    const own = key ? (e as unknown as Record<string, Bag>)[key] : undefined;
    const found: UsedComponent[] = [];
    // A component that ran on the server leaves only a note on what it drew.
    const noted = (f: Bag) => { for (const i of Array.isArray(f?.['_debugInfo']) ? (f['_debugInfo'] as Bag[]).toReversed() : []) if (typeof i?.['name'] === 'string' && 'env' in i) found.unshift({ name: i['name'], file: null, props: plain(i['props']) }); };
    noted(own);
    let last: unknown;
    for (let f = own?.['return'] as Bag; f && typeof f['type'] !== 'string' && f['tag'] !== 3; f = f['return'] as Bag) {
      if (tops(f) > 1) break;
      const t = f['type'] as Bag | (() => void);
      const inner = typeof t === 'function' ? t : ((t?.['render'] ?? (t?.['type'] as Bag)?.['render'] ?? t?.['type']) as unknown);
      const name = (t as Bag)?.['displayName'] ?? (typeof inner === 'function' ? (inner as { displayName?: string }).displayName ?? inner.name : undefined);
      // `memo(forwardRef(…))` is two entries for one component.
      if (typeof inner === 'function' && inner !== last && typeof name === 'string' && name) found.unshift({ name, file: null, props: plain(f['memoizedProps']) });
      last = inner;
      noted(f);
    }
    return found;
  };
  const fromVue = (e: Element): UsedComponent[] => {
    const found: UsedComponent[] = [];
    let i = (e as unknown as { __vueParentComponent?: Bag }).__vueParentComponent;
    for (; i && (i['subTree'] as Bag)?.['el'] === e; i = i['parent'] as Bag) {
      const t = i['type'] as Bag;
      const [name, file] = [t?.['name'] ?? t?.['__name'], t?.['__file']];
      if (typeof name === 'string') found.unshift({ name, file: typeof file === 'string' ? file : null, props: plain(i['props']) });
    }
    return found;
  };
  const svelteFile = (e: Element | null) => (e as unknown as { __svelte_meta?: { loc?: { file?: unknown } } } | null)?.__svelte_meta?.loc?.file;
  const fromSvelte = (e: Element): UsedComponent[] => {
    const file = svelteFile(e);
    if (typeof file !== 'string') return [];
    // Written in another file than what is around it, and alone there: the top of a component.
    if (svelteFile(e.parentElement) === file || [...(e.parentElement?.children ?? [])].some((s) => s !== e && svelteFile(s) === file && s.localName !== e.localName)) return [];
    return [{ name: file.split(/[\\/]/).at(-1)!.replace(/\.svelte$/, ''), file, props: {} }];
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
      const lineTops = new Set<number>();
      for (const n of e.childNodes) {
        if (n.nodeType !== Node.TEXT_NODE || !n.textContent?.trim()) continue;
        text += n.textContent;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const q of range.getClientRects()) {
          if (q.width === 0) continue;
          lineTops.add(Math.round(q.top));
          const x = Math.min(box?.left ?? q.left, q.left);
          const y = Math.min(box?.top ?? q.top, q.top);
          box = new DOMRect(x, y, Math.max(box?.right ?? q.right, q.right) - x, Math.max(box?.bottom ?? q.bottom, q.bottom) - y);
        }
      }
      if (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) text = e.value || e.placeholder;
      const inline = text.trim() && [...e.children].some((c) => c.textContent?.trim()) && [...e.querySelectorAll('*')].every((c) => c.localName === 'br' || getComputedStyle(c).display.startsWith('inline'));
      const picture = e instanceof HTMLImageElement ? { kind: 'img' as const, width: e.naturalWidth, height: e.naturalHeight, /* An SVG may come without a size. */ loaded: e.complete && !e.naturalWidth && /\.svg\b|^data:image\/svg/.test(e.currentSrc) ? null : e.complete && e.naturalWidth > 0, ...(/\.svg\b|^data:image\/svg/.test(e.currentSrc) ? { vector: true as const } : {}) }
        : e instanceof HTMLVideoElement ? { kind: 'video' as const, width: e.videoWidth, height: e.videoHeight, loaded: e.readyState >= 2 || !!e.poster }
        : e instanceof HTMLCanvasElement ? { kind: 'canvas' as const, width: e.width, height: e.height, loaded: true }
        : e.localName === 'svg' ? { kind: 'svg' as const, width: 0, height: 0, loaded: true }
        : cs.backgroundImage.includes('url(') ? { kind: 'background' as const, width: 0, height: 0, loaded: null } : undefined;
      const drawnBy = components ? [fromReact, fromVue, fromSvelte].flatMap((f) => { try { return f(e); } catch { return []; } }) : [];
      const flat = (v: string) => v.replace(/[ \t\n\r\f]+/g, ' ').trim();
      self = out.length;
      index.set(e, self);
      elements.push(e);
      out.push({
        index: self, parent, tag: e.localName, selector: selectorOf(e),
        figmaIds: (e.getAttribute('data-pixelforge-node') ?? '').split(/\s+/).filter(Boolean),
        rect: rel(r), text: flat(text), ...(inline ? { fullText: flat(e.textContent ?? '') } : {}), textRect: box && rel(box), lines: lineTops.size,
        ...(picture ? { picture } : {}),
        ...(drawnBy.length ? { components: drawnBy } : {}),
        styles: Object.fromEntries(props.map((p) => [p, srgb(cs.getPropertyValue(p))])),
      });
    }
    // The inside of an SVG is one picture as far as a design is concerned.
    if (e.localName !== 'svg') for (const c of e.shadowRoot?.children ?? e.children) visit(c, self);
  };
  visit(start, null);
  // What hides a part of a picture. The order in the document does not tell, so the browser is asked what it painted on top.
  const solid = out.filter((o) => o.rect.width > 0 && o.rect.height > 0 && (/^rgb\(/.test(o.styles['background-color'] ?? '') || /^rgba\(.*, 1\)$/.test(o.styles['background-color'] ?? '')) && (o.styles['mix-blend-mode'] ?? 'normal') === 'normal' && !o.picture);
  const faint = (i: number | null): boolean => { for (let p = i; p !== null; p = out[p]!.parent) if (Number(out[p]!.styles['opacity'] ?? 1) < 1) return true; return false; };
  const shown = out.filter((o) => o.picture && o.rect.width > 0 && o.rect.height > 0).slice(0, 300);
  if (shown.length && solid.length) {
    // Without this, what lets clicks through is not named.
    const all = new CSSStyleSheet();
    all.replaceSync('* { pointer-events: auto !important }');
    const sheets = document.adoptedStyleSheets;
    document.adoptedStyleSheets = [...sheets, all];
    try {
      for (const p of shown) {
        const over = solid.filter((o) => {
          const [x0, y0] = [Math.max(o.rect.x, p.rect.x), Math.max(o.rect.y, p.rect.y)];
          const [x1, y1] = [Math.min(o.rect.x + o.rect.width, p.rect.x + p.rect.width), Math.min(o.rect.y + o.rect.height, p.rect.y + p.rect.height)];
          if (o === p || x1 - x0 < 1 || y1 - y0 < 1 || elements[o.index]!.contains(elements[p.index]!) || faint(o.index)) return false;
          const stack = document.elementsFromPoint((x0 + x1) / 2 + origin.x, (y0 + y1) / 2 + origin.y);
          const [a, b] = [stack.indexOf(elements[o.index]!), stack.indexOf(elements[p.index]!)];
          // Outside of the window, or in a shadow tree, the browser does not say.
          return a >= 0 && b >= 0 ? a < b : a < 0 && b < 0 && o.index > p.index;
        });
        if (over.length) p.picture!.over = over.map((o) => o.index);
      }
    } finally { document.adoptedStyleSheets = sheets; }
  }
  // Read back over CDP to ask which fonts were used.
  (globalThis as unknown as { __pixelforge: Element[] }).__pixelforge = elements;
  const doc = document.documentElement;
  return { elements: out, truncated, documentSize: { width: doc.scrollWidth, height: doc.scrollHeight } };
}
