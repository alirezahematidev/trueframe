import type { Easing, Motion } from '@pixelforge/shared-types';

type Json = Record<string, unknown>;
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(record).filter((x) => x !== null) : []);
const record = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : null);

/**
 * What the Figma desktop app says about animated layers, by node. It writes CSS for most of them,
 * and lists keyframes where it cannot. What fits neither is said to be there but not read.
 */
export function readMotion(answer: unknown): Map<string, Motion | Json> {
  const a = record(answer);
  const cohorts = list(a?.['timelineCohorts']);
  const out = new Map<string, Motion | Json>();
  for (const n of list(a?.['nodes'])) {
    const id = String(n['nodeId'] ?? '');
    if (!id) continue;
    const cohort = cohorts.find((c) => Array.isArray(c['memberNodeIds']) && c['memberNodeIds'].includes(id));
    const loop = (['once', 'loop', 'boomerang'] as const).find((l) => l === cohort?.['loopMode']) ?? null;
    const duration = Number(cohort?.['durationMs'] ?? n['timelineDurationMs'] ?? 0);
    const origin = typeof n['transformOrigin'] === 'string' ? n['transformOrigin'] : null;
    const css = Object.values(record(n['codeSnippets']) ?? {}).find((s): s is string => typeof s === 'string' && s.includes('@keyframes'));
    const read = css ? readKeyframes(css, duration) : null;
    const bindings = record(n['keyframeBindings']);
    if (read) out.set(id, { ...read, loop: loop ?? read.loop, transformOrigin: read.transformOrigin ?? origin });
    else if (bindings && Object.values(bindings).some((b) => Array.isArray(record(b)?.['tracks']))) out.set(id, { animations: bindings, loop, transformOrigin: origin, source: 'figma-desktop' });
    else out.set(id, { durationMs: duration, loop, transformOrigin: origin, source: 'figma-desktop', tracks: [], notRead: ['all of it, because the desktop app describes it in a way PixelForge does not know'] });
    if (n['textAnimations']) { const m = out.get(id)!; m['notRead' as never] = [...((m as Motion).notRead ?? []), 'the animation of single letters or words'] as never; }
  }
  return out;
}

/** The block that starts at `from`, without its braces, and where it ends. */
function block(css: string, from: number): { body: string; end: number } {
  let depth = 1, i = from;
  for (; i < css.length && depth; i++) if (css[i] === '{') depth++; else if (css[i] === '}') depth--;
  return { body: css.slice(from, i - 1), end: i };
}
const declarations = (body: string): [string, string][] => split(body, ';').flatMap((d) => { const i = d.indexOf(':'); return i > 0 ? [[d.slice(0, i).trim(), d.slice(i + 1).trim()] as [string, string]] : []; });
/** Splits where the separator is not inside brackets. */
function split(s: string, by: string): string[] {
  const out = [''];
  let depth = 0;
  for (const c of s) {
    if (c === '(') depth++; else if (c === ')') depth--;
    if (c === by && !depth) out.push(''); else out[out.length - 1] += c;
  }
  return out.map((x) => x.trim()).filter(Boolean);
}
const ms = (t: string) => Number.parseFloat(t) * (t.endsWith('ms') ? 1 : 1000);
const curve = (css: string): Easing => ({ kind: css.split('(')[0]!.replaceAll('-', '_'), css, exact: true });
const TIMING = /^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|(?:cubic-bezier|steps|linear)\(.*\))$/;

/** Keyframes and the animations that use them, out of CSS. `null` when there is nothing in it to use. */
export function readKeyframes(css: string, durationMs = 0): Motion | null {
  const text = css.replace(/\/\*[^]*?\*\//g, '');
  const frames = new Map<string, { at: number; values: [string, string][] }[]>();
  let rest = text;
  for (let m = /@keyframes\s+([\w-]+)\s*\{/.exec(rest); m; m = /@keyframes\s+([\w-]+)\s*\{/.exec(rest)) {
    const { body, end } = block(rest, m.index + m[0].length);
    frames.set(m[1]!, [...body.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, when = '', values = '']) =>
      when.split(',').map((w) => ({ at: w.trim() === 'from' ? 0 : w.trim() === 'to' ? 1 : Number.parseFloat(w) / 100, values: declarations(values) }))).sort((a, b) => a.at - b.at));
    rest = rest.slice(0, m.index) + rest.slice(end);
  }
  const own = new Map(rest.includes('{') ? [...rest.matchAll(/\{([^{}]*)\}/g)].flatMap((m) => declarations(m[1]!)) : declarations(rest));
  const out: Motion = { durationMs, loop: null, transformOrigin: own.get('transform-origin') ?? null, source: 'figma-desktop', tracks: [], notRead: [] };
  const lists = Object.fromEntries(['name', 'duration', 'timing-function', 'delay', 'iteration-count', 'direction'].map((k) => [k, split(own.get(`animation-${k}`) ?? '', ',')]));
  const animations = own.has('animation')
    ? split(own.get('animation')!, ',').map((a) => split(a, ' '))
    : lists['name']!.map((name, i) => ['duration', 'timing-function', 'delay', 'iteration-count', 'direction'].reduce((all, k) => { const v = lists[k]!; return v.length ? [...all, v[i % v.length]!] : all; }, [name]));
  for (const words of animations) {
    const name = words.find((w) => frames.has(w));
    if (!name) continue;
    const times = words.filter((w) => /^-?[\d.]+m?s$/.test(w)).map(ms);
    const [length = durationMs, delay = 0] = times;
    const timing = words.find((w) => TIMING.test(w)) ?? 'ease';
    if (words.includes('infinite')) out.loop = words.some((w) => w.startsWith('alternate')) ? 'boomerang' : 'loop'; else out.loop ??= 'once';
    out.durationMs = Math.max(out.durationMs, length + delay);
    const tracks = new Map<string, Motion['tracks'][number]['keyframes']>();
    for (const f of frames.get(name)!) {
      const easing = f.values.find(([k]) => k === 'animation-timing-function')?.[1] ?? timing;
      for (const [k, v] of f.values) if (k !== 'animation-timing-function') tracks.set(k, [...(tracks.get(k) ?? []), { atMs: Math.round((delay + f.at * length) * 100) / 100, value: v, easing: curve(easing) }]);
    }
    for (const [property, keyframes] of tracks) out.tracks.push({ property, keyframes });
  }
  return out.tracks.length ? out : null;
}
