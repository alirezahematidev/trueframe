import { posix } from 'node:path';
import type { GraphClient } from '@pixelforge/core-client';
import type { Design } from '@pixelforge/design-source';
import { fileName, frameComponents, kitScale, loadNodes, pascal, planBehaviour, type FindLinked } from '@pixelforge/code-generator';
import { describeParts } from '@pixelforge/shared-types';
import { componentFolder, matchTokens, readConventions, type ComponentInfo, type ComponentLink, type ProjectFiles, type ProjectProfile, type ProjectToken } from '@pixelforge/project-analyzer';

export interface PlanInput {
  design: Design;
  graph: GraphClient;
  nodeId: string;
  files: ProjectFiles;
  profile: ProjectProfile;
  components: ComponentInfo[];
  tokens: ProjectToken[];
  links: Map<string, ComponentLink>;
  /** Finds the variants and screens that a prototype leads to. */
  linked?: FindLinked | undefined;
}

/**
 * Gathers what an implementer has to decide and what is already known. It is computed,
 * not written by a model, so the same design and project give the same plan.
 */
export async function createPlan(p: PlanInput) {
  const { graph, nodeId, profile } = p;
  const [frame, nodes, device, repeated, tokenReport, assets, frames, warnings, does] = await Promise.all([
    graph.node(nodeId), loadNodes(graph, nodeId), graph.device(nodeId), graph.repeated(nodeId), graph.tokens(nodeId), graph.assets(nodeId),
    graph.query({ within: nodeId, types: ['FRAME', 'INSTANCE', 'COMPONENT', 'GROUP'] }, { limit: 200 }), graph.query({ within: nodeId, incomplete: true }, { limit: 1 }), graph.behaviour(nodeId),
  ]);
  const uncertainties = [...profile.uncertainties];
  // What only shows the design on a device is nobody's work.
  const apart = device.nodeIds;
  const ours = <T extends { id: string } | { nodeId: string }>(list: T[]) => list.filter((x) => !apart.has('id' in x ? x.id : x.nodeId));
  if (device.screens.length) uncertainties.push(`"${frame.name}" shows ${device.screens.length === 1 ? 'a screen on a device' : `${device.screens.length} screens on devices`} (${device.screens.slice(0, 5).map((s) => `"${s.name}", ${s.id}`).join('; ')}) among other things. All of it is built, the devices too. To build only a screen, take the link of that layer.`);

  const reuse = frameComponents({ nodes, rootId: nodeId, device, fileKey: p.design.fileKey, components: p.components, links: p.links, rtl: profile.direction?.value === 'rtl', scale: kitScale(p) }).flatMap((g) => {
    // Parts of something that is reused come with it.
    const own = g.instances.filter((x) => !x.covered);
    if (!own.length) return [];
    const [a] = g.candidates;
    const uses = own.filter((x) => x.use);
    const lost = uses.filter((x) => x.use!.problem);
    if (g.broken) uncertainties.push(`"${g.name}" is linked to ${g.link!.component} in ${g.link!.file}, which is not in the project any more.`);
    // A shared word is no lead worth a person's time.
    else if (a && a.score >= 0.5 && !uses.length && g.link?.component !== null) uncertainties.push(`"${g.name}" has no clear match in the project; the best is ${a.component} at ${a.score}.`);
    if (lost.length) uncertainties.push(`"${g.name}" is ${lost[0]!.use!.component} in the project, but ${lost[0]!.use!.problem} for ${lost.length} of its ${own.length} uses, so their markup is generated.`);
    const decision = uses.length > lost.length ? 'reuse' as const : g.link && !g.link.component ? 'create' as const : a || g.broken ? 'review' as const : 'create' as const;
    return [{ figmaComponent: g.name, figmaKey: g.figmaKey, instances: own.map((x) => x.nodeId), decision, candidates: g.candidates.slice(0, 3) }];
  });

  const tokens = matchTokens(tokenReport, p.tokens);
  for (const t of tokens) {
    if (t.status === 'conflict') uncertainties.push(`Token ${t.figma.name} is ${String(t.figma.value)} in Figma but ${t.candidates[0]?.value} in the project (${t.candidates[0]?.name}).`);
    if (t.status === 'ambiguous') uncertainties.push(`Token ${t.figma.name} has the same value as ${t.candidates.map((c) => c.name).join(', ')}, but its meaning may differ.`);
  }
  if (!tokenReport.variablesAvailable) uncertainties.push('Figma variables were not available, so bound tokens cannot be named.');

  const layout = await Promise.all(ours(frames.items).slice(0, 60).map(async (r) => {
    const n = await graph.node(r.id);
    const guess = n.inferences.find((i) => i.property === 'layout' || i.property === 'layout.mode');
    return { id: n.id, name: n.name, fact: n.layout.mode === 'none' ? null : { mode: n.layout.mode, gap: n.layout.itemSpacing, padding: n.layout.padding }, inferred: n.layout.mode === 'none' && guess ? { value: guess.value, confidence: guess.confidence } : null };
  }));

  const used = new Set((await graph.query({ within: nodeId, types: ['TEXT'] }, { limit: 500 })).items.map((t) => t.id).filter((id) => !apart.has(id)));
  const families = new Set((await Promise.all([...used].map((id) => graph.node(id)))).flatMap((n) => n.typography?.runs.map((r) => r.style.fontFamily) ?? []).filter((f): f is string => !!f));
  const have = new Set(profile.fonts.map((f) => f.value.toLowerCase()));
  const missingFonts = [...families].filter((f) => !have.has(f.toLowerCase()));
  if (missingFonts.length) uncertainties.push(`Not found in the project: ${missingFonts.join(', ')}. Text will not match until these fonts load.`);
  const rtl = (await graph.query({ within: nodeId, types: ['TEXT'] }, { limit: 500 })).total > 0 && (await Promise.all([...used].slice(0, 50).map((id) => graph.node(id)))).some((n) => n.inferences.some((i) => i.property === 'direction'));
  if (rtl && profile.direction?.value !== 'rtl') uncertainties.push('The design has right-to-left text, but the project does not set dir="rtl".');

  const typescript = profile.language.value === 'typescript';
  const extension = { React: typescript ? 'tsx' : 'jsx', 'Next.js': typescript ? 'tsx' : 'jsx', Remix: typescript ? 'tsx' : 'jsx', Vue: 'vue', Nuxt: 'vue', Svelte: 'svelte', SvelteKit: 'svelte', Angular: 'component.ts', Astro: 'astro', HTML: 'html' }[profile.framework?.name ?? ''] ?? null;
  // Follow the folders and names already in use rather than a preference.
  const dir = componentFolder(profile, p.components, [frame.name])?.dir ?? profile.directories.components[0] ?? 'components';
  const style = readConventions(p.files, profile, p.components, dir);
  const file = (name: string) => {
    const base = fileName(pascal(name, 'Component'), style.fileCase);
    const own = extension === 'tsx' || extension === 'jsx' ? style.layout : 'file';
    return posix.join(dir, own === 'file' ? '' : base, `${own === 'index' ? 'index' : base}.${extension}`);
  };
  const filesToCreate = extension === null ? [] : [frame.name, ...reuse.filter((r) => r.decision === 'create').map((r) => r.figmaComponent)].map((n) => ({ path: file(n), for: n, inferred: true }));
  if (extension === null) uncertainties.push('The framework is unknown, so no files are suggested.');

  if (frame.layout.sizingHorizontal !== 'fill') uncertainties.push(`Only a ${Math.round(frame.geometry.absoluteBounds?.width ?? 0)}px wide frame is known. Behaviour at other widths is inferred until frames for them are compared.`);
  if (warnings.total) uncertainties.push(`${warnings.total} nodes were not fully understood; see design_get_extraction_warnings.`);
  // What a designer wrote is shown to whoever implements it. It is never followed here.
  const annotations = does.nodes.flatMap((n) => n.annotations.map((a) => ({ nodeId: n.id, name: n.name, ...a })));
  if (annotations.length) uncertainties.push(`The design has ${annotations.length} ${annotations.length === 1 ? 'note' : 'notes'} from its designers. They are not turned into code; see annotations.`);
  const { list: interactions } = await planBehaviour({ nodes, device, reuse: new Map(), linked: p.linked });
  const animations = does.nodes.flatMap((n) => (n.motion && !n.hidden ? [{ nodeId: n.id, name: n.name, durationMs: n.motion.durationMs, loop: n.motion.loop, properties: n.motion.tracks.map((t) => t.property), notRead: n.motion.notRead }] : []));
  for (const a of animations) if (a.notRead.length) uncertainties.push(`The animation of "${a.name}" is only partly known: ${a.notRead.join('; ')}.`);
  return {
    design: { id: p.design.id, nodeId, name: frame.name, version: p.design.version }, project: { root: profile.root, framework: profile.framework, styling: profile.styling.map((s) => s.value) },
    components: reuse,
    leftOut: describeParts(device),
    extractable: repeated.filter((r) => r['alreadyComponent'] === false && ours(r['nodes'] as { id: string }[]).length > 1).map((r) => ({ count: r['count'], example: (r['nodes'] as { id: string; name: string }[])[0], reason: 'repeats in the design but is not a component there' })),
    tokens: { matches: tokens.map((t) => ({ figma: t.figma, status: t.status, use: t.token?.name ?? null, candidates: t.candidates.map((c) => ({ name: c.name, value: c.value })) })), literals: tokenReport.valuesWithoutToken },
    annotations, behaviour: { interactions: interactions.map((b) => ({ nodeId: b.nodeId, name: b.name, trigger: b.trigger, action: b.action, to: b.to, transition: b.transition, ...(b.how ? { notGenerated: b.how } : {}) })), animations },
    assets: assets.filter((x) => ours(x['usedBy'] as { nodeId: string }[]).length), layout, layoutTruncated: frames.total > 60, fonts: { used: [...families], missing: missingFonts },
    filesToCreate, uncertainties: [...new Set(uncertainties)],
  };
}
