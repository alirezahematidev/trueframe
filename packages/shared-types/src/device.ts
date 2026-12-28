import type { DesignNode, Rect } from './index.ts';

/** What a phone, a tablet or a browser draws by itself, and what a design only shows to look real. */
export type DevicePartKind = 'status-bar' | 'home-indicator' | 'navigation-buttons' | 'camera' | 'keyboard' | 'browser-bar' | 'device-frame';
export const DEVICE_PARTS: Record<DevicePartKind, string> = {
  'status-bar': 'status bar', 'home-indicator': 'home indicator', 'navigation-buttons': 'navigation buttons', camera: 'camera cut-out', keyboard: 'keyboard', 'browser-bar': "browser's bar", 'device-frame': "device's frame",
};
export interface DevicePart {
  kind: DevicePartKind; name: string;
  /** The outermost layers of it. Usually one; a clock and icons that nobody grouped are several. */
  nodeIds: string[];
  /** The side of the screen it takes room from, and how far it reaches from there. */
  edge: 'top' | 'bottom' | null; reach: number;
  /** What it was recognised by. Figma does not say what a layer is for. */
  why: string; confidence: number;
}
export interface Device {
  /** The layer that is the page: the one asked about, or the screen inside the device that it shows. */
  screenId: string;
  /** What is around that screen. */
  mockup: { nodeId: string; name: string; why: string; confidence: number } | null;
  /** Several screens on devices, or one among other things: only a person knows which is meant. */
  screens: { id: string; name: string }[];
  parts: DevicePart[];
  /** Everything in those parts. */
  nodeIds: ReadonlySet<string>;
  /** Room they take from the screen. */
  top: number; bottom: number;
  /** Corners of the screen that are the glass, not the page. */
  corners: [number, number, number, number] | null;
}
type Nodes = ReadonlyMap<string, DesignNode>;
interface Look { by: string; confidence: number }

const words = (s: string) => s.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const nameOf = (n: DesignNode) => words([n.component?.componentSetName, n.component?.componentName, n.name].filter(Boolean).join(' / '));
const boxOf = (n: DesignNode) => n.geometry.absoluteBounds;
const seen = (n: DesignNode | undefined): n is DesignNode => !!n && n.effectiveVisible && !!boxOf(n) && n.style.opacity > 0;
const kidsOf = (n: DesignNode, nodes: Nodes) => n.childIds.map((id) => nodes.get(id)).filter(seen);
const allIn = (n: DesignNode, nodes: Nodes): DesignNode[] => [n, ...kidsOf(n, nodes).flatMap((c) => allIn(c, nodes))];
const textsIn = (n: DesignNode, nodes: Nodes) => allIn(n, nodes).flatMap((x) => { const t = x.typography?.characters.trim(); return t ? [t] : []; });
const paints = (n: DesignNode) => n.style.fills.some((f) => f.visible && f.opacity > 0) || n.style.strokes.some((s) => s.visible && s.opacity > 0);
const right = (b: Rect) => b.x + b.width;
const under = (b: Rect) => b.y + b.height;
const middle = (b: Rect) => b.x + b.width / 2;

const CLOCK = /^[\u200e\u200f]?[\d\u06f0-\u06f9\u0660-\u0669]{1,2}\s?[:.\u066b]\s?[\d\u06f0-\u06f9\u0660-\u0669]{2}(\s?[ap]\.?m\.?)?$/iu;
/** What else stands in a status bar: how full the battery is, the kind of network. */
const BESIDE_CLOCK = /^([\d\u06f0-\u06f9\u0660-\u0669]{1,3}\s?[%\u066a]?|[2-6]g\+?|5g ?u[wc]|lte\+?|volte|vpn|edge|carrier)$/iu;
const STATUS_ICON = /\b(battery|wi ?fi|wlan|signal|cellular|reception|network|mobile data)\b/;
const SYSTEM = /\b(i ?os|i ?phone|i ?pad ?os|apple|android|material|system|native|gboard|swift ?key|samsung)\b/;
const KEYS = /^(space|return|go|search|done|next|send|\??123|abc|فاصله|رفتن|بعدی|جستجو|تمام|ارسال)$/iu;
const ADDRESS = /^(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(\/\S*)?$/i;
const MOCKUP = /\bmock ?ups?\b|\bbezels?\b|\b(device|phone|i ?phone|i ?pad|tablet|mac ?book|laptop|pixel|galaxy|android)( \d+\w*)?( pro| max| plus| mini| ultra)* (frame|body|shell|case|casing|chassis|hardware|outline)\b|\b(power|volume|silent|mute|side) (buttons?|switch|keys?)\b|\btitanium\b/;
/** Widths that phones and tablets have. A box inside a page, which is narrower by its padding, has none of them. */
const SCREEN_WIDTHS = new Set([320, 360, 375, 384, 390, 393, 402, 411, 412, 414, 420, 428, 430, 440, 744, 768, 800, 810, 820, 834, 1024, 1032, 1112, 1180, 1194, 1210, 1366, 1376]);

/** A clock with the small icons that stand beside it, and nothing else. */
function clockAndIcons(of: DesignNode[], width: number, nodes: Nodes): Look | null {
  const texts = of.flatMap((n) => textsIn(n, nodes));
  const clocks = texts.filter((t) => CLOCK.test(t));
  const others = texts.filter((t) => !CLOCK.test(t) && !BESIDE_CLOCK.test(t));
  // The network's own name is the one word that can be anything.
  if (clocks.length !== 1 || others.length > 1 || others.some((t) => t.length > 14)) return null;
  let icons = 0;
  let named = false;
  const fits = (n: DesignNode): boolean => {
    if (n.interactions?.length) return false;
    const b = boxOf(n)!;
    if (n.typography) return (n.typography.base.fontSize ?? 15) <= 20;
    if (STATUS_ICON.test(words(n.name))) named = true;
    const kids = kidsOf(n, nodes);
    if (!textsIn(n, nodes).length && b.width <= 34 && b.height <= 18) { if (paints(n) || kids.length) icons++; for (const x of allIn(n, nodes)) if (STATUS_ICON.test(words(x.name))) named = true; return true; }
    // Something behind the bar is as wide as it is.
    if (!kids.length) return !paints(n) || b.width >= width * 0.9;
    return kids.every(fits);
  };
  if (!of.every(fits) || icons < (named ? 1 : 2)) return null;
  return { by: named ? 'a clock beside signs for the network and the battery' : 'a clock beside small icons', confidence: named ? 0.9 : 0.75 };
}

function statusBar(n: DesignNode, root: DesignNode, nodes: Nodes): Look | null {
  const [b, r] = [boxOf(n)!, boxOf(root)!];
  const from = b.y - r.y;
  if (from < -1 || b.height < 10 || under(b) - r.y > 64 || r.width < 300 || r.width > 1400) return null;
  if (r.width <= 480 && b.width >= r.width * 0.9 && from <= 1 && b.height >= 18 && /\bstatus ?bars?\b/.test(nameOf(n))) {
    const texts = textsIn(n, nodes);
    // "Order status bar" says something else than the time.
    if (!texts.length || texts.some((t) => CLOCK.test(t)) || texts.every((t) => BESIDE_CLOCK.test(t))) return { by: `its name, "${n.name}"`, confidence: 0.9 };
  }
  return from <= 24 && b.width >= r.width * 0.6 ? clockAndIcons([n], b.width, nodes) : null;
}
function homeIndicator(n: DesignNode, root: DesignNode, nodes: Nodes): (Look & { low: boolean }) | null {
  const [b, r] = [boxOf(n)!, boxOf(root)!];
  const gap = under(r) - under(b);
  if (b.height > 40 || r.width < 300 || r.width > 1400 || n.interactions?.length || textsIn(n, nodes).length) return null;
  const name = nameOf(n);
  const low = gap >= -1 && gap <= 16;
  if (/\bhome indicator\b/.test(name) || (low && b.width >= r.width * 0.9 && /\bhome ?bar\b|\bgesture (bar|indicator|handle|navigation)\b/.test(name))) return { by: `its name, "${n.name}"`, confidence: 0.9, low };
  // The short line at the lower edge of a phone's screen, by itself or alone in a strip.
  if (r.width > 480 || r.height < 480 || !low) return null;
  const inside = allIn(n, nodes).filter((x) => !kidsOf(x, nodes).length && paints(x) && boxOf(x)!.width < r.width * 0.9);
  const line = inside.length === 1 ? boxOf(inside[0]!)! : null;
  const space = line ? under(r) - under(line) : 0;
  return line && line.width >= 72 && line.width <= 160 && line.height >= 2 && line.height <= 6 && Math.abs(middle(line) - middle(r)) <= 2 && space >= 4 && space <= 16 ? { by: 'a short line in the middle of the lower edge', confidence: 0.8, low } : null;
}
/** Android's back, home and overview. An app's own bar has other things in it. */
function navigationButtons(n: DesignNode, root: DesignNode, nodes: Nodes): Look | null {
  const [b, r] = [boxOf(n)!, boxOf(root)!];
  if (r.width < 300 || r.width > 1400 || b.height < 16 || b.height > 56 || b.width < r.width * 0.9 || Math.abs(under(b) - under(r)) > 1 || textsIn(n, nodes).length) return null;
  const all = allIn(n, nodes);
  if (all.some((x) => x.interactions?.length)) return null;
  const signs = all.filter((x) => { const s = boxOf(x)!; return x !== n && !kidsOf(x, nodes).length && s.width <= 26 && s.height <= 26; });
  const is = (x: DesignNode, name: RegExp, type?: string) => name.test(words(x.name)) || x.nodeType === type;
  const each = signs.length === 3 && signs.some((x) => is(x, /\b(back|triangle|polygon)\b/, 'REGULAR_POLYGON')) && signs.some((x) => is(x, /\b(home|circle|ellipse|oval)\b/, 'ELLIPSE')) && signs.some((x) => is(x, /\b(recents?|overview|square|rectangle|stop)\b/, 'RECTANGLE'));
  if (each) return { by: "Android's three signs for back, home and overview", confidence: 0.85 };
  return /\b(android|system) (navigation|nav)\b|\b(navigation|nav) ?bar android\b/.test(nameOf(n)) ? { by: `its name, "${n.name}"`, confidence: 0.8 } : null;
}
function camera(n: DesignNode, root: DesignNode, nodes: Nodes): Look | null {
  const [b, r] = [boxOf(n)!, boxOf(root)!];
  if (r.width < 300 || r.width > 480 || b.y - r.y > 20 || b.height > 50 || b.width > r.width * 0.65 || Math.abs(middle(b) - middle(r)) > 3 || textsIn(n, nodes).length) return null;
  if (/\bnotch\b|\bdynamic island\b/.test(nameOf(n))) return { by: `its name, "${n.name}"`, confidence: 0.9 };
  const fill = n.style.fills.filter((f) => f.visible);
  const black = fill.length === 1 && /^#000000(ff)?$/i.test(fill[0]!.hex ?? '') && fill[0]!.opacity === 1;
  const round = (n.style.cornerRadii ?? []).length === 4 && n.style.cornerRadii!.every((x) => x >= b.height / 2 - 0.5);
  return black && round && !kidsOf(n, nodes).length && b.width >= 100 && b.width <= 135 && b.height >= 28 && b.height <= 40 ? { by: 'an empty black pill where phones have their camera', confidence: 0.8 } : null;
}
function keyboard(n: DesignNode, root: DesignNode, nodes: Nodes): Look | null {
  const [b, r] = [boxOf(n)!, boxOf(root)!];
  const gap = under(r) - under(b);
  if (r.width < 300 || r.width > 1400 || b.width < r.width * 0.9 || b.height < 150 || b.height > 450 || gap < -1 || gap > 40) return null;
  const name = nameOf(n);
  const texts = textsIn(n, nodes);
  const named = /\bkeyboards?\b/.test(name);
  const letters = texts.filter((t) => /^\p{L}$/u.test(t)).length;
  // An app can have keys of its own, for a PIN or a game. Those have no space bar.
  if (letters >= 20 && letters >= texts.length * 0.6 && (texts.some((t) => KEYS.test(t)) || (named && SYSTEM.test(name)))) return { by: `${letters} keys with letters and those that a device adds`, confidence: 0.9 };
  return named && (SYSTEM.test(name) || !texts.length) ? { by: `its name, "${n.name}"`, confidence: 0.8 } : null;
}
/** The bar with the address, where a browser has it: next to an edge, or next to the bar that is there already. */
function browserBar(n: DesignNode, root: DesignNode, nodes: Nodes, taken: { top: number; bottom: number }): (Look & { edge: 'top' | 'bottom' }) | null {
  const [b, r] = [boxOf(n)!, boxOf(root)!];
  if (r.width < 300 || b.width < r.width * 0.98 || b.height < 28 || b.height > 150) return null;
  const at = (offset: number, taking: number) => Math.abs(offset) <= 1 || (taking > 0 && Math.abs(offset - taking) <= 1);
  const edge = at(b.y - r.y, taken.top) ? 'top' : at(under(r) - under(b), taken.bottom) ? 'bottom' : null;
  if (!edge) return null;
  const name = nameOf(n);
  if (/\b(safari|chrome|firefox|browser)\b.*\b(bar|toolbar|top|bottom|tabs?|header|address|url|window|navigation|ui)\b|\b(address|url) ?bar\b/.test(name)) return { by: `its name, "${n.name}"`, confidence: 0.85, edge };
  if (edge !== 'top' || !textsIn(n, nodes).some((t) => ADDRESS.test(t))) return null;
  const dots = allIn(n, nodes).filter((x) => { const d = boxOf(x)!; return !kidsOf(x, nodes).length && Math.abs(d.width - d.height) < 0.5 && d.width >= 8 && d.width <= 16 && d.x - r.x < 120; }).sort((x, y) => boxOf(x)!.x - boxOf(y)!.x);
  const colour = (x: DesignNode) => { const m = /^#(..)(..)(..)/.exec(x.style.fills.find((f) => f.visible)?.hex ?? ''); const [red, green, blue] = m ? m.slice(1).map((v) => parseInt(v, 16)) as [number, number, number] : [0, 0, 0]; return red > 200 && green < 130 ? 'r' : red > 200 && green > 150 && blue < 120 ? 'y' : green > 150 && red < 130 ? 'g' : '-'; };
  return dots.length >= 3 && dots.slice(0, 3).map(colour).join('') === 'ryg' ? { by: 'the three buttons of a window beside an address', confidence: 0.85, edge } : null;
}
/** A picture of the device laid over the screen. */
function overlay(n: DesignNode, root: DesignNode, nodes: Nodes): Look | null {
  const [b, r] = [boxOf(n)!, boxOf(root)!];
  if (r.width < 300 || r.width > 1400 || !MOCKUP.test(nameOf(n)) || textsIn(n, nodes).length) return null;
  return b.x <= r.x + 2 && b.y <= r.y + 2 && right(b) >= right(r) - 2 && under(b) >= under(r) - 2 ? { by: `its name, "${n.name}"`, confidence: 0.85 } : null;
}

function findParts(root: DesignNode, nodes: Nodes): DevicePart[] {
  const r = boxOf(root);
  if (!r) return [];
  const parts: DevicePart[] = [];
  const taken = { top: 0, bottom: 0 };
  const known = new Set<string>();
  const add = (kind: DevicePartKind, of: DesignNode[], look: Look, edge: 'top' | 'bottom' | null) => {
    const reach = edge === 'top' ? Math.max(...of.map((n) => under(boxOf(n)!))) - r.y : edge === 'bottom' ? under(r) - Math.min(...of.map((n) => boxOf(n)!.y)) : 0;
    if (edge) taken[edge] = Math.max(taken[edge], reach);
    for (const n of of) known.add(n.id);
    parts.push({ kind, name: of[0]!.name, nodeIds: of.map((n) => n.id), edge, reach, why: look.by, confidence: look.confidence });
  };
  const visit = (n: DesignNode, test: (n: DesignNode) => boolean) => { for (const c of kidsOf(n, nodes)) if (!known.has(c.id) && !test(c)) visit(c, test); };
  visit(root, (n) => {
    const bar = browserBar(n, root, nodes, taken);
    if (bar) { add('browser-bar', [n], bar, bar.edge); return true; }
    for (const [kind, look, edge] of [
      ['status-bar', statusBar(n, root, nodes), 'top'], ['keyboard', keyboard(n, root, nodes), 'bottom'], ['navigation-buttons', navigationButtons(n, root, nodes), 'bottom'],
      ['camera', camera(n, root, nodes), null], ['device-frame', overlay(n, root, nodes), null],
    ] as const) if (look) { add(kind, [n], look, edge); return true; }
    const home = homeIndicator(n, root, nodes);
    if (home) add('home-indicator', [n], home, home.low ? 'bottom' : null);
    return !!home;
  });
  // The clock and the icons can lie in the frame one by one.
  if (!parts.some((p) => p.kind === 'status-bar') && r.width >= 300 && r.width <= 1400) {
    const loose = (n: DesignNode): boolean => {
      const kids = kidsOf(n, nodes).filter((c) => !known.has(c.id));
      const high = kids.filter((c) => under(boxOf(c)!) - r.y <= 64 && boxOf(c)!.height <= 34);
      const clock = high.find((c) => { const t = textsIn(c, nodes); return t.length === 1 && CLOCK.test(t[0]!); });
      const row = clock ? high.filter((c) => Math.abs(boxOf(c)!.y + boxOf(c)!.height / 2 - boxOf(clock)!.y - boxOf(clock)!.height / 2) <= 6) : [];
      const across = row.length ? Math.max(...row.map((c) => right(boxOf(c)!))) - Math.min(...row.map((c) => boxOf(c)!.x)) : 0;
      const look = row.length > 1 && across >= r.width * 0.6 ? clockAndIcons(row, across, nodes) : null;
      if (look) { add('status-bar', row, look, 'top'); return true; }
      return kids.some((c) => boxOf(c)!.y - r.y <= 1 && boxOf(c)!.width >= r.width * 0.9 && loose(c));
    };
    loose(root);
  }
  // A browser's bar can stand next to a bar that was only found after it.
  if (taken.top || taken.bottom) visit(root, (n) => { const bar = browserBar(n, root, nodes, taken); if (bar) add('browser-bar', [n], bar, bar.edge); return !!bar; });
  return parts;
}

/** The screens that a layer shows on devices, outermost first, and what says so. */
function screensOn(root: DesignNode, nodes: Nodes): { screen: DesignNode; look: Look }[] {
  const out: { screen: DesignNode; look: Look }[] = [];
  const r = boxOf(root)!;
  // With a status bar at its own edge, it is a screen itself.
  if (kidsOf(root, nodes).some(function own(n): boolean { const b = boxOf(n)!; return b.y - r.y <= 1 && b.width >= r.width * 0.9 && (!!statusBar(n, root, nodes) || kidsOf(n, nodes).some(own)); })) return out;
  const visit = (n: DesignNode, mockup: string | null) => {
    const kids = kidsOf(n, nodes);
    const body = kids.find((k) => MOCKUP.test(nameOf(k)) && !textsIn(k, nodes).length)?.name;
    for (const c of kids) {
      const b = boxOf(c)!;
      const own = MOCKUP.test(nameOf(c));
      const inset = b.x - r.x >= 2 && right(r) - right(b) >= 2 && b.y - r.y >= 2 && under(r) - under(b) >= 2;
      if (!own && inset && b.width >= 300 && b.height >= 300 && kidsOf(c, nodes).length) {
        const bar = findParts(c, nodes).find((p) => p.kind === 'status-bar');
        const around = body ?? mockup;
        if (bar) { out.push({ screen: c, look: { by: `it has a status bar of its own${around ? `, and "${around}" is around it` : ''}`, confidence: around ? 0.95 : 0.85 } }); continue; }
        if (around && SCREEN_WIDTHS.has(Math.round(b.width))) { out.push({ screen: c, look: { by: `it is as wide as a screen, and "${around}" is around it`, confidence: 0.8 } }); continue; }
      }
      visit(c, own ? c.name : mockup);
    }
  };
  visit(root, MOCKUP.test(nameOf(root)) ? root.name : null);
  return out;
}

/** Tells apart what is designed and what only shows it on a device. Inferred from names, contents and places. */
export function findDevice(nodes: Nodes, rootId: string): Device {
  const root = nodes.get(rootId);
  const none: Device = { screenId: rootId, mockup: null, screens: [], parts: [], nodeIds: new Set(), top: 0, bottom: 0, corners: null };
  const r = root && boxOf(root);
  if (!root || !r) return none;
  const shows = screensOn(root, nodes);
  const [first] = shows;
  if (first) {
    const s = boxOf(first.screen)!;
    const mine = new Set(allIn(first.screen, nodes).map((n) => n.id));
    // A page that shows a phone among other things is about more than that phone.
    const alone = shows.length === 1 && s.width * s.height >= r.width * r.height * 0.5 && !allIn(root, nodes).some((n) => !mine.has(n.id) && n.typography?.characters.trim());
    if (!alone) return { ...none, screens: shows.map((x) => ({ id: x.screen.id, name: x.screen.name })) };
    let screen = first.screen;
    for (let kids = kidsOf(screen, nodes); kids.length === 1 && kidsOf(kids[0]!, nodes).length && (['x', 'y', 'width', 'height'] as const).every((k) => Math.abs(boxOf(kids[0]!)![k] - s[k]) <= 0.5); kids = kidsOf(screen, nodes)) screen = kids[0]!;
    return { ...findDevice(nodes, screen.id), mockup: { nodeId: rootId, name: root.name, why: first.look.by, confidence: first.look.confidence } };
  }
  const parts = findParts(root, nodes);
  const reach = (edge: 'top' | 'bottom') => Math.max(0, ...parts.filter((p) => p.edge === edge).map((p) => p.reach));
  const radii = root.style.cornerRadii;
  const screen = r.width >= 320 && r.width <= 480 && r.height >= 560 && r.height >= r.width * 1.6;
  return {
    ...none, parts, top: reach('top'), bottom: reach('bottom'), nodeIds: new Set(parts.flatMap((p) => p.nodeIds.flatMap((id) => allIn(nodes.get(id)!, nodes).map((n) => n.id)))),
    corners: screen && radii && radii[0] > 0 && radii.every((x) => x === radii[0]) ? radii : null,
  };
}
/** When everything a design shows is to be built. */
export const noDevice = (rootId: string): Device => ({ screenId: rootId, mockup: null, screens: [], parts: [], nodeIds: new Set(), top: 0, bottom: 0, corners: null });

/** What is left out of a page, for people and agents. */
export interface LeftOut { what: string; name: string; nodeIds: string[]; recognisedBy: string; confidence: number; room?: string }
export const describeParts = (d: Pick<Device, 'parts'>): LeftOut[] => d.parts.map((p) => ({
  what: DEVICE_PARTS[p.kind], name: p.name, nodeIds: p.nodeIds, recognisedBy: p.why, confidence: p.confidence, ...(p.edge ? { room: `${Math.round(p.reach)}px at the ${p.edge}, kept with env(safe-area-inset-${p.edge})` } : {}),
}));
