import { posix } from 'node:path';
import type { ComponentInfo } from './components.ts';
import type { ProjectFiles } from './files.ts';
import type { ProjectProfile } from './inspect.ts';
import { words } from './match.ts';

/** How a project writes its own components, so that a new one looks like the rest. */
export interface Conventions {
  quote: '"' | "'";
  /** Around attributes in markup. */
  attributeQuote: '"' | "'";
  semicolons: boolean;
  indent: string;
  exportKind: 'named' | 'default';
  /** `Card.tsx`, `Card/index.tsx` or `Card/Card.tsx`. */
  layout: 'file' | 'index' | 'folder';
  /** Of the file, or of the folder that is the component. */
  fileCase: 'pascal' | 'camel' | 'kebab';
  /** `{ prefix: '@/', target: 'src/' }`, where the project imports that way rather than with `../`. */
  aliases: { prefix: string; target: string }[];
}

const MARKUP = /\.([jt]sx|vue|svelte)$/;
const written = (c: ComponentInfo) => !c.element && MARKUP.test(c.file);
/** Pages and routes hold components too, but nobody looks for a shared one there. */
const ROUTES = /(^|\/)(pages|routes|app)(\/|$)/;
const isTest = (f: string) => /(^|\/)(tests?|e2e|__tests__|examples?|docs?|stories)\//.test(f);

/** Where a component's own folder or file stands, and how it is laid out: `ui/Card/index.tsx` is `Card` in `ui`. */
function unitOf(c: ComponentInfo): { parent: string; unit: string; layout: Conventions['layout'] } {
  const dir = posix.dirname(c.file);
  const base = posix.basename(c.file).replace(/\.\w+$/, '');
  if (base === 'index' && dir !== '.') return { parent: posix.dirname(dir), unit: dir, layout: 'index' };
  if (base === posix.basename(dir)) return { parent: posix.dirname(dir), unit: dir, layout: 'folder' };
  return { parent: dir, unit: c.file, layout: 'file' };
}

const most = <T>(items: T[], otherwise: T): T => {
  const n = new Map<T, number>();
  for (const i of items) n.set(i, (n.get(i) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? otherwise;
};

const caseOf = (names: string[]): Conventions['fileCase'] => {
  const [pascal, camel, kebab] = [/^[A-Z]/, /^[a-z][a-z\d]*[A-Z]/, /^[a-z][a-z\d]*-/].map((re) => names.filter((n) => re.test(n)).length) as [number, number, number];
  if (pascal >= names.length / 2) return 'pascal';
  // `button.tsx` alone is either; what stands beside it tells.
  return camel > kebab ? 'camel' : 'kebab';
};
/** `folder` is where the new component goes: what stands beside it says most. */
export function readConventions(p: ProjectFiles, profile: ProjectProfile, components: ComponentInfo[], folder?: string): Conventions {
  const home = profile.appRoot && `${profile.appRoot}/`;
  const all = components.filter((c) => written(c) && c.file.startsWith(home) && !isTest(c.file));
  const beside = folder === undefined ? [] : all.filter((c) => unitOf(c).parent === folder);
  const near = beside.length >= 3 ? beside : all;
  // One look at each file is enough, and a hundred of them say it all.
  const sources = [...new Set([...beside, ...all].map((c) => c.file))].slice(0, 100).map((f) => p.read(f));
  const count = (re: RegExp) => sources.reduce((n, s) => n + (s.match(re)?.length ?? 0), 0);
  const imports = p.matching(/\.([jt]sx?|vue|svelte)$/).filter((f) => f.startsWith(home) && !isTest(f)).slice(0, 2000).map((f) => p.read(f)).join('\n');
  const aliases = Object.entries(profile.importAliases).flatMap(([k, [v]]) => (k.endsWith('*') && v?.endsWith('*') && k !== '*' ? [{ prefix: k.slice(0, -1), target: posix.normalize(v.slice(0, -1)).replace(/^\.\/?/, '') }] : []))
    .sort((a, b) => b.target.length - a.target.length);
  const through = aliases.reduce((n, a) => n + imports.split(new RegExp(`from\\s+["']${a.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)).length - 1, 0);
  const upward = imports.match(/from\s+["']\.\.\//g)?.length ?? 0;
  const lead = most(sources.map((s) => /\n(\t|\u0020+)\S/.exec(s)?.[1] ?? '').filter(Boolean), '  ');
  return {
    quote: count(/from\s+'/g) > count(/from\s+"/g) || !sources.length ? "'" : '"', attributeQuote: count(/\s[\w-]+='/g) > count(/\s[\w-]+="/g) ? "'" : '"',
    semicolons: !sources.length || count(/^import .*;$/gm) >= count(/^import .*["']$/gm), indent: lead === '\t' ? '\t' : lead.length === 4 ? '    ' : '  ',
    fileCase: caseOf(near.map((c) => posix.basename(unitOf(c).unit).replace(/\.\w+$/, ''))),
    exportKind: most(near.map((c) => c.exportKind), 'named'), layout: most(near.map((c) => unitOf(c).layout), 'file'), aliases: through > upward ? aliases : [],
  };
}

/** Words that say what kind of thing it is, not which. */
const GENERAL = new Set(['mobile', 'desktop', 'web', 'app', 'src', 'component', 'components', 'page', 'screen', 'frame', 'section', 'main', 'new', 'final', 'copy', 'view', 'ui', 'shared', 'common', 'domains', 'features', 'modules', 'v1', 'v2', 'v3', 'design', 'layout', 'the', 'and', 'of']);
const stem = (w: string) => w.replace(/(?<=[a-z]{3})s$/, '');
const telling = (s: string) => words(s).map(stem).filter((w) => !GENERAL.has(w) && !/^\d+$/.test(w));

/** The folder in which a component of this name is looked for: that of its subject if there is one, or where most of them are. */
export function componentFolder(profile: ProjectProfile, components: ComponentInfo[], names: string[]): { dir: string; reason: string } | null {
  const home = profile.appRoot && `${profile.appRoot}/`;
  const folders = new Map<string, Set<string>>();
  for (const c of components) {
    if (!written(c) || !c.file.startsWith(home) || isTest(c.file)) continue;
    const { parent, unit } = unitOf(c);
    if (parent === '.' || ROUTES.test(parent.slice(home.length).replace(/\/?components(\/.*)?$/, ''))) continue;
    folders.set(parent, (folders.get(parent) ?? new Set()).add(unit));
  }
  const kinds = [...folders].map(([dir, units]) => ({ dir, count: units.size, named: /(^|\/)(components?|ui|widgets|blocks|sections)(\/|$)/i.test(dir) }));
  const pool = kinds.some((k) => k.named) ? kinds.filter((k) => k.named) : kinds;
  const mine = new Set(names.flatMap(telling));
  const about = (dir: string) => [...new Set(telling(dir.slice(home.length)))].filter((w) => mine.has(w));
  const scored = pool.map((k) => ({ ...k, about: about(k.dir), top: /(^|\/)(components?|ui|widgets|blocks|sections)$/i.test(k.dir) }))
    .sort((a, b) => b.about.length - a.about.length || (a.about.length ? Number(b.top) - Number(a.top) : 0) || b.count - a.count || a.dir.length - b.dir.length || a.dir.localeCompare(b.dir));
  const best = scored[0];
  if (!best) return profile.directories.components.filter((d) => d.startsWith(home)).map((dir) => ({ dir, reason: 'it is the project\'s folder for components' }))[0] ?? null;
  return { dir: best.dir, reason: best.about.length ? `it holds the project's components about "${best.about.join(' ')}"` : `most of the project's components are there (${best.count})` };
}

/** How a file of the project is imported from another folder. */
export function importFrom(conventions: Pick<Conventions, 'aliases'>, fromDir: string, file: string): string {
  const relative = posix.relative(fromDir, file);
  // What lies beside or below is near enough to be named from here.
  if (!relative.startsWith('..')) return `./${relative}`;
  const alias = conventions.aliases.find((a) => file.startsWith(a.target));
  return alias ? alias.prefix + file.slice(alias.target.length) : relative;
}
