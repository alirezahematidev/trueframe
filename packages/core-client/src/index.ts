import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  findDevice, noDevice, PixelForgeError, type BehaviourNode, type CompareOptions, type Covers, type DesignNode, type Device, type GraphSummary, type IgnoredArea, type ImageInfo, type ImageReport,
  type Page, type Rect, type Region, type Row,
} from '@pixelforge/shared-types';
import { lines } from '@pixelforge/shared-types/lines';

export interface NodeFilter {
  within?: string; types?: string[]; name?: string; text?: string; color?: string; fontFamily?: string;
  component?: string; overlaps?: Rect; absolutePositioned?: boolean; incomplete?: boolean; includeHidden?: boolean;
}

interface Pending { resolve(v: unknown): void; reject(e: Error): void }

/** The npm package with the core for one kind of machine. npm installs the one that fits, as an optional dependency. */
export const corePackage = (platform: string, arch: string) => `pixelforge-core-${platform}-${arch}`;

export function findCoreBinary(): string {
  const own = process.env['PIXELFORGE_CORE'];
  if (own && existsSync(own)) return own;
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const exe = `pixelforge-core${process.platform === 'win32' ? '.exe' : ''}`;
  const name = corePackage(process.platform, process.arch);
  // In the sources. An installed package has none of its own, and what lies above it is not ours to run.
  if (import.meta.url.endsWith('/packages/core-client/src/index.ts')) {
    const found = ['release', 'debug'].map((d) => `${root}target/${d}/${exe}`).find((c) => existsSync(c));
    if (!found) throw new PixelForgeError('core_missing', 'pixelforge-core is not built', 'Run `pnpm build:core`.');
    return found;
  }
  try { return createRequire(import.meta.url).resolve(`${name}/${exe}`); } catch {
    throw new PixelForgeError('core_missing', `The package ${name} is not installed`, 'It comes with pixelforge as an optional dependency. Install again without --omit=optional, on the machine that uses it: node_modules copied from another system has the core of that system.');
  }
}

/** Runs the Rust core as a child process. It starts on first use. */
export class CoreClient {
  #child: ChildProcessWithoutNullStreams | undefined;
  #pending = new Map<number, Pending>();
  #next = 1;
  #stderr = '';
  readonly #binary: string | undefined;
  /** Changes whenever the process ends, which empties its memory of graphs. */
  generation = 0;
  /** Whether status bars, phone frames and the like are to be built as well. */
  buildsDevice: () => boolean = () => false;
  readonly #devices = new Map<string, Map<string, Promise<Device>>>();

  constructor(binary?: string) { this.#binary = binary; }

  #start(): ChildProcessWithoutNullStreams {
    if (this.#child) return this.#child;
    const child = spawn(this.#binary ?? findCoreBinary(), [], { stdio: 'pipe' });
    this.#stderr = '';
    child.stderr.on('data', (d: Buffer) => { this.#stderr = (this.#stderr + d.toString()).slice(-4000); });
    lines(child.stdout, (line) => {
      let m: { id: number | null; result?: unknown; error?: { code: string; message: string } };
      // Whose answer it was cannot be told, so nobody is left waiting for one.
      try { m = JSON.parse(line.toString('utf8')) as typeof m; } catch { down('it gave an answer that cannot be read'); child.kill(); return; }
      const p = m.id === null ? undefined : this.#pending.get(m.id);
      if (!p || m.id === null) return;
      this.#pending.delete(m.id);
      if (m.error) p.reject(new PixelForgeError(m.error.code, m.error.message));
      else p.resolve(m.result);
    });
    const down = (why: string) => {
      if (this.#child !== child) return;
      this.#child = undefined;
      this.generation++;
      const e = new PixelForgeError('core_crashed', `pixelforge-core stopped: ${why}. ${this.#stderr}`.trim());
      for (const p of this.#pending.values()) p.reject(e);
      this.#pending.clear();
    };
    child.on('error', (e) => down(e.message));
    child.on('exit', (code, signal) => down(signal ?? `exit code ${code}`));
    child.stdin.on('error', () => {});
    this.#child = child;
    return child;
  }

  call<T>(method: string, params: unknown = {}): Promise<T> {
    const child = this.#start();
    const id = this.#next++;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  close(): void {
    const c = this.#child;
    this.#child = undefined;
    this.generation++;
    c?.stdin.end();
    for (const p of this.#pending.values()) p.reject(new PixelForgeError('core_closed', 'core client closed'));
    this.#pending.clear();
  }

  imageInfo(path: string) { return this.call<ImageInfo>('image.info', { path }); }
  /** Lightness in a grid over each region, to tell whether things of different sizes have a similar shape. `null`: outside the image. */
  sampleImage(p: { path: string; regions: { id: string; rect: Rect }[]; columns: number; rows: number }) { return this.call<(number[] | null)[]>('image.sample', p); }
  compareImages(p: { reference: string; actual: string; outDir?: string; regions?: { id: string; rect: Rect }[]; ignore?: IgnoredArea[]; covers?: Covers; options?: CompareOptions }) {
    return this.call<{ report: ImageReport; artifacts: { heatmap: string; overlay: string; mask: string; /** Both images with their pictures covered, when any were. */ covered?: { reference: string; actual: string } } | null }>('image.compare', p);
  }
  /** Writes an image to `out` with these areas covered in the gray that comparisons use. */
  coverImage(p: { path: string; areas: IgnoredArea[]; out: string }) { return this.call<{ path: string }>('image.cover', p); }
  buildGraph(p: { graphId: string; responsePath: string; variablesPath?: string }) { this.#devices.delete(p.graphId); return this.call<GraphSummary>('graph.build', p); }
  graph(graphId: string) {
    const call = <T>(m: string, p: object = {}) => this.call<T>(`graph.${m}`, { graphId, ...p });
    const tree = (root: string, o: { depth?: number; offset?: number; limit?: number } = {}) => call<Page<Row>>('tree', { root, ...o });
    const node = (id: string, raw = false) => call<DesignNode>('node', { id, raw });
    /** A layer and everything in it, in order. */
    const nodes = async (root: string): Promise<Map<string, DesignNode>> => {
      const ids: string[] = [];
      for (let offset: number | null = 0; offset !== null;) {
        const page: Page<Row> = await tree(root, { depth: 1000, offset, limit: 1000 });
        ids.push(...page.items.map((r) => r.id));
        offset = page.nextOffset;
      }
      return new Map((await Promise.all(ids.map((id) => node(id)))).map((n) => [n.id, n]));
    };
    return {
      summary: () => call<GraphSummary>('summary'),
      tree, node, nodes,
      /** What in it is the design, and what only shows the design on a device. Everyone who builds or judges it asks here. */
      device: async (root: string): Promise<Device> => {
        if (this.buildsDevice()) return noDevice(root);
        let known = this.#devices.get(graphId);
        if (!known) this.#devices.set(graphId, known = new Map());
        let found = known.get(root);
        if (!found) { known.set(root, found = nodes(root).then((all) => findDevice(all, root))); found.catch(() => known.delete(root)); }
        return found;
      },
      query: (filter: NodeFilter, o: { offset?: number; limit?: number } = {}) => call<Page<Row>>('query', { filter, ...o }),
      css: (id: string) => call<{ declarations: Record<string, string>; notes: string[]; lost: string[] }>('css', { id }),
      regions: (id: string) => call<Region[]>('regions', { id }),
      nodesAt: (root: string, x: number, y: number) => call<Region[]>('nodesAt', { root, x, y }),
      repeated: (root: string, minCount = 2, minNodes = 3) => call<Record<string, unknown>[]>('repeated', { root, minCount, minNodes }),
      tokens: (id: string) => call<TokensReport>('tokens', { id }),
      behaviour: (id: string) => call<{ nodes: BehaviourNode[] }>('behaviour', { id }),
      assets: (id: string) => call<Record<string, unknown>[]>('assets', { id }),
      compare: (a: string, b: string) => call<{ a: Row; b: Row; differences: Record<string, unknown>[]; notCompared: string[] }>('compare', { a, b }),
      commonAncestor: (ids: string[]) => call<Row | null>('commonAncestor', { ids }),
    };
  }
}
export type GraphClient = ReturnType<CoreClient['graph']>;

export interface TokensReport {
  variablesAvailable: boolean;
  definitions: { id: string; name: string; collection: string; resolvedType: string; modes: { name: string; value: unknown }[] }[];
  usedVariables: { id: string; name: string | null; collection: string | null; mode: string | null; value: unknown; unresolvedReason: string | null; uses: number; properties: string[] }[];
  usedStyles: { id: string; name: string | null; slot: string; uses: number }[];
  valuesWithoutToken: Record<string, Record<string, { count: number; exampleNode: string }>>;
}
