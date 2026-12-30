import { Component, StrictMode, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { connection, get, href, listen, signIn, useLoad, useRoute, type ApiError } from './api.ts';
import { ChooseProject } from './choose.tsx';
import { Button, LinkButton, Segmented } from './controls.tsx';
import { embedded } from './editor.ts';
import { FixRequestText } from './fix.tsx';
import { Folders } from './folders.tsx';
import { Icon, type IconName } from './icons.tsx';
import { Questions, Tips, Toasts } from './overlay.tsx';
import { Shared, useIsLive, type Overview } from './overview-data.ts';
import { ComparePage } from './pages/compare.tsx';
import { DesignPage } from './pages/design.tsx';
import { LinksPage } from './pages/links.tsx';
import { OverviewPage } from './pages/overview.tsx';
import { ProjectPage } from './pages/project.tsx';
import { RunsPage } from './pages/runs.tsx';
import { SettingsPage } from './pages/settings.tsx';
import { Removals } from './remove.tsx';
import { Empty, Loading, Page as Frame, Problem, shortPath, useClock } from './ui.tsx';

import './style.css';

const PAGES = {
  overview: ['Overview', OverviewPage],
  design: ['Design', DesignPage],
  project: ['Project', ProjectPage],
  runs: ['Workflows', RunsPage],
  compare: ['Comparisons', ComparePage],
  settings: ['Settings', SettingsPage],
  links: ['Component links', LinksPage],
} as const;
type PageName = keyof typeof PAGES;
/** Pages that belong to another one have no place of their own in the navigation. */
const PART_OF: Partial<Record<PageName, PageName>> = { links: 'project' };
const NAV = (Object.keys(PAGES) as PageName[]).filter((k): k is Exclude<PageName, 'links'> => !PART_OF[k]);

/** A page that cannot show something unexpected must not take the navigation with it. */
class Guard extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    return this.state.error ? (
      <Empty
        icon="warn"
        title="This page could not be shown"
        action={<Button onClick={() => this.setState({ error: null })}>Try again</Button>}
      >
        {this.state.error.message}
      </Empty>
    ) : (
      this.props.children
    );
  }
}

type Theme = 'system' | 'light' | 'dark';
const THEMES: { value: Theme; label: string; icon: IconName }[] = [
  { value: 'system', label: 'Theme of the system', icon: 'system' },
  { value: 'light', label: 'Light theme', icon: 'sun' },
  { value: 'dark', label: 'Dark theme', icon: 'moon' },
];
/** An editor has a theme already, and no switch for another one. */
const saved = (): Theme =>
  (!embedded && THEMES.find((t) => t.value === localStorage.getItem('theme'))?.value) || 'system';
const paint = (t: Theme) => {
  if (t === 'system') delete document.documentElement.dataset['theme'];
  else document.documentElement.dataset['theme'] = t;
};
paint(saved());

function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<ApiError>();
  useEffect(() => {
    signIn().then(() => setReady(true), setError);
  }, []);
  return (
    <>
      {error ? (
        <main className="alone">
          <Empty
            icon="lock"
            title={error.message}
            action={<Button onClick={() => location.reload()}>Try again</Button>}
          >
            {error.hint}
          </Empty>
        </main>
      ) : (
        ready && <Shell />
      )}
      <Folders />
      <FixRequestText />
      <Questions />
      <Removals />
      <Toasts />
      <Tips />
    </>
  );
}
function Shell() {
  const route = useRoute();
  const link = connection.use();
  // Read again on every page: opening a design or a project makes it a recent one.
  const { data, error, reload } = useLoad(
    `overview at ${route.page}/${route.id}`,
    () => get<Overview>('/api/overview'),
    { keep: true, live: ['project', 'projects', 'designs', 'runs', 'reports', 'sessions', 'agents'] },
  );
  const [theme, setTheme] = useState(saved);
  useClock();
  useEffect(listen, []);
  const known = Object.hasOwn(PAGES, route.page);
  const [title, Page] = PAGES[known ? (route.page as PageName) : 'overview'];
  const project = data?.project;
  const choosing = data && (!project || (route.page === 'project' && route.id === 'choose'));
  const decide = data?.runs.reduce((n, r) => n + r.pending, 0) ?? 0;
  const isLive = useIsLive();
  const live = data?.runs.filter(isLive).length ?? 0;
  useEffect(() => {
    document.title = `${decide ? `(${decide}) ` : ''}${!known ? 'Not found' : choosing ? 'Choose a project' : title}${project ? ` · ${project.name ?? shortPath(project.root)}` : ''} · Trueframe`;
  }, [title, known, decide, choosing, project]);
  const shared = useMemo(() => ({ data, error, reload }), [data, error, reload]);
  return (
    <Shared value={shared}>
      <div className="app">
        <a
          className="skip"
          href="#main"
          onClick={(e) => {
            e.preventDefault();
            document.getElementById('main')?.focus();
          }}
        >
          Skip to the page
        </a>
        <div className="nav">
          {/* The tab of the editor says its name. */}
          {!embedded && (
            <a className="brand" href="#/" aria-label="Trueframe">
              <img src="/icon.svg" alt="" width="20" height="20" />
              <span>Trueframe</span>
            </a>
          )}
          {project && (
            <a className="which" href={href('project', 'choose')} data-tip={project.root}>
              <span className="cut">{project.name ?? shortPath(project.root)}</span>
              <Icon name="updown" size={14} />
            </a>
          )}
          <nav aria-label="Main">
            {NAV.map((k) => (
              <a
                key={k}
                href={href(k)}
                aria-current={known && k === (PART_OF[route.page as PageName] ?? route.page) ? 'page' : undefined}
                data-tip={PAGES[k][0]}
                data-tip-rail=""
              >
                <Icon name={k} />
                <span>{PAGES[k][0]}</span>
                {k === 'runs' && decide > 0 ? (
                  <em className="count" aria-label={`${decide} to decide`}>
                    {decide}
                  </em>
                ) : k === 'runs' && live > 0 ? (
                  <em className="pulse" aria-label={`${live} running`} />
                ) : null}
              </a>
            ))}
          </nav>
          {!embedded && (
            <Segmented
              label="Theme"
              iconOnly
              options={THEMES}
              value={theme}
              onChange={(t) => {
                setTheme(t);
                localStorage.setItem('theme', t);
                paint(t);
              }}
            />
          )}
        </div>
        <main id="main" tabIndex={-1}>
          {link === 'off' && (
            <div className="banner" role="alert">
              <i className="spin" />
              Trueframe is not answering. Trying again…
            </div>
          )}
          {link === 'out' && (
            <div className="banner" role="alert">
              <Icon name="lock" />
              Trueframe was started again. Open the new link it printed to go on.
            </div>
          )}
          {!data ? (
            <Frame title={known ? title : 'Trueframe'}>
              {error ? <Problem error={error} retry={reload} /> : <Loading />}
            </Frame>
          ) : choosing ? (
            <ChooseProject route={route} />
          ) : known ? (
            // Another project is another start: nothing of the one before may stay on the page.
            <Guard key={`${project!.root} ${route.page === 'settings' ? 'settings' : `${route.page}/${route.id}`}`}>
              <Page route={route} />
            </Guard>
          ) : (
            <Empty
              icon="search"
              title="There is no such page"
              action={<LinkButton href="#/">Go to the overview</LinkButton>}
            />
          )}
        </main>
      </div>
    </Shared>
  );
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
