import { Component, StrictMode, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { connection, get, href, listen, signIn, useEvents, useLoad, useRoute, type ApiError } from './api.ts';
import { Button, LinkButton, Segmented } from './controls.tsx';
import { Folders } from './folders.tsx';
import { Icon, type IconName } from './icons.tsx';
import { Questions, Tips, Toasts } from './overlay.tsx';
import { Shared, type Overview } from './overview-data.ts';
import { ComparePage } from './pages/compare.tsx';
import { DesignPage } from './pages/design.tsx';
import { OverviewPage } from './pages/overview.tsx';
import { ProjectPage } from './pages/project.tsx';
import { RunsPage } from './pages/runs.tsx';
import { SettingsPage } from './pages/settings.tsx';
import { Empty, Problem, useClock } from './ui.tsx';

import './style.css';

const PAGES = {
  overview: ['Overview', OverviewPage],
  design: ['Design', DesignPage],
  project: ['Project', ProjectPage],
  runs: ['Workflows', RunsPage],
  compare: ['Comparisons', ComparePage],
  settings: ['Settings', SettingsPage],
} as const;
type PageName = keyof typeof PAGES;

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
const saved = (): Theme => THEMES.find((t) => t.value === localStorage.getItem('theme'))?.value ?? 'system';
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
      <Questions />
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
    true,
  );
  const [theme, setTheme] = useState(saved);
  useClock();
  useEffect(listen, []);
  useEvents(reload);
  const known = Object.hasOwn(PAGES, route.page);
  const [title, Page] = PAGES[known ? (route.page as PageName) : 'overview'];
  const decide = data?.runs.reduce((n, r) => n + r.pending, 0) ?? 0;
  const live = data?.runs.filter((r) => r.status === 'running' && !r.interrupted).length ?? 0;
  useEffect(() => {
    document.title = `${decide ? `(${decide}) ` : ''}${known ? title : 'Not found'} · PixelForge`;
  }, [title, known, decide]);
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
          <a className="brand" href="#/" aria-label="PixelForge">
            <img src="/icon.svg" alt="" width="20" height="20" />
            <span>PixelForge</span>
          </a>
          <nav aria-label="Main">
            {(Object.keys(PAGES) as PageName[]).map((k) => (
              <a
                key={k}
                href={href(k)}
                aria-current={known && k === route.page ? 'page' : undefined}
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
        </div>
        <main id="main" tabIndex={-1}>
          {link === 'off' && (
            <div className="banner" role="alert">
              <i className="spin" />
              PixelForge is not answering. Trying again…
            </div>
          )}
          {link === 'out' && (
            <div className="banner" role="alert">
              <Icon name="lock" />
              PixelForge was started again. Open the new link it printed to go on.
            </div>
          )}
          {known ? (
            <Guard key={route.page === 'settings' ? 'settings' : `${route.page}/${route.id}`}>
              <Page route={route} />
            </Guard>
          ) : (
            <Empty
              icon="search"
              title="There is no such page"
              action={<LinkButton href="#/">Go to the overview</LinkButton>}
            />
          )}
          {!data && error && route.page !== 'overview' && <Problem error={error} retry={reload} />}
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
