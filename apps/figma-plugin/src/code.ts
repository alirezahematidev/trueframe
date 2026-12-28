// Runs inside Figma. Reads the selected frame and hands it to ui.html, which sends it to
// PixelForge on this computer. It never changes the document.

type Json = Record<string, unknown>;
interface SentVariable { id: string; name: string; key: string; variableCollectionId: string; resolvedType: string; valuesByMode: Variable['valuesByMode']; remote: boolean }
interface SentCollection { id: string; name: string; defaultModeId: string; modes: { modeId: string; name: string }[] }

const MAX_SIDE = 8000;
const MAX_LINKED = 60;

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

/** What the export leaves out: notes with their formatting and category, and keyframes. Added to the exported layers. */
async function addNotesAndMotion(node: SceneNode, document: Json): Promise<{ notes: number; animated: number }> {
  const exported = new Map<string, Json>();
  const index = (n: Json) => { exported.set(String(n['id']), n); for (const c of (n['children'] as Json[] | undefined) ?? []) index(c); };
  index(document);
  let categories: Map<string, string> | undefined;
  const found = { notes: 0, animated: 0 };
  for (const n of [node, ...('findAll' in node ? node.findAll() : [])]) {
    const to = exported.get(n.id);
    if (!to) continue;
    const notes = 'annotations' in n ? n.annotations : [];
    if (notes.length) {
      categories ??= new Map((await figma.annotations.getAnnotationCategoriesAsync()).map((c) => [c.id, c.label]));
      to['annotations'] = notes.map((a) => ({ label: a.label ?? null, labelMarkdown: a.labelMarkdown ?? null, properties: a.properties ?? [], category: categories!.get(a.categoryId ?? '') ?? null }));
      found.notes += notes.length;
    }
    // Keyframes are new in Figma, and not in every version of it.
    const { animations } = n as unknown as { animations?: Json };
    if (animations && Object.values(animations).some((a) => (Array.isArray(a) ? a.length : a))) { to['pixelforgeMotion'] = { animations, source: 'plugin' }; found.animated++; }
  }
  return found;
}

interface Exported { document: Json; components?: Json; componentSets?: Json; styles?: Json }
const asSent = (r: Exported) => ({ document: r.document, components: r.components ?? {}, componentSets: r.componentSets ?? {}, styles: r.styles ?? {} });
/** The variants a prototype changes to, with the ones in use now. REST does not have the layers of those from a library. */
async function variantsOf(node: SceneNode): Promise<Record<string, ReturnType<typeof asSent>>> {
  const out: Record<string, ReturnType<typeof asSent>> = {};
  const add = async (n: BaseNode | null) => { if (n?.type === 'COMPONENT' && !out[n.id] && Object.keys(out).length < MAX_LINKED) out[n.id] = asSent(await n.exportAsync({ format: 'JSON_REST_V1' }) as Exported); };
  for (const n of [node, ...('findAll' in node ? node.findAll() : [])]) {
    const to = ('reactions' in n ? n.reactions : []).flatMap((r) => r.actions ?? []).flatMap((a) => (a.type === 'NODE' && a.navigation === 'CHANGE_TO' && a.destinationId ? [a.destinationId] : []));
    if (!to.length) continue;
    for (const id of to) await add(await figma.getNodeByIdAsync(id));
    if (n.type === 'INSTANCE') await add(await n.getMainComponentAsync());
  }
  return out;
}

async function read(node: SceneNode): Promise<void> {
  figma.ui.postMessage({ type: 'progress', text: `Reading "${node.name}"…` });
  const rest = await node.exportAsync({ format: 'JSON_REST_V1' }) as Exported;
  const found = await addNotesAndMotion(node, rest.document);
  const linked = await variantsOf(node);
  const { variables, collections, missing } = await variablesOf([rest.document, linked]);
  figma.ui.postMessage({ type: 'progress', text: 'Drawing it…' });
  const scale = Math.max(0.1, Math.min(2, MAX_SIDE / Math.max(node.width, node.height)));
  const png = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: scale }, useAbsoluteBounds: true });
  figma.ui.postMessage({
    type: 'snapshot', missing, ...found,
    snapshot: {
      protocol: 1, fileName: figma.root.name, fileKey: figma.fileKey ?? null,
      node: asSent(rest), linked,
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
