import type { ComponentInfo, ProjectProfile, ProjectToken } from '@pixelforge/project-analyzer';
import type { Page as Paged } from '@pixelforge/shared-types';
import { useEffect, useState } from 'react';

import { go, href, tool, useLive, useLoad } from '../api.ts';
import { Button, LinkButton, SearchField } from '../controls.tsx';
import { useOverview, useProject, type Overview } from '../overview-data.ts';
import { remove } from '../remove.tsx';
import { Card, Empty, Facts, Loading, Page, Problem, shortPath, When } from '../ui.tsx';
import { SavedLinks } from './links.tsx';
import { RunTable } from './overview.tsx';

export function ProjectPage() {
  const { root, name } = useProject();
  const { data } = useOverview();
  const [last, setLast] = useState<{ files: string[]; at: string }>();
  useLive(['code'], (c) => {
    if (c?.files.length) setLast({ files: c.files, at: new Date().toISOString() });
  });
  return (
    <Page
      title={name ?? shortPath(root)}
      meta={
        <span role="status" className="changed" data-tip={last?.files.slice(0, 12).join('\n')}>
          <i className="pulse" />
          {last ? (
            <>
              <span className="cut">
                {last.files.length === 1 ? last.files[0]!.split('/').at(-1) : `${last.files.length} files`} changed
              </span>
              <When at={last.at} />
            </>
          ) : (
            'Follows every change in its files'
          )}
        </span>
      }
      actions={
        <>
          <Button
            kind="ghost"
            icon="trash"
            tip="Delete this project"
            onClick={() => remove({ kind: 'project', id: root, name: name ?? shortPath(root) }, () => go('overview'))}
          />
          <LinkButton href={href('project', 'choose')}>Change project</LinkButton>
          <LinkButton kind="primary" icon="play" href={href('runs', 'new')}>
            Build a design here
          </LinkButton>
        </>
      }
    >
      <Profile project={root} runs={data?.runs.filter((r) => r.project === root) ?? []} />
    </Page>
  );
}
type Fact = { value: unknown; evidence: string } | null;
const facts = (f: Fact | Fact[]) => [f].flat().filter((x) => x !== null);
const show = (f: Fact | Fact[]) =>
  facts(f)
    .map((x) =>
      typeof x.value === 'object'
        ? Object.entries(x.value ?? {})
            .map(([k, v]) => `${k} ${String(v)}`)
            .join(', ')
        : String(x.value),
    )
    .join(', ');
const why = (f: Fact | Fact[]) => [...new Set(facts(f).map((x) => x.evidence))].join(', ');

/** Waits until typing pauses, so that a search does not start with every letter. */
function useSettled(v: string): string {
  const [out, set] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => set(v), 200);
    return () => clearTimeout(t);
  }, [v]);
  return out;
}
const more = (x: Paged<unknown> | undefined) =>
  x &&
  x.total > x.items.length && (
    <p className="field-hint">
      The first {x.items.length} of {x.total}. Filter to find others.
    </p>
  );
function Profile({ project, runs }: { project: string; runs: Overview['runs'] }) {
  const p = useLoad(
    project,
    () =>
      tool<ProjectProfile & { componentCount: number; tokenCount: number; unreadableFiles: string[] }>(
        'project_inspect',
        { project },
      ),
    { live: ['code'] },
  );
  const [typed, setName] = useState('');
  const name = useSettled(typed);
  const comps = useLoad(
    `c ${project} ${name}`,
    () => tool<Paged<ComponentInfo>>('project_list_components', { project, ...(name ? { name } : {}), limit: 100 }),
    { keep: true, live: ['code'] },
  );
  const tokens = useLoad(
    `t ${project} ${name}`,
    () => tool<Paged<ProjectToken>>('project_get_design_tokens', { project, ...(name ? { name } : {}), limit: 100 }),
    { keep: true, live: ['code'] },
  );
  if (!p.data)
    return p.error ? <Problem error={p.error} retry={p.reload} /> : <Loading rows={6} label="Reading the project…" />;
  const d = p.data;
  const all: [string, Fact | Fact[]][] = [
    ['Language', d.language],
    ['Styling', d.styling],
    ['Routing', d.routing],
    ['Build', d.buildTools],
    ['UI libraries', d.uiLibraries],
    ['Tests', d.testing],
    ['Formatting', d.formatting],
    ['Package manager', d.packageManager],
    ['Fonts', d.fonts],
    ['Direction', d.direction],
    ['Breakpoints', d.breakpoints],
  ];
  const found = all.filter(([, f]) => show(f));
  const absent = all.filter(([, f]) => !show(f)).map(([k]) => (k.startsWith('UI') ? k : k.toLowerCase()));
  const unsure = [...d.uncertainties, ...d.unreadableFiles.map((f) => `${f} could not be read`)];
  return (
    <>
      <Problem error={p.error} retry={p.reload} />
      <div className="columns">
        <Card flush title="What was found">
          <div className="list stack-3" role="table" aria-label="What was found">
            <div className="row" role="row">
              <span role="cell" className="soft">
                Framework
              </span>
              <b role="cell">{d.framework ? `${d.framework.name} ${d.framework.version ?? ''}` : 'not recognised'}</b>
              <span role="cell" className="soft cut" data-tip={d.framework?.evidence} data-tip-cut="">
                {d.framework?.evidence}
              </span>
            </div>
            {found.map(([k, f]) => (
              <div className="row" role="row" key={k}>
                <span role="cell" className="soft">
                  {k}
                </span>
                <span role="cell">{show(f)}</span>
                <span role="cell" className="soft cut" data-tip={why(f)} data-tip-cut="">
                  {why(f)}
                </span>
              </div>
            ))}
          </div>
          {absent.length > 0 && <p className="field-hint foot">Not found: {absent.join(', ')}.</p>}
        </Card>
        <div>
          <Card title="Structure">
            <Facts
              of={{
                folder: d.root,
                components: d.directories.components,
                assets: d.directories.assets,
                styles: d.directories.styles,
                aliases: Object.entries(d.importAliases).map(([k, v]) => `${k} → ${v.join(', ')}`),
                scripts: Object.keys(d.scripts),
                workspaces: d.workspaces,
              }}
            />
          </Card>
          {unsure.length > 0 && (
            <Card title="Not certain">
              <ul className="notes">
                {unsure.map((u) => (
                  <li key={u}>{u}</li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
      <SavedLinks
        action={
          <LinkButton small href={href('links', 'choose')}>
            Link components
          </LinkButton>
        }
      />
      <div className="filter-row">
        <SearchField label="Filter components and tokens" value={typed} onChange={setName} />
      </div>
      <div className="columns">
        <Card
          flush
          title={
            <>
              Components <em className="count quiet">{comps.data?.total ?? '…'}</em>
            </>
          }
        >
          <Problem error={comps.error} />
          {comps.data?.items.length ? (
            <ul className={`list tall${comps.stale ? ' stale' : ''}`}>
              {comps.data.items.map((c) => (
                <li className="row two" key={c.file + c.name}>
                  <div>
                    <b className="wrap" data-tip={c.file}>
                      {c.name}
                    </b>
                    <span className="soft n">
                      {c.usages === 1 ? 'used once' : c.usages ? `used ${c.usages} times` : 'not used'}
                    </span>
                  </div>
                  {c.props.length > 0 && (
                    <p className="props">
                      {c.props.map((x) => (
                        <code key={x.name} data-tip={x.values.length ? x.values.join(' | ') : undefined}>
                          {x.name}
                          {x.optional ? '?' : ''}
                        </code>
                      ))}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <Empty>{comps.loading ? 'Looking…' : 'None found.'}</Empty>
          )}
          {more(comps.data)}
        </Card>
        <Card
          flush
          title={
            <>
              Design tokens <em className="count quiet">{tokens.data?.total ?? '…'}</em>
            </>
          }
        >
          <Problem error={tokens.error} />
          {tokens.data?.items.length ? (
            <ul className={`list tall${tokens.stale ? ' stale' : ''}`}>
              {tokens.data.items.map((t) => (
                <li className="row token" key={`${t.file}${t.scope}${t.name}`}>
                  <i
                    style={t.value?.startsWith('#') ? { background: t.value } : undefined}
                    className={t.value?.startsWith('#') ? 'chip' : 'chip none'}
                  />
                  <code className="cut" data-tip={`${t.name}, in ${t.file} (${t.scope})`}>
                    {t.name}
                  </code>
                  <code className="cut soft" data-tip={t.value ?? t.raw} data-tip-cut="">
                    {t.value ?? t.raw}
                  </code>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>{tokens.loading ? 'Looking…' : 'None found.'}</Empty>
          )}
          {more(tokens.data)}
        </Card>
      </div>
      {runs.length > 0 && (
        <Card flush title="Workflows in this project">
          <RunTable runs={runs} />
        </Card>
      )}
    </>
  );
}
