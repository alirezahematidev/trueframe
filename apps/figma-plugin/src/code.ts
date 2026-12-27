// Runs inside Figma. Reads the selected frame and hands it to ui.html, which sends it to
// PixelForge on this computer. It never changes the document.

type Json = Record<string, unknown>;
interface SentVariable { id: string; name: string; key: string; variableCollectionId: string; resolvedType: string; valuesByMode: Variable['valuesByMode']; remote: boolean }
interface SentCollection { id: string; name: string; defaultModeId: string; modes: { modeId: string; name: string }[] }

const MAX_SIDE = 8000;

figma.showUI(__html__, { width: 320, height: 300, themeColors: true });

function selected(): SceneNode | null {
  const s = figma.currentPage.selection;
  return s.length === 1 ? s[0]! : null;
}
function tellSelection(): void {
  const n = selected();
  figma.ui.postMessage({ type: 'selection', name: n ? n.name : null, count: figma.currentPage.selection.length });
}

/** Every variable a node refers to, wherever in its data that is. */
function aliases(v: unknown, out: Set<string>): void {
  if (Array.isArray(v)) { for (const x of v) aliases(x, out); return; }
  if (typeof v !== 'object' || v === null) return;
  const o = v as Json;
  if (o['type'] === 'VARIABLE_ALIAS' && typeof o['id'] === 'string') out.add(o['id']);
  for (const x of Object.values(o)) aliases(x, out);
}
async function variablesOf(document: unknown): Promise<{ variables: SentVariable[]; collections: SentCollection[]; missing: number }> {
  const todo = new Set<string>();
  aliases(document, todo);
  const variables: SentVariable[] = [];
  const collections = new Map<string, SentCollection>();
  let missing = 0;
  // A variable can point to another one; the set grows while it is walked.
  for (const id of todo) {
    const v = await figma.variables.getVariableByIdAsync(id);
    if (!v) { missing++; continue; }
    variables.push({ id: v.id, name: v.name, key: v.key, variableCollectionId: v.variableCollectionId, resolvedType: v.resolvedType, valuesByMode: v.valuesByMode, remote: v.remote });
    aliases(v.valuesByMode, todo);
    if (collections.has(v.variableCollectionId)) continue;
    const c = await figma.variables.getVariableCollectionByIdAsync(v.variableCollectionId);
    if (c) collections.set(c.id, { id: c.id, name: c.name, defaultModeId: c.defaultModeId, modes: c.modes.map((m) => ({ modeId: m.modeId, name: m.name })) });
  }
  return { variables, collections: [...collections.values()], missing };
}

async function read(node: SceneNode): Promise<void> {
  figma.ui.postMessage({ type: 'progress', text: `Reading "${node.name}"…` });
  const rest = await node.exportAsync({ format: 'JSON_REST_V1' }) as { document: Json; components?: Json; componentSets?: Json; styles?: Json };
  const { variables, collections, missing } = await variablesOf(rest.document);
  figma.ui.postMessage({ type: 'progress', text: 'Drawing it…' });
  const scale = Math.max(0.1, Math.min(2, MAX_SIDE / Math.max(node.width, node.height)));
  const png = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: scale }, useAbsoluteBounds: true });
  figma.ui.postMessage({
    type: 'snapshot', missing,
    snapshot: {
      protocol: 1, fileName: figma.root.name, fileKey: figma.fileKey ?? null,
      node: { document: rest.document, components: rest.components ?? {}, componentSets: rest.componentSets ?? {}, styles: rest.styles ?? {} },
      variables, collections, render: { scale, png: figma.base64Encode(png) },
    },
  });
}

figma.on('selectionchange', tellSelection);
figma.ui.onmessage = async (m: { type: string; key?: string }) => {
  if (m.type === 'ready') { figma.ui.postMessage({ type: 'key', key: (await figma.clientStorage.getAsync('key') as string | undefined) ?? '' }); tellSelection(); }
  if (m.type === 'key') await figma.clientStorage.setAsync('key', m.key ?? '');
  if (m.type === 'send') {
    const node = selected();
    if (!node) { figma.ui.postMessage({ type: 'error', text: 'Select one frame first.' }); return; }
    try { await read(node); } catch (e) { figma.ui.postMessage({ type: 'error', text: `Figma could not export it: ${e instanceof Error ? e.message : String(e)}` }); }
  }
};
