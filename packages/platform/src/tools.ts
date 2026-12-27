import { readFileSync } from 'node:fs';
import { applyChanges, createPlan, describeRun, DevServers, figmaKey, rollback, Workflows, type WorkflowInput } from '@pixelforge/agent-workflows';
import { Budget, suggestCorrections } from '@pixelforge/agent-runtime';
import { BrowserRunner, type CaptureOptions } from '@pixelforge/browser-runner';
import { generate } from '@pixelforge/code-generator';
import { CoreClient, type GraphClient } from '@pixelforge/core-client';
import { DesignSource, type Design, type ProviderName } from '@pixelforge/design-source';
import { FigmaDesktopProvider } from '@pixelforge/figma-desktop';
import { FigmaClient, normalizeNodeId, parseFigmaUrl } from '@pixelforge/figma-rest';
import { AnthropicProvider } from '@pixelforge/llm';
import { authorizeProject, findComponents, findTokens, inspectProject, matchComponent, ProjectFiles } from '@pixelforge/project-analyzer';
import { PixelForgeError, type DesignNode } from '@pixelforge/shared-types';
import { Store, type Artifact } from '@pixelforge/storage';
import { VisualTester, type FrameReport } from '@pixelforge/visual-testing';
import { z } from 'zod';
import type { Config, Permission } from './config.ts';

/** Beyond this, a result is stored and only a reference returned. */
/** An agent pays for every character it reads, so its answers have a limit. */
const MAX_RESULT_CHARS = 60_000;

const design = z.string().describe('Figma link, or a designId from an earlier result');
const nodeId = z.string().describe('Figma node ID, such as 12:34').optional();
const offset = z.number().int().min(0).default(0);
const limit = z.number().int().min(1).max(200).default(50);
const provider = z.enum(['rest', 'desktop', 'plugin']).optional().describe('"desktop" uses the file open in the Figma app: no token needed, but only names and boxes are known. "plugin" uses what the PixelForge plugin last sent');
const sessionId = z.string().optional().describe('Session to record this under');
const project = z.string().describe('Absolute path of the frontend project');
const reportId = z.string().describe('reportId from visual_compare_frame');
const page = {
  url: z.string().describe('Page to open; must be on this machine unless its host was allowed'),
  rootSelector: z.string().optional().describe('Capture this element instead of the viewport'),
  waitForSelector: z.string().optional(),
  browser: z.enum(['chromium', 'firefox', 'webkit']).optional().describe('Default: the one in the settings'),
  colorScheme: z.enum(['light', 'dark']).optional(),
  scrollY: z.number().min(0).default(0),
};
const criteria = z.object({
  maxVisibleDifferencePercent: z.number(), minSsim: z.number(), minEdgeSimilarity: z.number(), minGeometryAccuracy: z.number(), minTypographyAccuracy: z.number(),
  minAssetAccuracy: z.number(), maxHighSeverityFindings: z.number(), maxConfirmedFindings: z.number(),
}).partial().optional().describe('Limits that differ from the defaults');

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
/** A tool's answer in the form MCP uses. */
export interface ToolResult { [key: string]: unknown; content: Content[]; isError?: boolean }
export interface Tool { name: string; description: string; shape: z.ZodRawShape; writes: boolean; /** `whole` leaves out the size limit, for a caller that is not a model. */ run: (args: unknown, o?: { whole?: boolean }) => Promise<ToolResult> }

export interface Platform {
  config: Config;
  store: Store;
  tools: Map<string, Tool>;
  workflows: Workflows;
  designs: DesignSource;
  close(): Promise<void>;
}

/** Everything PixelForge can do, as tools. The MCP server, the dashboard and the CLI all use these. */
export function createPlatform(config: Config): Platform {
  const core = new CoreClient();
  const store = new Store(config.dataDir);
  store.pruneCache(config.settings.cacheLimitMb * 1_000_000);
  const browser = new BrowserRunner();
  const devServers = new DevServers();
  // Clients are made again when a credential or address changes.
  let rest: { key: string; client: FigmaClient } | undefined;
  const figma = () => {
    const token = config.figmaToken;
    if (!token) return undefined;
    const key = `${config.figmaTokenType}:${token}`;
    if (rest?.key !== key) rest = { key, client: new FigmaClient({ token, tokenType: config.figmaTokenType, ...(config.figmaBaseUrl ? { baseUrl: config.figmaBaseUrl, extraAssetHosts: [new URL(config.figmaBaseUrl).host] } : {}) }) };
    return rest.client;
  };
  let desktop: FigmaDesktopProvider | undefined;
  const desktopProvider = () => {
    const url = config.desktopUrl;
    if (!url) return undefined;
    if (desktop?.url.href !== new URL(url).href) { void desktop?.close(); desktop = new FigmaDesktopProvider(url); }
    return desktop;
  };
  const designs = new DesignSource({ core, store, rest: figma, desktop: desktopProvider });
  const tester = new VisualTester({ core, store, designs, browser });
  const tools = new Map<string, Tool>();

  const reply = (value: unknown, extra: Content[] = []): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }, ...extra] });
  /** Of a list, as much as fits and where to go on. Of anything else, a link to the whole. */
  const shorten = (r: ToolResult, offset: number): ToolResult => {
    const [first, ...extra] = r.content;
    if (first?.type !== 'text' || first.text.length <= MAX_RESULT_CHARS) return r;
    const { text } = first;
    const value = JSON.parse(text) as { items?: unknown[]; nextOffset?: number | null };
    if (Array.isArray(value.items) && value.nextOffset !== undefined) {
      let room = MAX_RESULT_CHARS - (text.length - JSON.stringify(value.items).length) - 200;
      let n = 0;
      while (n < value.items.length && (room -= JSON.stringify(value.items[n]).length + 1) >= 0) n++;
      if (n) return reply({ ...value, nextOffset: offset + n, shortened: `Only ${n} of the ${value.items.length} items asked for fit in one answer. Go on with offset ${offset + n}, or use a filter.`, items: value.items.slice(0, n) }, extra);
    }
    const a = store.addArtifact({ data: Buffer.from(text), mime: 'application/json', kind: 'large-result' });
    return reply({ tooLarge: true, characters: text.length, artifact: link(a), advice: 'Ask for a smaller part: use a nodeId further down, a lower limit or a filter.' }, extra);
  };
  const link = (a: Artifact) => ({ id: a.id, uri: `pixelforge://artifact/${a.id}`, path: a.path, mime: a.mime });
  const linkOf = (id: string) => link(store.getArtifact(id));

  function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S, run: (a: z.infer<z.ZodObject<S>>) => unknown, o: { writes?: boolean; needs?: Permission } = {}) {
    const schema = z.strictObject(shape);
    const handler: Tool['run'] = async (raw, { whole = false } = {}) => {
      try {
        const parsed = schema.safeParse(raw ?? {});
        if (!parsed.success) throw new PixelForgeError('invalid_arguments', z.prettifyError(parsed.error));
        const args = parsed.data;
        if (o.needs && !config.permissions.has(o.needs)) {
          throw new PixelForgeError('permission_required', `${name} is switched off`, `The user can allow it by adding "${o.needs}" to PIXELFORGE_PERMISSIONS, or in the dashboard's settings.`);
        }
        const r = await run(args as z.infer<z.ZodObject<S>>);
        const full = typeof r === 'object' && r !== null && 'content' in r && Array.isArray(r.content) ? (r as ToolResult) : reply(r);
        return whole ? full : shorten(full, 'offset' in args ? Number(args['offset']) : 0);
      } catch (e) {
        const known = e instanceof PixelForgeError;
        if (!known) console.error(e);
        const error = known ? { code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) } : { code: 'internal', message: (e as Error).message };
        return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error }) }] };
      }
    };
    tools.set(name, { name, description, shape, writes: o.writes ?? false, run: handler });
  }

  async function open(d: string, p?: ProviderName): Promise<Design> {
    if (/^https?:/i.test(d.trim())) return designs.open(d, p ? { provider: p } : {});
    try { return designs.get(d); } catch (e) {
      // After a restart, a designId still says exactly what to load.
      const m = /^([0-9A-Za-z]+)@(\d+)\/(.+)$/.exec(d);
      if (!m) throw e;
      return designs.openNode(m[1]!, m[3] === 'file' ? null : m[3]!, { version: m[2]! });
    }
  }
  /** The design, its graph, and the node to work on: the given one, or the one it was opened at. */
  async function at(a: { design: string; nodeId?: string | undefined; provider?: ProviderName | undefined }): Promise<{ d: Design; g: GraphClient; id: string }> {
    const d = await open(a.design, a.provider);
    const id = a.nodeId ? normalizeNodeId(a.nodeId) : d.nodeId ?? d.summary.roots[0]?.id;
    if (!id) throw new PixelForgeError('node_required', 'This design has no root node; pass a nodeId');
    return { d, g: await designs.graph(d.id), id };
  }
  const workflows = new Workflows({ store, designs, tester, devServers, open, authorize: (p) => authorizeProject(p, config.projectRoots), get allowedHosts() { return config.allowedHosts; },
    suggest: async ({ run, projectRoot, unfixed, now, graph, log }) => {
      const { llm } = config.settings;
      if (!llm.enabled) { log('info', 'No model was asked: models are switched off in the settings'); return []; }
      // The limit covers the whole run, including what it spent before it was resumed.
      const spent = store.listEvents({ runId: run.id, limit: 100_000 }).reduce((n, e) => n + (Number(e.data['costUsd']) || 0), 0);
      const provider = new AnthropicProvider({ apiKey: config.anthropicApiKey, baseURL: config.llmBaseUrl });
      return suggestCorrections({ provider, model: llm.model, effort: llm.effort, share: llm.share, budget: new Budget(llm.maxCostUsdPerRun, spent), store, projectRoot, unfixed, now, graph, log, cancelled: () => store.getRun(run.id).cancelRequested });
    },
  });
  const deeper = (d: Design) => (d.depthLimit ? { partial: `Only the top ${d.depthLimit} levels were read. Open a link to a frame for its contents.` } : {});

  const projects = new Map<string, { files: ProjectFiles; at: number }>();
  function inspect(path: string) {
    const root = authorizeProject(path, config.projectRoots);
    const known = projects.get(root);
    // Short-lived: the project changes while an agent works on it.
    const files = known && Date.now() - known.at < 5000 ? known.files : new ProjectFiles(root);
    projects.set(root, { files, at: Date.now() });
    return { root, files, profile: inspectProject(files) };
  }

  // ---------------------------------------------------------------- Figma
  tool('figma_parse_url', 'Read the file key and node ID out of a Figma link. Makes no request.', { url: z.string() }, (a) => parseFigmaUrl(a.url));
  tool('figma_get_file_metadata', 'Name, current version and last change of a Figma file.', { url: z.string() }, async (a) => {
    const t = parseFigmaUrl(a.url);
    return { ...t, ...(await designs.head(t.fileKey)) };
  });
  tool('figma_list_pages', 'Pages of a Figma file and the frames directly on them.', { url: z.string(), offset, limit }, async (a) => {
    const t = parseFigmaUrl(a.url);
    const d = await designs.openNode(t.fileKey, null, t.versionId ? { version: t.versionId } : {});
    const root = d.summary.roots[0]!.id;
    return { designId: d.id, name: d.summary.name, version: d.version, ...(await (await designs.graph(d.id)).tree(root, { depth: 2, offset: a.offset, limit: a.limit })) };
  });
  tool('figma_get_node_tree', 'Outline of a node: IDs, types, names, boxes and text, in paint order. Raise maxDepth to go further down.', { design, nodeId, maxDepth: z.number().int().min(0).max(50).default(3), offset, limit, provider }, async (a) => {
    const { d, g, id } = await at(a);
    return { designId: d.id, ...deeper(d), ...(await g.tree(id, { depth: a.maxDepth, offset: a.offset, limit: a.limit })) };
  });
  tool('figma_get_node_details', 'Everything known about one node, normalized. With raw, also exactly what Figma sent.', { design, nodeId, raw: z.boolean().default(false), provider }, async (a) => {
    const { d, g, id } = await at(a);
    return { designId: d.id, sources: d.sources, node: await g.node(id, a.raw) };
  });
  tool('figma_get_node_screenshot', "Figma's own render of a node or frame, stored as an unchangeable reference. Set includeImage to see it.", { design, nodeId, scale: z.number().min(0.1).max(4).default(1), includeImage: z.boolean().default(false), provider, sessionId }, async (a) => {
    const { d, id } = await at(a);
    const r = await designs.reference(d.id, id, { scale: a.scale, sessionId: a.sessionId, ...(a.provider ? { provider: a.provider } : {}) });
    return reply({ designId: d.id, nodeId: id, artifact: link(r.artifact), width: r.info.width, height: r.info.height, scale: r.scale, source: r.source, warnings: r.warnings }, a.includeImage ? image(r.artifact) : []);
  }, { writes: true });
  tool('figma_search_nodes', 'Find nodes by any mix of type, name, text, colour, font, component or area. All conditions must hold.', {
    design, within: z.string().optional().describe('Limit the search to this node'), types: z.array(z.string()).optional(), name: z.string().optional(), text: z.string().optional(),
    color: z.string().regex(/^#([0-9a-f]{6}|[0-9a-f]{8})$/i).optional(), fontFamily: z.string().optional(), component: z.string().optional(),
    overlaps: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional().describe('Area in canvas coordinates'),
    absolutePositioned: z.boolean().optional(), incomplete: z.boolean().optional().describe('Only nodes whose extraction has warnings'), includeHidden: z.boolean().default(false), offset, limit, provider,
  }, async ({ design: ds, provider: p, offset: o, limit: l, within, ...f }) => {
    const { d, g } = await at({ design: ds, provider: p });
    return { designId: d.id, ...deeper(d), ...(await g.query({ ...f, ...(within ? { within: normalizeNodeId(within) } : {}) }, { offset: o, limit: l })) };
  });
  const image = (a: Artifact): Content[] => {
    if (a.bytes > 1_500_000) return [{ type: 'text', text: `The image is ${a.bytes} bytes, too large to inline; open ${a.path}` }];
    return [{ type: 'image', data: readFileSync(a.path).toString('base64'), mimeType: a.mime }];
  };

  // ---------------------------------------------------------------- design
  const part = (name: string, what: string, pick: (n: DesignNode, g: GraphClient) => unknown) =>
    tool(name, what, { design, nodeId, provider }, async (a) => {
      const { d, g, id } = await at(a);
      const n = await g.node(id);
      return { designId: d.id, id: n.id, name: n.name, type: n.nodeType, ...(await pick(n, g) as object), warnings: n.warnings };
    });
  part('design_get_node_geometry', 'Position, size, transforms, rotation, constraints and clipping of a node.', (n) => ({ geometry: n.geometry, zIndex: n.zIndex, visible: n.effectiveVisible }));
  part('design_get_node_styles', 'Fills, strokes, radii, effects, opacity and bound tokens of a node, with CSS that reproduces them and notes on what CSS cannot.', async (n, g) => ({ style: n.style, tokens: n.tokens, css: await g.css(n.id) }));
  part('design_get_node_typography', 'Text and its formatting, split into runs where the formatting changes.', (n) => ({ typography: n.typography ?? null, tokens: n.tokens.filter((t) => n.typography && !/^(fills|strokes|effects)/.test(t.property)), inferences: n.inferences }));
  part('design_get_node_layout', 'Auto layout, sizing, padding, spacing and positioning of a node. Inferred layout is listed separately.', (n) => ({ layout: n.layout, inferences: n.inferences }));
  tool('design_get_normalized_tree', 'A subtree with the CSS each node needs, for implementing it. Best on one section at a time.', { design, nodeId, maxDepth: z.number().int().min(0).max(20).default(4), offset, limit: z.number().int().min(1).max(80).default(30), provider }, async (a) => {
    const { d, g, id } = await at(a);
    const t = await g.tree(id, { depth: a.maxDepth, offset: a.offset, limit: a.limit });
    return { designId: d.id, ...deeper(d), total: t.total, nextOffset: t.nextOffset, items: await Promise.all(t.items.map(async (r) => ({ ...r, css: await g.css(r.id) }))) };
  });
  tool('design_get_component_instances', 'Component instances with their main component, properties and overrides.', { design, nodeId, component: z.string().optional().describe('Component or component-set name or ID'), offset, limit, provider }, async (a) => {
    const { d, g, id } = await at(a);
    const r = await g.query({ within: id, types: ['INSTANCE'], ...(a.component ? { component: a.component } : {}) }, { offset: a.offset, limit: a.limit });
    return { designId: d.id, total: r.total, nextOffset: r.nextOffset, items: await Promise.all(r.items.map(async (x) => ({ id: x.id, name: x.name, bounds: x.bounds, component: (await g.node(x.id)).component }))) };
  });
  tool('design_get_variables', 'Figma variables: definitions with their value in each mode, and which ones a node uses.', { design, nodeId }, async (a) => {
    const { d, g, id } = await at(a);
    const t = await g.tokens(id);
    return { designId: d.id, available: t.variablesAvailable, source: d.sources.find((s) => s.source === 'rest:variables') ?? null, definitions: t.definitions, used: t.usedVariables };
  });
  tool('design_get_design_tokens', 'Variables and shared styles in use, and literal values that are not tied to any token.', { design, nodeId }, async (a) => {
    const { d, g, id } = await at(a);
    const { definitions: _, ...t } = await g.tokens(id);
    return { designId: d.id, ...t };
  });
  tool('design_get_assets', 'Images, vectors and likely icons under a node, without duplicates. With export, also downloads the originals.', { design, nodeId, export: z.boolean().default(false), sessionId, provider }, async (a) => {
    const { d, g, id } = await at(a);
    const assets = await g.assets(id);
    if (!a.export) return { designId: d.id, assets };
    // An exported icon already contains its vectors.
    const icons = new Set(assets.filter((x) => x['kind'] === 'icon').map((x) => x['reference'] as string));
    const inside = new Set((await Promise.all([...icons].map((i) => g.tree(i, { depth: 50, limit: 1000 })))).flatMap((t) => t.items.slice(1).map((r) => r.id)));
    const wanted = assets.filter((x) => ['image', 'vector', 'icon'].includes(x['kind'] as string) && !inside.has(x['reference'] as string)) as { kind: 'image' | 'vector' | 'icon'; reference: string }[];
    const files = await designs.exportAssets(d.id, wanted.map(({ kind, reference }) => ({ kind, reference })), a.sessionId);
    return { designId: d.id, files: files.map((f) => ({ reference: f.reference, ...(f.artifact ? { artifact: link(f.artifact) } : { error: f.error }) })), assets };
  }, { writes: true });
  tool('design_get_extraction_warnings', 'What could not be read or understood, by node, and which sources were unavailable.', { design, nodeId, offset, limit, provider }, async (a) => {
    const { d, g, id } = await at(a);
    const r = await g.query({ within: id, incomplete: true, includeHidden: true }, { offset: a.offset, limit: a.limit });
    return { designId: d.id, sources: d.sources, completeness: d.summary.completeness, missingNodes: d.summary.missingNodes, conflicts: d.conflicts.slice(0, 50), conflictCount: d.conflicts.length, total: r.total, nextOffset: r.nextOffset,
      items: await Promise.all(r.items.map(async (x) => { const n = await g.node(x.id); return { id: x.id, name: x.name, confidence: n.confidence, warnings: n.warnings }; })) };
  });
  tool('design_analyze_frame', 'Start here: an overview of a frame, with its size, layout, sections, fonts, components and what is uncertain.', { design, nodeId, provider }, async (a) => {
    const { d, g, id } = await at(a);
    const [n, sections, instances, assets, repeated] = await Promise.all([g.node(id), g.tree(id, { depth: 1, limit: 60 }), g.query({ within: id, types: ['INSTANCE'] }, { limit: 200 }), g.assets(id), g.repeated(id)]);
    const byComponent: Record<string, number> = {};
    for (const i of instances.items) byComponent[i.component ?? i.name] = (byComponent[i.component ?? i.name] ?? 0) + 1;
    return { designId: d.id, ...deeper(d), version: d.version, sources: d.sources, frame: { id, name: n.name, type: n.nodeType, bounds: n.geometry.absoluteBounds, layout: n.layout, inferences: n.inferences },
      sections: sections.items.slice(1), components: byComponent, assets: { total: assets.length, kinds: count(assets.map((x) => String(x['kind']))) }, repeatedStructures: repeated.length,
      nodeCount: d.summary.nodeCount, nodeTypes: d.summary.nodeTypes, fonts: d.summary.fonts, completeness: d.summary.completeness };
  });
  tool('design_find_reusable_components', 'Structures that repeat in a design, and whether they already are components.', { design, nodeId, minCount: z.number().int().min(2).default(2), minNodes: z.number().int().min(2).default(3), provider }, async (a) => {
    const { d, g, id } = await at(a);
    return { designId: d.id, groups: await g.repeated(id, a.minCount, a.minNodes) };
  });
  tool('design_compare_frames', 'Differences between two frames of one opened design, such as two states or breakpoints. Open a node that contains both.', { design, a: z.string(), b: z.string(), provider }, async (a) => {
    const { d, g } = await at(a);
    return { designId: d.id, ...(await g.compare(normalizeNodeId(a.a), normalizeNodeId(a.b))) };
  });
  tool('design_get_layout_relationships', 'How a node sits in its parent and how its children are arranged. With other nodes, also their nearest common ancestor.', { design, nodeId, with: z.array(z.string()).optional(), provider }, async (a) => {
    const { d, g, id } = await at(a);
    const n = await g.node(id);
    const slim = (x: DesignNode) => ({ id: x.id, name: x.name, type: x.nodeType, parentRelative: x.geometry.parentRelative, constraints: x.geometry['constraints'], layout: x.layout, inferences: x.inferences });
    const [parent, children, common] = await Promise.all([n.parentId ? g.node(n.parentId) : null, Promise.all(n.childIds.slice(0, 60).map((c) => g.node(c))), a.with ? g.commonAncestor([id, ...a.with.map(normalizeNodeId)]) : null]);
    return { designId: d.id, node: slim(n), parent: parent && slim(parent), children: children.map(slim), ...(a.with ? { commonAncestor: common } : {}) };
  });
  tool('design_get_visual_regions', "Where each visible node appears in the frame's screenshot, after clipping. With a point, the nodes there, topmost first.", { design, nodeId, x: z.number().optional(), y: z.number().optional(), offset, limit, provider }, async (a) => {
    const { d, g, id } = await at(a);
    const all = a.x !== undefined && a.y !== undefined ? await g.nodesAt(id, a.x, a.y) : await g.regions(id);
    const items = all.slice(a.offset, a.offset + a.limit);
    return { designId: d.id, total: all.length, nextOffset: a.offset + items.length < all.length ? a.offset + items.length : null, items };
  });

  // ---------------------------------------------------------------- project
  tool('project_inspect', 'Framework, language, styling, routing, conventions and structure of a frontend project, each with its evidence. Changes nothing.', { project }, (a) => {
    const { root, profile, files } = inspect(a.project);
    store.rememberProject({ root, name: profile.name, framework: profile.framework?.name ?? null });
    const { components, unreadable } = findComponents(files);
    return { ...profile, componentCount: components.length, tokenCount: findTokens(files).length, unreadableFiles: unreadable };
  });
  tool('project_get_stack', 'Only the technology of a project: framework, language, build, styling, UI libraries and tests.', { project }, (a) => {
    const { framework, language, packageManager, buildTools, routing, styling, uiLibraries, testing } = inspect(a.project).profile;
    return { framework, language, packageManager, buildTools, routing, styling, uiLibraries, testing };
  });
  tool('project_get_conventions', 'How a project does things: aliases, folders, breakpoints, fonts, direction, formatting and scripts.', { project }, (a) => {
    const { importAliases, directories, breakpoints, fonts, direction, formatting, scripts, uncertainties } = inspect(a.project).profile;
    return { importAliases, directories, breakpoints, fonts, direction, formatting, scripts, uncertainties };
  });
  tool('project_list_components', 'Components defined in a project with their props and allowed values, most used first.', { project, name: z.string().optional(), offset, limit }, (a) => {
    const all = findComponents(inspect(a.project).files).components.filter((c) => !a.name || c.name.toLowerCase().includes(a.name.toLowerCase())).sort((x, y) => y.usages - x.usages || x.name.localeCompare(y.name));
    const items = all.slice(a.offset, a.offset + a.limit);
    return { total: all.length, nextOffset: a.offset + items.length < all.length ? a.offset + items.length : null, items };
  });
  tool('project_get_design_tokens', 'CSS variables and Tailwind theme values of a project, with computed colours and lengths.', { project, name: z.string().optional(), offset, limit }, (a) => {
    const all = findTokens(inspect(a.project).files).filter((t) => !a.name || t.name.toLowerCase().includes(a.name.toLowerCase()));
    const items = all.slice(a.offset, a.offset + a.limit);
    return { total: all.length, nextOffset: a.offset + items.length < all.length ? a.offset + items.length : null, items };
  });
  tool('project_match_component', 'Rank project components for a Figma instance, with reasons. Mappings set by hand come first.', { project, design, nodeId: z.string() }, async (a) => {
    const { root, files } = inspect(a.project);
    const { d, g, id } = await at(a);
    const n = await g.node(id);
    return { designId: d.id, nodeId: id, figmaKey: figmaKey(n), component: n.component ?? null, candidates: matchComponent(n, findComponents(files).components, store.getMappings(root).get(figmaKey(n))) };
  });
  tool('project_set_component_mapping', 'Record that a Figma component corresponds to a project component, once the user has confirmed it.', { project, figmaKey: z.string().describe('figmaKey from project_match_component'), component: z.string(), file: z.string(), usage: z.string().optional() }, (a) => {
    const { root, files } = inspect(a.project);
    if (!findComponents(files).components.some((c) => c.name === a.component && c.file === a.file)) throw new PixelForgeError('component_not_found', `${a.file} does not define ${a.component}`);
    store.setMapping(root, a.figmaKey, { component: a.component, file: a.file, ...(a.usage ? { usage: a.usage } : {}) });
    return { saved: true };
  }, { writes: true });

  // ---------------------------------------------------------------- implementation
  tool('implementation_create_plan', 'What to reuse, create, export and decide in order to build a frame in a project. Computed from both; nothing is written.', { project, design, nodeId, sessionId }, async (a) => {
    const { root, files, profile } = inspect(a.project);
    const { d, g, id } = await at(a);
    const plan = await createPlan({ design: d, graph: g, nodeId: id, profile, components: findComponents(files).components, tokens: findTokens(files), mappings: store.getMappings(root) });
    if (a.sessionId) store.addArtifact({ data: Buffer.from(JSON.stringify(plan)), mime: 'application/json', kind: 'plan', sessionId: a.sessionId });
    return plan;
  });
  const need = (p: Permission, why: string) => { if (!config.permissions.has(p)) throw new PixelForgeError('permission_required', why, `The user can allow it by adding "${p}" to PIXELFORGE_PERMISSIONS, or in the dashboard's settings.`); };
  const styling = z.enum(['css-modules', 'css', 'tailwind']).optional().describe('Only to override what the project already uses');
  tool('implementation_generate_code', "Generate the component for a frame in the project's own framework and styling, reusing its components and tokens. Computed from the design, not written by a model. Returns the code; set write to also save it and its assets.", {
    project, design, nodeId, name: z.string().max(80).optional(), directory: z.string().optional().describe('Folder inside the project'), styling, write: z.boolean().default(false), sessionId,
  }, async (a) => {
    const { root, files, profile } = inspect(a.project);
    if (a.write) need('write', 'Writing files is switched off');
    const { d, g, id } = await at(a);
    const out = await generate({
      graph: g, nodeId: id, files, profile, components: findComponents(files).components, tokens: findTokens(files), tokenReport: await g.tokens(id), mappings: store.getMappings(root),
      exportAssets: async (needs) => new Map(await Promise.all((await designs.exportAssets(d.id, needs.map(({ kind, reference }) => ({ kind, reference })), a.sessionId)).flatMap((f) => {
        const ext = f.artifact && designs.extension(f.artifact);
        return f.artifact && ext ? [designs.imageSize(f.artifact).then((size) => [f.reference, { artifactId: f.artifact!.id, ext, ...size }] as const)] : [];
      }))), name: a.name, directory: a.directory, styling: a.styling,
    });
    const { files: written, preview, ...rest } = out;
    const assets = out.assets.map((x) => ({ path: x.path, artifact: x.artifactId }));
    if (a.write) return { ...rest, ...applyChanges(store, root, [...written, ...assets], a.sessionId) };
    return { ...rest, files: written, previewFiles: preview?.files ?? [], next: 'Pass files and assets to implementation_apply_changes, or call again with write: true.' };
  }, { writes: true });
  tool('implementation_run_workflow', 'Do everything for one frame: read the design, inspect the project, plan, write the code, run it, compare it with Figma, and correct what differs while it measurably improves. Runs in the background; returns early if it is not done within waitSeconds.', {
    project, design, nodeId, mode: z.enum(['generate', 'existing']).default('generate').describe('"existing" only checks and corrects the page at url'), name: z.string().max(80).optional(), directory: z.string().optional(), styling,
    url: page.url.optional(), rootSelector: page.rootSelector, browser: page.browser, colorScheme: page.colorScheme, script: z.string().optional().describe('package.json script that starts the project; found by itself if omitted'),
    scale: z.number().min(0.5).max(4).default(1), maxIterations: z.number().int().min(0).max(50).optional(), criteria, keepPreview: z.boolean().default(false).describe('Keep the temporary page that shows only the component'),
    useModel: z.boolean().default(false).describe('Let the configured model propose edits for what cannot be corrected by rule. Off unless the user enabled a model and sharing.'), waitSeconds: z.number().min(0).max(300).default(40),
  }, async ({ waitSeconds, ...a }) => {
    need('write', 'Writing files is switched off');
    if (a.mode === 'generate' && !a.url && inspect(a.project).profile.framework?.name !== 'HTML') need('run', 'Running the project is switched off');
    const run = workflows.start({ ...a, browser: a.browser ?? config.settings.browser.name, colorScheme: a.colorScheme ?? config.settings.browser.colorScheme, maxIterations: a.maxIterations ?? config.settings.maxIterations, criteria: { ...config.settings.criteria, ...a.criteria } } as WorkflowInput);
    await workflows.wait(run.id, waitSeconds * 1000);
    return describeRun(store, run.id);
  }, { writes: true });
  const runId = z.string().describe('runId of a workflow');
  tool('implementation_get_workflow', 'State of a workflow: stage, verdict, corrections made, what could not be fixed, and requests for approval. With events, also its log.', { runId, events: z.boolean().default(false), after: z.number().int().min(0).default(0).describe('Only events after this seq'), waitSeconds: z.number().min(0).max(300).default(0) }, async (a) => {
    await workflows.wait(a.runId, a.waitSeconds * 1000);
    return { ...describeRun(store, a.runId), ...(a.events ? { events: store.listEvents({ runId: a.runId, after: a.after, limit: 100 }) } : {}) };
  });
  tool('implementation_list_workflows', 'Recent workflows, newest first.', { limit }, (a) => store.listRuns(a.limit).map((r) => ({ runId: r.id, sessionId: r.sessionId, status: r.status, stage: r.stage, design: r.input['design'], project: r.input['project'], error: r.error, createdAt: r.createdAt })));
  tool('implementation_resume_workflow', 'Continue a workflow that was interrupted, failed, was cancelled, or has had its approval requests answered.', { runId, waitSeconds: z.number().min(0).max(300).default(40) }, async (a) => {
    workflows.resume(a.runId);
    await workflows.wait(a.runId, a.waitSeconds * 1000);
    return describeRun(store, a.runId);
  }, { writes: true, needs: 'write' });
  tool('implementation_cancel_workflow', 'Stop a workflow at its next safe point. Written files stay; their checkpoint is in the result.', { runId }, (a) => { workflows.cancel(a.runId); return describeRun(store, a.runId); }, { writes: true });
  tool('implementation_decide_approval', "Record the user's own answer to an approval request. Never decide for them.", { approvalId: z.string(), decision: z.enum(['approved', 'rejected']) }, (a) => store.decideApproval(a.approvalId, a.decision, 'agent, on behalf of the user'), { writes: true, needs: 'approve-changes' });
  tool('implementation_fix_visual_differences', 'Correct the page of an earlier comparison: edits only the rules behind each finding, measures again, and undoes what did not help. Its elements must carry data-pixelforge-node.', {
    project, reportId, maxIterations: z.number().int().min(1).max(50).optional(), useModel: z.boolean().default(false), waitSeconds: z.number().min(0).max(300).default(40),
  }, async (a) => {
    const r = loadReport(a.reportId);
    await open(r.design.id);
    const run = workflows.start({ project: a.project, design: r.design.id, nodeId: r.design.nodeId, mode: 'existing', url: r.environment.url, rootSelector: r.environment.rootSelector ?? undefined, browser: r.environment.browser, colorScheme: r.environment.colorScheme === 'dark' ? 'dark' : 'light', scale: r.environment.deviceScaleFactor, maxIterations: a.maxIterations ?? config.settings.maxIterations, criteria: config.settings.criteria, useModel: a.useModel });
    await workflows.wait(run.id, a.waitSeconds * 1000);
    return describeRun(store, run.id);
  }, { writes: true, needs: 'write' });
  tool('implementation_apply_changes', 'Write files in a project, all or none, after saving a checkpoint. Give edits for existing files. Cannot delete files.', {
    project, sessionId,
    changes: z.array(z.union([
      z.strictObject({ path: z.string(), content: z.string(), expectedSha256: z.string().optional().describe('Needed to replace an existing file') }),
      z.strictObject({ path: z.string(), artifact: z.string().describe('Artifact ID of an exported asset to copy here') }),
      z.strictObject({ path: z.string(), edits: z.array(z.object({ oldText: z.string(), newText: z.string() })).min(1) }),
    ])).min(1).max(50),
  }, (a) => applyChanges(store, authorizeProject(a.project, config.projectRoots), a.changes, a.sessionId), { writes: true, needs: 'write' });
  tool('implementation_rollback', 'Undo one implementation_apply_changes. Refuses if a file was edited since.', { checkpoint: z.string() }, (a) => rollback(store, a.checkpoint, (r) => { authorizeProject(r, config.projectRoots); }), { writes: true, needs: 'write' });
  tool('implementation_run_project', "Start one of the project's own package.json scripts and wait until its page answers.", { project, script: z.string().default('dev'), url: z.string().optional().describe('Only if the script does not print its address') }, (a) => {
    const { root, profile } = inspect(a.project);
    return devServers.start({ projectRoot: root, script: a.script, scripts: profile.scripts, packageManager: profile.packageManager?.value ?? 'npm', url: a.url });
  }, { writes: true, needs: 'run' });
  tool('implementation_stop_project', 'Stop a server started by implementation_run_project. Returns the end of its log.', { serverId: z.string() }, async (a) => {
    const log = devServers.log(a.serverId).slice(-3000);
    await devServers.stop(a.serverId);
    return { stopped: true, log };
  }, { writes: true, needs: 'run' });

  const loadReport = (id: string): FrameReport => {
    const a = store.getArtifact(id);
    if (a.kind !== 'report') throw new PixelForgeError('not_a_report', `${id} is a ${a.kind}, not a report`);
    return JSON.parse(readFileSync(a.path, 'utf8')) as FrameReport;
  };
  tool('implementation_get_corrections', 'The next things to fix from a comparison, most important first. Fix these, then compare again in the same session.', { reportId, limit: z.number().int().min(1).max(30).default(8) }, (a) => {
    const r = loadReport(a.reportId);
    const sure = r.findings.filter((f) => f.confidence >= 0.7 && f.visiblePercent !== 0);
    return {
      verdict: r.verdict.status, progress: r.progress && { outcome: r.progress.outcome, introduced: r.progress.introduced, worseRegions: r.progress.worseRegions },
      advice: r.progress?.outcome === 'regressed' ? 'The last change made things worse; roll it back before continuing.' : r.verdict.status === 'pass' ? 'Nothing needs fixing.' : 'Change only what each item names.',
      fix: sure.slice(0, a.limit), remaining: Math.max(0, sure.length - a.limit), askTheUser: r.findings.filter((f) => f.confidence < 0.7 && f.severity !== 'low').slice(0, a.limit),
    };
  });
  tool('implementation_get_report', 'Closing report of a session: every iteration, final metrics, remaining differences and what was never verified.', { sessionId: z.string() }, (a) => {
    const s = store.getSession(a.sessionId);
    const its = store.listIterations(a.sessionId);
    const last = its.at(-1);
    const r = last && loadReport(last.reportArtifact);
    const artifacts = store.listArtifacts(a.sessionId);
    return {
      session: s, verified: r?.verdict.status === 'pass', verdict: r?.verdict ?? null, iterations: its.map((i) => ({ number: i.number, at: i.createdAt, verdict: i.summary['verdict'], visibleDifferencePercent: i.summary['visibleDifferencePercent'], ssim: i.summary['ssim'], reportId: i.reportArtifact })),
      changedFiles: [...new Set(artifacts.filter((x) => x.kind === 'checkpoint').flatMap((x) => x.meta['files'] as string[]))], exportedAssets: artifacts.filter((x) => x.kind === 'asset').length,
      design: r?.design ?? null, accuracy: r?.accuracy ?? null, remaining: r?.findings.slice(0, 30) ?? [], unmappedNodes: r?.mapping.unmapped.length ?? null, notes: r?.notes ?? ['Nothing was compared in this session, so nothing is verified.'],
    };
  });

  // ---------------------------------------------------------------- visual testing
  const captureOf = (a: { url: string; rootSelector?: string | undefined; waitForSelector?: string | undefined; browser?: 'chromium' | 'firefox' | 'webkit' | undefined; colorScheme?: 'light' | 'dark' | undefined; scrollY: number }) =>
    ({ url: a.url, rootSelector: a.rootSelector, waitForSelector: a.waitForSelector, browser: a.browser ?? config.settings.browser.name, colorScheme: a.colorScheme ?? config.settings.browser.colorScheme, scrollY: a.scrollY, allowedHosts: config.allowedHosts });
  const size = { width: z.number().int().min(1).max(8000), height: z.number().int().min(1).max(16000), scale: z.number().min(0.5).max(4).default(1).describe('Device pixel ratio') };
  const sized = (a: Parameters<typeof captureOf>[0] & { width: number; height: number; scale: number }): CaptureOptions => ({ ...captureOf(a), width: a.width, height: a.height, deviceScaleFactor: a.scale });

  tool('visual_capture_implementation', 'Screenshot of a page once it has settled, with the exact browser environment.', { ...page, ...size, sessionId, includeImage: z.boolean().default(false) }, async (a) => {
    const { capture: c, artifact } = await tester.capture(sized(a), a.sessionId);
    return reply({ artifact: link(artifact), environment: c.environment, area: c.area, documentSize: c.documentSize, stable: c.stable, consoleErrors: c.consoleErrors, failedRequests: c.failedRequests, warnings: c.warnings }, a.includeImage ? image(artifact) : []);
  }, { writes: true });
  tool('visual_compare_images', 'Compare two stored images. Needs neither Figma nor a page.', { reference: z.string().describe('Artifact ID'), actual: z.string().describe('Artifact ID'), sessionId }, async (a) => {
    const { report, artifacts } = await tester.compareImages(a);
    return { report: { ...report, mismatchRegions: report.mismatchRegions.slice(0, 10) }, artifacts: Object.fromEntries(Object.entries(artifacts).map(([k, v]) => [k, linkOf(v)])) };
  }, { writes: true });
  const compare = { design, nodeId, ...page, scale: z.number().min(0.5).max(4).default(1), sessionId, criteria, provider, includeHeatmap: z.boolean().default(false) };
  const compareFrame = async (a: z.infer<z.ZodObject<typeof compare>>) => {
    const { d, id } = await at(a);
    const { report: r, reportArtifact } = await tester.compareFrame({ designId: d.id, nodeId: id, capture: captureOf(a), scale: a.scale, sessionId: a.sessionId, criteria: { ...config.settings.criteria, ...a.criteria } as never, ...(a.provider ? { referenceProvider: a.provider } : {}) });
    return reply({
      reportId: reportArtifact.id, designId: d.id, verdict: r.verdict, iteration: r.iteration, progress: r.progress && { outcome: r.progress.outcome, resolved: r.progress.resolved, introduced: r.progress.introduced, worseRegions: r.progress.worseRegions.slice(0, 10) },
      accuracy: r.accuracy, findings: { total: r.findings.length, bySeverity: count(r.findings.map((f) => f.severity)), byCategory: count(r.findings.map((f) => f.category)), top: r.findings.slice(0, 8) },
      mapping: { mapped: r.mapping.mapped.length, unmapped: r.mapping.unmapped.length, unknownIds: r.mapping.unknownIds }, reference: r.reference, capture: r.capture, notes: r.notes,
      artifacts: Object.fromEntries(Object.entries(r.artifacts).map(([k, v]) => [k, linkOf(v)])),
    }, a.includeHeatmap ? image(store.getArtifact(r.artifacts.heatmap)) : []);
  };
  tool('visual_compare_frame', 'Render a Figma frame and a page at the same size and measure every difference: pixels, colour, structure, edges, geometry, text and styles. Returns a verdict and the main findings.', compare, compareFrame, { writes: true });
  tool('visual_compare_node', 'The same for one node against one element. Set rootSelector to that element.', { ...compare, nodeId: z.string(), rootSelector: z.string() }, compareFrame, { writes: true });

  tool('visual_compare_responsive', 'Compare one page with several frames of the same screen, each at its own width, and check further widths for sideways scrolling. Every frame gets its own report. Widths without a frame are only checked, never called verified.', {
    design: z.string().describe('Figma link or designId that contains the frames'), frames: z.array(z.string()).min(1).max(6).describe('Node IDs, one per breakpoint'), ...page, scale: z.number().min(0.5).max(4).default(1), otherWidths: z.array(z.number().int().min(200).max(4000)).max(10).default([]), criteria,
  }, async (a) => {
    const d = await open(a.design);
    const inside = await Promise.all(a.frames.map(async (f) => {
      const id = normalizeNodeId(f);
      // A link to one frame holds only that frame; the others are opened on their own.
      return (await (await designs.graph(d.id)).node(id).then(() => d, () => designs.openNode(d.fileKey, id, d.version ? { version: d.version } : {}))).id;
    }));
    return tester.compareResponsive({ frames: a.frames.map((f, i) => ({ designId: inside[i]!, nodeId: normalizeNodeId(f) })), capture: captureOf(a), scale: a.scale, otherWidths: a.otherWidths, criteria: { ...config.settings.criteria, ...a.criteria } as never });
  }, { writes: true });

  const from = (name: string, what: string, pick: (r: FrameReport) => unknown) => tool(name, what, { reportId }, (a) => pick(loadReport(a.reportId)));
  const only = (r: FrameReport, cats: string[]) => r.findings.filter((f) => cats.includes(f.category));
  from('visual_get_pixel_difference', 'Exact pixel metrics of a comparison and its difference image.', (r) => ({ exact: r.image.exact, alignment: r.image.alignment, image: linkOf(r.artifacts.difference), heatmap: linkOf(r.artifacts.heatmap) }));
  from('visual_get_ssim', 'Structural similarity of a comparison, overall and for the ten least similar nodes.', (r) => ({ ssim: r.image.ssim, msSsim: r.image.msSsim, lowest: [...r.image.regions].sort((a, b) => a.ssim - b.ssim).slice(0, 10).map((x) => ({ nodeId: x.id, ssim: x.ssim, rect: x.rect })) }));
  from('visual_get_perceptual_metrics', 'Perceived colour difference (CIEDE2000) and edge similarity of a comparison.', (r) => ({ color: r.image.color, edges: r.image.edges }));
  from('visual_get_geometry_differences', 'Nodes in the wrong place or of the wrong size.', (r) => ({ accuracy: r.accuracy.geometry, findings: only(r, ['position', 'width', 'height', 'padding', 'gap', 'overflow']) }));
  from('visual_get_typography_differences', 'Wrong fonts, sizes, weights, spacing or text.', (r) => ({ accuracy: r.accuracy.typography, findings: only(r, ['font', 'typography', 'text-content', 'color']) }));
  from('visual_get_asset_differences', 'Images and icons that look different.', (r) => ({ accuracy: r.accuracy.assets, findings: only(r, ['asset']) }));
  from('visual_get_mismatch_regions', 'Areas of the screenshot that differ, largest difference first, in image pixels.', (r) => ({ total: r.image.mismatchRegionTotal, regions: r.image.mismatchRegions }));
  from('visual_get_node_dom_mapping', 'Which element stands for which Figma node, how that was decided and with what confidence.', (r) => r.mapping);
  tool('visual_get_validation_report', 'The complete stored report of a comparison, with paged findings.', { reportId, offset, limit }, (a) => {
    const r = loadReport(a.reportId);
    const { image: im, mapping, findings, ...rest } = r;
    const items = findings.slice(a.offset, a.offset + a.limit);
    return { ...rest, metrics: { exact: im.exact, color: im.color, ssim: im.ssim, msSsim: im.msSsim, edges: im.edges, alignment: im.alignment }, mapped: mapping.mapped.length, unmapped: mapping.unmapped, findings: { total: findings.length, nextOffset: a.offset + items.length < findings.length ? a.offset + items.length : null, items } };
  });
  tool('visual_get_iteration_history', 'Metrics of every comparison in a session, in order.', { sessionId: z.string() }, (a) => store.listIterations(a.sessionId).map(({ summary: { regions: _, ...s }, ...i }) => ({ ...i, summary: s })));

  tool('visual_propose_baseline', 'Capture a page as a candidate baseline. It has no effect until it is approved.', { name: z.string().min(1), note: z.string().optional(), ...page, ...size }, async (a) => {
    const b = await tester.proposeBaseline(a.name, sized(a), a.note);
    return { ...b, image: linkOf(b.artifactId) };
  }, { writes: true });
  tool('visual_approve_baseline', 'Make a proposed baseline the approved one, after the user has looked at it. The previous one is kept in the history.', { baselineId: z.string() }, (a) => store.approveBaseline(a.baselineId), { writes: true, needs: 'approve-baselines' });
  tool('visual_run_regression_tests', 'Compare pages with their approved baselines. Never changes a baseline.', { tests: z.array(z.object({ name: z.string(), ...page, ...size, maxVisibleDifferencePercent: z.number().min(0).default(0) })).min(1).max(30) }, async (a) => {
    const results = [];
    for (const t of a.tests) {
      const r = await tester.runRegression(t.name, sized(t), { maxVisibleDifferencePercent: t.maxVisibleDifferencePercent });
      results.push(r.status === 'no-baseline' ? r : { name: r.name, status: r.status, environment: r.environment, baseline: r.baseline, visibleDifferencePercent: r.report.color.overThresholdPercent, ssim: r.report.ssim, regions: r.report.mismatchRegions.slice(0, 5), heatmap: linkOf(r.artifacts.heatmap), stable: r.stable });
    }
    return { passed: results.every((r) => r.status === 'pass'), results };
  }, { writes: true });

  // ---------------------------------------------------------------- sessions
  tool('session_create', 'Start a session. Comparisons made in it are numbered and compared with the one before.', { goal: z.string().optional(), design: z.string().optional(), project: z.string().optional() }, (a) => store.createSession(a), { writes: true });
  tool('session_get', 'A session with its iterations.', { sessionId: z.string() }, (a) => ({ ...store.getSession(a.sessionId), iterations: store.listIterations(a.sessionId).length, artifacts: store.listArtifacts(a.sessionId).length }));
  tool('session_get_status', 'Whether a session is active, and the verdict of its latest comparison.', { sessionId: z.string() }, (a) => {
    const last = store.listIterations(a.sessionId).at(-1);
    return { status: store.getSession(a.sessionId).status, iteration: last?.number ?? 0, verdict: last?.summary['verdict'] ?? null };
  });
  tool('session_get_artifacts', 'Everything a session produced: references, screenshots, heatmaps, reports, checkpoints.', { sessionId: z.string(), kind: z.string().optional() }, (a) => {
    store.getSession(a.sessionId);
    return store.listArtifacts(a.sessionId).filter((x) => !a.kind || x.kind === a.kind).map((x) => ({ ...link(x), kind: x.kind, createdAt: x.createdAt, meta: x.meta }));
  });
  tool('session_complete', 'Close a session as finished.', { sessionId: z.string() }, (a) => store.setSessionStatus(a.sessionId, 'completed'), { writes: true });
  tool('session_cancel', 'Close a session as cancelled. Its artifacts are kept.', { sessionId: z.string() }, (a) => store.setSessionStatus(a.sessionId, 'cancelled'), { writes: true });

  return {
    config, store, tools, workflows, designs,
    async close() {
      await workflows.close();
      devServers.stopAll();
      core.close();
      await Promise.all([browser.close(), desktop?.close()]);
      store.close();
    },
  };
}

function count(v: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of v) out[x] = (out[x] ?? 0) + 1;
  return out;
}
