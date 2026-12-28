import { posix } from 'node:path';
import type { ComponentInfo, Prop } from './components.ts';
import type { ProjectFiles } from './files.ts';

/** What a custom element says of itself in its package's manifest. */
export interface ElementApi {
  package: string;
  /** What to call it without what all tags of its package begin with: `button` of `x-button`. */
  base: string;
  /** Places for content. The one without a name is what stands between the tags. */
  slots: { name: string; description: string }[];
  /** Tags of which one must be inside, if any. */
  needs: string[];
  /** CSS variables that restyle it. */
  hooks: { name: string; description: string }[];
  /** The project already uses its package, so it is set up and its styles are loaded. */
  used: boolean;
}

/** Manifests list every element with its text, so they may be larger than what a person writes. */
const MANIFEST_BYTES = 20_000_000;
interface Manifest {
  modules?: {
    path?: string;
    declarations?: {
      tagName?: string; deprecated?: unknown; requiresChild?: unknown;
      attributes?: { name?: string; description?: string; default?: string; type?: { text?: string }; expandedType?: { text?: string }; parsedType?: { text?: string } }[];
      slots?: { name?: string; description?: string }[];
      cssProperties?: { name?: string; description?: string }[];
    }[];
  }[];
}

/** `"sm" | "lg" | null` is two values. Anything but text and yes-or-no leaves none. */
function valuesOf(type: string): string[] {
  const parts = type.split('|').map((t) => t.trim()).filter((t) => t && t !== 'null' && t !== 'undefined');
  if (parts.length === 1 && parts[0] === 'boolean') return ['true', 'false'];
  const quoted = parts.map((t) => /^(["'`])(.*)\1$/.exec(t)?.[2]);
  return quoted.length && quoted.every((q) => q !== undefined) ? (quoted as string[]) : [];
}

const targetOf = (v: unknown): string | undefined => {
  if (typeof v === 'string') return v;
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  // Only types is nothing to import when it runs.
  for (const k of ['import', 'browser', 'module', 'default', 'require']) { const t = targetOf(o[k]); if (t) return t; }
  return undefined;
};
/** How to import the one module that defines a tag, or the package if it has no way in of its own. */
function entryOf(p: ProjectFiles, dir: string, name: string, exports: unknown, tag: string, base: string, module: string): string {
  const file = module.replace(/^\.?\//, '').replace(/\.[cm]?[jt]s$/, '');
  const names = [...new Set([base, tag, posix.basename(file), posix.basename(posix.dirname(file)), file])].filter((n) => n && n !== '.' && n !== 'index');
  const code = (t: string | undefined): t is string => !!t && /\.[cm]?js$/.test(t) && p.has(posix.join(dir, t));
  if (typeof exports === 'object' && exports !== null) {
    const map = exports as Record<string, unknown>;
    for (const n of names) for (const end of ['', '.js']) if (code(targetOf(map[`./${n}${end}`]))) return `${name}/${n}${end}`;
    for (const n of names) for (const [key, to] of Object.entries(map)) {
      const [start, stop] = key.split('*');
      if (stop === undefined || !/^(\.js)?$/.test(stop)) continue;
      for (const star of [n, `${n}.js`]) if (code(targetOf(to)?.replaceAll('*', star))) return `${name}/${start!.slice(2)}${star}${stop}`;
    }
    return name;
  }
  return p.has(posix.join(dir, `${file}.js`)) ? `${name}/${file}.js` : name;
}

/**
 * Elements of the design systems a project depends on. Packages of custom elements describe them in a
 * manifest (https://github.com/webcomponents/custom-elements-manifest), which is read and never run.
 */
export function packageElements(p: ProjectFiles, home = ''): ComponentInfo[] {
  const out: ComponentInfo[] = [];
  const read = new Set<string>();
  for (const at of new Set([home, ''])) {
    const pkg = p.json(posix.join(at, 'package.json')) as Record<string, Record<string, string>> | undefined;
    for (const name of Object.keys({ ...pkg?.['dependencies'], ...pkg?.['devDependencies'], ...pkg?.['peerDependencies'] })) {
      if (read.has(name)) continue;
      const dir = [at, ''].map((d) => posix.join(d, 'node_modules', name)).find((d) => p.has(posix.join(d, 'package.json')));
      const own = dir ? p.json(posix.join(dir, 'package.json')) : undefined;
      if (!dir || typeof own?.['customElements'] !== 'string') continue;
      read.add(name);
      let manifest: Manifest;
      try { manifest = JSON.parse(p.read(posix.join(dir, own['customElements']), MANIFEST_BYTES)) as Manifest; } catch { continue; }
      const found = (manifest.modules ?? []).flatMap((m) => (m.declarations ?? []).filter((d) => d.tagName && !d.deprecated).map((d) => ({ d, tag: d.tagName!, module: m.path ?? '' })));
      const first = found[0]?.tag.split('-')[0];
      const shared = found.length > 1 && found.every((f) => f.tag.startsWith(`${first}-`)) ? `${first}-` : '';
      for (const { d, tag, module } of found) {
        const props = (d.attributes ?? []).filter((a) => a.name).map((a): Prop => {
          const type = a.expandedType?.text ?? a.parsedType?.text ?? a.type?.text ?? null;
          const values = type ? valuesOf(type) : [];
          return { name: a.name!, optional: true, values, type: values.length ? null : type, takes: values.length || !type ? null : type.split('|').map((t) => t.trim()).filter((t) => t !== 'null' && t !== 'undefined') };
        });
        const slots = (d.slots ?? []).map((s) => ({ name: s.name === 'default' ? '' : s.name ?? '', description: s.description ?? '' }));
        out.push({
          name: tag, file: entryOf(p, dir, name, own['exports'], tag, tag.slice(shared.length), module), exportKind: 'named', props, openProps: false, acceptsChildren: slots.length ? slots.some((s) => !s.name) : null, usages: 0,
          element: { package: name, base: tag.slice(shared.length), slots, needs: typeof d.requiresChild === 'string' ? d.requiresChild.split('|').map((t) => t.trim()).filter(Boolean) : [], hooks: (d.cssProperties ?? []).filter((c) => c.name).map((c) => ({ name: c.name!, description: c.description ?? '' })), used: false },
        });
      }
    }
  }
  return out;
}

/** CSS that comes with those packages, for what the values of their attributes stand for. */
export function packageStyles(p: ProjectFiles, home: string, names: string[]): { file: string; css: string }[] {
  return names.flatMap((name) => {
    const dir = [home, ''].map((d) => posix.join(d, 'node_modules', name)).find((d) => p.has(posix.join(d, 'package.json')));
    const own = dir ? p.json(posix.join(dir, 'package.json')) : undefined;
    const map = own?.['exports'];
    const named = (re: RegExp) => (typeof map === 'object' && map !== null ? Object.entries(map).filter(([k]) => re.test(k)).map(([, v]) => (typeof v === 'string' ? v : targetOf(v))) : []);
    const there = (list: (string | undefined)[]) => list.filter((f): f is string => !!dir && !!f && /\.css$/.test(f) && p.has(posix.join(dir, f)));
    // A file of variables says it best. Without one, they are in the stylesheet that has everything.
    const tokens = there([...named(/^\.\/([\w-]*\/)*[\w-]*(tokens?|variables|vars|theme)[\w-]*\.css$/i), 'dist/tokens.css', 'tokens.css']);
    const files = [...new Set(tokens.length ? tokens : there([...named(/^\.\/([\w-]*\/)*(styles?|index|main|global|all)\.css$/i), typeof own?.['style'] === 'string' ? own['style'] : undefined, 'dist/styles.css', 'dist/style.css', 'dist/index.css', 'styles.css', 'index.css']))];
    return files.flatMap((f) => (dir && f && p.has(posix.join(dir, f)) ? [{ file: posix.join(dir, f), css: p.read(posix.join(dir, f), MANIFEST_BYTES) }] : []));
  });
}
