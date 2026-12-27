import { PixelForgeError } from '@pixelforge/shared-types';

export interface FigmaTarget {
  /** The branch key when the URL points at a branch: that is what the API expects. */
  fileKey: string;
  mainFileKey: string;
  nodeId: string | null;
  kind: 'design' | 'file' | 'proto' | 'board' | 'slides' | 'community';
  fileName: string | null;
  versionId: string | null;
  /** Query parameters PixelForge does not use, kept for the record. */
  otherParams: Record<string, string>;
}

const KINDS = ['design', 'file', 'proto', 'board', 'slides'] as const;
const KEY = /^[0-9A-Za-z]{10,128}$/;
// Plain (1:2) or nested instance (I1:2;3:4) IDs.
const NODE = /^I?-?\d+:-?\d+(?:;-?\d+:-?\d+)*$/;

/** Accepts `1:2`, the URL form `1-2`, and nested IDs such as `I1:2;3:4`. */
export function normalizeNodeId(raw: string): string {
  const id = raw.includes(':') ? raw : raw.replace(/(\d)-(-?\d)/g, '$1:$2');
  if (!NODE.test(id)) throw new PixelForgeError('invalid_node_id', `"${raw}" is not a Figma node ID`, 'Expected the form 12:34 or 12-34.');
  return id;
}

export function parseFigmaUrl(input: string): FigmaTarget {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new PixelForgeError('invalid_url', 'That is not a URL', 'Copy the link from Figma with "Copy link to selection".');
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || !(host === 'figma.com' || host.endsWith('.figma.com')) || url.username || url.port) {
    throw new PixelForgeError('invalid_url', `Not a Figma URL: ${url.protocol}//${url.host}`, 'Only https://figma.com links are accepted.');
  }
  const parts = url.pathname.split('/').filter(Boolean);
  // Embeds look like /embed?url=<the real link>.
  if (parts[0] === 'embed') {
    const inner = url.searchParams.get('url');
    if (inner && !inner.includes('/embed')) return parseFigmaUrl(inner);
  }
  if (parts[0] === 'make') throw new PixelForgeError('unsupported_url', 'Figma Make files are not available through the REST API');
  const kind = KINDS.find((k) => k === parts[0]) ?? (parts[0] === 'community' && parts[1] === 'file' ? 'community' : undefined);
  if (kind === 'community') {
    throw new PixelForgeError('unsupported_url', 'Community links cannot be read directly', 'Open the file in Figma, duplicate it to your drafts, and use that link.');
  }
  const mainFileKey = parts[1];
  if (!kind || !mainFileKey || !KEY.test(mainFileKey)) {
    throw new PixelForgeError('invalid_url', `No file key in ${url.pathname}`, 'Expected https://www.figma.com/design/<key>/<name>.');
  }
  const branch = parts[2] === 'branch' ? parts[3] : undefined;
  if (parts[2] === 'branch' && (!branch || !KEY.test(branch))) throw new PixelForgeError('invalid_url', 'The branch key in this URL is missing or malformed');
  const name = branch ? parts[4] : parts[2];
  const otherParams: Record<string, string> = {};
  for (const [k, v] of url.searchParams) if (k !== 'node-id' && k !== 'version-id') otherParams[k] = v;
  const node = url.searchParams.get('node-id');
  let fileName: string | null = null;
  if (name) {
    try { fileName = decodeURIComponent(name).replaceAll('-', ' '); } catch { fileName = name; }
  }
  return {
    fileKey: branch ?? mainFileKey, mainFileKey, kind, fileName,
    nodeId: node ? normalizeNodeId(node) : null,
    versionId: url.searchParams.get('version-id'),
    otherParams,
  };
}
