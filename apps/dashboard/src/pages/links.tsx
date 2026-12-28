import type { ComponentInfo } from '@pixelforge/project-analyzer';
import {
  matchComponent,
  placeProps,
  propKey,
  type ComponentCandidate,
  type ComponentLink,
  type FigmaInstance,
} from '@pixelforge/project-analyzer/match';
import type { Rect, Region } from '@pixelforge/shared-types';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { all, artifactUrl, go, href, tool, useAction, useGuard, useLoad, type ApiError, type Route } from '../api.ts';
import { InProject } from '../choose.tsx';
import { Button, Combobox, LinkButton, SearchField, Segmented, Select, TextField, type Option } from '../controls.tsx';
import { FrameChoice, framesIn } from '../frames.tsx';
import { Icon } from '../icons.tsx';
import { ask, toast } from '../overlay.tsx';
import { useOverview, useProject } from '../overview-data.ts';
import { Card, Empty, Loading, Notice, Page, Problem, Status } from '../ui.tsx';
import { linkError } from './runs.tsx';

type Example = FigmaInstance & { nodeId: string };
interface Part {
  figmaKey: string;
  name: string;
  count: number;
  nested: boolean;
  covered: boolean;
  decision: 'broken' | 'linked' | 'markup' | 'automatic' | 'review' | 'none';
  link: ComponentLink | null;
  problem: { reason: string; count: number } | null;
  candidates: ComponentCandidate[];
  examples: Example[];
}

export function LinksPage({ route }: { route: Route }) {
  const design = route.query.get('d');
  return design && route.id !== 'choose' ? (
    <Opened key={design} design={design} chosen={route.query.get('c')} />
  ) : (
    <Choose key={design} query={route.query} />
  );
}

/** A link to a page names no frame, so one of its frames is chosen first. */
const above = { href: href('project'), label: 'Project' };
function Opened(p: { design: string; chosen: string | null }) {
  const whole = useLoad(p.design, () => framesIn(p.design));
  if (!whole.loading && !whole.data) return <Frame {...p} />;
  return (
    <Page title="Component links" back={above}>
      {whole.data ? (
        <div className="choose">
          <h2>Choose a frame</h2>
          <p className="soft">
            This link is to a whole page. Choose the frame whose components you want to go through.
          </p>
          <FrameChoice frames={whole.data} to={(d) => href('links', null, { d })} />
        </div>
      ) : (
        <Loading rows={6} label="Reading the design from Figma…" />
      )}
    </Page>
  );
}

/** Which frame to go through. */
function Choose({ query }: { query: URLSearchParams }) {
  const { data: recent } = useOverview();
  const [design, setDesign] = useState(query.get('d') ?? '');
  const [tried, setTried] = useState(false);
  const error = linkError(design, true);
  return (
    <Page narrow title="Component links" back={above} meta={<InProject />}>
      <p className="lead">
        Say which component of your project stands for a component in Figma. PixelForge finds many by their name. The
        links you make here come first, in every plan and in all generated code.
      </p>
      <form
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          const form = e.currentTarget;
          if (error) requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid=true]')?.focus());
          else go('links', null, { d: design.trim(), c: query.get('c') });
        }}
      >
        <section className="card">
          <div className="stack">
            <Combobox
              label="Figma link"
              named
              icon="design"
              value={design}
              onChange={setDesign}
              error={tried ? error : undefined}
              placeholder="https://www.figma.com/design/…?node-id=…"
              hint="Of a frame that uses the components."
              options={
                recent?.designs.filter((d) => d.nodeId).map((d) => ({ value: d.id, label: d.name, detail: d.id })) ?? []
              }
            />
          </div>
        </section>
        <div className="submit">
          <Button kind="primary" type="submit">
            Show its components
          </Button>
        </div>
      </form>
      <div className="after">
        <SavedLinks />
      </div>
    </Page>
  );
}

interface Saved extends ComponentLink {
  figmaKey: string;
  broken: boolean;
  design: string | null;
}
/** Every link of the project, whichever frame it was made in. */
export function SavedLinks({ action }: { action?: ReactNode }) {
  const { root: project } = useProject();
  const list = useLoad('links', () => tool<{ items: Saved[] }>('project_list_component_mappings', { project }), {
    live: ['links', 'code'],
  });
  const act = useAction();
  const items = list.data?.items ?? [];
  return (
    <Card
      flush
      actions={action}
      title={
        <>
          Component links <em className="count quiet">{list.data ? items.length : '…'}</em>
        </>
      }
    >
      <Problem error={list.error ?? act.error} retry={list.reload} />
      {items.length ? (
        <ul className="list">
          {items.map((l) => (
            <li className="row linked" key={l.figmaKey}>
              <Icon name="component" />
              <div>
                {l.design ? (
                  <a
                    className="cover"
                    dir="auto"
                    href={href('links', null, { d: l.design, c: l.figmaKey })}
                    data-tip={l.figmaName}
                    data-tip-cut=""
                  >
                    {l.figmaName ?? l.figmaKey}
                  </a>
                ) : (
                  <b dir="auto">{l.figmaName ?? l.figmaKey}</b>
                )}
                <span className="soft cut" data-tip={l.file} data-tip-cut="">
                  {l.component ? `${l.component} · ${l.file}` : 'No component, its markup is written'}
                </span>
              </div>
              {l.broken && <Status value="broken" label="not in the project" />}
              <Button
                small
                kind="ghost"
                icon="trash"
                tip={`Remove the link of ${l.figmaName ?? l.figmaKey}`}
                onClick={() =>
                  void act.run(async () => {
                    if (await remove(project, l.figmaKey, l.figmaName ?? 'this component')) list.reload();
                  })
                }
              />
            </li>
          ))}
        </ul>
      ) : (
        <Empty>
          {list.data
            ? 'None yet. PixelForge finds components by their name; link the ones it cannot find.'
            : list.error
              ? ''
              : 'Looking…'}
        </Empty>
      )}
    </Card>
  );
}
async function remove(project: string, figmaKey: string, name: string): Promise<boolean> {
  const yes = await ask({
    title: 'Remove this link?',
    danger: true,
    action: 'Remove link',
    body: <p>PixelForge will look for “{name}” by its name again. Your code is not changed.</p>,
  });
  if (!yes) return false;
  await tool('project_remove_component_mapping', { project, figmaKey });
  toast('Link removed');
  return true;
}

/** What someone is deciding about one component. Not saved until they say so. */
interface Draft {
  use: 'component' | 'markup';
  /** `file#name`, or what was typed so far. */
  component: string;
  props: ComponentLink['props'];
  defaults: Record<string, string>;
}
const idOf = (c: { file: string | null; name: string }) => `${c.file}#${c.name}`;
function startOf(part: Part): Draft {
  const { link, candidates, decision } = part;
  const component = link?.component
    ? idOf({ file: link.file, name: link.component })
    : decision === 'automatic' && candidates[0]
      ? idOf({ file: candidates[0].file, name: candidates[0].component })
      : '';
  return {
    use: decision === 'markup' ? 'markup' : 'component',
    // A component that is gone cannot be chosen again.
    component: decision === 'broken' ? '' : component,
    props: link?.props ?? [],
    defaults: link?.defaults ?? {},
  };
}
const filled = (d: Record<string, string>) => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== ''));
const linkOf = (d: Draft, k: ComponentInfo, figmaName: string): ComponentLink => ({
  component: k.name,
  file: k.file,
  figmaName,
  // A name still being typed is not a prop yet.
  props: d.props.filter((p) => p.prop !== ''),
  defaults: filled(d.defaults),
});
const same = (a: Draft, b: Draft) =>
  JSON.stringify([a.use, a.component, a.props, filled(a.defaults)]) ===
  JSON.stringify([b.use, b.component, b.props, filled(b.defaults)]);

const SAYS: Record<Part['decision'], string> = {
  broken: 'component is gone',
  review: 'not certain',
  none: 'no match',
  automatic: 'found by name',
  linked: 'linked',
  markup: 'no component',
};
const mark = (p: Part): [string, string] => (p.problem ? ['incomplete', 'incomplete'] : [p.decision, SAYS[p.decision]]);
const open = (p: Part) => !p.covered && (p.problem !== null || ['broken', 'review', 'none'].includes(p.decision));
const GROUPS: [string, (p: Part) => boolean][] = [
  ['To look at', (p) => open(p) && !p.nested],
  ['Inside those, to look at', (p) => open(p) && p.nested],
  ['Has a component', (p) => !open(p) && !p.covered && p.decision !== 'markup'],
  ['Written as markup', (p) => !p.covered && p.decision === 'markup'],
  ['Comes with another component', (p) => p.covered],
];

interface Picture {
  artifact: { id: string };
  width: number;
  height: number;
  scale: number;
}
interface Pictures {
  frame: Picture | undefined;
  places: Map<string, Rect> | undefined;
}
/** One layer, cut out of the picture of its frame. */
function Crop({ picture, rect, name }: { picture: Picture | undefined; rect: Rect | undefined; name: string }) {
  if (!picture || !rect || rect.width < 1 || rect.height < 1) return null;
  const { width, height } = rect;
  return (
    <svg className="crop" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={name}>
      {/* The inner one cuts off what lies around it, whatever shape the outer one gets. */}
      <svg width={width} height={height} viewBox={`${rect.x} ${rect.y} ${width} ${height}`}>
        <image
          href={artifactUrl(picture.artifact.id)}
          width={picture.width / picture.scale}
          height={picture.height / picture.scale}
        />
      </svg>
    </svg>
  );
}

/** A component of the project that looks like one of the design. */
interface Lookalike {
  component: string;
  files: string[];
  score: number;
  same: string[];
  differs: string[];
  nodeId: string;
  page: number;
  box: Rect;
  uses: number;
  props: Record<string, string | number | boolean>;
}
interface Found {
  items: { figmaKey: string; lookalikes: Lookalike[] }[];
  pages: { url: string; screenshot: { id: string }; scale: number; area: Rect; components: string[] }[];
  notes: string[];
}
interface Alike extends Omit<Lookalike, 'page'> {
  on: Picture;
}
/** One search answers for every open component, so it outlives the one it was started from. */
function useLookalikes(project: string, designId: string | null) {
  const kept = `page of ${project}`;
  const [address, setAddress] = useState(() => localStorage.getItem(kept) ?? '');
  const [found, setFound] = useState<Record<string, Alike[]>>({});
  const [about, setAbout] = useState<{ url: string; components: number; notes: string[] }>();
  const act = useAction();
  const search = (part: Part) =>
    act.run(async () => {
      const url = /^https?:\/\//i.test(address.trim()) ? address.trim() : `http://${address.trim()}`;
      const r = await tool<Found>('project_find_lookalikes', {
        project,
        design: designId,
        urls: [url],
        ...(open(part) ? {} : { figmaKey: part.figmaKey }),
      });
      localStorage.setItem(kept, address.trim());
      const on = r.pages.map((p) => ({
        artifact: p.screenshot,
        width: p.area.width * p.scale,
        height: p.area.height * p.scale,
        scale: p.scale,
      }));
      setFound((o) => ({
        ...o,
        ...Object.fromEntries(
          r.items.map((i) => [i.figmaKey, i.lookalikes.map(({ page, ...l }) => ({ ...l, on: on[page]! }))]),
        ),
      }));
      setAbout({ url, components: new Set(r.pages.flatMap((p) => p.components)).size, notes: r.notes });
    });
  return { address, setAddress, found, about, search, busy: act.busy, error: act.error };
}
const wrongAddress = (s: string) =>
  !s.trim()
    ? 'Enter the address of a page'
    : URL.canParse(/^https?:\/\//i.test(s.trim()) ? s.trim() : `http://${s.trim()}`)
      ? undefined
      : 'That is not an address';

/** What looks like it on a page of the running app. Someone has to choose it; nothing is linked by itself. */
function ByLook({
  part,
  looks,
  pictures,
  standsFor,
  onUse,
}: {
  part: Part;
  looks: ReturnType<typeof useLookalikes>;
  pictures: Pictures;
  standsFor: (component: string) => string | undefined;
  onUse: (component: string) => void;
}) {
  const [tried, setTried] = useState(false);
  const mine = looks.found[part.figmaKey];
  const start = () => {
    setTried(true);
    if (!wrongAddress(looks.address) && !looks.busy) void looks.search(part);
  };
  return (
    <section className="by-look" aria-label="Find by appearance" aria-busy={looks.busy}>
      <h3>Find by appearance</h3>
      {!mine && (
        <p className="soft">
          Give a page of your running app that uses many of its components. PixelForge compares how they look there with
          the design.
        </p>
      )}
      <div className="address">
        <TextField
          label="Page of your app"
          hideLabel
          placeholder="http://localhost:3000"
          value={looks.address}
          onChange={looks.setAddress}
          onEnter={start}
          error={tried ? wrongAddress(looks.address) : undefined}
        />
        <Button icon="search" busy={looks.busy} onClick={start}>
          {mine ? 'Search again' : 'Search'}
        </Button>
      </div>
      <Problem error={looks.error} />
      {mine && !looks.busy && !looks.error && looks.about && (
        <>
          {looks.about.notes.map((n) => (
            <Notice key={n} tone="warn">
              {n}
            </Notice>
          ))}
          {mine.length > 0 ? (
            <ul className="alikes">
              {mine.flatMap((l) =>
                l.files.map((file) => {
                  const id = idOf({ file, name: l.component });
                  const other = standsFor(id);
                  const props = Object.entries(l.props).slice(0, 4);
                  return (
                    <li key={id}>
                      <div className="sides">
                        <figure>
                          <Crop picture={pictures.frame} rect={pictures.places?.get(l.nodeId)} name={part.name} />
                          <figcaption>Figma</figcaption>
                        </figure>
                        <figure>
                          <Crop picture={l.on} rect={l.box} name={l.component} />
                          <figcaption>Your app</figcaption>
                        </figure>
                      </div>
                      <div className="about">
                        <div>
                          <b>{l.component}</b>
                          <small>{file}</small>
                        </div>
                        <Button small aria-label={`Use ${l.component}`} onClick={() => onUse(id)}>
                          Use
                        </Button>
                      </div>
                      {props.length > 0 && (
                        <p className="mono soft">{props.map(([k, v]) => `${k}=${short(String(v), 24)}`).join('  ')}</p>
                      )}
                      <p className="field-hint">
                        <Icon name="check" size={14} />
                        <span>Same {l.same.join(', ') || 'in little'}</span>
                      </p>
                      {l.differs.length > 0 && (
                        <p className="field-hint">
                          <Icon name="compare" size={14} />
                          <span>Differs: {l.differs.join('; ')}</span>
                        </p>
                      )}
                      {other && (
                        <p className="field-hint warn">
                          <Icon name="info" size={14} />
                          <span>
                            Stands for <bdi>{other}</bdi> already.
                          </span>
                        </p>
                      )}
                    </li>
                  );
                }),
              )}
            </ul>
          ) : (
            looks.about.components > 0 && (
              <p className="soft">
                None of the {looks.about.components} components on that page looks like it. Try a page that shows it.
              </p>
            )
          )}
        </>
      )}
    </section>
  );
}

function Frame({ design, chosen }: { design: string; chosen: string | null }) {
  const { root: project } = useProject();
  const load = () => all<Part>('project_match_components', { project, design });
  const parts = useLoad(design, load, { live: ['links', 'code'] });
  // Read again after each change and shown together with it, so that the old state never comes back for a moment.
  const [fresh, setFresh] = useState<{ after: typeof parts.data; data: typeof parts.data }>();
  const comps = useLoad('components', () => all<ComponentInfo>('project_list_components', { project }), {
    live: ['code'],
  });
  const designId = parts.data ? String(parts.data.first['designId']) : null;
  const picture = useLoad(designId && `pic ${designId}`, () =>
    tool<Picture>('figma_get_node_screenshot', { design: designId, scale: 2 }),
  );
  const regions = useLoad(designId && `reg ${designId}`, async () => {
    const { items } = await all<Region>('design_get_visual_regions', { design: designId });
    return new Map(items.map((r) => [r.nodeId, r.visibleBounds]));
  });
  const looks = useLookalikes(project, designId);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const unsaved = Object.keys(drafts).length;
  const leave = () =>
    ask({
      title: 'Leave without saving?',
      danger: true,
      action: 'Leave',
      cancel: 'Stay',
      body: <p>{unsaved === 1 ? 'One component link is not saved.' : `${unsaved} component links are not saved.`}</p>,
    });
  useGuard((to) => to.page === 'links' && to.id === null && to.query.get('d') === design, unsaved > 0, leave);
  const rows = (fresh && fresh.after === parts.data ? fresh.data : parts.data)?.items ?? [];
  const drop = (key: string) =>
    setDrafts((o) => {
      const { [key]: _, ...rest } = o;
      return rest;
    });
  const now = rows.find((r) => r.figmaKey === chosen) ?? rows.find(open) ?? rows[0];
  const frameName = parts.data ? String(parts.data.first['name']) : null;
  const error: ApiError | undefined = parts.error ?? comps.error;
  const reload = () => {
    parts.reload();
    comps.reload();
  };
  return (
    <Page
      full
      title="Component links"
      back={above}
      meta={
        <a href={href('design', null, { d: designId ?? design })}>
          <Icon name="design" size={14} />
          <span className="cut" dir="auto">
            {frameName ?? 'Frame'}
          </span>
        </a>
      }
      actions={
        <>
          <LinkButton href={href('links', 'choose', { d: design })}>Change</LinkButton>
          <LinkButton kind="primary" icon="play" href={href('runs', 'new', { d: designId ?? design })}>
            Turn into code
          </LinkButton>
        </>
      }
    >
      {error ? (
        <Problem error={error} retry={reload} />
      ) : !parts.data || !comps.data ? (
        <Loading rows={6} label="Comparing the frame with the project…" />
      ) : !now ? (
        <Empty
          icon="component"
          title="This frame uses no components"
          action={<LinkButton href={href('links', 'choose')}>Choose another frame</LinkButton>}
        >
          Everything in it was drawn directly, so there is nothing to link.
        </Empty>
      ) : (
        <div className="panes links" data-pane={chosen ? 'edit' : 'list'}>
          <Parts
            rows={rows}
            now={now}
            unsaved={drafts}
            found={looks.found}
            to={(c) => href('links', null, { d: design, c })}
          />
          <Editor
            key={now.figmaKey}
            part={now}
            components={comps.data.items}
            draft={drafts[now.figmaKey]}
            onDraft={(d) => (d ? setDrafts((o) => ({ ...o, [now.figmaKey]: d })) : drop(now.figmaKey))}
            project={project}
            designId={designId!}
            onSaved={async () => {
              const data = await load();
              setFresh({ after: parts.data, data });
              drop(now.figmaKey);
            }}
            back={href('links', null, { d: design })}
            next={rows.find((r) => open(r) && r !== now)}
            to={(c) => href('links', null, { d: design, c })}
            pictures={{ frame: picture.data, places: regions.data }}
            looks={looks}
            standsFor={(id) => rows.find((r) => r !== now && startOf(r).component === id)?.name}
          />
        </div>
      )}
    </Page>
  );
}

function Parts({
  rows,
  now,
  unsaved,
  found,
  to,
}: {
  rows: Part[];
  now: Part;
  unsaved: Record<string, Draft>;
  found: Record<string, Alike[]>;
  to: (key: string) => string;
}) {
  const [query, setQuery] = useState('');
  const shown = rows.filter((r) => r.name.toLowerCase().includes(query.trim().toLowerCase()));
  const done = rows.filter((r) => !open(r)).length;
  return (
    <aside className="layers parts" aria-label="Components in this frame">
      <div className="filters">
        <SearchField label="Search components" placeholder="Search components" value={query} onChange={setQuery} />
      </div>
      <div className="tally">
        <span>
          {done} of {rows.length} settled
        </span>
      </div>
      <div className="groups">
        {GROUPS.map(([title, belongs]) => {
          const mine = shown.filter(belongs);
          return (
            mine.length > 0 && (
              <section key={title}>
                <h3>{title}</h3>
                <ul>
                  {mine.map((r) => (
                    <Entry
                      key={r.figmaKey}
                      part={r}
                      current={r === now}
                      unsaved={!!unsaved[r.figmaKey]}
                      like={open(r) ? found[r.figmaKey]?.[0]?.component : undefined}
                      href={to(r.figmaKey)}
                    />
                  ))}
                </ul>
              </section>
            )
          );
        })}
        {!shown.length && <Empty>No component matches.</Empty>}
      </div>
    </aside>
  );
}

function Entry({
  part,
  current,
  unsaved,
  like,
  href: to,
}: {
  part: Part;
  current: boolean;
  unsaved: boolean;
  like: string | undefined;
  href: string;
}) {
  const row = useRef<HTMLLIElement>(null);
  // What was just settled moves to another group, and stays in sight. On a small screen the list is not next to it.
  useEffect(() => {
    if (current && matchMedia('(min-width: 901px)').matches) row.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  const [value, label] = mark(part);
  return (
    <li ref={row}>
      <a href={to} aria-current={current ? 'true' : undefined}>
        <span>
          <b dir="auto" data-tip={part.name} data-tip-cut="">
            {part.name}
          </b>
          {part.count > 1 && <small className="n">×{part.count}</small>}
        </span>
        <span>
          <Status value={value} label={label} />
          {unsaved ? <small>not saved</small> : like && <small className="cut">looks like {like}</small>}
        </span>
      </a>
    </li>
  );
}

/** A Figma property with every value it has in this frame. */
interface Property {
  key: string;
  name: string;
  kind: string;
  values: string[];
}
function propertiesOf(part: Part): Property[] {
  const out = new Map<string, Property>();
  const add = (key: string, name: string, kind: string, value?: string) => {
    const p = out.get(key) ?? { key, name, kind, values: [] };
    if (value !== undefined && !p.values.includes(value)) p.values.push(value);
    out.set(key, p);
  };
  for (const e of part.examples)
    for (const p of e.component?.properties ?? []) add(propKey(p), p.name, p.kind, String(p.value));
  // What was said about properties that only other frames have stays visible, because it is kept.
  for (const p of part.link?.props ?? [])
    if (!out.has(p.figma)) {
      const layer = p.figma.startsWith('layer:');
      add(p.figma, layer ? p.figma.slice(6) : p.figma, layer ? 'layer' : 'variant');
      for (const v of Object.keys(p.values)) add(p.figma, p.figma, '', v);
    }
  return [...out.values()];
}
const isText = (p: Property) => p.kind === 'text' || p.kind === 'layer';
const KINDS: Record<string, string> = {
  variant: 'variant',
  boolean: 'yes or no',
  text: 'text',
  layer: 'text layer',
  instance_swap: 'component',
};
const TAGS = 'Between the tags';
const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n)}…` : s);

function Editor({
  part,
  components,
  draft,
  onDraft,
  project,
  designId,
  onSaved,
  back,
  next,
  to,
  pictures,
  looks,
  standsFor,
}: {
  part: Part;
  components: ComponentInfo[];
  draft: Draft | undefined;
  onDraft: (d: Draft | null) => void;
  project: string;
  designId: string;
  onSaved: () => Promise<void>;
  back: string;
  next: Part | undefined;
  to: (key: string) => string;
  pictures: Pictures;
  looks: ReturnType<typeof useLookalikes>;
  standsFor: (component: string) => string | undefined;
}) {
  const act = useAction();
  const [tried, setTried] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  const start = useMemo(() => startOf(part), [part]);
  const d = draft ?? start;
  const change = (x: Partial<Draft>) => {
    const n = { ...d, ...x };
    onDraft(same(n, start) ? null : n);
  };
  const k = components.find((c) => idOf(c) === d.component);
  const link = k && linkOf(d, k, part.name);
  const properties = useMemo(() => propertiesOf(part), [part]);
  const options = useMemo<Option[]>(() => {
    const best = new Map(part.candidates.map((c) => [idOf({ file: c.file, name: c.component }), c]));
    const rank = (c: ComponentInfo) => best.get(idOf(c))?.score ?? 0;
    return components
      .toSorted((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name))
      .map((c) => ({ value: idOf(c), label: c.name, detail: c.file }));
  }, [components, part.candidates]);
  const suggested = part.candidates.filter((c) => idOf({ file: c.file, name: c.component }) !== d.component);

  const save = () => {
    setTried(true);
    if (d.use === 'component' && !link) {
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus());
      return;
    }
    void act.run(async () => {
      const decided = d.use === 'component' && link ? link : { component: null };
      await tool('project_set_component_mapping', {
        project,
        figmaKey: part.figmaKey,
        design: designId,
        ...decided,
        figmaName: part.name,
      });
      await onSaved();
      setTried(false);
      toast(decided.component ? `${part.name} is linked to ${decided.component}` : `${part.name} is written as markup`);
    });
  };
  const settled = !draft && (d.use === 'markup' ? part.decision === 'markup' : part.decision === 'linked');
  return (
    <>
      <div className="centre edit">
        <div className="form" ref={form}>
          <a className="back only-small" href={back}>
            <Icon name="left" size={14} />
            All components
          </a>
          <header>
            <h2 dir="auto">{part.name}</h2>
            <Status value={mark(part)[0]} label={mark(part)[1]} />
            <span className="soft">{part.count === 1 ? 'used once here' : `used ${part.count} times here`}</span>
          </header>
          {part.covered && (
            <Notice>
              Here it only appears inside something that is a component of your project already, so nothing is written
              for it. A link still counts in other frames.
            </Notice>
          )}
          {part.decision === 'broken' && (
            <Notice tone="warn">
              It was linked to {part.link!.component} in {part.link!.file}, which is not in the project any more. Until
              it is linked again, its markup is written.
            </Notice>
          )}
          <Segmented
            label="What stands for it"
            options={[
              { value: 'component', label: 'Use a component' },
              { value: 'markup', label: 'Write its markup' },
            ]}
            value={d.use}
            onChange={(use) => change({ use })}
          />
          {d.use === 'markup' ? (
            <p className="soft">
              Its elements and styles are written out each time, even if a component with a similar name turns up.
            </p>
          ) : (
            <>
              <Combobox
                label="Component in your project"
                named
                icon="component"
                value={d.component}
                onChange={(component) => change({ component })}
                options={options}
                placeholder={components.length === 1 ? 'Search 1 component' : `Search ${components.length} components`}
                error={
                  tried && !k ? (d.component.trim() ? 'Choose one from the list' : 'Choose a component') : undefined
                }
                hint={k?.file}
              />
              {!k && suggested.length > 0 && (
                <div className="suggested">
                  <h3>Similar names</h3>
                  <ul>
                    {suggested.map((c) => (
                      <li key={c.file + c.component}>
                        <button
                          type="button"
                          data-tip={c.reasons.join(', ')}
                          onClick={() => change({ component: idOf({ file: c.file, name: c.component }) })}
                        >
                          <span>
                            <b>{c.component}</b>
                            <small>{c.file}</small>
                          </span>
                          <small className="n">{Math.round(c.score * 100)}%</small>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {!k && (
                <ByLook
                  part={part}
                  looks={looks}
                  pictures={pictures}
                  standsFor={standsFor}
                  onUse={(component) => change({ component })}
                />
              )}
              {k && link && (
                <>
                  <PropsForm part={part} k={k} link={link} draft={d} properties={properties} onChange={change} />
                  <Defaults part={part} k={k} link={link} draft={d} onChange={change} />
                </>
              )}
            </>
          )}
          <Problem error={act.error} />
        </div>
        <footer>
          {part.link && (
            <Button
              kind="ghost"
              icon="trash"
              tip="Remove the link"
              onClick={() =>
                void act.run(async () => {
                  if (await remove(project, part.figmaKey, part.name)) await onSaved();
                })
              }
            />
          )}
          <span className="grow" />
          {draft && (
            <Button
              kind="ghost"
              onClick={() => {
                onDraft(null);
                setTried(false);
              }}
            >
              Discard
            </Button>
          )}
          {settled ? (
            next ? (
              <LinkButton href={to(next.figmaKey)}>
                <span className="cut" dir="auto">
                  Next: {short(next.name, 24)}
                </span>
              </LinkButton>
            ) : (
              <span className="soft">Saved</span>
            )
          ) : (
            <Button kind="primary" busy={act.busy} onClick={save}>
              {part.link ? 'Save changes' : d.use === 'markup' ? 'Save' : 'Save link'}
            </Button>
          )}
        </footer>
      </div>
      <aside className="inspector" aria-label="Result">
        <Uses part={part} k={d.use === 'component' ? k : undefined} link={link} pictures={pictures} />
      </aside>
    </>
  );
}

/** Where each Figma property goes. What nobody decided is matched by name, and the list says how. */
function PropsForm({
  part,
  k,
  link,
  draft,
  properties,
  onChange,
}: {
  part: Part;
  k: ComponentInfo;
  link: ComponentLink;
  draft: Draft;
  properties: Property[];
  onChange: (d: Partial<Draft>) => void;
}) {
  if (!properties.length) return <p className="soft">It has no properties or texts in Figma to pass on.</p>;
  return (
    <section className="mapping">
      <h3>Properties</h3>
      <ul>
        {properties.map((p) => {
          const said = draft.props.find((x) => x.figma === p.key);
          const others = draft.props.filter((x) => x.figma !== p.key);
          const taken = new Set(others.map((x) => x.prop));
          const set = (x: ComponentLink['props'][number] | null) => onChange({ props: x ? [...others, x] : others });
          // As it would go without a word about it.
          const byName = part.examples
            .flatMap((e) => placeProps(e, k, { ...link, props: link.props.filter((x) => x.figma !== p.key) }))
            .filter((x) => x.figma === p.key);
          const hit = byName.find((x) => x.by === 'name');
          const lost = [...new Set(byName.filter((x) => x.by === 'nothing' && x.raw !== 'false').map((x) => x.raw))];
          const listed = k.props.some((x) => x.name === said?.prop);
          const value =
            said === undefined
              ? ''
              : said.prop === null
                ? 'none'
                : said.prop === 'children'
                  ? 'children'
                  : listed
                    ? `prop ${said.prop}`
                    : 'other';
          const targets: Option[] = [
            {
              value: '',
              label: hit
                ? `Automatic: ${hit.prop === 'children' ? TAGS.toLowerCase() : hit.prop}`
                : 'Not passed on yet',
            },
            // Between the tags stands text. The name of a variant is not meant to be read.
            ...((isText(p) || value === 'children') && k.acceptsChildren !== false && !taken.has('children')
              ? [{ value: 'children', label: TAGS, detail: 'children' }]
              : []),
            ...k.props
              .filter((x) => !taken.has(x.name))
              .map((x) => ({
                value: `prop ${x.name}`,
                label: x.name,
                detail: short(x.values.join(', ') || (x.type ?? ''), 80),
              })),
            ...(k.openProps
              ? [{ value: 'other', label: 'Another prop…', detail: 'One its own types do not list' }]
              : []),
            { value: 'none', label: 'Leave out' },
          ];
          const pick = (v: string) =>
            set(
              v === ''
                ? null
                : {
                    figma: p.key,
                    prop: v === 'none' ? null : v === 'children' ? v : v === 'other' ? '' : v.slice(5),
                    values: {},
                  },
            );
          const target = k.props.find((x) => x.name === said?.prop);
          return (
            <li key={p.key}>
              <div>
                <b dir="auto">{p.name}</b>
                <small>{KINDS[p.kind] ?? p.kind.replaceAll('_', ' ')}</small>
                <p>
                  {p.values.slice(0, 6).map((v, i) => (
                    <span key={v}>
                      {i > 0 && ', '}
                      <bdi>{isText(p) ? `“${short(v)}”` : short(v)}</bdi>
                    </span>
                  ))}
                  {p.values.length > 6 && ` and ${p.values.length - 6} more`}
                </p>
              </div>
              <div>
                <Select label={`Where ${p.name} goes`} hideLabel options={targets} value={value} onChange={pick} />
                {value === 'other' && (
                  <TextField
                    label={`Prop for ${p.name}`}
                    hideLabel
                    mono
                    placeholder="disabled"
                    value={said!.prop ?? ''}
                    onChange={(x) => set({ ...said!, prop: x.trim() })}
                    error={/^([A-Za-z_][\w-]*)?$/.test(said!.prop ?? '') ? undefined : 'That is not a name of a prop'}
                  />
                )}
                {said?.prop && said.prop !== 'children' && !isText(p) && (
                  <Values property={p} said={said} allowed={target?.values ?? []} k={k} onChange={set} />
                )}
                {!said && hit && lost.length > 0 && (
                  <p className="field-hint warn">
                    <Icon name="warn" size={14} />
                    <span>
                      Nothing fits {short(lost.join(', '))}.{' '}
                      <button type="button" className="link" onClick={() => pick(`prop ${hit.prop}`)}>
                        Set the values
                      </button>
                    </span>
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
/** Figma's values, and what each is called in the component. */
function Values({
  property,
  said,
  allowed,
  k,
  onChange,
}: {
  property: Property;
  said: ComponentLink['props'][number];
  allowed: string[];
  k: ComponentInfo;
  onChange: (p: ComponentLink['props'][number]) => void;
}) {
  const own = (raw: string) => {
    const [at] = placeProps(
      {
        name: '',
        component: { componentName: null, componentSetName: null, properties: [{ ...property, value: raw }] },
      },
      k,
      { component: k.name, file: k.file, figmaName: null, props: [{ ...said, values: {} }], defaults: {} },
    );
    return at?.value ?? null;
  };
  // Yes and no need no words where the prop is a yes or no too.
  if (property.kind === 'boolean' && property.values.every((v) => own(v) !== null) && !Object.keys(said.values).length)
    return null;
  const set = (raw: string, v: string) => {
    const { [raw]: _, ...rest } = said.values;
    onChange({ ...said, values: v ? { ...rest, [raw]: v } : rest });
  };
  return (
    <ul className="values">
      {property.values.map((raw) => {
        const auto = own(raw);
        const v = said.values[raw] ?? '';
        return (
          <li key={raw}>
            <span className="cut" data-tip={raw} data-tip-cut="">
              {raw}
            </span>
            <Icon name="right" size={12} />
            {allowed.length ? (
              <Select
                label={`${said.prop} for ${raw}`}
                hideLabel
                options={[
                  { value: '', label: auto ?? 'Choose a value' },
                  ...allowed.filter((x) => x !== auto).map((x) => ({ value: x, label: x })),
                ]}
                value={v === auto ? '' : v}
                onChange={(x) => set(raw, x)}
                error={!v && auto === null ? 'Not passed on yet' : undefined}
              />
            ) : (
              <TextField
                label={`${said.prop} for ${raw}`}
                hideLabel
                mono
                placeholder={raw}
                value={v}
                onChange={(x) => set(raw, x)}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Props that no property of the design gives a value to. */
function Defaults({
  part,
  k,
  link,
  draft,
  onChange,
}: {
  part: Part;
  k: ComponentInfo;
  link: ComponentLink;
  draft: Draft;
  onChange: (d: Partial<Draft>) => void;
}) {
  const given = part.examples.map((e) => new Set(placeProps(e, k, link).map((x) => x.prop)));
  const always = (name: string) => given.every((g) => g.has(name));
  const needed = k.props.filter((p) => p.optional === false && !always(p.name));
  const names = [...new Set([...needed.map((p) => p.name), ...Object.keys(draft.defaults)])];
  const rest = k.props.filter((p) => !names.includes(p.name) && !always(p.name));
  const set = (name: string, v: string | null) => {
    const { [name]: _, ...others } = draft.defaults;
    onChange({ defaults: v === null ? others : { ...others, [name]: v } });
  };
  if (!names.length && !rest.length) return null;
  return (
    <section className="mapping">
      <h3>Not said by the design</h3>
      {names.length > 0 && (
        <ul>
          {names.map((name) => {
            const p = k.props.find((x) => x.name === name);
            const must = needed.some((x) => x.name === name);
            const v = draft.defaults[name] ?? '';
            const code = !!p?.type?.includes('=>');
            return (
              <li key={name}>
                <div>
                  <b>{name}</b>
                  {must && <small>needed</small>}
                  {p?.type && <p className="mono">{short(p.type, 90)}</p>}
                </div>
                <div className="with">
                  {code ? (
                    <p className="soft">Takes a function, which a design cannot give.</p>
                  ) : p?.values.length ? (
                    <Select
                      label={`Value of ${name}`}
                      hideLabel
                      options={[
                        { value: '', label: 'Choose a value' },
                        ...p.values.map((x) => ({ value: x, label: x })),
                      ]}
                      value={v}
                      onChange={(x) => set(name, x)}
                    />
                  ) : (
                    <TextField
                      label={`Value of ${name}`}
                      hideLabel
                      placeholder="Always the same value"
                      value={v}
                      onChange={(x) => set(name, x)}
                    />
                  )}
                  {!must && (
                    <Button
                      small
                      kind="ghost"
                      icon="cross"
                      tip={`Do not set ${name}`}
                      onClick={() => set(name, null)}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {rest.length > 0 && (
        <Select
          small
          label="Set another prop"
          hideLabel
          options={[
            { value: '', label: 'Set another prop…' },
            ...rest.map((p) => ({
              value: p.name,
              label: p.name,
              detail: short(p.values.join(', ') || (p.type ?? ''), 80),
            })),
          ]}
          value=""
          onChange={(name) => {
            if (name) set(name, '');
          }}
        />
      )}
    </section>
  );
}

/** What each use in the frame becomes. The generator decides with the same rules. */
function Uses({
  part,
  k,
  link,
  pictures,
}: {
  part: Part;
  k: ComponentInfo | undefined;
  link: ComponentLink | undefined;
  pictures: Pictures;
}) {
  const [every, setEvery] = useState(false);
  const uses = part.examples.map((e) => ({ e, use: k && link ? matchComponent(e, [k], link)[0] : undefined }));
  const failed = uses.filter((u) => u.use?.problem).length;
  const shown = every ? uses : uses.slice(0, 4);
  return (
    <>
      <h2>{k ? 'In your code' : 'In Figma'}</h2>
      {failed > 0 && (
        <Notice tone="warn">
          {failed === uses.length
            ? 'It cannot be used like this yet, so its markup would be written.'
            : `${failed} of ${uses.length} different uses cannot be passed on fully, so their markup would be written.`}
        </Notice>
      )}
      <ul className="uses">
        {shown.map(({ e, use }) => (
          <li key={e.nodeId}>
            <Crop picture={pictures.frame} rect={pictures.places?.get(e.nodeId)} name={e.name} />
            {use && <pre className={use.problem ? 'dim' : ''}>{use.usage}</pre>}
            {use?.problem && (
              <p className="field-hint warn">
                <Icon name="warn" size={14} />
                <span>{use.problem.charAt(0).toUpperCase() + use.problem.slice(1)}.</span>
              </p>
            )}
            {use && !use.problem && use.unmappedProps.length > 0 && (
              <p className="field-hint">Not passed on: {use.unmappedProps.join(', ')}</p>
            )}
            {!use && (
              <p className="field-hint" dir="auto">
                {short(
                  e.component?.properties
                    .filter((p) => p.kind !== 'layer')
                    .map((p) => `${p.name}: ${String(p.value)}`)
                    .join(', ') || e.name,
                  160,
                )}
              </p>
            )}
          </li>
        ))}
      </ul>
      {uses.length > 4 && (
        <button type="button" className="more" aria-expanded={every} onClick={() => setEvery(!every)}>
          {every ? 'Show fewer' : `Show all ${uses.length}`}
        </button>
      )}
    </>
  );
}
