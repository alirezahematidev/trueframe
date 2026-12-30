import type { Rect } from '@trueframe/shared-types';
import type { Baseline, Iteration } from '@trueframe/storage';
import type { Finding, FrameReport, Picture, PictureReport } from '@trueframe/visual-testing';
import { useEffect, useMemo, useState } from 'react';

import { artifactUrl, get, go, href, post, useAction, useLoad, type Route } from '../api.ts';
import { History } from '../chart.tsx';
import { Button, LinkButton, Segmented, Tabs } from '../controls.tsx';
import { FixAll, FixOne, FixState, leftOf, type Fixes } from '../fix.tsx';
import { Icon } from '../icons.tsx';
import { ask, Dialog, toast } from '../overlay.tsx';
import { useOverview } from '../overview-data.ts';
import { remove } from '../remove.tsx';
import { compareRegion, pixelAt, Stage, usePixels, type Box } from '../stage.tsx';
import {
  Card,
  Empty,
  Facts,
  Loading,
  Page,
  percent,
  Problem,
  ratio,
  Result,
  Section,
  Status,
  Swatch,
  When,
} from '../ui.tsx';
import { comparisonsOf } from './overview.tsx';

type Report = FrameReport & Fixes & { reportId: string; sessionId: string | null; iterations: Iteration[] };
const VIEWS = [
  ['reference', 'Figma'],
  ['actual', 'Browser'],
  ['heatmap', 'Heatmap'],
  ['overlay', 'Overlay'],
  ['difference', 'Difference'],
] as const;
type View = (typeof VIEWS)[number][0];
type Side = 'findings' | 'node' | 'metrics' | 'history' | 'capture';
const NAMES: Record<string, [string, 'lower' | 'higher']> = {
  maxVisibleDifferencePercent: ['Visible difference', 'lower'],
  minSsim: ['Structural similarity', 'higher'],
  minEdgeSimilarity: ['Edge similarity', 'higher'],
  minGeometryAccuracy: ['Geometry checks passed', 'higher'],
  minTypographyAccuracy: ['Typography checks passed', 'higher'],
  minAssetAccuracy: ['Asset checks passed', 'higher'],
  maxHighSeverityFindings: ['Severe findings', 'lower'],
  maxConfirmedFindings: ['Confirmed findings', 'lower'],
};
const show = (name: string, v: number | null) =>
  v === null
    ? 'not measured'
    : /Percent/.test(name)
      ? percent(v)
      : /Findings/.test(name)
        ? String(v)
        : /Accuracy/.test(name)
          ? percent(v * 100, 1)
          : ratio(v);

export function ComparePage({ route }: { route: Route }) {
  if (route.id) return <Comparison key={route.id} id={route.id} route={route} />;
  return <Reports />;
}
function Reports() {
  const { data, error, reload } = useOverview();
  const baselines = useLoad('baselines', () => get<Baseline[]>('/api/baselines'), { live: ['baselines'] });
  const all = data ? comparisonsOf(data) : [];
  return (
    <Page title="Comparisons">
      <Problem error={error} retry={reload} />
      {!data ? (
        !error && <Loading />
      ) : all.length ? (
        <Card title="Recent">
          <ul className="results">
            {all.map((c) => (
              <Result key={c.key} {...c.shown} onRemove={c.remove} />
            ))}
          </ul>
        </Card>
      ) : (
        <Empty
          icon="compare"
          title="No comparison yet"
          action={
            <LinkButton kind="primary" icon="plus" href={href('runs', 'new')}>
              New workflow
            </LinkButton>
          }
        >
          Every workflow compares its result with Figma. The pictures and measurements appear here.
        </Empty>
      )}
      <Baselines items={baselines.data ?? []} error={baselines.error} reload={baselines.reload} />
    </Page>
  );
}
function Baselines({
  items,
  error,
  reload,
}: {
  items: Baseline[];
  error: Parameters<typeof Problem>[0]['error'];
  reload: () => void;
}) {
  const act = useAction();
  const [open, setOpen] = useState<Baseline | null>(null);
  const approve = async (b: Baseline) => {
    const old = items.find((x) => x.name === b.name && x.environment === b.environment && x.status === 'approved');
    if (
      await ask({
        title: `Approve version ${b.version}?`,
        action: 'Approve',
        body: (
          <>
            <p>
              Later comparisons of {b.name} are measured against this picture.
              {old && ` It replaces version ${old.version}.`}
            </p>
            <img className="picture" src={artifactUrl(b.artifactId)} alt={`Baseline ${b.name}, version ${b.version}`} />
          </>
        ),
      })
    )
      void act.run(async () => {
        await post(`/api/baseline/${b.id}/approve`);
        setOpen(null);
        reload();
        toast('Baseline approved');
      });
  };
  if (!items.length && !error) return null;
  return (
    <Card flush title="Baselines">
      <Problem error={error} retry={reload} />
      <Problem error={act.error} />
      <ul className="list">
        {items.map((b) => (
          <li className="row baseline" key={b.id}>
            <button
              type="button"
              className="thumb"
              aria-label={`Look at ${b.name}, version ${b.version}`}
              onClick={() => setOpen(b)}
            >
              <img src={artifactUrl(b.artifactId)} alt="" loading="lazy" />
            </button>
            <div>
              <strong className="wrap">
                {b.name} <small>version {b.version}</small>
              </strong>
              {b.note && <span>{b.note}</span>}
              <span className="soft cut" data-tip={b.environment} data-tip-cut="">
                {b.environment}
              </span>
            </div>
            <Status value={b.status} />
            <span className="soft">
              <When at={b.createdAt} />
            </span>
            {b.status === 'proposed' && (
              <Button small busy={act.busy} onClick={() => void approve(b)}>
                Approve
              </Button>
            )}
          </li>
        ))}
      </ul>
      {open && (
        <Dialog
          wide
          title={`${open.name}, version ${open.version}`}
          onClose={() => setOpen(null)}
          actions={
            open.status === 'proposed' && (
              <Button
                kind="primary"
                onClick={() => {
                  setOpen(null);
                  void approve(open);
                }}
              >
                Approve…
              </Button>
            )
          }
        >
          <img
            className="picture"
            src={artifactUrl(open.artifactId)}
            alt={`Baseline ${open.name}, version ${open.version}`}
          />
        </Dialog>
      )}
    </Card>
  );
}

function Comparison({ id, route }: { id: string; route: Route }) {
  const {
    data: r,
    error,
    reload,
  } = useLoad(id, () => get<Report>(`/api/report/${id}`), { live: ['sessions', 'runs'] });
  const [bare, setBare] = useState(false);
  const [view, setView] = useState<View>('actual');
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        document.querySelector('.dialog') ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;
      const v = VIEWS[Number(e.key) - 1];
      if (v) setView(v[0]);
    };
    addEventListener('keydown', f);
    return () => removeEventListener('keydown', f);
  }, []);
  const [region, setRegion] = useState<Rect | null>(null);
  const [pixel, setPixel] = useState<{ x: number; y: number } | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [side, setSide] = useState<Side>('findings');
  const node = route.query.get('n');
  const originals = r?.artifacts.originals;
  const showBare = (v: boolean) => {
    setBare(v);
    if (view !== 'reference' && view !== 'actual') setView('actual');
  };
  /** With the pictures covered, as they were compared, or as they were. */
  const both = bare && originals ? originals : r?.artifacts;
  const ref = usePixels(both ? artifactUrl(both.reference) : null);
  const act = usePixels(both ? artifactUrl(both.actual) : null);
  const mapped = useMemo(() => new Map(r?.mapping.mapped.map((m) => [m.nodeId, m])), [r]);
  const boxes = useMemo<Box[]>(
    () =>
      r?.image.regions.map((x) => ({
        id: x.id,
        rect: x.rect,
        label: mapped.get(x.id)?.name ?? x.id,
        tone: 'node' as const,
      })) ?? [],
    [r, mapped],
  );
  const stats = useMemo(() => (region ? compareRegion(ref, act, region) : null), [region, ref, act]);
  const run = route.query.get('r');
  const back = run ? { href: href('runs', run), label: 'Workflow' } : { href: href('compare'), label: 'Comparisons' };
  if (!r)
    return (
      <Page title="Comparison" back={back}>
        {error ? <Problem error={error} retry={reload} /> : <Loading rows={6} />}
      </Page>
    );
  const select = (n: string | null) => {
    setActive(null);
    if (n) setSide('node');
    go('compare', id, { r: route.query.get('r'), n });
  };
  const size = {
    width: Math.max(r.image.reference.width, r.image.actual.width),
    height: Math.max(r.image.reference.height, r.image.actual.height),
  };
  const finding = r.findings.find((f) => f.id === active);
  const dom = node ? mapped.get(node) : undefined;
  const marked: Box[] = [
    ...(dom?.box ? [{ id: 'dom', rect: dom.box, label: dom.selectors[0] ?? 'element', tone: 'dom' as const }] : []),
    ...(finding ? [{ id: finding.id, rect: finding.region, label: finding.property, tone: 'bad' as const }] : []),
  ];
  const score = r.image.regions.find((x) => x.id === node);
  const sides = [
    { value: 'findings', label: 'Findings', count: r.findings.length },
    { value: 'node', label: 'Layer' },
    { value: 'metrics', label: 'Metrics' },
    { value: 'history', label: 'History' },
    { value: 'capture', label: 'Capture' },
  ] as const;
  return (
    <Page
      full
      title={r.design.name}
      back={back}
      status={<Status value={r.verdict.status} />}
      meta={
        <>
          <span>
            {r.environment.viewport.width} × {r.environment.viewport.height}
          </span>
          <span>{r.environment.browser}</span>
          <When at={r.createdAt} />
        </>
      }
      actions={
        <>
          <Button
            kind="ghost"
            icon="trash"
            tip="Delete this comparison"
            onClick={() =>
              remove({ kind: 'report', id, name: r.design.name }, () => (run ? go('runs', run) : go('compare')))
            }
          />
          <LinkButton icon="design" href={href('design', null, { d: r.design.id, n: node })}>
            Open in design
          </LinkButton>
        </>
      }
    >
      <div className="panes compare">
        <div className="centre">
          <Stage
            layers={VIEWS.map(([k, label]) => ({
              id: k,
              url: artifactUrl(k === 'reference' || k === 'actual' ? both![k] : r.artifacts[k]),
              label,
            }))}
            active={view}
            size={size}
            boxes={boxes}
            marked={marked}
            selected={node}
            onSelect={select}
            onPixel={setPixel}
            region={region}
            onRegion={setRegion}
            toolbar={
              <Segmented
                label="Picture"
                options={VIEWS.map(([k, label], i) => ({ value: k, label, tip: `Key ${i + 1}` }))}
                value={view}
                onChange={setView}
              />
            }
          />
          <p className="readout">
            {pixel ? (
              <>
                <span className="at">
                  x {pixel.x}, y {pixel.y}
                </span>
                <span>
                  Figma <Colour v={pixelAt(ref, pixel.x, pixel.y)} />
                </span>
                <span>
                  Browser <Colour v={pixelAt(act, pixel.x, pixel.y)} />
                </span>
              </>
            ) : stats ? (
              <>
                <span className="at">
                  {stats.rect.width} × {stats.rect.height}
                </span>
                <span>
                  {percent(stats.differentPercent)} of pixels not identical, mean error{' '}
                  {stats.meanAbsoluteError.toFixed(2)} of 255
                </span>
              </>
            ) : (
              <span>Point at the picture to read both colours. Keys 1 to 5 switch pictures.</span>
            )}
          </p>
        </div>
        <aside className="inspector">
          <Tabs label="Details" panel="side" options={sides} value={side} onChange={setSide} />
          <div id="side" role="tabpanel">
            {side === 'findings' && (
              <>
                <FixState of={r.fixes} />
                <NotJudged of={r.pictures} bare={bare} onBare={originals && showBare} />
                {r.findings.length > 1 && (
                  <div className="fix-all">
                    <FixAll
                      primary
                      of={r}
                      {...leftOf(
                        r,
                        r.reportId,
                        r.createdAt,
                        r.findings,
                        (f) => f.id,
                        (f) => (i) => i.ref === f.id,
                      )}
                    />
                  </div>
                )}
                <Findings
                  r={r}
                  items={r.findings}
                  active={active}
                  onPick={(f) => {
                    setActive(f.id === active ? null : f.id);
                  }}
                  onNode={select}
                />
                <Pictures of={r.pictures} onNode={select} />
              </>
            )}
            {side === 'node' &&
              (node ? (
                <>
                  <h2 dir="auto">{dom?.name ?? r.mapping.unmapped.find((u) => u.id === node)?.name ?? node}</h2>
                  <Section title="Mapping">
                    {dom ? (
                      <Facts
                        of={{
                          'Figma node': node,
                          elements: dom.selectors.join(', '),
                          'matched by': dom.method,
                          confidence: `${Math.round(dom.confidence * 100)}%`,
                          'in Figma': score?.rect,
                          'in the browser': dom.box,
                        }}
                      />
                    ) : (
                      <Empty>No element on the page was found for this node.</Empty>
                    )}
                  </Section>
                  {score && (
                    <Section title="Differences in its area">
                      {score.ignoredPercent > 0 && (
                        <p className="field-hint">
                          {score.ignoredPercent >= 100
                            ? 'Not judged, because it lies in a picture, or on one.'
                            : `${percent(score.ignoredPercent, 0)} of it lies in a picture. These numbers are about the rest.`}
                        </p>
                      )}
                      <Facts
                        of={{
                          'visibly different': percent(score.overThresholdPercent),
                          'not identical': percent(score.differentPercent),
                          'mean colour distance': score.meanDeltaE,
                          'largest colour distance': score.maxDeltaE,
                          'structural similarity': score.ssim,
                          'edge similarity': score.edgeSimilarity,
                        }}
                      />
                    </Section>
                  )}
                  <Section title="Findings">
                    <Findings
                      r={r}
                      items={r.findings.filter((f) => f.nodeId === node)}
                      active={active}
                      onPick={(f) => setActive(f.id === active ? null : f.id)}
                      onNode={select}
                    />
                  </Section>
                </>
              ) : (
                <Empty icon="cursor" title="Nothing selected">
                  Click a part of the picture to see its values in Figma and in the browser.
                </Empty>
              ))}
            {side === 'metrics' && <Metrics r={r} />}
            {side === 'history' && <Iterations r={r} run={run} />}
            {side === 'capture' && (
              <>
                <Section title="Environment">
                  <Facts of={r.environment as unknown as Record<string, unknown>} />
                </Section>
                <Section title="While capturing">
                  <Facts
                    of={{
                      settled: r.capture.stable ? 'yes' : 'no',
                      'page size': r.capture.documentSize,
                      warnings: r.capture.warnings,
                      'console errors': r.capture.consoleErrors,
                      'failed requests': r.capture.failedRequests,
                    }}
                  />
                </Section>
                <Section title="Reference">
                  <Facts
                    of={{
                      source: r.reference.source,
                      scale: r.reference.scale,
                      version: r.design.version,
                      warnings: r.reference.warnings,
                    }}
                  />
                </Section>
                {r.notes.length > 0 && (
                  <Section title="Notes">
                    <ul className="notes">
                      {r.notes.map((n) => (
                        <li key={n}>{n}</li>
                      ))}
                    </ul>
                  </Section>
                )}
                {r.mapping.unmapped.length > 0 && (
                  <Section title={`Nodes without an element (${r.mapping.unmapped.length})`}>
                    <ul className="notes">
                      {r.mapping.unmapped.map((u) => (
                        <li key={u.id}>
                          <button type="button" className="link" onClick={() => select(u.id)}>
                            {u.name}
                          </button>{' '}
                          {u.type.toLowerCase()}
                        </li>
                      ))}
                    </ul>
                  </Section>
                )}
              </>
            )}
          </div>
        </aside>
      </div>
    </Page>
  );
}
const Colour = ({ v }: { v: string | null }) => (v ? <Swatch v={v} /> : <>outside</>);
const text = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

function Findings({
  r,
  items,
  active,
  onPick,
  onNode,
}: {
  r: Report;
  items: Finding[];
  active: string | null;
  onPick: (f: Finding) => void;
  onNode: (id: string) => void;
}) {
  if (!items.length) return <Empty>No findings.</Empty>;
  return (
    <ul className="findings">
      {items.map((f) => (
        <li key={f.id} className={f.id === active ? 'on' : ''}>
          <button type="button" aria-expanded={f.id === active} onClick={() => onPick(f)}>
            <span>
              <strong dir="auto">{f.nodeName ?? f.selector ?? 'Page'}</strong>
              <Status value={f.severity} />
            </span>
            <small>
              {f.property}: {f.difference}
            </small>
          </button>
          <FixOne
            of={r}
            about={{ report: r.reportId, ids: [f.id] }}
            at={r.createdAt}
            which={(i) => i.ref === f.id}
            name={`${f.property} of ${f.nodeName ?? f.selector ?? 'the page'}`}
          />
          {f.id === active && (
            <div>
              <div className="change">
                <div>
                  <small>In Figma</small>
                  <b dir="auto">{text(f.expected)}</b>
                </div>
                <div>
                  <small>In the browser</small>
                  <b dir="auto">{text(f.actual)}</b>
                </div>
              </div>
              <Facts
                of={{
                  category: f.category,
                  confidence: `${Math.round(f.confidence * 100)}%`,
                  'visible in its area': f.visiblePercent === null ? 'not measured' : percent(f.visiblePercent),
                  element: f.selector,
                }}
              />
              <p>{f.suggestion}</p>
              {f.nodeId && (
                <Button small onClick={() => onNode(f.nodeId!)}>
                  Show layer and element
                </Button>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
const SHOWS: Record<Picture['status'], [string, string]> = {
  same: ['pass', 'same picture'],
  different: ['', 'other picture'],
  missing: ['fail', 'no picture'],
  broken: ['fail', 'did not load'],
};
/** A result must not look better than it is: what no number covers is said before the numbers. */
function NotJudged({
  of,
  bare = false,
  onBare,
}: {
  of: PictureReport | undefined;
  /** The pictures are shown as they were. */
  bare?: boolean;
  onBare?: ((v: boolean) => void) | undefined;
}) {
  if (!of?.whole) return null;
  // Reports from before pictures were covered left out those that were different.
  const covered = of.items.filter((p) => p.covered ?? p.status === 'different');
  const n = covered.length;
  const gray = covered.some((p) => p.covered);
  return (
    <div className="notice info left-out">
      <Icon name="image" />
      <div>
        <strong>
          {n === 1 ? 'One picture is' : `${n} pictures are`}{' '}
          {gray ? 'covered with the same gray in both' : 'not the design’s'}, {percent(of.ignoredPercent, 1)} of the
          frame
        </strong>
        <span>
          Place, size and shape were judged, not what {n === 1 ? 'it shows' : 'they show'}. With{' '}
          {n === 1 ? 'it' : 'them'}, {percent(of.whole.visibleDifferencePercent)} visibly differs.
        </span>
        {gray && onBare && (
          <button type="button" className="more" aria-pressed={bare} onClick={() => onBare(!bare)}>
            Show what was covered
          </button>
        )}
      </div>
    </div>
  );
}
function Pictures({ of, onNode }: { of: PictureReport | undefined; onNode: (id: string) => void }) {
  if (!of?.items.length) return null;
  return (
    <Section title={`Pictures (${of.items.length})`}>
      <ul className="shown">
        {of.items.map((p) => (
          <li key={p.nodeId}>
            <button type="button" className="link" dir="auto" onClick={() => onNode(p.nodeId)}>
              {p.name}
            </button>
            <Status
              value={p.stretched ? 'fail' : SHOWS[p.status][0] || 'other'}
              label={p.stretched ? 'stretched' : SHOWS[p.status][1]}
            />
          </li>
        ))}
      </ul>
    </Section>
  );
}
function Metrics({ r }: { r: Report }) {
  const { image: i, accuracy: a } = r;
  return (
    <>
      <NotJudged of={r.pictures} />
      <Section title="What decides the verdict">
        <ul className="criteria">
          {r.verdict.criteria.map((c) => (
            <li key={c.name}>
              <span>
                {NAMES[c.name]?.[0] ?? c.name}
                <small>
                  needs {NAMES[c.name]?.[1] === 'lower' ? 'at most' : 'at least'} {show(c.name, c.limit)}
                </small>
              </span>
              <b className="n">{show(c.name, c.value)}</b>
              <Status
                value={c.passed === null ? 'inconclusive' : c.passed ? 'pass' : 'fail'}
                label={c.passed === null ? 'unknown' : c.passed ? 'met' : 'missed'}
              />
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Pixels">
        <Facts
          of={{
            'not identical': percent(i.exact.differentPercent),
            'mean error (of 255)': i.exact.meanAbsoluteError,
            'largest channel difference': i.exact.maxChannelDifference,
            'without counterpart': i.exact.unmatchedPixels || null,
          }}
        />
      </Section>
      <Section title="Colour (CIEDE2000)">
        <Facts
          of={{
            mean: i.color.meanDeltaE,
            '95th percentile': i.color.p95DeltaE,
            largest: i.color.maxDeltaE,
            'counts as visible above': i.color.threshold,
          }}
        />
      </Section>
      <Section title="Structure and edges">
        <Facts
          of={{
            SSIM: i.ssim,
            'multi-scale SSIM': i.msSsim ?? (i.ignoredPercent ? 'not measured with parts left out' : 'image too small'),
            'edges found': percent(i.edges.recall * 100, 1),
            'edges that belong': percent(i.edges.precision * 100, 1),
          }}
        />
      </Section>
      <Section title="Checks against computed styles">
        <Facts
          of={Object.fromEntries(
            Object.entries(a).map(([k, v]) => [
              k,
              v.checked ? `${v.passed} of ${v.checked} passed` : 'nothing to check',
            ]),
          )}
        />
      </Section>
      {i.alignment && (i.alignment.offset[0] || i.alignment.offset[1]) ? (
        <Section title="Possible shift">
          <p>
            Moved by {i.alignment.offset.join(', ')} px, the pictures would match better. This is only a hint; every
            number above was measured without moving anything.
          </p>
        </Section>
      ) : null}
    </>
  );
}
function Iterations({ r, run }: { r: Report; run: string | null }) {
  const its = r.iterations;
  if (!its.length)
    return <Empty>This comparison was made outside a session, so there is nothing to compare it with.</Empty>;
  const limit = (n: string) => r.verdict.criteria.find((c) => c.name === n)?.limit ?? null;
  const at = its.find((i) => i.reportArtifact === r.reportId)?.number ?? null;
  const pts = (k: string) =>
    its.map((i) => ({
      x: i.number,
      y: (i.summary[k] as number | null | undefined) ?? null,
      label: `Comparison ${i.number}, ${String(i.summary['verdict'])}`,
    }));
  const chart = (title: string, k: string, c: string, better: 'lower' | 'higher') => (
    <History title={title} points={pts(k)} limit={limit(c)} format={(v) => show(c, v)} current={at} better={better} />
  );
  return (
    <>
      <p className="field-hint">Every comparison of this session, including attempts that were rolled back.</p>
      <div className="histories">
        {chart('Visible difference', 'visibleDifferencePercent', 'maxVisibleDifferencePercent', 'lower')}
        {chart('Structural similarity', 'ssim', 'minSsim', 'higher')}
        {chart('Edge similarity', 'edgeSimilarity', 'minEdgeSimilarity', 'higher')}
        {chart('Geometry checks', 'geometryAccuracy', 'minGeometryAccuracy', 'higher')}
        {chart('Typography checks', 'typographyAccuracy', 'minTypographyAccuracy', 'higher')}
      </div>
      <ol className="iterations">
        {its.map((i) => (
          <li key={i.number} className={i.number === at ? 'on' : ''}>
            <a
              className="cover"
              href={href('compare', i.reportArtifact, { r: run })}
              aria-current={i.number === at || undefined}
            >
              {i.number}
            </a>
            <Status value={String(i.summary['verdict'])} />
            <span className="n">{percent(i.summary['visibleDifferencePercent'] as number | null)}</span>
          </li>
        ))}
      </ol>
    </>
  );
}
