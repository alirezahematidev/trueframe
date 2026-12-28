import { figmaKey } from '@pixelforge/project-analyzer/match';
import type { DesignNode, Page as Paged, Rect, Region, Row } from '@pixelforge/shared-types';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { all, artifactUrl, go, href, tool, useAction, useLoad, type Route } from '../api.ts';
import { BehaviourOf, HowToRead, unread, useBehaviour, type FrameBehaviour } from '../behaviour.tsx';
import { Button, CopyButton, LinkButton, Opener, SearchField, Segmented, Select, Toggle } from '../controls.tsx';
import { DeviceOf, notBuilt, useDevice, type DeviceParts, type NotBuilt } from '../device.tsx';
import { FrameChoice, framesOf, isWhole } from '../frames.tsx';
import { Icon, type IconName } from '../icons.tsx';
import { useOverview } from '../overview-data.ts';
import { Player } from '../player.tsx';
import { remove, RemoveButton } from '../remove.tsx';
import { Stage, type Box } from '../stage.tsx';
import { Empty, Facts, Loading, Notice, Page, Problem, Section, When } from '../ui.tsx';
import { linkError } from './runs.tsx';

type Tree = Paged<Row> & { designId: string; partial?: string };
const nodeLink = (designId: string, nodeId: string) => designId.replace(/\/.*$/, `/${nodeId}`);

export function DesignPage({ route }: { route: Route }) {
  const design = route.query.get('d');
  const { data: recent } = useOverview();
  const field = (
    <Opener
      key={design}
      start={design ?? ''}
      check={(v) => linkError(v, false)}
      onOpen={(d) => go('design', null, { d })}
      button="Open"
      label="Figma link"
      named
      icon="design"
      placeholder="Paste a Figma link"
      options={recent?.designs.map((d) => ({ value: d.id, label: d.name, detail: d.id })) ?? []}
    />
  );
  if (!design)
    return (
      <Page title="Design">
        <div className="empty big start">
          <Icon name="design" size={24} />
          <h2>Open a design</h2>
          <p>
            A link to a frame shows its layers, its picture and every value PixelForge read. A link to a file lists its
            pages.
          </p>
          {field}
          {!!recent?.designs.length && (
            <ul className="list">
              {recent.designs.slice(0, 6).map((d) => (
                <li className="row" key={d.id}>
                  <a
                    className="cover"
                    dir="auto"
                    href={href('design', null, { d: d.id })}
                    data-tip={d.name}
                    data-tip-cut=""
                  >
                    {d.name}
                  </a>
                  <span className="soft">
                    <When at={d.openedAt} />
                  </span>
                  <RemoveButton
                    tip="Delete this design"
                    onClick={() => remove({ kind: 'design', id: d.id, name: d.name })}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      </Page>
    );
  return (
    <Page
      full
      title="Design"
      actions={
        <>
          {field}
          <LinkButton kind="primary" icon="play" href={href('runs', 'new', { d: design })}>
            Turn into code
          </LinkButton>
        </>
      }
    >
      <Explorer
        key={design}
        design={design}
        selected={route.query.get('n')}
        playing={route.query.get('v') === 'play'}
      />
    </Page>
  );
}

const VIEWS = [
  { value: 'picture', label: 'Picture' },
  { value: 'play', label: 'Prototype' },
] as const;
const PANES = [
  { value: 'layers', label: 'Layers' },
  { value: 'picture', label: 'Picture' },
  { value: 'details', label: 'Details' },
] as const;
function Explorer({ design, selected, playing }: { design: string; selected: string | null; playing: boolean }) {
  const tree = useLoad(design, async () => {
    const r = await all<Row>('figma_get_node_tree', { design, maxDepth: 50 });
    return { ...r, designId: String(r.first['designId']), partial: r.first['partial'] as Tree['partial'] };
  });
  const id = tree.data?.designId ?? null;
  const root = tree.data?.items[0];
  const isFile = isWhole(root);
  const behaviour = useBehaviour(isFile ? null : id, root?.id ?? null);
  const device = useDevice(isFile ? null : id, root?.id ?? null);
  const items = tree.data?.items;
  const apart = useMemo(() => notBuilt(items ?? [], device.data), [items, device.data]);
  const rows = useMemo<Marked[]>(
    () => (items ?? []).map((r) => (apart.has(r.id) ? Object.assign({}, r, { notBuilt: true }) : r)),
    [items, apart],
  );
  const picture = useLoad(id && !isFile && !playing ? `pic ${id}` : null, () =>
    tool<{ artifact: { id: string }; width: number; height: number; scale: number; warnings: string[] }>(
      'figma_get_node_screenshot',
      { design: id, scale: 2 },
    ),
  );
  const regions = useLoad(id && !isFile ? `reg ${id}` : null, () =>
    all<Region>('design_get_visual_regions', { design: id }),
  );
  const show = (n: string | null, v: 'picture' | 'play') =>
    go('design', null, { d: design, n, v: v === 'play' ? v : null });
  const select = (n: string | null) => show(n, playing ? 'play' : 'picture');
  const [outlines, setOutlines] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [pane, setPane] = useState<(typeof PANES)[number]['value']>('picture');
  const p = picture.data;
  const boxes = useMemo<Box[]>(
    () =>
      (regions.data?.items ?? []).map((r) => ({
        id: r.nodeId,
        label: r.name,
        rect: scale(hidden ? r.bounds : r.visibleBounds, p?.scale ?? 1),
      })),
    [regions.data, p?.scale, hidden],
  );
  if (!tree.data)
    return tree.error ? (
      <Problem error={tree.error} retry={tree.reload} />
    ) : (
      <Loading rows={6} label="Reading the design from Figma…" />
    );
  const views = (
    <Segmented
      label="What to show"
      options={VIEWS}
      value={playing ? 'play' : 'picture'}
      onChange={(v) => show(selected, v)}
    />
  );
  return (
    <>
      <div className="only-small">
        <Segmented label="Panel" options={PANES} value={pane} onChange={setPane} />
      </div>
      <div className="panes" data-pane={pane}>
        <Layers
          rows={rows}
          total={tree.data.total}
          selected={selected}
          designId={id!}
          isFile={isFile}
          onSelect={select}
        />
        <div className="centre">
          {tree.data.partial && <Notice>{tree.data.partial}</Notice>}
          {!playing && <Problem error={picture.error} retry={picture.reload} />}
          {isFile ? (
            <div className="choose">
              <h2>Choose a frame</h2>
              <p className="soft">
                This link is to a whole {root?.type === 'CANVAS' ? 'page' : 'file'}. Its frames have a picture, values
                and code.
              </p>
              <FrameChoice frames={framesOf(tree.data.items, id!)} to={(d) => href('design', null, { d })} />
            </div>
          ) : playing ? (
            <Player
              design={id!}
              frame={root!.id}
              toolbar={views}
              unread={unread(behaviour.data) ? <HowToRead what={unread(behaviour.data)!} /> : null}
            />
          ) : p ? (
            <Stage
              layers={[{ id: 'figma', url: artifactUrl(p.artifact.id), label: 'Figma render' }]}
              active="figma"
              size={p}
              boxes={boxes}
              selected={selected}
              showAll={outlines}
              onSelect={select}
              toolbar={
                <>
                  {views}
                  <span className="toggles">
                    <Toggle on={outlines} onChange={setOutlines} icon="outline" tip="Outline every layer" />
                    <Toggle
                      on={hidden}
                      onChange={setHidden}
                      icon="unclip"
                      tip="Show boxes as they are before a parent clips them"
                    />
                  </span>
                </>
              }
            />
          ) : (
            !picture.error && (
              <div className="stage">
                <div className="bar">{views}</div>
                <div className="filler">
                  <i className="spin" />
                  Figma is drawing the frame…
                </div>
              </div>
            )
          )}
        </div>
        <Inspector
          designId={id!}
          nodeId={selected ?? root?.id ?? null}
          frameId={isFile ? null : (root?.id ?? null)}
          behaviour={behaviour.data}
          device={device.data}
          apart={apart}
          onSelect={select}
          onPlay={
            playing
              ? null
              : () => {
                  setPane('picture');
                  show(selected, 'play');
                }
          }
        />
      </div>
    </>
  );
}
const TYPES: Record<string, IconName> = {
  TEXT: 'text',
  FRAME: 'frame',
  GROUP: 'frame',
  SECTION: 'frame',
  INSTANCE: 'component',
  COMPONENT: 'component',
  COMPONENT_SET: 'component',
  DOCUMENT: 'file',
  CANVAS: 'file',
};
/** `notBuilt`: only shows the design on a device. */
type Marked = Row & { notBuilt?: boolean };
/** What a layer has besides its look. */
const MARKS = [
  { value: '~notes', label: 'With notes', says: 'has a note', icon: 'note', has: (r: Row) => !!r.notes },
  { value: '~reacts', label: 'That react', says: 'reacts', icon: 'hotspot', has: (r: Row) => !!r.interactions },
  { value: '~moves', label: 'That move', says: 'is animated', icon: 'motion', has: (r: Row) => !!r.animated },
  { value: '~device', label: 'Not built', says: 'not built', icon: 'device', has: (r: Marked) => !!r.notBuilt },
] as const;
const scale = (r: Rect, k: number): Rect => ({ x: r.x * k, y: r.y * k, width: r.width * k, height: r.height * k });

const focusRow = (x: Element | null) => x?.querySelector<HTMLElement>('.layer')?.focus();
/** Everything a layer lies in. */
function parents(rows: Row[], id: string | null): Set<string> {
  const up = new Set<string>();
  const at = rows.findIndex((r) => r.id === id);
  for (let i = at, d = rows[at]?.depth ?? 0; i >= 0 && d > 0; i--)
    if (rows[i]!.depth < d) {
      up.add(rows[i]!.id);
      d = rows[i]!.depth;
    }
  return up;
}
function Layers({
  rows,
  total,
  selected,
  designId,
  isFile,
  onSelect,
}: {
  rows: Marked[];
  total: number;
  selected: string | null;
  designId: string;
  isFile: boolean;
  onSelect: (id: string) => void;
}) {
  // On a page, its frames come first; what is in them opens on request.
  const [closed, setClosed] = useState<ReadonlySet<string>>(
    () => new Set(rows[0]?.type === 'CANVAS' ? rows.filter((r) => r.children && r.depth > 0).map((r) => r.id) : []),
  );
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const types = useMemo(() => [...new Set(rows.map((r) => r.type))].toSorted(), [rows]);
  const marks = MARKS.filter((m) => rows.some((r) => m.has(r)));
  const filtering = !!(query || type);
  const shown = useMemo(() => {
    const q = query.toLowerCase();
    if (filtering)
      return rows.filter(
        (r) =>
          (!type || r.type === type || MARKS.some((m) => m.value === type && m.has(r))) &&
          (!q ||
            r.name.toLowerCase().includes(q) ||
            r.text?.toLowerCase().includes(q) ||
            r.component?.toLowerCase().includes(q) ||
            r.id === query),
      );
    const out: Row[] = [];
    let skip = Infinity;
    for (const r of rows) {
      if (r.depth > skip) continue;
      skip = closed.has(r.id) ? r.depth : Infinity;
      out.push(r);
    }
    return out;
  }, [rows, closed, query, type, filtering]);
  // Selecting in the picture opens the way to the layer and brings it into view.
  const [seen, setSeen] = useState<string | null>(null);
  if (selected !== seen) {
    setSeen(selected);
    const up = parents(rows, selected);
    if ([...up].some((u) => closed.has(u))) setClosed(new Set([...closed].filter((x) => !up.has(x))));
  }
  useEffect(() => {
    if (selected) list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const toggle = (id: string) =>
    setClosed((c) => {
      const n = new Set(c);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  // Up and Down go along the list; Right and Left open and close, as in a file tree.
  const keys = (e: KeyboardEvent<HTMLUListElement>) => {
    const row = (e.target as HTMLElement).closest('li');
    const id = row?.dataset['id'];
    if (!row || !id) return;
    const open = row.querySelector('.twist[aria-expanded]')?.getAttribute('aria-expanded');
    if (e.key === 'ArrowDown') focusRow(row.nextElementSibling);
    else if (e.key === 'ArrowUp') focusRow(row.previousElementSibling);
    else if (e.key === 'ArrowRight') {
      if (open === 'false') toggle(id);
      else if (open) focusRow(row.nextElementSibling);
      else return;
    } else if (e.key === 'ArrowLeft') {
      if (open === 'true') toggle(id);
      else {
        const d = Number(row.dataset['depth']);
        let p = row.previousElementSibling as HTMLElement | null;
        while (p && Number(p.dataset['depth']) >= d) p = p.previousElementSibling as HTMLElement | null;
        focusRow(p);
      }
    } else return;
    e.preventDefault();
  };
  return (
    <aside className="layers" aria-label="Layers">
      <div className="filters">
        <SearchField label="Search layers" placeholder="Search layers" value={query} onChange={setQuery} />
      </div>
      <div className="tally">
        <span>{filtering ? `${shown.length} of ${rows.length}` : rows.length} layers</span>
        <span>
          <Select
            small
            label="Type"
            hideLabel
            options={[
              { value: '', label: 'All types' },
              ...marks.map((m) => ({ value: m.value, label: m.label, icon: m.icon })),
              ...types.map((t) => ({ value: t, label: t.charAt(0) + t.slice(1).toLowerCase().replaceAll('_', ' ') })),
            ]}
            value={type}
            onChange={setType}
          />
        </span>
      </div>
      {total > rows.length && (
        <p className="field-hint">The design has {total}. Open a smaller part to see the rest.</p>
      )}
      {shown.length ? (
        // Only moves the focus between the buttons inside.
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <ul ref={list} onKeyDown={keys}>
          {shown.map((r) => (
            <li
              key={r.id}
              data-id={r.id}
              data-depth={r.depth}
              style={{ paddingInlineStart: filtering ? 0 : Math.min(r.depth, 14) * 12 }}
              className={r.hidden ? 'dim' : ''}
            >
              {r.children > 0 && !filtering ? (
                <button
                  type="button"
                  className="twist"
                  aria-expanded={!closed.has(r.id)}
                  aria-label={`Contents of ${r.name}`}
                  tabIndex={-1}
                  onClick={() => toggle(r.id)}
                >
                  <Icon name="right" size={12} />
                </button>
              ) : (
                <i className="twist" />
              )}
              {isFile && r.type !== 'CANVAS' && r.type !== 'DOCUMENT' ? (
                <a
                  className="layer"
                  href={href('design', null, { d: nodeLink(designId, r.id) })}
                  data-tip={r.name}
                  data-tip-cut=""
                >
                  <Icon name={TYPES[r.type] ?? 'shape'} size={14} />
                  <span dir="auto">{r.name}</span>
                </a>
              ) : (
                <button
                  type="button"
                  className="layer"
                  aria-current={r.id === selected || undefined}
                  onClick={() => onSelect(r.id)}
                  data-tip={`${r.component ?? r.type.toLowerCase().replaceAll('_', ' ')}${r.text ? `: ${r.text.slice(0, 120)}` : ''}${r.hidden ? ', hidden' : ''}${MARKS.map((m) => (m.has(r) ? `, ${m.says}` : '')).join('')}`}
                >
                  <Icon name={TYPES[r.type] ?? 'shape'} size={14} />
                  <span dir="auto">{r.name}</span>
                  {r.hidden && <Icon name="hidden" size={13} />}
                  {MARKS.some((m) => m.has(r)) && (
                    <em className="marks">
                      {MARKS.filter((m) => m.has(r)).map((m) => (
                        <Icon key={m.value} name={m.icon} size={13} />
                      ))}
                    </em>
                  )}
                  {r.warnings ? (
                    <em className="count warn" aria-label={`${r.warnings} warnings`}>
                      {r.warnings}
                    </em>
                  ) : null}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Empty>No layer matches.</Empty>
      )}
    </aside>
  );
}

const paints = (list: DesignNode['style']['fills']) =>
  list.map(
    (f) =>
      `${f.hex ?? f.kind}${f.visible ? '' : ' (hidden)'}${f.opacity < 1 && !f.hex ? ` ${Math.round(f.opacity * 100)}%` : ''}`,
  );
function Inspector({
  designId,
  nodeId,
  frameId,
  behaviour,
  device,
  apart,
  onSelect,
  onPlay,
}: {
  designId: string;
  nodeId: string | null;
  frameId: string | null;
  behaviour: FrameBehaviour | undefined;
  device: DeviceParts | undefined;
  apart: NotBuilt;
  onSelect: (id: string) => void;
  onPlay: (() => void) | null;
}) {
  const { data, error, loading, reload } = useLoad(
    nodeId && `${designId} ${nodeId}`,
    async () => {
      const [d, s] = await Promise.all([
        tool<{ node: DesignNode; sources: { source: string; status: string; detail: string }[] }>(
          'figma_get_node_details',
          { design: designId, nodeId },
        ),
        tool<{ css: { declarations: Record<string, string>; notes: string[] } }>('design_get_node_styles', {
          design: designId,
          nodeId,
        }),
      ]);
      return { ...d, css: s.css };
    },
    { keep: true },
  );
  const assets = useLoad<{
    assets: { kind: string; reference: string; name?: string }[];
    files?: { reference: string; artifact?: { id: string; mime: string }; error?: string }[];
  }>(frameId && `assets ${designId}`, () => tool('design_get_assets', { design: designId, nodeId: frameId }));
  const [files, setFiles] = useState<{ reference: string; artifact?: { id: string; mime: string }; error?: string }[]>(
    [],
  );
  const act = useAction();
  if (!nodeId)
    return (
      <aside className="inspector" aria-label="Values">
        <Empty>Select a layer to see its values.</Empty>
      </aside>
    );
  if (!data)
    return (
      <aside className="inspector" aria-label="Values">
        {error ? <Problem error={error} retry={reload} /> : <Loading rows={8} />}
      </aside>
    );
  const n = data.node;
  const { absoluteBounds, renderBounds, parentRelative, size, rotation, constraints, clipsContent, minSize, maxSize } =
    n.geometry as DesignNode['geometry'] & Record<string, unknown>;
  // Another way to their names helps only when none of them told.
  const nameless =
    n.tokens.some((t) => !t.name) &&
    !data.sources.some((s) => s.status === 'ok' && /variables|^plugin$/.test(s.source));
  const css = Object.entries(data.css.declarations)
    .map(([k, v]) => `${k}: ${v};`)
    .join('\n');
  return (
    <aside className={`inspector${loading ? ' stale' : ''}`} aria-label="Values" aria-busy={loading}>
      <header>
        <h2 dir="auto">{n.name}</h2>
        {n.parentId && (
          <Button kind="ghost" small icon="up" tip="Select the parent" onClick={() => onSelect(n.parentId!)} />
        )}
      </header>
      <p className="field-hint">
        {n.nodeType.toLowerCase().replaceAll('_', ' ')} · {n.id}
      </p>
      <Problem error={error} />
      {n.warnings.length > 0 && (
        <Section title={`Extraction warnings (${n.warnings.length})`}>
          <ul className="notes">
            {n.warnings.map((w) => (
              <li key={`${w.code} ${w.property ?? ''} ${w.message}`}>
                <b>{w.property ?? w.code}</b> {w.message}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {device && <DeviceOf of={device} nodeId={n.id} whole={n.id === frameId} apart={apart} onSelect={onSelect} />}
      {behaviour && (
        <BehaviourOf of={behaviour} nodeId={n.id} whole={n.id === frameId} onSelect={onSelect} onPlay={onPlay} />
      )}
      <Section title="Geometry">
        <Facts
          of={{
            position: parentRelative && { x: parentRelative.x, y: parentRelative.y },
            size: size && { width: size.x, height: size.y },
            rotation: rotation ? `${rotation}°` : null,
            'on canvas': absoluteBounds,
            'with effects': JSON.stringify(renderBounds) !== JSON.stringify(absoluteBounds) ? renderBounds : null,
            constraints,
            clips: clipsContent || null,
            minSize,
            maxSize,
            'paint order': n.zIndex,
          }}
        />
      </Section>
      <Section title="Layout">
        <Facts
          of={
            n.layout.mode === 'none'
              ? {
                  mode: 'none',
                  horizontal: n.layout.sizingHorizontal,
                  vertical: n.layout.sizingVertical,
                  'leaves the flow': n.layout.absoluteInAutoLayout || null,
                }
              : {
                  ...n.layout,
                  absoluteInAutoLayout: n.layout.absoluteInAutoLayout || null,
                  wrap: n.layout.wrap || null,
                }
          }
        />
      </Section>
      {n.typography && (
        <Section title="Typography">
          <p className="sample" dir="auto">
            {n.typography.characters}
          </p>
          <Facts
            of={{
              ...n.typography.base,
              align: n.typography.alignHorizontal,
              resize: n.typography.autoResize,
              'formatting runs': n.typography.runs.length > 1 ? n.typography.runs.length : null,
            }}
          />
        </Section>
      )}
      <Section title="Styling">
        <Facts
          of={{
            fills: paints(n.style.fills),
            strokes: paints(n.style.strokes),
            'stroke width': n.style.strokes.length ? n.style.strokeWeights : null,
            'stroke align': n.style.strokes.length ? n.style.strokeAlign : null,
            radius: n.style.cornerRadii?.some(Boolean) ? n.style.cornerRadii : null,
            opacity: n.style.opacity === 1 ? null : n.style.opacity,
            blend: n.style.blendMode,
            effects: n.style.effects.map((e) => `${e.kind} ${e.radius ?? ''} ${e.hex ?? ''}`.trim()),
            'shared styles': n.style.sharedStyles.map((s) => s.name ?? s.id),
          }}
        />
        {css && (
          <div className="code">
            <pre>{css}</pre>
            <CopyButton small text={css} what="CSS" />
          </div>
        )}
        {data.css.notes.length > 0 && (
          <ul className="notes">
            {data.css.notes.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        )}
      </Section>
      {n.component && (
        <Section title="Component">
          <Facts
            of={{
              role: n.component.role,
              component: n.component.componentSetName ?? n.component.componentName,
              variant: n.component.componentSetName ? n.component.componentName : null,
              ...Object.fromEntries(n.component.properties.map((p) => [p.name, p.value])),
            }}
          />
          {n.nodeType === 'INSTANCE' && frameId && n.id !== frameId && (
            <LinkButton
              small
              href={href('links', 'choose', { d: designId, c: figmaKey(n, designId.replace(/[@/].*$/, '')) })}
            >
              Link to a component of your project
            </LinkButton>
          )}
        </Section>
      )}
      <Section title={`Variables (${n.tokens.length})`} open={n.tokens.length > 0}>
        <Facts
          of={Object.fromEntries(
            n.tokens.map((t) => [
              t.property,
              t.name
                ? `${t.name} = ${typeof t.value === 'object' ? JSON.stringify(t.value) : String(t.value)}`
                : `unnamed (${t.unresolvedReason ?? t.variableId})`,
            ]),
          )}
        />
        {nameless && (
          <p className="field-hint">
            <Icon name="info" size={13} />
            <span>
              <HowToRead what="the names of variables on this plan" />
            </span>
          </p>
        )}
      </Section>
      {n.inferences.length > 0 && (
        <Section title="Inferred, not stated">
          <ul className="notes">
            {n.inferences.map((i) => (
              <li key={`${i.property} ${i.rule}`}>
                <b>
                  {i.property}: {JSON.stringify(i.value)}
                </b>{' '}
                {Math.round(i.confidence * 100)}% · {i.rule}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {frameId && !!assets.data?.assets.length && (
        <Section title={`Assets in this frame (${assets.data.assets.length})`} open={false}>
          <Problem error={act.error} />
          {files.length ? (
            <>
              <div className="assets">
                {files
                  .filter((f) => f.artifact)
                  .map((f) => (
                    <a
                      key={f.reference}
                      href={artifactUrl(f.artifact!.id)}
                      target="_blank"
                      rel="noreferrer"
                      data-tip={f.reference}
                    >
                      <img src={artifactUrl(f.artifact!.id)} alt={f.reference} />
                    </a>
                  ))}
              </div>
              <ul className="notes">
                {files
                  .filter((f) => !f.artifact)
                  .map((f) => (
                    <li key={f.reference}>
                      <b>{f.reference}</b> {f.error}
                    </li>
                  ))}
              </ul>
            </>
          ) : (
            <>
              <ul className="plain">
                {assets.data.assets.slice(0, 50).map((a) => (
                  <li key={`${a.kind}${a.reference}`}>
                    <Icon name="image" size={14} />
                    {/^[I\d]/.test(a.reference) ? (
                      <button type="button" className="link" onClick={() => onSelect(a.reference)}>
                        {a.name ?? a.reference}
                      </button>
                    ) : (
                      <span className="cut">{a.name ?? a.reference}</span>
                    )}
                    <span className="soft">{a.kind}</span>
                  </li>
                ))}
              </ul>
              <Button
                small
                busy={act.busy}
                onClick={() =>
                  void act.run(async () =>
                    setFiles(
                      (
                        await tool<{ files: typeof files }>('design_get_assets', {
                          design: designId,
                          nodeId: frameId,
                          export: true,
                        })
                      ).files,
                    ),
                  )
                }
              >
                Export and show
              </Button>
            </>
          )}
        </Section>
      )}
      <Section title="Sources" open={false}>
        <ul className="notes">
          {data.sources.map((s) => (
            <li key={s.source}>
              <b>
                {s.source}: {s.status}
              </b>{' '}
              {s.detail}
            </li>
          ))}
        </ul>
      </Section>
    </aside>
  );
}
