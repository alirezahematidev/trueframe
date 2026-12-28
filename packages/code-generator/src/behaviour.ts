import type { GraphClient } from '@pixelforge/core-client';
import type { Behaviour, DesignNode, Device, Interaction, Motion, PrototypeAction, Transition } from '@pixelforge/shared-types';
import { elementsIn } from './natural.ts';
import { camel, kebab, nameWords } from './names.ts';
import { assetsNeeded, buildTree, find, loadNodes, splitLayers, type Act, type AssetFile, type AssetNeed, type Css, type ElementNode, type Reuse, type State, type TreeInput } from './tree.ts';

/** A layer from outside the frame, such as the variant that a prototype changes to. */
export interface LinkedLayer { graph: GraphClient; id: string; /** Why what is in it is not known. */ shell: string | null }
export type FindLinked = (ids: string[]) => Promise<Map<string, LinkedLayer>>;

/** A change to another variant, and the state it is in the code. */
interface Change { nodeId: string; owner: string; from: string; to: string; when: State['when']; once: boolean; transition: Transition | null; at: Behaviour }
export interface BehaviourPlan { acts: Map<string, Act[]>; changes: Change[]; /** What is to be done, in the order of the design. */ list: Behaviour[]; linked: Map<string, LinkedLayer>; clicks: Map<Behaviour, Act> }

/** Web addresses, mail and telephone. A design is not trusted with anything else, such as a script. */
const safeUrl = (url: string | undefined): string | null => (url && /^(https?:\/\/|mailto:|tel:)[^\s]+$/i.test(url.trim()) ? url.trim() : null);
const strip = (id: string) => id.replace(/^I/, '');
const inside = (instance: string, layer: string) => `I${strip(instance)};${strip(layer)}`;
const RESERVED = new Set('break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield await async styles value event emit ref on off'.split(' '));
const PASSIVE = /^(default|rest|normal|off|no|false|inactive|unselected|unchecked|closed|collapsed|idle|enabled)$/i;

const variantOf = (name: string) => new Map(name.split(',').flatMap((p) => { const [k, v] = p.split('='); return k && v ? [[k.trim(), v.trim()] as const] : []; }));
/** What a state is called: `State=Selected` is selected, `Open=True` is open. */
function stateName(from: string, to: string, taken: ReadonlySet<string>): string {
  const [a, b] = [variantOf(from), variantOf(to)];
  const [prop, value] = [...b].find(([k, v]) => a.get(k) !== v) ?? [];
  const said = value && /^(true|on|yes)$/i.test(value) ? prop : value && !PASSIVE.test(value) ? value : null;
  const word = camel(nameWords(said ?? '').slice(0, 3).join('-'));
  const base = /^[a-z]\w*$/i.test(word) && !RESERVED.has(word) ? word : 'changed';
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
  return name;
}

/** The instance whose variant changes: the nearest one around the layer that is of the same set. */
export function ownerOf(n: DesignNode, set: string | null, nodes: ReadonlyMap<string, DesignNode>, setOf: (instance: DesignNode) => string | null | undefined): DesignNode | null {
  const instances: DesignNode[] = [];
  for (let p: DesignNode | undefined = n; p; p = nodes.get(p.parentId ?? '')) if (p.nodeType === 'INSTANCE') instances.push(p);
  return instances.find((x) => set && setOf(x) === set) ?? (n.nodeType === 'INSTANCE' ? n : instances[0]) ?? null;
}

/** Everything a frame's prototype and animations ask for, before any of it is written. */
export async function planBehaviour(o: { nodes: Map<string, DesignNode>; device: Device; reuse: ReadonlyMap<string, Reuse>; linked?: FindLinked | undefined }): Promise<BehaviourPlan> {
  const { nodes } = o;
  const able = [...nodes.values()].filter((n) => n.effectiveVisible && n.geometry.absoluteBounds && !o.device.nodeIds.has(n.id));
  const plan: BehaviourPlan = { acts: new Map(), changes: [], list: [], linked: new Map(), clicks: new Map() };
  const busy = able.filter((n) => n.interactions?.length);
  const changes = (i: Interaction) => i.actions.filter((a) => a.kind === 'change_to' && a.destinationId);
  const mains = (n: DesignNode): string[] => { const out: string[] = []; for (let p: DesignNode | undefined = n; p; p = nodes.get(p.parentId ?? '')) if (p.component?.componentId && p.nodeType === 'INSTANCE') out.push(p.component.componentId); return out; };
  const ids = busy.flatMap((n) => n.interactions!.flatMap((i) => [...i.actions.flatMap((a) => a.destinationId ?? []), ...(changes(i).length ? mains(n) : [])]));
  if (ids.length && o.linked) plan.linked = await o.linked([...new Set(ids)]);
  const target = new Map(await Promise.all([...plan.linked].map(async ([id, l]) => [id, await l.graph.node(l.id)] as const)));
  const taken = new Set<string>();

  const leadsBack = (to: string, from: string, triggers: Interaction['trigger'][]) => !!target.get(to)?.interactions?.some((i) => triggers.includes(i.trigger) && i.actions.some((a) => a.kind === 'change_to' && a.destinationId === from));

  const one = (n: DesignNode, i: Interaction, a: PrototypeAction) => {
    const to = a.destinationId ? target.get(a.destinationId)?.name ?? nodes.get(a.destinationId)?.name ?? null : a.url ?? null;
    const entry: Behaviour = { nodeId: n.id, name: n.name, trigger: i.trigger, action: a.kind, to, transition: a.transition ?? null, outcome: 'left', how: '', expect: null };
    plan.list.push(entry);
    const left = (how: string) => { entry.how = how; };
    const act = (x: Act) => { plan.acts.set(n.id, [...(plan.acts.get(n.id) ?? []), x]); plan.clicks.set(entry, x); };
    if (a.kind === 'change_to') {
      const owner = a.destinationId ? ownerOf(n, target.get(a.destinationId)?.component?.componentSetId ?? null, nodes, (x) => target.get(x.component?.componentId ?? '')?.component?.componentSetId) : null;
      const from = owner?.component?.componentId;
      if (!a.destinationId || !target.has(a.destinationId)) return left('the variant it changes to could not be read');
      if (!owner || !from) return left('no component instance is around it whose variant could change');
      if (!target.has(from)) return left('the variant that is shown now could not be read, so what changes is not known');
      const when = i.trigger === 'click' ? 'on' as const
        : i.trigger === 'hover' || (i.trigger === 'mouse_enter' && leadsBack(a.destinationId, from, ['mouse_leave'])) ? 'hover' as const
        : i.trigger === 'press' || (i.trigger === 'mouse_down' && leadsBack(a.destinationId, from, ['mouse_up'])) ? 'active' as const : null;
      if (i.trigger === 'mouse_leave' || i.trigger === 'mouse_up') return left('it only ends what another interaction began');
      if (!when) return left(i.trigger.startsWith('mouse_') ? 'it stays changed after the pointer is gone, which no state in CSS does' : `a change on "${i.trigger.replace('_', ' ')}" is not generated`);
      if (when !== 'on' && owner !== n) return left(`a part of "${owner.name}" changes the whole of it, which is not generated for ${when === 'hover' ? 'hover' : 'press'}`);
      const once = when === 'on' && !leadsBack(a.destinationId, from, ['click']);
      if (when === 'on') {
        const state = stateName(target.get(from)!.name, target.get(a.destinationId)!.name, taken);
        taken.add(state);
        act({ kind: 'toggle', owner: owner.id, state, once });
      }
      plan.changes.push({ nodeId: n.id, owner: owner.id, from, to: a.destinationId, when, once, transition: a.transition ?? null, at: entry });
      return;
    }
    if (i.trigger !== 'click') return left(`"${a.kind.replace('_', ' ')}" on "${i.trigger.replace('_', ' ')}" is not generated; only clicks lead somewhere`);
    if (i.actions.length > 1 && i.actions.some((x) => x.kind === 'conditional')) return left('it belongs to a condition, which is not generated');
    switch (a.kind) {
      case 'url': { const href = safeUrl(a.url); return href ? act({ kind: 'link', href, newTab: !!a.newTab }) : left('its address is not a web, mail or telephone address, so it was not written'); }
      case 'navigate': return act({ kind: 'call', event: 'navigate', value: to ?? a.destinationId ?? null });
      case 'overlay': case 'swap_overlay': return act({ kind: 'call', event: 'open', value: to ?? a.destinationId ?? null });
      case 'close': return act({ kind: 'call', event: 'close', value: null });
      case 'back': return act({ kind: 'back' });
      case 'scroll_to': return a.destinationId && nodes.get(a.destinationId)?.effectiveVisible ? act({ kind: 'scroll', nodeId: a.destinationId }) : left('it scrolls to a layer that is not in this frame');
      default: return left({ set_variable: 'it sets a Figma variable, which the page does not have', set_variable_mode: 'it switches the mode of Figma variables, which is up to the theme of the project', conditional: 'it depends on a condition on Figma variables', media: 'it controls a video or sound' }[a.kind as string] ?? 'PixelForge does not know this action');
    }
  };
  for (const n of busy) for (const i of n.interactions!) for (const a of i.actions) one(n, i, a);
  return plan;
}

/** Whether something of what a CSS property says can be passed through in steps. */
const JUMPS = new Set(['display', 'background-image', 'flex-direction', 'align-items', 'justify-content', 'text-transform', 'text-decoration-line', 'font-family', 'font-style', 'white-space', 'border-style', 'overflow', 'position', 'box-sizing', 'align-self', 'flex-wrap', 'text-align', 'object-fit']);
const UNSET: Css = {
  'background-color': 'transparent', 'background-image': 'none', 'box-shadow': 'none', outline: 'none', 'outline-offset': '0', opacity: '1', 'border-radius': '0', filter: 'none', 'backdrop-filter': 'none', 'text-shadow': 'none', 'border-width': '0',
  'text-decoration-line': 'none', 'text-transform': 'none', 'font-style': 'normal', 'letter-spacing': 'normal', padding: '0', gap: '0', transform: 'none', width: 'auto', height: 'auto', 'min-width': 'auto', 'min-height': 'auto', 'mix-blend-mode': 'normal',
};
/** Where a layer stands is decided by what is around it, so only what it is itself is compared. */
const KEPT = new Set(['position', 'z-index', 'direction', 'font-family', 'white-space', 'flex', 'flex-shrink', 'align-self', 'box-sizing', 'transform-origin', 'cursor', 'margin']);

const channels = (hex: string) => { const v = hex.slice(1); return [0, 2, 4, 6].map((i) => (v.length > i ? parseInt(v.slice(i, i + 2), 16) : 255)) as [number, number, number, number]; };
/** A plain colour laid over another is one colour. As a second background it could not fade in. */
export function flattened(css: Css): Css {
  const layers = splitLayers(css['background-image'] ?? '');
  const flat = layers.map((l) => /^linear-gradient\((#[0-9a-f]{6}(?:[0-9a-f]{2})?), \1\)$/i.exec(l)?.[1]);
  if (!layers.length || flat.some((c) => !c)) return css;
  const { 'background-image': _, 'background-size': _s, 'background-position': _p, 'background-repeat': _r, ...rest } = css;
  let base = css['background-color'];
  for (const over of (flat as string[]).reverse()) {
    const [r, g, b, a] = channels(over);
    if (a === 255 || !base || base === 'transparent') { base = over; continue; }
    if (/^#[0-9a-f]{6}$/i.test(base)) { const under = channels(base); base = `#${[r, g, b].map((c, i) => Math.round(c * (a / 255) + under[i]! * (1 - a / 255)).toString(16).padStart(2, '0')).join('')}`.toUpperCase(); continue; }
    // Over a colour that is itself see-through, the two do not simply add up.
    if (!/^var\(/.test(base)) return css;
    base = `color-mix(in srgb, ${over.slice(0, 7)} ${Math.round((a / 255) * 1000) / 10}%, ${base})`;
  }
  return { ...rest, 'background-color': base! };
}

const textOf = (e: ElementNode): string | null => (e.children.length && e.children.some((c) => typeof c === 'string') ? e.children.map((c) => (typeof c === 'string' ? c : textOf(c) ?? '')).join('') : null);
/** What a picture shows, as far as the design tells. */
function drawing(id: string | undefined, nodes: Map<string, DesignNode>): string {
  const n = id ? nodes.get(id) : undefined;
  if (!n) return '';
  const paint = (p: DesignNode['style']['fills']) => p.filter((f) => f.visible).map((f) => [f.kind, f.hex, f.opacity, f.image?.imageRef]);
  const size = n.geometry.size ?? n.geometry.absoluteBounds;
  return JSON.stringify([n.nodeType, n.component?.componentId, size && [Math.round('x' in size && !('width' in size) ? size.x : (size as { width: number }).width), 0], paint(n.style.fills), paint(n.style.strokes), n.childIds.filter((c) => nodes.get(c)?.visible).map((c) => drawing(c, nodes))]);
}
/** Pairs layers of two variants by their names, and what is left by its place if as much is left on both sides. */
function pair(a: ElementNode[], b: ElementNode[]): { both: [ElementNode, ElementNode][]; gone: ElementNode[]; fresh: { e: ElementNode; after: ElementNode | null }[] } {
  const free = new Set(b);
  const both: [ElementNode, ElementNode][] = [];
  const gone: ElementNode[] = [];
  for (const x of a) { const y = [...free].find((c) => c.name === x.name && (c.tag === 'img') === (x.tag === 'img')) ?? [...free].find((c) => c.name === x.name); if (y) { free.delete(y); both.push([x, y]); } else gone.push(x); }
  const rest = [...free];
  if (gone.length === rest.length && gone.every((x, i) => (x.tag === 'img') === (rest[i]!.tag === 'img') && (textOf(x) === null) === (textOf(rest[i]!) === null))) { gone.forEach((x, i) => both.push([x, rest[i]!])); return { both, gone: [], fresh: [] }; }
  const partner = new Map(both.map(([x, y]) => [y, x]));
  return { both, gone, fresh: rest.map((e) => ({ e, after: b.slice(0, b.indexOf(e)).reverse().map((y) => partner.get(y)).find((x) => x) ?? null })) };
}

export interface ApplyInput {
  root: ElementNode; nodes: Map<string, DesignNode>; device: Device; plan: BehaviourPlan; reuse: ReadonlyMap<string, Reuse>;
  /** What the trees of the variants are built with. */
  tree: Omit<TreeInput, 'graph' | 'rootId' | 'assets' | 'reuse' | 'acts' | 'tokens' | 'elements'>;
  tokensOf: (graph: GraphClient, id: string) => Promise<TreeInput['tokens']>;
  /** Files for pictures of another variant. Those it could not get are missing. */
  pictures: (needs: AssetNeed[]) => Promise<Map<string, AssetFile>>;
}

/** Writes the states, clicks and animations into the finished tree, and says for each what became of it. */
export async function applyBehaviour(o: ApplyInput): Promise<{ list: Behaviour[]; notes: string[] }> {
  const { root, nodes, plan, reuse } = o;
  const notes: string[] = [];
  const elements = new Map<string, ElementNode>();
  /** What reacts for a layer: its element, or what was put around it for that. */
  const control = new Map<string, ElementNode>();
  const parents = new Map<ElementNode, ElementNode>();
  const index = (e: ElementNode) => {
    for (const id of e.ids) { if (!elements.has(id)) elements.set(id, e); if (!control.has(id)) control.set(id, e); }
    for (const id of e.wraps ?? []) control.set(id, e);
    for (const c of elementsIn(e)) { parents.set(c, e); index(c); }
  };
  index(root);
  /** A component of the project that stands for a layer or for something around it. */
  const covering = (id: string): Reuse | null => { for (let n = nodes.get(id); n; n = nodes.get(n.parentId ?? '')) { const r = reuse.get(n.id); if (r) return r; } return null; };
  const nameOf = (id: string) => nodes.get(id)?.name ?? id;

  // ---- clicks ----
  for (const [entry, act] of plan.clicks) {
    const el = control.get(entry.nodeId);
    const own = covering(entry.nodeId);
    const written = [el, ...(el ? elementsIn(el) : [])].some((e) => e?.acts?.includes(act)) || (act.kind === 'link' && el?.attrs['href'] === act.href);
    if (!written) {
      if (act.kind === 'toggle' && own) { entry.outcome = 'component'; entry.how = `<${own.name}> of the project keeps this state itself`; entry.expect = { kind: 'reacts', when: 'on' }; }
      else if (own) entry.how = `<${own.name}> of the project stands there and takes no ${act.kind === 'link' || act.kind === 'scroll' ? 'address' : 'click'}; connect it by hand`;
      else entry.how = !el ? 'it has no element of its own on the page' : el === root && !el.acts ? 'a click anywhere on a whole screen is how a prototype goes on, not something a page does' : el.tag === 'button' || el.tag === 'span' ? 'it is inside another control, and one control must not hold another' : 'it holds other controls, and a link must not';
      continue;
    }
    entry.outcome = 'generated';
    if (act.kind === 'link') { entry.how = `<a href="${act.href}">`; entry.expect = { kind: 'link', href: act.href }; }
    if (act.kind === 'scroll') { entry.how = `a link to "${nameOf(act.nodeId)}" on the same page. It scrolls smoothly if the page has scroll-behavior: smooth`; entry.expect = { kind: 'scroll', nodeId: act.nodeId }; }
    if (act.kind === 'back') { entry.how = 'goes back in the history of the browser'; entry.expect = { kind: 'back' }; }
    if (act.kind === 'call') {
      const event = `on${act.event[0]!.toUpperCase()}${act.event.slice(1)}`;
      entry.how = `calls ${event}${act.value === null ? '' : ` with "${act.value}"`}. ${act.event === 'navigate' ? 'Which page that is, the design does not say; connect it to your router' : act.event === 'open' ? 'What opens is another frame and is not part of this component' : 'Closing is up to what shows it'}`;
      entry.expect = { kind: 'call', event: act.event, value: act.value };
    }
    if (act.kind === 'toggle') { const owner = control.get(act.owner); if (owner) owner.switches = act.state; }
  }

  // ---- changes to another variant ----
  const trees = new Map<string, Promise<{ root: ElementNode; nodes: Map<string, DesignNode>; graph: GraphClient }>>();
  const variant = (id: string) => {
    const l = plan.linked.get(id)!;
    let t = trees.get(id);
    if (!t) trees.set(id, t = (async () => {
      const own = await loadNodes(l.graph, l.id);
      const tokens = await o.tokensOf(l.graph, l.id);
      return { root: (await buildTree({ ...o.tree, graph: l.graph, rootId: l.id, assets: new Map(), reuse: new Map(), tokens }, own)).root, nodes: own, graph: l.graph };
    })());
    return t;
  };
  const moving = new Map<ElementNode, Map<string, string>>();
  for (const c of plan.changes) {
    const entry = c.at;
    const own = covering(c.owner);
    if (own && c.when !== 'on') { entry.outcome = 'component'; entry.how = `<${own.name}> of the project looks its own way ${c.when === 'hover' ? 'under the pointer' : 'while it is pressed'}`; entry.expect = { kind: 'reacts', when: c.when }; continue; }
    const page = elements.get(c.owner);
    const anchor = control.get(c.owner);
    if (!page || !anchor || own) { if (!entry.how) entry.how = 'it has no element of its own on the page'; continue; }
    // A click that nothing on the page takes switches nothing.
    if (c.when === 'on' && entry.outcome !== 'generated') continue;
    const [a, b] = await Promise.all([variant(c.from), variant(c.to)]);
    const shell = plan.linked.get(c.to)!.shell ?? plan.linked.get(c.from)!.shell;
    const changed: { nodeId: string; css: Css }[] = [];
    const kept: string[] = [];
    const ms = Math.round(c.transition?.durationMs ?? 0);
    const curve = c.transition?.easing.css ?? 'ease-out';
    const set = (e: ElementNode, css: Css, id: string | undefined) => {
      if (!Object.keys(css).length) return;
      (e.states ??= []).push({ when: c.when, of: e === anchor ? null : anchor, css });
      if (id) changed.push({ nodeId: id, css });
      if (ms > 0) for (const p of Object.keys(css)) if (!JUMPS.has(p)) { const m = moving.get(e) ?? new Map<string, string>(); if (!m.has(p)) m.set(p, `${ms}ms ${curve}`); moving.set(e, m); }
    };
    const extra = new Set<ElementNode>();
    const visible = (e: ElementNode) => e.css['display'] ?? (e.tag === 'span' && !e.css['width'] && !e.css['height'] ? 'inline' : 'block');
    const phrasing = (e: ElementNode): ElementNode => ({ ...e, tag: /^(div|p|h\d|button)$/.test(e.tag) ? 'span' : e.tag, attrs: e.tag === 'button' ? {} : e.attrs, children: e.children.map((x) => (typeof x === 'string' ? x : phrasing(x))) });
    const inControl = (e: ElementNode | undefined): boolean => !!e && (e.tag === 'button' || e.tag === 'a' || inControl(parents.get(e)));
    /** Puts a layer that only the other variant has next to where it belongs, out of sight until then. */
    const add = async (parent: ElementNode, after: ElementNode | null, fresh: ElementNode, swaps = false): Promise<boolean> => {
      const id = fresh.ids[0];
      if (!id) return false;
      const needs = assetsNeeded(b.nodes, id, new Map(), await b.graph.device(plan.linked.get(c.to)!.id));
      const foreign = plan.linked.get(c.to)!.id !== c.to;
      const files = needs.length && !foreign ? await o.pictures(needs) : new Map<string, AssetFile>();
      if (needs.some((n) => !files.has(n.reference))) { kept.push(`"${fresh.name}" of the other variant is missing, because its picture ${foreign ? 'is in the file of its library' : 'could not be exported'}`); return false; }
      const again = needs.length ? find((await buildTree({ ...o.tree, graph: b.graph, rootId: plan.linked.get(c.to)!.id, assets: files, reuse: new Map(), tokens: await o.tokensOf(b.graph, plan.linked.get(c.to)!.id) }, b.nodes)).root, id) : fresh;
      if (!again) return false;
      const e = inControl(parent) ? phrasing(again) : { ...again };
      const show = visible(e);
      e.css = { ...e.css, display: 'none' };
      let at = after ? parent.children.indexOf(after) + 1 : 0;
      // What took the place of the layer before it comes first.
      if (!swaps) while (extra.has(parent.children[at] as ElementNode)) at++;
      parent.children.splice(at, 0, e);
      extra.add(e);
      parents.set(e, parent);
      set(e, { display: show }, id);
      return true;
    };
    const change = async (e: ElementNode, x: ElementNode, y: ElementNode): Promise<void> => {
      const id = e.ids[0] ?? x.ids[0];
      if (e.component && !e.component.takesClass && !e.component.element) { if (drawing(x.ids[0], a.nodes) !== drawing(y.ids[0], b.nodes)) kept.push(`<${e.component.name}> stays as it is`); return; }
      const parent = parents.get(e);
      const [was, now] = [textOf(x), textOf(y)];
      const picture = x.tag === 'img' || y.tag === 'img';
      const other = picture ? drawing(x.ids[0], a.nodes) !== drawing(y.ids[0], b.nodes) : was !== now || (was !== null && elementsIn(x).length + elementsIn(y).length > 0 && JSON.stringify(x.children) !== JSON.stringify(y.children));
      if (other) {
        // What the frame puts in place of the component's own text or icon stays in every variant, as in Figma.
        const own = picture ? nodes.get(e.ids.at(-1) ?? '')?.component?.componentId === a.nodes.get(x.ids.at(-1) ?? '')?.component?.componentId : textOf(e) === was;
        if (own && parent && e !== page) { if (await add(parent, e, y, true)) set(e, { display: 'none' }, id); return; }
        if (!own && picture) return;
      }
      const from = x.css;
      // Only where the page can fade from a colour to another is a second layer of colour one of them.
      const to = from['background-image'] ? y.css : flattened(y.css);
      const css: Css = {};
      for (const p of new Set([...Object.keys(from), ...Object.keys(to)])) {
        if (from[p] === to[p] || KEPT.has(p) || (picture && !['opacity', 'width', 'height', 'left', 'top', 'right', 'bottom'].includes(p))) continue;
        const v = to[p] ?? UNSET[p];
        // The page may have a size of its own for it, given by the frame.
        if ((p === 'width' || p === 'height') && e.css[p] !== from[p]) continue;
        if (v === undefined) { kept.push(`${p} of "${x.name}"`); continue; }
        css[p] = v;
      }
      if (css['border-width'] && css['border-width'] !== '0') { css['border-style'] ??= to['border-style'] ?? 'solid'; if (to['border-color']) css['border-color'] ??= to['border-color']; if (!from['border-width'] && !e.css['border-width']) kept.push(`"${x.name}" gets a border that takes room`); }
      set(e, css, id);
      if (picture || was !== null || now !== null) return;
      const p = pair(elementsIn(x), elementsIn(y));
      const mine = new Map<ElementNode, ElementNode>();
      const free = new Set(elementsIn(e));
      const seek = (z: ElementNode): ElementNode | null => {
        for (const i of z.ids) { const hit = elements.get(inside(c.owner, i)); if (hit) { free.delete(hit); return hit; } }
        const hit = [...free].find((f) => f.name === z.name);
        if (hit) free.delete(hit);
        return hit ?? null;
      };
      for (const z of elementsIn(x)) { const hit = seek(z); if (hit) mine.set(z, hit); }
      for (const [z, w] of p.both) { const hit = mine.get(z); if (hit) await change(hit, z, w); else if (JSON.stringify([z.css, textOf(z)]) !== JSON.stringify([w.css, textOf(w)])) kept.push(`"${z.name}" was not found on the page`); }
      for (const z of p.gone) { const hit = mine.get(z); if (hit) set(hit, { display: 'none' }, hit.ids[0]); }
      for (const { e: w, after } of p.fresh) await add(e, (after && mine.get(after)) ?? null, w);
    };
    await change(page, a.root, b.root);
    const what = c.when === 'hover' ? 'under the pointer' : c.when === 'active' ? 'while it is pressed' : c.once ? 'after a click, for good' : 'by a click, and back by another';
    const unknown = shell ? `. Only its outside was compared: what is inside the variant is not known, because ${shell}` : '';
    if (!changed.length && c.when === 'on') {
      const act = plan.clicks.get(entry);
      for (const e of [control.get(c.nodeId), ...(control.has(c.nodeId) ? elementsIn(control.get(c.nodeId)!) : [])]) if (e?.acts) e.acts = e.acts.filter((x) => x !== act);
      delete anchor.switches;
    }
    if (!changed.length) { entry.expect = null; entry.outcome = 'left'; entry.how = `nothing was found that changes ${what}${unknown}${kept.length ? `. Not taken over: ${[...new Set(kept)].join('; ')}` : ''}`; continue; }
    entry.outcome = 'generated';
    entry.how = `${changed.length === 1 ? 'one element changes' : `${changed.length} elements change`} ${what}${ms ? `, over ${ms}ms` : ''}${c.transition && !c.transition.easing.exact ? `. Figma does not publish the numbers of its curve "${c.transition.easing.kind}", so it is close to it, not the same` : ''}${kept.length ? `. Not taken over: ${[...new Set(kept)].join('; ')}` : ''}${unknown}`;
    entry.expect = { kind: 'state', when: c.when, once: c.once, changes: changed, durationMs: ms };
  }
  for (const [e, props] of moving) e.css['transition'] = [...props].map(([p, how]) => `${p} ${how}`).join(', ');

  // ---- keyframes ----
  const names = new Set<string>();
  for (const n of nodes.values()) {
    if (!n.motion?.tracks.length && !n.motion?.notRead.length) continue;
    const m = n.motion;
    const properties = [...new Set(m.tracks.map((t) => t.property))];
    const entry: Behaviour = { nodeId: n.id, name: n.name, trigger: 'animation', action: 'animation', to: null, transition: null, outcome: 'left', how: '', expect: null };
    plan.list.push(entry);
    const lost = m.notRead.length ? `. Not taken over: ${m.notRead.join(', ')}` : '';
    if (!m.tracks.length) { entry.how = `CSS cannot animate what moves here: ${m.notRead.join(', ')}`; continue; }
    const el = elements.get(n.id);
    if (!el || !n.effectiveVisible || o.device.nodeIds.has(n.id)) { const own = covering(n.id); entry.how = own ? `<${own.name}> of the project stands there` : 'it has no element of its own on the page'; continue; }
    if (el.component && !el.component.takesClass && !el.component.element) { entry.how = `<${el.component.name}> of the project takes no class`; continue; }
    animate(el, n, m, names);
    entry.outcome = 'generated';
    entry.how = `${properties.join(', ')} over ${Math.round(m.durationMs)}ms${m.loop === 'loop' ? ', again and again' : m.loop === 'boomerang' ? ', back and forth' : m.loop === 'once' ? ', once' : ', once; how it repeats is not known'}. For people who asked for less motion it stands still${lost}`;
    entry.expect = { kind: 'animation', durationMs: m.durationMs, endless: m.loop === 'loop' || m.loop === 'boomerang', properties };
  }
  return { list: plan.list, notes };
}

/** One set of keyframes for each rhythm: in CSS, all that a keyframe names moves by the same curve. */
function animate(e: ElementNode, n: DesignNode, m: Motion, taken: Set<string>): void {
  const groups = new Map<string, Motion['tracks']>();
  for (const t of m.tracks) { const key = JSON.stringify(t.keyframes.map((k) => [k.atMs, k.easing.css])); groups.set(key, [...(groups.get(key) ?? []), t]); }
  const base = kebab(n.name, 'motion');
  const loop = m.loop ?? 'once';
  for (const tracks of groups.values()) {
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
    taken.add(name);
    const times = tracks[0]!.keyframes;
    (e.keyframes ??= []).push({ name, durationMs: m.durationMs, loop, steps: times.map((k, i) => ({ percent: Math.round((k.atMs / (m.durationMs || 1)) * 10_000) / 100, css: Object.fromEntries(tracks.map((t) => [t.property, t.keyframes[i]!.value])), easing: k.easing.css })) });
  }
  if (m.transformOrigin) e.css['transform-origin'] ??= m.transformOrigin;
}
