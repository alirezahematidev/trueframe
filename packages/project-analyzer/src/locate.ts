import { posix } from 'node:path';
import { findComponents, type ComponentInfo } from './components.ts';
import type { ProjectFiles } from './files.ts';
import { importResolver } from './imports.ts';
import { appFolder } from './inspect.ts';
import { words } from './match.ts';

/** Something a design says that may also be said in the code. */
export interface Clue { text: string; /** How much it says about what the design is. 1 is ordinary. */ weight: number }
/** A change to the project, newest first. */
export interface Commit { id: string; date: string; subject: string; files: string[] }
export interface LocateInput {
  clues: Clue[];
  /** Texts the design shows. One that also stands in a file points at that file. */
  texts?: string[];
  /** An address or path of the app where the design belongs. */
  page?: string | undefined;
  history?: Commit[];
  /** Changed and not committed. Somebody is working on these. */
  changing?: string[];
  /** Components that a running page was seen to draw, with how much they look like the design. */
  onPage?: { name: string; file: string | null; likeness: number | null; size: [number, number] }[];
  limit?: number;
}
export interface Place {
  file: string;
  /** The components in it. The first is the one that the clues fit best. */
  components: { name: string; line: number; exported: boolean }[];
  /** Between 0 and 1, for the order only: it is no probability. */
  score: number;
  evidence: string[];
  /** Files that use it directly. */
  usedBy: string[];
  /** Pages it ends up on. */
  pages: string[]; pageCount: number;
  /** Other files of the same component or feature, in its folder. */
  beside: string[];
}
export interface Located { places: Place[]; /** The file of the page that was asked for. */ page: { file: string; route: string } | null; notes: string[] }

const CODE = /\.([jt]sx?|vue|svelte|astro)$/;
const ASIDE = /\.(test|spec|stories|story|d|mock)\.[jt]sx?$|(^|\/)(__tests__|__mocks__|tests?|e2e|stories|cypress|playwright)\//;
/** Words that say how code is written, not what it is about. */
const EMPTY = new Set(['index', 'src', 'app', 'apps', 'component', 'components', 'shared', 'common', 'lib', 'use', 'props', 'type', 'types', 'default', 'style', 'styles', 'the', 'and', 'for', 'with', 'from', 'test', 'instance', 'frame', 'copy', 'new', 'medium', 'variant', 'of', 'a', 'an', 'in', 'on', 'to', 'v']);
const wordsOf = (s: string) => words(s).filter((w) => w.length > 1 && !EMPTY.has(w) && !/^\d+$/.test(w)).map((w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w));
/** Persian and Arabic are written with joiners and letters that look the same and are not. */
export const plainText = (s: string) => s.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u00ad]/g, ' ').replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ').trim().toLowerCase();

/** Pages of an app by the address they are served at, for frameworks that name them by their files. */
export function pagesOf(p: ProjectFiles, home = appFolder(p)): { file: string; route: string }[] {
  const at = home ? `${home}/` : '';
  const out: { file: string; route: string }[] = [];
  for (const file of p.files) {
    if (!file.startsWith(at) || ASIDE.test(file)) continue;
    const f = file.slice(at.length);
    const app = /^(?:src\/)?app\/(?:(.*)\/)?page\.(?:[jt]sx?|mdx?)$/.exec(f) ?? /^(?:src\/)?routes\/(?:(.*)\/)?\+page\.svelte$/.exec(f);
    const pages = /^(?:src\/|app\/)?pages\/(.*?)(?:\/?index)?\.(?:[jt]sx?|vue|astro)$/.exec(f);
    if (app) out.push({ file, route: `/${(app[1] ?? '').split('/').filter((s) => s && !/^\(.*\)$|^@/.test(s)).join('/')}` });
    else if (pages && !/^(_|api(\/|$))/.test(pages[1]!)) out.push({ file, route: `/${pages[1]!}` });
  }
  return out;
}
/** The page an address leads to. One that names it exactly wins over one with a gap for it. */
export function pageAt(pages: { file: string; route: string }[], address: string): { file: string; route: string } | null {
  let path = address;
  try { path = new URL(address, 'http://x').pathname; } catch { /* as it is */ }
  const want = decodeURIComponent(path).split('/').filter(Boolean);
  let best: { page: { file: string; route: string }; score: number } | null = null;
  for (const page of pages) {
    const parts = page.route.split('/').filter(Boolean);
    let score = 0;
    let i = 0;
    let fits = true;
    for (const part of parts) {
      if (/^\[{1,2}\.\.\./.test(part)) { if (i >= want.length && !part.startsWith('[[')) fits = false; score += 0.1; i = want.length; break; }
      if (i >= want.length) { fits = false; break; }
      if (/^\[.*\]$/.test(part)) score += 1; else if (part === want[i]) score += 3; else { fits = false; break; }
      i++;
    }
    if (fits && i === want.length && (!best || score > best.score)) best = { page, score };
  }
  return best?.page ?? null;
}

interface Links { /** Files a file uses. */ to: Map<string, Set<string>>; from: Map<string, Set<string>> }
/** Which file uses which. A file that only hands on what others export is looked through, or everything would use everything. */
export function linksOf(p: ProjectFiles, files: string[]): Links {
  const resolve = importResolver(p);
  const handed = new Map<string, { names: Map<string, { file: string; name: string }>; all: string[] }>();
  const handsOn = (file: string) => {
    let h = handed.get(file);
    if (h) return h;
    h = { names: new Map(), all: [] };
    handed.set(file, h);
    const code = p.read(file);
    for (const m of code.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      const to = resolve(file, m[2]!);
      if (to) for (const part of m[1]!.split(',')) { const [name, as] = part.replace(/^\s*type\s+/, '').trim().split(/\s+as\s+/); if (name) h.names.set(as ?? name, { file: to, name }); }
    }
    for (const m of code.matchAll(/export\s*\*\s*(?:as\s+(\w+)\s*)?from\s*['"]([^'"]+)['"]/g)) { const to = resolve(file, m[2]!); if (to) { if (m[1]) h.names.set(m[1], { file: to, name: '*' }); else h.all.push(to); } }
    return h;
  };
  const defines = (file: string, name: string) => name !== '*' && new RegExp(`\\b(?:function|class|const|let|var|enum|interface|type)\\s+${name.replace(/\$/g, '\\$')}\\b`).test(p.read(file));
  const through = (file: string, name: string, depth = 0): string => {
    if (depth > 6) return file;
    const h = handsOn(file);
    const named = h.names.get(name);
    if (named) return through(named.file, named.name, depth + 1);
    if (h.all.length && !defines(file, name)) for (const next of h.all) { const end = through(next, name, depth + 1); if (defines(end, name)) return end; }
    return file;
  };
  const to = new Map<string, Set<string>>();
  const from = new Map<string, Set<string>>();
  const join = (a: string, b: string) => {
    if (a === b) return;
    (to.get(a) ?? to.set(a, new Set()).get(a)!).add(b);
    (from.get(b) ?? from.set(b, new Set()).get(b)!).add(a);
  };
  for (const f of files) {
    const code = p.read(f);
    for (const m of code.matchAll(/import\s+(type\s+)?([\w$]+)?\s*,?\s*(?:\{([^}]*)\}|\*\s*as\s+[\w$]+)?\s*from\s*['"]([^'"]+)['"]/g)) {
      const at = resolve(f, m[4]!);
      if (!at || m[1]) continue;
      const names = [...(m[2] ? ['default'] : []), ...(m[3]?.split(',') ?? []).map((x) => x.trim()).filter((x) => x && !x.startsWith('type ')).map((x) => x.split(/\s+as\s+/)[0]!)];
      if (names.length) for (const n of names) join(f, through(at, n)); else join(f, at);
    }
    // Loaded when it is needed, and what a file hands on because it chooses between them.
    for (const m of code.matchAll(/(?:import|require)\s*\(\s*(?:\/\*[\s\S]*?\*\/\s*)?['"]([^'"]+)['"]\s*\)/g)) { const at = resolve(f, m[1]!); if (at) join(f, through(at, 'default')); }
    for (const m of code.matchAll(/import\s*['"]([^'"]+)['"]/g)) { const at = resolve(f, m[1]!); if (at) join(f, at); }
  }
  return { to, from };
}

/** Everything that can be reached, with how many steps away it is. */
function reach(start: string[], next: Map<string, Set<string>>): Map<string, number> {
  const far = new Map(start.map((f) => [f, 0]));
  const queue = [...start];
  for (let f = queue.shift(); f !== undefined; f = queue.shift()) for (const n of next.get(f) ?? []) if (!far.has(n)) { far.set(n, far.get(f)! + 1); queue.push(n); }
  return far;
}

interface Doc { file: string; names: Map<string, number>; path: Set<string>; tags: Map<string, number>; body: Map<string, number>; length: number; text: string }
const counted = (list: string[]) => { const m = new Map<string, number>(); for (const w of list) m.set(w, (m.get(w) ?? 0) + 1); return m; };
const DECLARED = /(?:^|\n)\s*(export\s+(?:default\s+)?)?(?:async\s+)?(?:function|const|class)\s+([A-Z][\w$]*)/g;

/**
 * Files that a design may be about, each with what speaks for it. It only gathers evidence:
 * which of them is meant takes understanding, and is for whoever reads this to decide.
 */
export function locate(p: ProjectFiles, o: LocateInput, known: ComponentInfo[] = findComponents(p).components): Located {
  const notes: string[] = [];
  const files = p.files.filter((f) => CODE.test(f) && !ASIDE.test(f));
  const drawn = files.filter((f) => /\.(vue|svelte|astro)$/.test(f) || (/\.[jt]sx?$/.test(f) && /<[A-Za-z>]/.test(p.read(f)) && /\.[jt]sx$|return\s*\(?\s*</.test(f + p.read(f))));
  const links = linksOf(p, files);
  const pages = pagesOf(p);
  const wrappers = files.filter((f) => /(^|\/)(_app|_document|layout|\+layout)\.\w+$/.test(f));

  const page = o.page ? pageAt(pages, o.page) : null;
  if (o.page && !page) notes.push(pages.length ? `No page of the app has the address ${o.page}, so nothing was ruled out by it.` : 'The pages of this app are not named by their files, so its address did not help.');
  const below = page ? reach([page.file], links.to) : null;
  const around = page ? reach(wrappers, links.to) : null;

  // ---- what every file says
  const docs = drawn.map((file): Doc => {
    const code = p.read(file);
    const own = [...code.matchAll(DECLARED)].map((m) => m[2]!);
    const body = [...code.matchAll(/[A-Za-z_$][\w$]*/g)].flatMap((m) => wordsOf(m[0]));
    return { file, names: counted([...new Set([...own, ...known.filter((k) => k.file === file).map((k) => k.name)])].flatMap(wordsOf)), path: new Set(wordsOf(file.replace(/\.\w+$/, ''))), tags: counted([...code.matchAll(/<([A-Z][\w.]*|[a-z]+-[\w-]+)/g)].flatMap((m) => wordsOf(m[1]!))), body: counted(body), length: body.length, text: plainText(code.replace(/&zwnj;/g, '\u200c')) };
  });
  const average = docs.reduce((n, d) => n + d.length, 0) / Math.max(1, docs.length);
  const asked = new Map<string, number>();
  for (const c of o.clues) for (const w of new Set(wordsOf(c.text))) asked.set(w, Math.max(asked.get(w) ?? 0, c.weight));
  const rare = (n: number) => Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
  const spread = new Map([...asked.keys()].map((w) => [w, rare(docs.filter((d) => d.path.has(w) || d.names.has(w) || d.tags.has(w) || d.body.has(w)).length)]));
  const commits = (o.history ?? []).filter((c) => c.files.length <= 80);
  const said = new Map<string, Commit[]>();
  for (const c of commits) for (const f of c.files) { const l = said.get(f); if (l) l.push(c); else said.set(f, [c]); }

  // ---- texts that are written in few files
  const texts = [...new Set((o.texts ?? []).map(plainText))].filter((t) => t.length >= 4 && /\p{L}{3}/u.test(t));
  const holders = new Map(texts.map((t) => [t, docs.filter((d) => d.text.includes(t))]));

  const scored = docs.map((d) => {
    let score = 0;
    const hits: { word: string; worth: number; where: string }[] = [];
    for (const [w, weight] of asked) {
      const often = (d.names.get(w) ?? 0 ? 4 : 0) + (d.path.has(w) ? 3 : 0) + 1.5 * Math.min(3, d.tags.get(w) ?? 0) + 0.5 * Math.min(6, d.body.get(w) ?? 0);
      if (!often) continue;
      const worth = weight * spread.get(w)! * (often * 2.2) / (often + 1.2 * (0.6 + 0.4 * (d.length / average)));
      score += worth;
      hits.push({ word: w, worth, where: d.names.has(w) ? 'name' : d.path.has(w) ? 'path' : d.tags.has(w) ? 'parts' : 'code' });
    }
    const evidence: string[] = [];
    const say = (where: string[], what: string) => { const list = hits.filter((h) => where.includes(h.where)).sort((a, b) => b.worth - a.worth).slice(0, 8).map((h) => h.word); if (list.length) evidence.push(`${what}: ${list.join(', ')}`); };
    say(['name', 'path'], 'Its name and folder say');
    say(['parts'], 'It is made of parts called');
    say(['code'], 'Its code mentions');
    const mine = texts.filter((t) => { const n = holders.get(t)!.length; return n > 0 && n <= 12 && holders.get(t)!.includes(d); });
    for (const t of mine) score += 2.5 * rare(holders.get(t)!.length);
    if (mine.length) evidence.push(`It has texts of the design: ${mine.slice(0, 5).map((t) => `"${t}"${holders.get(t)!.length === 1 ? ' (only here)' : ''}`).join(', ')}`);
    return { d, score, evidence };
  });
  const top = Math.max(0.001, ...scored.map((s) => s.score));

  const ranked = scored.filter((s) => s.score > 0).map((s) => {
    const { file } = s.d;
    let score = s.score / top;
    const evidence = [...s.evidence];
    if (below && page) {
      const far = below.get(file);
      if (far !== undefined) { score *= 1.35; evidence.push(far === 0 ? `It is the page ${page.route} itself` : `The page ${page.route} uses it, ${far} ${far === 1 ? 'step' : 'steps'} away`); } else if (around?.has(file)) score *= 0.7;
      else { score *= 0.35; evidence.push(`The page ${page.route} does not use it`); }
    }
    const names = [...s.d.names.keys()].length ? [...p.read(file).matchAll(DECLARED)].map((m) => m[2]!) : [];
    const here = (o.onPage ?? []).filter((x) => (x.file ? file.endsWith(x.file) || x.file.endsWith(file) : names.includes(x.name)));
    const like = here.toSorted((a, b) => (b.likeness ?? 0) - (a.likeness ?? 0))[0];
    if (like) { score *= 1.2 + 0.5 * (like.likeness ?? 0); evidence.push(`The running page draws ${like.name}, ${like.size.map(Math.round).join('×')} px${like.likeness !== null ? `, which looks ${Math.round(like.likeness * 100)}% like the design` : ''}`); }
    if (o.changing?.includes(file)) { score *= 1.25; evidence.push('It has changes that are not committed: somebody is working on it'); }
    const last = said.get(file)?.[0];
    if (last) {
      const about = new Set(wordsOf(last.subject));
      const shared = [...asked].filter(([w, weight]) => about.has(w) && weight >= 1).length;
      if (shared) score *= 1 + Math.min(0.3, 0.08 * shared);
      evidence.push(`Last commit ${last.date}: ${last.subject.slice(0, 120)}`);
    }
    // Nobody uses it any more, or only its own test does.
    const users = [...(links.from.get(file) ?? [])];
    if (!users.length && !pages.some((x) => x.file === file) && !wrappers.includes(file) && pages.length) { score *= 0.4; evidence.push('No other file uses it'); }
    return { file, score, evidence, users };
  }).sort((a, b) => b.score - a.score).slice(0, o.limit ?? 8);

  const best = ranked[0]?.score ?? 1;
  const isPage = new Map(pages.map((x) => [x.file, x.route]));
  const places = ranked.map(({ file, score, evidence, users }): Place => {
    const code = p.read(file);
    const lineOf = (at: number) => code.slice(0, at).split('\n').length;
    const listed = [...code.matchAll(DECLARED)].filter((m) => !/^[A-Z0-9_$]+$/.test(m[2]!)).map((m) => ({ name: m[2]!, line: lineOf(m.index + m[0].search(/\S/)), exported: !!m[1] || known.some((k) => k.file === file && k.name === m[2]), worth: wordsOf(m[2]!).reduce((n, w) => n + (asked.get(w) ?? 0) * (spread.get(w) ?? 0), 0) }));
    const components = listed.length ? listed.sort((a, b) => Number(b.exported) - Number(a.exported) || b.worth - a.worth).slice(0, 10).map(({ worth: _, ...c }) => c) : known.filter((k) => k.file === file).map((k) => ({ name: k.name, line: 1, exported: true }));
    const up = reach([file], links.from);
    const on = [...up].filter(([f]) => isPage.has(f)).sort((a, b) => a[1] - b[1]).map(([f]) => isPage.get(f)!);
    const dir = posix.dirname(file);
    return { file, components, score: Math.round((score / best) * 100) / 100, evidence, usedBy: users.filter((u) => !ASIDE.test(u)).slice(0, 6), pages: [...new Set(on)].slice(0, 8), pageCount: new Set(on).size, beside: p.files.filter((f) => f !== file && posix.dirname(f) === dir && CODE.test(f)).slice(0, 12) };
  });
  return { places, page, notes };
}
