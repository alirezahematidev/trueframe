import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { PixelForgeError, type Rect } from '@pixelforge/shared-types';
import { z } from 'zod';

const Content = z.array(z.looseObject({ type: z.string(), text: z.string().optional(), data: z.string().optional(), mimeType: z.string().optional() }));

/** Large frames take a while. */
const CALL_MS = 30_000;
const json = (s = ''): unknown => { try { return JSON.parse(s); } catch { return null; } };

/** What this provider cannot see. Passed to the graph so gaps are not read as "none". */
export const DESKTOP_MISSING = 'fills, strokes, effects, corner radii, layout, typography, components and variables';

const TYPES: Record<string, string> = {
  'rounded-rectangle': 'RECTANGLE', 'boolean-operation': 'BOOLEAN_OPERATION', symbol: 'COMPONENT', canvas: 'CANVAS',
  polygon: 'REGULAR_POLYGON',
};

interface RawNode { id: string; name: string; type: string; visible?: boolean; absoluteBoundingBox?: Rect; pixelforgePartial: string; children: RawNode[] }

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
  if (e.startsWith('#')) return String.fromCodePoint(e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return entities[e] ?? m;
});

/** Reads the element tree of `get_metadata`. Positions there are relative to the parent. */
export function parseMetadataXml(xml: string): RawNode[] {
  const roots: RawNode[] = [];
  const stack: { node: RawNode; x: number; y: number; tag: string }[] = [];
  const tag = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g;
  for (const [, closing, name = '', attrs = '', selfClosing] of xml.matchAll(tag)) {
    if (closing) {
      if (stack.at(-1)?.tag !== name) throw new PixelForgeError('bad_metadata', `Unbalanced </${name}> in Figma metadata`);
      stack.pop();
      continue;
    }
    const a = Object.fromEntries([...attrs.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], unescape(m[2] ?? '')]));
    if (!a['id']) continue;
    const up = stack.at(-1);
    const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((k) => Number(a[k] ?? NaN)) as [number, number, number, number];
    const known = [x, y, width, height].every(Number.isFinite);
    const box = known ? { x: x + (up?.x ?? 0), y: y + (up?.y ?? 0), width, height } : undefined;
    const node: RawNode = {
      id: a['id'], name: a['name'] ?? '', type: TYPES[name] ?? name.toUpperCase().replaceAll('-', '_'),
      ...(a['hidden'] === 'true' ? { visible: false } : {}),
      ...(box ? { absoluteBoundingBox: box } : {}), pixelforgePartial: DESKTOP_MISSING, children: [],
    };
    (up?.node.children ?? roots).push(node);
    if (!selfClosing) stack.push({ node, x: box?.x ?? up?.x ?? 0, y: box?.y ?? up?.y ?? 0, tag: name });
  }
  return roots;
}

/**
 * Figma's Dev Mode MCP server in the desktop app. It needs no token, but answers only
 * for the file open in the app and cannot say which file that is.
 */
export class FigmaDesktopProvider {
  readonly source = 'mcp:figma-desktop';
  readonly url: URL;
  #client: Promise<Client> | undefined;

  constructor(url = 'http://127.0.0.1:3845/mcp') {
    this.url = new URL(url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(this.url.hostname)) {
      throw new PixelForgeError('blocked_host', 'The Figma desktop provider must be on this machine');
    }
  }

  async #connect(): Promise<Client> {
    const client = new Client({ name: 'pixelforge', version: '0.1.0' });
    try {
      await client.connect(new StreamableHTTPClientTransport(this.url));
    } catch (e) {
      this.#client = undefined;
      throw new PixelForgeError('figma_desktop_unavailable', `Figma desktop did not answer at ${this.url.origin}: ${(e as Error).message}`,
        'Open the file in the Figma desktop app and enable the desktop MCP server in Dev Mode.');
    }
    client.onclose = () => { this.#client = undefined; };
    return client;
  }
  async #call(name: string, args: Record<string, unknown>, again = true): Promise<{ content: z.infer<typeof Content>; text: string[] }> {
    const mine = this.#client ??= this.#connect();
    const client = await mine;
    let r: Awaited<ReturnType<Client['callTool']>>;
    try { r = await client.callTool({ name, arguments: args }, undefined, { timeout: CALL_MS }); } catch (e) {
      // The app was started again, and does not know this connection any more.
      if (this.#client === mine) this.#client = undefined;
      if (again && !/timed out/i.test((e as Error).message)) return this.#call(name, args, false);
      throw new PixelForgeError('figma_desktop_error', `The Figma desktop app did not answer ${name}: ${(e as Error).message.slice(0, 200)}`);
    }
    const content = Content.parse(r.content);
    const text = content.filter((c) => c.type === 'text').map((c) => c.text ?? '');
    if (r.isError || /^\[MCP server\]/.test(text[0] ?? '')) throw new PixelForgeError('figma_desktop_error', text.join(' ').slice(0, 300) || `${name} failed`);
    return { content, text };
  }

  async isAvailable(): Promise<boolean> {
    try { await (this.#client ??= this.#connect()); return true; } catch { return false; }
  }

  /** At most 1024px on the longer side; larger nodes come back scaled down. */
  async getScreenshot(nodeId: string): Promise<{ data: Uint8Array; mime: string }> {
    const { content, text } = await this.#call('get_screenshot', { nodeId });
    const img = content.find((c) => c.type === 'image' && c.data);
    if (!img?.data) throw new PixelForgeError('figma_desktop_error', `No screenshot for ${nodeId}: ${text.join(' ').slice(0, 200)}`, 'Check that the file containing this node is the active tab in Figma.');
    return { data: Buffer.from(img.data, 'base64'), mime: img.mimeType ?? 'image/png' };
  }

  /** The code Figma writes for a node. Only read for the names in it: of variables, layers and notes. */
  async getCode(nodeId: string): Promise<string> {
    const { text } = await this.#call('get_design_context', { nodeId, clientFrameworks: 'react', clientLanguages: 'typescript' });
    return text[0] ?? '';
  }

  /** The variables a node uses, by name, with the value they have there. Text styles are in the list too. */
  async getVariables(nodeId: string): Promise<Record<string, unknown>> {
    const { text } = await this.#call('get_variable_defs', { nodeId });
    const r = z.record(z.string(), z.unknown()).safeParse(json(text[0]));
    if (!r.success) throw new PixelForgeError('figma_desktop_error', `Figma desktop listed no variables for ${nodeId}: ${(text[0] ?? '').slice(0, 200)}`);
    return r.data;
  }

  /** Every layer in a node that has keyframes, as Figma describes them. */
  async getMotion(nodeId: string): Promise<unknown> {
    const { text } = await this.#call('get_motion_context', { nodeId, recursive: true, clientFrameworks: 'html' });
    const r = z.looseObject({ nodes: z.array(z.unknown()) }).safeParse(json(text[0]));
    if (!r.success) throw new PixelForgeError('figma_desktop_error', `Figma desktop did not describe the animations of ${nodeId}: ${(text[0] ?? '').slice(0, 200)}`);
    return r.data;
  }

  /** In the shape of a REST `/nodes` response, holding only names, types and boxes. */
  async getNodeResponse(nodeId: string): Promise<Record<string, unknown>> {
    const { text } = await this.#call('get_metadata', { nodeId });
    const root = text.filter((t) => t.trimStart().startsWith('<')).flatMap(parseMetadataXml).find((n) => n.id === nodeId);
    if (!root) throw new PixelForgeError('figma_desktop_error', `Figma desktop returned no data for node ${nodeId}`, 'Check that the file containing this node is the active tab in Figma.');
    return { name: '', nodes: { [nodeId]: { document: root } } };
  }

  async close(): Promise<void> {
    const c = this.#client;
    this.#client = undefined;
    await (await c?.catch(() => undefined))?.close();
  }
}
