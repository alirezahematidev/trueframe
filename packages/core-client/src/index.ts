import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  PixelForgeError, type CompareOptions, type DesignNode, type GraphSummary, type ImageInfo, type ImageReport,
  type Page, type Rect, type Region, type Row,
} from '@pixelforge/shared-types';

export interface NodeFilter {
  within?: string; types?: string[]; name?: string; text?: string; color?: string; fontFamily?: string;
  component?: string; overlaps?: Rect; absolutePositioned?: boolean; incomplete?: boolean; includeHidden?: boolean;
}

interface Pending { resolve(v: unknown): void; reject(e: Error): void }

export function findCoreBinary(): string {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const packaged = fileURLToPath(new URL('./pixelforge-core', import.meta.url));
  const candidates = [process.env['PIXELFORGE_CORE'], packaged, `${root}target/release/pixelforge-core`, `${root}target/debug/pixelforge-core`];
  const found = candidates.find((c): c is string => !!c && existsSync(c));
  if (!found) throw new PixelForgeError('core_missing', 'pixelforge-core is not built', 'Run `pnpm build:core`.');
  return found;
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

  constructor(binary?: string) { this.#binary = binary; }

  #start(): ChildProcessWithoutNullStreams {
    if (this.#child) return this.#child;
    const child = spawn(this.#binary ?? findCoreBinary(), [], { stdio: 'pipe' });
    this.#stderr = '';
    child.stderr.on('data', (d: Buffer) => { this.#stderr = (this.#stderr + d.toString()).slice(-4000); });
    createInterface({ input: child.stdout }).on('line', (line) => {
      const m = JSON.parse(line) as { id: number | null; result?: unknown; error?: { code: string; message: string } };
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
  compareImages(p: { reference: string; actual: string; outDir?: string; regions?: { id: string; rect: Rect }[]; options?: CompareOptions }) {
    return this.call<{ report: ImageReport; artifacts: { heatmap: string; overlay: string; mask: string } | null }>('image.compare', p);
  }
  buildGraph(p: { graphId: string; responsePath: string; variablesPath?: string }) { return this.call<GraphSummary>('graph.build', p); }
  graph(graphId: string) {
    const call = <T>(m: string, p: object = {}) => this.call<T>(`graph.${m}`, { graphId, ...p });
    return {
      summary: () => call<GraphSummary>('summary'),
      tree: (root: string, o: { depth?: number; offset?: number; limit?: number } = {}) => call<Page<Row>>('tree', { root, ...o }),
      query: (filter: NodeFilter, o: { offset?: number; limit?: number } = {}) => call<Page<Row>>('query', { filter, ...o }),
      node: (id: string, raw = false) => call<DesignNode>('node', { id, raw }),
      css: (id: string) => call<{ declarations: Record<string, string>; notes: string[]; lost: string[] }>('css', { id }),
      regions: (id: string) => call<Region[]>('regions', { id }),
      nodesAt: (root: string, x: number, y: number) => call<Region[]>('nodesAt', { root, x, y }),
      repeated: (root: string, minCount = 2, minNodes = 3) => call<Record<string, unknown>[]>('repeated', { root, minCount, minNodes }),
      tokens: (id: string) => call<TokensReport>('tokens', { id }),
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
