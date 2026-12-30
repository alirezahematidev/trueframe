import type { Agent, Ask, Connection, FigmaUsage, Settings } from '@trueframe/platform';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { get, go, href, post, put, useAction, useGuard, useLive, useLoad, type Route } from '../api.ts';
import {
  Button,
  copy,
  FIXED_BY,
  ListField,
  NumberField,
  numberError,
  Select,
  Switch,
  TextField,
  type Lock,
} from '../controls.tsx';
import { pickFolder } from '../folders.tsx';
import { Icon, type IconName } from '../icons.tsx';
import { ask, toast } from '../overlay.tsx';
import { bytes, Card, Empty, Loading, Notice, Page, Problem, Status, When } from '../ui.tsx';

export interface State {
  settings: Settings;
  effective: { permissions: string[]; projectRoots: string[]; allowedHosts: string[]; figmaDesktopUrl: string };
  /** What cannot be changed here. A part of a setting is named like `browser.name`. */
  fixed: Record<string, 'environment' | 'file'>;
  /** What the app's files ask for and nobody has allowed on this machine. */
  asks: Ask[];
  root: string | null;
  file: string | null;
  dataDir: string;
  home: string;
  credentials: {
    figmaToken: boolean;
    figmaTokenType: 'pat' | 'oauth';
    anthropicApiKey: boolean;
    from: Record<'figmaToken' | 'anthropicApiKey', 'environment' | 'app' | 'person' | null>;
  };
  figmaUsage: FigmaUsage | null;
  /** The agent that can be started here, if there is one. */
  agent: string | null;
}
type Permission = Settings['permissions'][number];
const PERMISSIONS: [Permission, string, string][] = [
  ['write', 'Write files', 'Create and edit files in your project. Every change can be undone.'],
  ['run', 'Run projects', "Start scripts from a project's package.json. They run with your rights."],
  ['approve-baselines', 'Agents may approve baselines', 'Otherwise only you can, here.'],
  ['approve-changes', 'Agents may pass on your decisions', 'Otherwise uncertain changes are decided here only.'],
  ['delete', 'Agents may delete workflows and designs', 'Otherwise only you can, here. Your code is never deleted.'],
];
const CRITERIA: [keyof Settings['criteria'], string, string, number, number, boolean?][] = [
  ['maxVisibleDifferencePercent', 'Visible difference', 'at most, %', 1, 0.1],
  ['minSsim', 'Structural similarity', 'at least, 0 to 1', 0.98, 0.005],
  ['minEdgeSimilarity', 'Edge similarity', 'at least, 0 to 1', 0.95, 0.005],
  ['minGeometryAccuracy', 'Geometry checks', 'at least, 0 to 1', 0.98, 0.01],
  ['minTypographyAccuracy', 'Typography checks', 'at least, 0 to 1', 0.98, 0.01],
  ['minAssetAccuracy', 'Asset checks', 'at least, 0 to 1', 1, 0.01],
  ['maxHighSeverityFindings', 'Severe findings', 'at most', 0, 1, true],
  ['maxConfirmedFindings', 'Confirmed findings', 'at most', 0, 1, true],
];
const PARTS: { id: string; label: string; icon: IconName }[] = [
  { id: 'permissions', label: 'Permissions', icon: 'lock' },
  { id: 'figma', label: 'Figma', icon: 'design' },
  { id: 'agents', label: 'Agents', icon: 'agents' },
  { id: 'comparison', label: 'Comparison', icon: 'compare' },
  { id: 'model', label: 'Model', icon: 'model' },
  { id: 'storage', label: 'Storage', icon: 'storage' },
];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'].map((v) => ({
  value: v,
  label: v === 'xhigh' ? 'Extra high' : v.charAt(0).toUpperCase() + v.slice(1),
}));

export function SettingsPage({ route }: { route: Route }) {
  const { data, error, reload } = useLoad('settings', () => get<State>('/api/settings'));
  if (!data) return <Page title="Settings">{error ? <Problem error={error} retry={reload} /> : <Loading />}</Page>;
  // A new one when the saved values change. Saving a token does not change them, so it does not undo what was typed.
  return (
    <Editor
      key={JSON.stringify(draftOf(data))}
      s={data}
      reload={reload}
      part={PARTS.some((p) => p.id === route.id) ? route.id! : 'permissions'}
    />
  );
}

const str = (n: number | undefined) => (n === undefined ? '' : String(n));
/** The form as typed. Numbers stay text until they are saved. */
const draftOf = ({ settings: v, effective: e, fixed }: State) => ({
  permissions: e.permissions as Permission[],
  projectRoots: (fixed['projectRoots'] === 'environment' ? e : v).projectRoots,
  allowedHosts: (fixed['allowedHosts'] === 'environment' ? e : v).allowedHosts,
  figmaPlan: v.figmaPlan,
  desktop: e.figmaDesktopUrl !== 'off',
  figmaDesktopUrl: e.figmaDesktopUrl === 'off' ? '' : e.figmaDesktopUrl,
  browser: v.browser.name,
  colorScheme: v.browser.colorScheme,
  images: v.images,
  deviceParts: v.deviceParts,
  maxIterations: str(v.maxIterations),
  cacheLimitMb: str(v.cacheLimitMb),
  criteria: Object.fromEntries(CRITERIA.map(([k]) => [k, str(v.criteria[k])])),
  llm: v.llm.enabled,
  model: v.llm.model,
  effort: v.llm.effort as string,
  cost: str(v.llm.maxCostUsdPerRun),
  design: v.llm.share.design,
  source: v.llm.share.source,
});
type Draft = ReturnType<typeof draftOf>;

function Editor({ s, reload, part }: { s: State; reload: () => void; part: string }) {
  const act = useAction();
  const saved = draftOf(s);
  const [v, set] = useState(saved);
  const dirty = JSON.stringify(v) !== JSON.stringify(saved);
  /** The last save: of what, and whether it worked. */
  const saving = useRef<{ of: Draft; done: Promise<boolean> } | null>(null);
  // What someone is typing is not taken away. It is read again once that is saved or discarded.
  useLive(['settings'], () => {
    if (!dirty) reload();
  });
  const on =
    <K extends keyof Draft>(k: K) =>
    (x: Draft[K]) =>
      set((o) => ({ ...o, [k]: x }));
  const lock = (k: string): Lock => s.fixed[k];
  const errors: Record<string, string | undefined> = {
    figmaDesktopUrl:
      v.desktop && !lock('figmaDesktopUrl') && !/^https?:\/\/\S+$/.test(v.figmaDesktopUrl.trim())
        ? 'Enter its address, such as http://127.0.0.1:3845/mcp'
        : undefined,
    maxIterations: numberError(v.maxIterations, { min: 0, max: 50, whole: true }),
    cacheLimitMb: numberError(v.cacheLimitMb, { min: 50 }),
    cost: numberError(v.cost, { min: 0 }),
    model: v.model.trim() ? undefined : 'Enter a model',
    ...Object.fromEntries(
      CRITERIA.map(([k, , , , , whole]) => [
        k,
        numberError(v.criteria[k]!, {
          min: 0,
          ...(k.startsWith('min') ? { max: 1 } : k.endsWith('Percent') ? { max: 100 } : {}),
          whole: !!whole,
          optional: true,
        }),
      ]),
    ),
  };
  const where: Record<string, string> = {
    figmaDesktopUrl: 'figma',
    cacheLimitMb: 'storage',
    cost: 'model',
    model: 'model',
  };
  const wrong = Object.keys(errors).find((k) => errors[k]);
  const save = async () => {
    if (wrong) {
      go('settings', where[wrong] ?? 'comparison');
      setTimeout(() => document.querySelector<HTMLElement>('main [aria-invalid=true]')?.focus(), 50);
      return false;
    }
    const changes: Record<string, unknown> = {
      permissions: v.permissions,
      projectRoots: v.projectRoots,
      allowedHosts: v.allowedHosts,
      figmaDesktopUrl: v.desktop ? v.figmaDesktopUrl.trim() : 'off',
      browser: { name: v.browser, colorScheme: v.colorScheme },
      images: v.images,
      deviceParts: v.deviceParts,
      maxIterations: Number(v.maxIterations),
      cacheLimitMb: Number(v.cacheLimitMb),
      figmaPlan: v.figmaPlan,
      criteria: Object.fromEntries(
        Object.entries(v.criteria)
          .filter(([, x]) => x.trim())
          .map(([k, x]) => [k, Number(x)]),
      ),
      llm: {
        ...s.settings.llm,
        enabled: v.llm,
        model: v.model.trim(),
        effort: v.effort,
        maxCostUsdPerRun: Number(v.cost),
        share: { ...s.settings.llm.share, design: v.design, source: v.source },
      },
    };
    for (const [k, by] of Object.entries(s.fixed)) if (by === 'environment' || !k.includes('.')) delete changes[k];
    let done = false;
    const run = act.run(async () => {
      await put('/api/settings', changes);
      done = true;
      reload();
      toast('Settings saved');
    });
    saving.current = { of: v, done: run.then(() => done) };
    await run;
    return true;
  };
  useGuard(
    (to) => to.page === 'settings',
    dirty,
    // Who leaves right after saving is not asked, unless it fails or something was changed since.
    async () =>
      (saving.current?.of === v && (await saving.current.done)) ||
      ask({
        title: 'Leave without saving?',
        danger: true,
        action: 'Leave',
        cancel: 'Stay',
        body: <p>Your changes to the settings are not saved.</p>,
      }),
  );
  return (
    <Page title="Settings">
      <div className="settings">
        <nav aria-label="Settings">
          {PARTS.map((p) => (
            <a key={p.id} href={href('settings', p.id)} aria-current={p.id === part ? 'page' : undefined}>
              <Icon name={p.icon} />
              <span>{p.label}</span>
              {wrong && (where[wrong] ?? 'comparison') === p.id && <Icon name="warn" size={14} />}
            </a>
          ))}
        </nav>
        <form
          noValidate

          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {part === 'permissions' && (
            <>
              <Asks s={s} reload={reload} />
              <Card title="What Trueframe may do">
                {lock('permissions') && <Fixed by={lock('permissions')} />}
                {PERMISSIONS.map(([p, label, what]) => (
                  <Switch
                    key={p}
                    label={label}
                    hint={what}
                    disabled={!!lock('permissions')}
                    checked={v.permissions.includes(p)}
                    onChange={(x) =>
                      on('permissions')(
                        PERMISSIONS.map(([k]) => k).filter((k) => (k === p ? x : v.permissions.includes(k))),
                      )
                    }
                  />
                ))}
              </Card>
              <Card title="Where it may do it">
                <div className="stack">
                  <ListField
                    label="Other folders"
                    locked={lock('projectRoots')}
                    items={v.projectRoots}
                    onChange={on('projectRoots')}
                    add="Add a folder…"
                    pick={() => pickFolder({ at: v.projectRoots.at(-1) ?? '' })}
                    empty={`None. Only ${s.effective.projectRoots.join(', ')} can be used.`}
                  />
                  <ListField
                    label="Other hosts"
                    hint="Pages on this machine can always be opened."
                    locked={lock('allowedHosts')}
                    items={v.allowedHosts}
                    onChange={on('allowedHosts')}
                    add="Add a host"
                    placeholder="staging.example.com"
                    check={(x) => (/^[\w.*-]+(:\d+)?$/.test(x) ? undefined : 'Enter a host name, without https://')}
                    empty="None. Only pages on this machine can be opened."
                  />
                </div>
              </Card>
            </>
          )}
          {part === 'figma' && (
            <>
              <Secret
                s={s}
                reload={reload}
                name="figmaToken"
                title="Figma token"
                what="Needs to read file content and versions. Variables also need file_variables:read, which Figma offers on Enterprise plans."
              />
              <Card title="Limits of the Figma API">
                <div className="stack">
                  <Select
                    label="Your Figma plan"
                    hint="Figma counts requests per person and refuses more than the plan allows. Trueframe stays below that, for all your apps and agents together."
                    locked={lock('figmaPlan')}
                    options={PLANS}
                    value={v.figmaPlan}
                    onChange={on('figmaPlan')}
                  />
                  {s.figmaUsage && <Limits u={s.figmaUsage} reload={reload} />}
                </div>
              </Card>
              <Card title="Figma desktop app">
                <Switch
                  label="Use its local MCP server"
                  hint="Reads the frame that is selected in the app, without a token."
                  disabled={!!lock('figmaDesktopUrl')}
                  checked={v.desktop}
                  onChange={on('desktop')}
                />
                {lock('figmaDesktopUrl') && !v.desktop && <Fixed by={lock('figmaDesktopUrl')} />}
                {v.desktop && (
                  <TextField
                    label="Address"
                    mono
                    locked={lock('figmaDesktopUrl')}
                    value={v.figmaDesktopUrl}
                    onChange={on('figmaDesktopUrl')}
                    error={errors['figmaDesktopUrl']}
                  />
                )}
              </Card>
              <Bridge />
            </>
          )}
          {part === 'agents' && <Agents />}
          {part === 'comparison' && (
            <>
              <Card title="Browser">
                <div className="fields three">
                  <Select
                    label="Browser"
                    locked={lock('browser.name')}
                    options={[
                      { value: 'chromium', label: 'Chromium' },
                      { value: 'firefox', label: 'Firefox' },
                      { value: 'webkit', label: 'WebKit' },
                    ]}
                    value={v.browser}
                    onChange={on('browser')}
                  />
                  <Select
                    label="Colour scheme"
                    locked={lock('browser.colorScheme')}
                    options={[
                      { value: 'light', label: 'Light' },
                      { value: 'dark', label: 'Dark' },
                    ]}
                    value={v.colorScheme}
                    onChange={on('colorScheme')}
                  />
                  <NumberField
                    label="Corrections per workflow"
                    locked={lock('maxIterations')}
                    value={v.maxIterations}
                    onChange={on('maxIterations')}
                    min={0}
                    max={50}
                    error={errors['maxIterations']}
                  />
                </div>
              </Card>
              <Card title="Pictures">
                <Select
                  label="Pictures on a page"
                  locked={lock('images')}
                  hint={
                    v.images === 'exact'
                      ? 'Every picture is compared with the design’s, pixel by pixel.'
                      : 'Pictures are covered with the same gray in the design and on the page. Their place, size and shape are judged, not what they show. Reports say which ones, and how much of the frame that is.'
                  }
                  options={[
                    { value: 'placeholder', label: 'Covered in gray' },
                    { value: 'exact', label: 'Must be the design’s' },
                  ]}
                  value={v.images}
                  onChange={on('images')}
                />
              </Card>
              <Card title="Phones in a design">
                <Select
                  label="Status bars, phone frames and the like"
                  locked={lock('deviceParts')}
                  hint={
                    v.deviceParts === 'build'
                      ? 'Everything a design shows becomes part of the page, also what a phone or a browser draws by itself.'
                      : 'What only makes a design look real is not built: a phone around the screen, its status bar with clock and battery, the home indicator, a keyboard, the bar of a browser. A design’s page says what was recognised and why.'
                  }
                  options={[
                    { value: 'leave-out', label: 'Leave them out' },
                    { value: 'build', label: 'Build them too' },
                  ]}
                  value={v.deviceParts}
                  onChange={on('deviceParts')}
                />
              </Card>
              <Card title="What a page needs to pass">
                <p className="lead">Leave a field empty to use the default shown in it.</p>
                <div className="fields">
                  {CRITERIA.map(([k, label, hint, d, step]) => (
                    <NumberField
                      key={k}
                      label={label}
                      hint={hint}
                      locked={lock(`criteria.${k}`)}
                      value={v.criteria[k]!}
                      onChange={(x) => on('criteria')({ ...v.criteria, [k]: x })}
                      min={0}
                      {...(k.startsWith('min') ? { max: 1 } : k.endsWith('Percent') ? { max: 100 } : {})}
                      step={step}
                      placeholder={String(d)}
                      error={errors[k]}
                    />
                  ))}
                </div>
              </Card>
            </>
          )}
          {part === 'model' && (
            <>
              <Card title="Language model">
                <p className="lead">
                  Optional. Trueframe works without one. It is only asked for corrections that no rule can make, and
                  only gets what you share here.
                </p>
                <Switch
                  label="Use a model"
                  hint={lock('llm.enabled') ? FIXED_BY.file : 'Workflows must also ask for it.'}
                  disabled={!!lock('llm.enabled')}
                  checked={v.llm}
                  onChange={on('llm')}
                />
                {v.llm && (
                  <>
                    <Switch
                      label="Share design data"
                      hint={
                        lock('llm.share.design') ? FIXED_BY.file : 'Names, text and values of the layers that differ.'
                      }
                      disabled={!!lock('llm.share.design')}
                      checked={v.design}
                      onChange={on('design')}
                    />
                    <Switch
                      label="Share source code"
                      hint={lock('llm.share.source') ? FIXED_BY.file : 'Files the correction is about.'}
                      disabled={!!lock('llm.share.source')}
                      checked={v.source}
                      onChange={on('source')}
                    />
                    <div className="fields three">
                      <TextField
                        label="Model"
                        mono
                        locked={lock('llm.model')}
                        value={v.model}
                        onChange={on('model')}
                        error={errors['model']}
                      />
                      <Select
                        label="Effort"
                        locked={lock('llm.effort')}
                        options={EFFORTS}
                        value={v.effort}
                        onChange={on('effort')}
                      />
                      <NumberField
                        label="Most cost per workflow"
                        locked={lock('llm.maxCostUsdPerRun')}
                        unit="USD"
                        value={v.cost}
                        onChange={on('cost')}
                        min={0}
                        step={0.1}
                        error={errors['cost']}
                      />
                    </div>
                  </>
                )}
              </Card>
              <Secret
                s={s}
                reload={reload}
                name="anthropicApiKey"
                title="Anthropic API key"
                what="Only for the language model."
              />
            </>
          )}
          {part === 'storage' && (
            <>
              <Card title="Cache">
                <NumberField
                  label="Limit for downloaded Figma data"
                  locked={lock('cacheLimitMb')}
                  unit="MB"
                  value={v.cacheLimitMb}
                  onChange={on('cacheLimitMb')}
                  min={50}
                  step={50}
                  error={errors['cacheLimitMb']}
                />
              </Card>
              <Storage />
            </>
          )}
          <Problem error={act.error} />
          {dirty && (
            <div className="savebar" role="region" aria-label="Unsaved changes">
              <span>{wrong ? 'Something needs correcting' : 'Unsaved changes'}</span>
              <Button
                kind="ghost"
                onClick={() => {
                  set(saved);
                  reload();
                }}
              >
                Discard
              </Button>
              <Button kind="primary" type="submit" busy={act.busy}>
                Save settings
              </Button>
            </div>
          )}
        </form>
      </div>
    </Page>
  );
}
const Fixed = ({ by }: { by: Lock }): ReactNode => by && <Notice>{FIXED_BY[by]}</Notice>;

/** What came with the app's files and needs a person's yes. Shown wherever it matters. */
export function Asks({ s, reload }: { s: State; reload: () => void }) {
  const act = useAction();
  if (!s.asks.length) return null;
  const files = [...new Set(s.asks.map((a) => a.from))].join(' and ');
  return (
    <Notice
      tone="warn"
      action={
        <Button
          small
          kind="primary"
          busy={act.busy}
          onClick={() =>
            void act.run(async () => {
              await post('/api/settings/accept', { grants: s.asks.map((a) => a.grant) });
              reload();
              toast('Allowed on this machine');
            })
          }
        >
          Allow {s.asks.length > 1 ? 'all' : ''}
        </Button>
      }
    >
      <strong>{files} asks for more than Trueframe may do</strong>
      <span>That file can come from anyone who works on this app, so nothing of this holds until you allow it.</span>
      <ul className="asks">
        {s.asks.map((a) => (
          <li key={a.grant}>{a.label.charAt(0).toUpperCase() + a.label.slice(1)}</li>
        ))}
      </ul>
      <Problem error={act.error} />
    </Notice>
  );
}

const PLANS = [
  { value: 'starter', label: 'Starter, or not sure', detail: '10 designs a minute' },
  { value: 'professional', label: 'Professional', detail: '15 designs a minute' },
  { value: 'organization', label: 'Organization', detail: '20 designs a minute' },
  { value: 'enterprise', label: 'Enterprise', detail: '20 designs a minute' },
] as const;
const COUNTED = { 1: 'Designs and pictures', 2: 'Variables, images and versions', 3: 'Looking for a new version' };
function Limits({ u, reload }: { u: FigmaUsage; reload: () => void }) {
  return (
    <div className="limits">
      {u.blocked.map((b) => (
        <Notice key={`${b.tier}${b.file}`} tone="warn">
          <strong>
            Figma asked not to be called before{' '}
            {new Date(b.until).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
          </strong>
          <span>
            {COUNTED[b.tier]}
            {b.file ? ', for one file' : ''}. Designs that were read before can still be used.
            {u.seat === 'low' && ' This token belongs to a View or Collab seat, whose limits are very low.'}
          </span>
        </Notice>
      ))}
      <dl>
        {u.tiers.map((t) => (
          <div key={t.tier}>
            <dt>{COUNTED[t.tier]}</dt>
            <dd className="n">
              {t.used} of {t.limit}
            </dd>
            <i className="progress" aria-hidden="true">
              <b style={{ width: `${Math.min(100, (t.used / t.limit) * 100)}%` }} />
            </i>
          </div>
        ))}
      </dl>
      <p className="field-hint">
        Requests in the last minute.{' '}
        <button type="button" className="link" onClick={reload}>
          Count again
        </button>
      </p>
    </div>
  );
}

const AGENT_STATE: Record<Agent['state'], [string, string]> = {
  ready: ['pass', 'connected'],
  starting: ['running', 'connecting'],
  finishing: ['running', 'reconnects when it is done'],
  failed: ['fail', 'failed'],
};
const CLAUDE: Record<Connection['state'], [string, string, string]> = {
  added: ['pass', 'set up', ''],
  present: ['pass', 'set up', ''],
  available: [
    '',
    'not set up',
    'Adds Trueframe to the .mcp.json of this app. Claude Code asks you once whether to use it.',
  ],
  'not-installed': [
    '',
    'not set up',
    'Trueframe is not installed in this app. Run npm install -D trueframe in it, then come back.',
  ],
  unreadable: ['fail', 'needs correcting', 'The .mcp.json of this app is not valid, so it was left as it is.'],
};
function Agents() {
  const { data, error, reload } = useLoad('agents', () =>
    get<{ agents: Agent[]; claude: Connection | null; autoConnect: boolean; entry: object }>('/api/agents'),
  );
  const act = useAction();
  useEffect(() => {
    const t = setInterval(reload, 2000);
    return () => clearInterval(t);
  }, [reload]);
  const again = (id?: string) =>
    void act.run(async () => {
      const { asked } = await post<{ asked: number }>('/api/agents/reconnect', { id });
      reload();
      toast(asked === 1 ? 'The agent reconnects' : `${asked} agents reconnect`);
    });
  const [state, label, what] = CLAUDE[data?.claude?.state ?? 'present'];
  const entry = JSON.stringify({ mcpServers: { trueframe: data?.entry } }, null, 2).replace(/\[[^\]]*\]/g, (x) =>
    x.replace(/\s+/g, ' ').replace('[ ', '[').replace(' ]', ']'),
  );
  return (
    <>
      <Card
        flush
        title="Connected agents"
        actions={
          (data?.agents.length ?? 0) > 1 && (
            <Button small icon="refresh" busy={act.busy} onClick={() => again()}>
              Reconnect all
            </Button>
          )
        }
      >
        <Problem error={error} retry={reload} />
        <Problem error={act.error} />
        {data &&
          (data.agents.length ? (
            <ul className="list agents">
              {data.agents.map((a) => (
                <li className="row" key={a.id}>
                  <div className="grow">
                    <strong>{a.client ?? 'An agent'}</strong>
                    <span className="soft cut" data-tip={a.cwd} data-tip-cut="">
                      {a.error ?? a.cwd}
                    </span>
                  </div>
                  <Status value={AGENT_STATE[a.state][0]} label={AGENT_STATE[a.state][1]} />
                  <span className="soft">
                    <When at={a.connectedAt ?? a.startedAt} />
                  </span>
                  <Button
                    kind="ghost"
                    small
                    icon="refresh"
                    tip={`Reconnect ${a.client ?? 'this agent'}`}
                    disabled={act.busy || a.state === 'finishing' || a.state === 'starting'}
                    onClick={() => again(a.id)}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <Empty>No agent works in this app right now.</Empty>
          ))}
      </Card>
      {data?.claude && (
        <Card
          title={
            <>
              Claude Code <Status value={state || 'other'} label={label} />
            </>
          }
          actions={
            data.claude.state === 'available' && (
              <Button
                small
                kind="primary"
                busy={act.busy}
                onClick={() =>
                  void act.run(async () => {
                    await post('/api/agents/connect', {});
                    reload();
                    toast('Added. Start Claude Code in this app and approve it once.');
                  })
                }
              >
                Add
              </Button>
            )
          }
        >
          <p className="lead wrap">
            {what || (
              <>
                Named in <code>{data.claude.file}</code>. If Claude Code does not list it, choose Reconnect in /mcp
                there.
              </>
            )}
          </p>
          <p className="field-hint">
            {data.autoConnect
              ? 'Opening a project here adds Trueframe to Claude Code where it is missing, and reconnects agents that are running.'
              : 'trueframe.config.json says that opening the project changes nothing here.'}
          </p>
        </Card>
      )}
      <Card title="Other agents">
        <p className="lead">Agents that support MCP need this entry. Start them in your project.</p>
        <div className="snippet">
          <pre>
            <code>{entry}</code>
          </pre>
          <Button kind="ghost" small icon="copy" tip="Copy" onClick={() => void copy(entry, 'Entry')} />
        </div>
      </Card>
    </>
  );
}

function Secret({
  s,
  reload,
  name,
  title,
  what,
}: {
  s: State;
  reload: () => void;
  name: 'figmaToken' | 'anthropicApiKey';
  title: string;
  what: string;
}) {
  const act = useAction();
  const [v, set] = useState('');
  const [error, setError] = useState<string>();
  const isSet = s.credentials[name];
  const fixed = s.fixed[name];
  const from = s.credentials.from[name];
  const save = () => {
    const e = v.trim().length < 8 ? 'That is too short' : /\s/.test(v.trim()) ? 'It cannot contain spaces' : undefined;
    setError(e);
    if (!e)
      void act.run(async () => {
        await put('/api/credentials', { [name]: v.trim() });
        set('');
        reload();
        toast(`${title} saved`);
      });
  };
  const remove = async () => {
    if (
      await ask({
        title: `Remove the ${title}?`,
        danger: true,
        action: 'Remove',
        body: (
          <p>
            {name === 'figmaToken'
              ? 'Trueframe can then no longer read designs through the Figma API.'
              : 'Workflows can then no longer use the language model.'}{' '}
            You can add it again at any time.
            {from === 'person' && s.root && ' It is saved for all your apps, so they lose it too.'}
          </p>
        ),
      })
    )
      void act.run(async () => {
        await put('/api/credentials', { [name]: null });
        reload();
        toast(`${title} removed`);
      });
  };
  return (
    <Card
      title={
        <>
          {title} <Status value={isSet ? 'pass' : null} label={isSet ? 'set' : 'not set'} />
        </>
      }
    >
      <p className="lead">
        {what} It is kept in a file only your account can read, and never sent back to this page.
        {from === 'person' && s.root && ' This one is shared by all your apps.'}
      </p>
      <Problem error={act.error} />
      <div className="add">
        <TextField
          label={title}
          hideLabel
          secret
          mono
          locked={fixed}
          value={v}
          onChange={(x) => {
            set(x);
            setError(undefined);
          }}
          onEnter={save}
          error={error}
          placeholder={isSet ? 'Enter a new one to replace it' : 'Paste it here'}
        />
        {!fixed && (
          <>
            <Button busy={act.busy} disabled={!v.trim()} onClick={save}>
              {isSet ? 'Replace' : 'Save'}
            </Button>
            {isSet && (
              <Button kind="danger" busy={act.busy} onClick={() => void remove()}>
                Remove
              </Button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
function Bridge() {
  const { data, error, reload } = useLoad(
    'bridge',
    () =>
      get<{
        key: string;
        address: string;
        snapshots: { id: string; createdAt: string; nodeName?: string; name?: string }[];
      }>('/api/bridge'),
    { live: ['snapshots'] },
  );
  const [shown, setShown] = useState(false);
  return (
    <Card title="Figma plugin">
      <Problem error={error} retry={reload} />
      {data && (
        <>
          <p className="lead">
            The plugin sends the selected frame straight from Figma, with its variables. Enter this key in it.
          </p>
          {!data.address.includes(':4777') && (
            <Notice tone="warn">
              The plugin only looks on port 4777, and this dashboard is on another. Start it on 4777 to use the plugin.
            </Notice>
          )}
          <div className="secret-line">
            <Icon name="lock" />
            <code className="cut">{shown ? data.key : '•'.repeat(24)}</code>
            <Button
              kind="ghost"
              small
              icon={shown ? 'hidden' : 'eye'}
              tip={shown ? 'Hide key' : 'Show key'}
              onClick={() => setShown(!shown)}
            />
            <Button kind="ghost" small icon="copy" tip="Copy key" onClick={() => void copy(data.key, 'Key')} />
          </div>
          {data.snapshots.length ? (
            <ul className="list inset">
              {data.snapshots.map((x) => (
                <li className="row" key={x.id}>
                  <Icon name="frame" />
                  <span className="cut" dir="auto">
                    {x.name ?? x.nodeName ?? x.id}
                  </span>
                  <span className="soft">
                    <When at={x.createdAt} />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Nothing received yet.</Empty>
          )}
        </>
      )}
    </Card>
  );
}
function Storage() {
  const { data, error, reload } = useLoad(
    'storage',
    () => get<{ dataDir: string; usage: { kind: string; count: number; bytes: number }[] }>('/api/storage'),
    { live: ['stored'] },
  );
  const act = useAction();
  const clear = async () => {
    if (
      await ask({
        title: 'Clear cached Figma data?',
        action: 'Clear',
        body: <p>Designs are then read from Figma again when they are needed. Comparisons and baselines stay.</p>,
      })
    )
      void act.run(async () => {
        const r = await post<{ removed: number; freedBytes: number }>('/api/cache/clear');
        reload();
        toast(r.removed ? `${bytes(r.freedBytes)} freed` : 'There was nothing to clear');
      });
  };
  return (
    <Card
      title="Stored data"
      actions={
        <Button small icon="trash" busy={act.busy} onClick={() => void clear()}>
          Clear Figma cache
        </Button>
      }
    >
      <Problem error={error} retry={reload} />
      <Problem error={act.error} />
      {data && (
        <>
          <p className="lead wrap">
            In <code>{data.dataDir}</code>
          </p>
          {data.usage.length ? (
            <ul className="list inset">
              {data.usage.map((u) => (
                <li className="row" key={u.kind}>
                  <span className="grow">{u.kind.replaceAll('-', ' ')}</span>
                  <span className="soft n">{u.count}</span>
                  <span className="n size">{bytes(u.bytes)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Nothing stored.</Empty>
          )}
        </>
      )}
    </Card>
  );
}
