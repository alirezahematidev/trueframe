import type { GraphClient } from '@pixelforge/core-client';
import type { Design } from '@pixelforge/design-source';
import { matchComponent, matchTokens, type ComponentInfo, type ProjectProfile, type ProjectToken } from '@pixelforge/project-analyzer';
import type { DesignNode } from '@pixelforge/shared-types';

export interface PlanInput {
  design: Design;
  graph: GraphClient;
  nodeId: string;
  profile: ProjectProfile;
  components: ComponentInfo[];
  tokens: ProjectToken[];
  mappings: Map<string, Record<string, unknown>>;
}
export const figmaKey = (n: DesignNode) => n.component?.componentSetId ?? n.component?.componentId ?? n.id;

/**
 * Gathers what an implementer has to decide and what is already known. It is computed,
 * not written by a model, so the same design and project give the same plan.
 */
export async function createPlan(p: PlanInput) {
  const { graph, nodeId, profile } = p;
  const [frame, instances, repeated, tokenReport, assets, frames, warnings] = await Promise.all([
    graph.node(nodeId), graph.query({ within: nodeId, types: ['INSTANCE'] }, { limit: 500 }), graph.repeated(nodeId), graph.tokens(nodeId), graph.assets(nodeId),
    graph.query({ within: nodeId, types: ['FRAME', 'INSTANCE', 'COMPONENT', 'GROUP'] }, { limit: 200 }), graph.query({ within: nodeId, incomplete: true }, { limit: 1 }),
  ]);
  const uncertainties = [...profile.uncertainties];

  const groups = new Map<string, DesignNode[]>();
  for (const n of await Promise.all(instances.items.map((i) => graph.node(i.id)))) groups.set(figmaKey(n), [...(groups.get(figmaKey(n)) ?? []), n]);
  const reuse = [...groups].map(([key, nodes]) => {
    const n = nodes[0]!;
    const candidates = matchComponent(n, p.components, p.mappings.get(key));
    const name = n.component?.componentSetName ?? n.component?.componentName ?? n.name;
    const [a, b] = candidates;
    const clear = a !== undefined && (a.source === 'manual' || (a.score >= 0.6 && a.score - (b?.score ?? 0) >= 0.1));
    if (a && !clear) uncertainties.push(`"${name}" has no clear match in the project; the best is ${a.component} at ${a.score}.`);
    return { figmaComponent: name, figmaKey: key, instances: nodes.map((x) => x.id), decision: clear ? 'reuse' as const : a ? 'review' as const : 'create' as const, candidates: candidates.slice(0, 3) };
  });

  const tokens = matchTokens(tokenReport, p.tokens);
  for (const t of tokens) {
    if (t.status === 'conflict') uncertainties.push(`Token ${t.figma.name} is ${String(t.figma.value)} in Figma but ${t.candidates[0]?.value} in the project (${t.candidates[0]?.name}).`);
    if (t.status === 'ambiguous') uncertainties.push(`Token ${t.figma.name} has the same value as ${t.candidates.map((c) => c.name).join(', ')}, but its meaning may differ.`);
  }
  if (!tokenReport.variablesAvailable) uncertainties.push('Figma variables were not available, so bound tokens cannot be named.');

  const layout = await Promise.all(frames.items.slice(0, 60).map(async (r) => {
    const n = await graph.node(r.id);
    const guess = n.inferences.find((i) => i.property === 'layout' || i.property === 'layout.mode');
    return { id: n.id, name: n.name, fact: n.layout.mode === 'none' ? null : { mode: n.layout.mode, gap: n.layout.itemSpacing, padding: n.layout.padding }, inferred: n.layout.mode === 'none' && guess ? { value: guess.value, confidence: guess.confidence } : null };
  }));

  const used = new Set((await graph.query({ within: nodeId, types: ['TEXT'] }, { limit: 500 })).items.map((t) => t.id));
  const families = new Set((await Promise.all([...used].map((id) => graph.node(id)))).flatMap((n) => n.typography?.runs.map((r) => r.style.fontFamily) ?? []).filter((f): f is string => !!f));
  const have = new Set(profile.fonts.map((f) => f.value.toLowerCase()));
  const missingFonts = [...families].filter((f) => !have.has(f.toLowerCase()));
  if (missingFonts.length) uncertainties.push(`Not found in the project: ${missingFonts.join(', ')}. Text will not match until these fonts load.`);
  const rtl = (await graph.query({ within: nodeId, types: ['TEXT'] }, { limit: 500 })).total > 0 && (await Promise.all([...used].slice(0, 50).map((id) => graph.node(id)))).some((n) => n.inferences.some((i) => i.property === 'direction'));
  if (rtl && profile.direction?.value !== 'rtl') uncertainties.push('The design has right-to-left text, but the project does not set dir="rtl".');

  const typescript = profile.language.value === 'typescript';
  const extension = { React: typescript ? 'tsx' : 'jsx', 'Next.js': typescript ? 'tsx' : 'jsx', Remix: typescript ? 'tsx' : 'jsx', Vue: 'vue', Nuxt: 'vue', Svelte: 'svelte', SvelteKit: 'svelte', Angular: 'component.ts', Astro: 'astro', HTML: 'html' }[profile.framework?.name ?? ''] ?? null;
  // Follow the naming already in use rather than a preference.
  const names = p.components.map((c) => c.file.split('/').pop() ?? '');
  const pascalCase = names.filter((n) => /^[A-Z]/.test(n)).length >= names.length / 2;
  const slug = (s: string) => s.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  const file = (name: string) => {
    const w = slug(name);
    return `${profile.directories.components[0] ?? 'components'}/${pascalCase ? w.map((x) => x[0]!.toUpperCase() + x.slice(1)).join('') : w.join('-').toLowerCase()}.${extension}`;
  };
  const filesToCreate = extension === null ? [] : [frame.name, ...reuse.filter((r) => r.decision === 'create').map((r) => r.figmaComponent)].map((n) => ({ path: file(n), for: n, inferred: true }));
  if (extension === null) uncertainties.push('The framework is unknown, so no files are suggested.');

  if (frame.layout.sizingHorizontal !== 'fill') uncertainties.push(`Only a ${Math.round(frame.geometry.absoluteBounds?.width ?? 0)}px wide frame is known. Behaviour at other widths is inferred until frames for them are compared.`);
  if (warnings.total) uncertainties.push(`${warnings.total} nodes were not fully understood; see design_get_extraction_warnings.`);
  return {
    design: { id: p.design.id, nodeId, name: frame.name, version: p.design.version }, project: { root: profile.root, framework: profile.framework, styling: profile.styling.map((s) => s.value) },
    components: reuse,
    extractable: repeated.filter((r) => r['alreadyComponent'] === false).map((r) => ({ count: r['count'], example: (r['nodes'] as { id: string; name: string }[])[0], reason: 'repeats in the design but is not a component there' })),
    tokens: { matches: tokens.map((t) => ({ figma: t.figma, status: t.status, use: t.token?.name ?? null, candidates: t.candidates.map((c) => ({ name: c.name, value: c.value })) })), literals: tokenReport.valuesWithoutToken },
    assets, layout, layoutTruncated: frames.total > 60, fonts: { used: [...families], missing: missingFonts },
    filesToCreate, uncertainties: [...new Set(uncertainties)],
  };
}
