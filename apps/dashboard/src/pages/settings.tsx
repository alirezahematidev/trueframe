import type { Settings } from '@pixelforge/platform';
import { useState, type ReactNode } from 'react';

import { get, go, href, post, put, useAction, useGuard, useLoad, type Route } from '../api.ts';
import { Button, copy, ListField, NumberField, numberError, Select, Switch, TextField } from '../controls.tsx';
import { pickFolder } from '../folders.tsx';
import { Icon, type IconName } from '../icons.tsx';
import { ask, toast } from '../overlay.tsx';
import { bytes, Card, Empty, Loading, Notice, Page, Problem, Status, When } from '../ui.tsx';

export interface State {
  settings: Settings;
  effective: { permissions: string[]; projectRoots: string[]; allowedHosts: string[]; figmaDesktopUrl: string };
  locked: string[];
  dataDir: string;
  credentials: { figmaToken: boolean; figmaTokenType: 'pat' | 'oauth'; anthropicApiKey: boolean };
}
type Permission = Settings['permissions'][number];
const PERMISSIONS: [Permission, string, string][] = [
  ['write', 'Write files', 'Create and edit files in the allowed folders. Every change can be undone.'],
  ['run', 'Run projects', "Start scripts from a project's package.json. They run with your rights."],
  ['approve-baselines', 'Agents may approve baselines', 'Otherwise only you can, here.'],
  ['approve-changes', 'Agents may pass on your decisions', 'Otherwise uncertain changes are decided here only.'],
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
  { id: 'comparison', label: 'Comparison', icon: 'compare' },
  { id: 'model', label: 'Model', icon: 'component' },
  { id: 'storage', label: 'Storage', icon: 'file' },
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
const draftOf = ({ settings: v, effective: e, locked }: State) => ({
  permissions: e.permissions as Permission[],
  projectRoots: (locked.includes('projectRoots') ? e : v).projectRoots,
  allowedHosts: (locked.includes('allowedHosts') ? e : v).allowedHosts,
  desktop: e.figmaDesktopUrl !== 'off',
  figmaDesktopUrl: e.figmaDesktopUrl === 'off' ? '' : e.figmaDesktopUrl,
  browser: v.browser.name,
  colorScheme: v.browser.colorScheme,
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
  const on =
    <K extends keyof Draft>(k: K) =>
    (x: Draft[K]) =>
      set((o) => ({ ...o, [k]: x }));
  const lock = (k: string) => s.locked.includes(k);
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
      maxIterations: Number(v.maxIterations),
      cacheLimitMb: Number(v.cacheLimitMb),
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
    for (const k of s.locked) delete changes[k];
    await act.run(async () => {
      await put('/api/settings', changes);
      reload();
      toast('Settings saved');
    });
    return true;
  };
  useGuard('settings', dirty, () =>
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
              <Card title="What PixelForge may do">
                {lock('permissions') && <Fixed />}
                {PERMISSIONS.map(([p, label, what]) => (
                  <Switch
                    key={p}
                    label={label}
                    hint={what}
                    disabled={lock('permissions')}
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
                    label="Project folders"
                    locked={lock('projectRoots')}
                    items={v.projectRoots}
                    onChange={on('projectRoots')}
                    add="Add a folder…"
                    pick={() => pickFolder({ at: v.projectRoots.at(-1) ?? '' })}
                    empty={`None chosen, so only the folder PixelForge was started in: ${s.effective.projectRoots.join(', ')}`}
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
              <Card title="Figma desktop app">
                <Switch
                  label="Use its local MCP server"
                  hint="Reads the frame that is selected in the app, without a token."
                  disabled={lock('figmaDesktopUrl')}
                  checked={v.desktop}
                  onChange={on('desktop')}
                />
                {lock('figmaDesktopUrl') && !v.desktop && <Fixed />}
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
          {part === 'comparison' && (
            <>
              <Card title="Browser">
                <div className="fields three">
                  <Select
                    label="Browser"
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
                    options={[
                      { value: 'light', label: 'Light' },
                      { value: 'dark', label: 'Dark' },
                    ]}
                    value={v.colorScheme}
                    onChange={on('colorScheme')}
                  />
                  <NumberField
                    label="Corrections per workflow"
                    value={v.maxIterations}
                    onChange={on('maxIterations')}
                    min={0}
                    max={50}
                    error={errors['maxIterations']}
                  />
                </div>
              </Card>
              <Card title="What a page needs to pass">
                <p className="lead">Leave a field empty to use the default shown in it.</p>
                <div className="fields">
                  {CRITERIA.map(([k, label, hint, d, step]) => (
                    <NumberField
                      key={k}
                      label={label}
                      hint={hint}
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
                  Optional. PixelForge works without one. It is only asked for corrections that no rule can make, and
                  only gets what you share here.
                </p>
                <Switch
                  label="Use a model"
                  hint="Workflows must also ask for it."
                  checked={v.llm}
                  onChange={on('llm')}
                />
                {v.llm && (
                  <>
                    <Switch
                      label="Share design data"
                      hint="Names, text and values of the layers that differ."
                      checked={v.design}
                      onChange={on('design')}
                    />
                    <Switch
                      label="Share source code"
                      hint="Files the correction is about."
                      checked={v.source}
                      onChange={on('source')}
                    />
                    <div className="fields three">
                      <TextField label="Model" mono value={v.model} onChange={on('model')} error={errors['model']} />
                      <Select label="Effort" options={EFFORTS} value={v.effort} onChange={on('effort')} />
                      <NumberField
                        label="Most cost per workflow"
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
              <Button kind="ghost" onClick={() => set(saved)}>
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
const Fixed = (): ReactNode => <Notice>An environment variable sets this, so it cannot be changed here.</Notice>;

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
  const fixed = s.locked.includes(name);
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
              ? 'PixelForge can then no longer read designs through the Figma API.'
              : 'Workflows can then no longer use the language model.'}{' '}
            You can add it again at any time.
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
      <p className="lead">{what} It is kept in a file only your account can read, and never sent back to this page.</p>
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
  const { data, error, reload } = useLoad('bridge', () =>
    get<{
      key: string;
      address: string;
      snapshots: { id: string; createdAt: string; nodeName?: string; name?: string }[];
    }>('/api/bridge'),
  );
  const [shown, setShown] = useState(false);
  return (
    <Card title="Figma plugin" actions={<Button kind="ghost" small icon="refresh" tip="Refresh" onClick={reload} />}>
      <Problem error={error} retry={reload} />
      {data && (
        <>
          <p className="lead">
            The plugin sends the selected frame straight from Figma, with its variables. Enter this key in it.
          </p>
          {!data.address.includes(':4777') && (
            <Notice tone="warn">
              The plugin only looks on port 4777. Start the dashboard without --port to use it.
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
  const { data, error, reload } = useLoad('storage', () =>
    get<{ dataDir: string; usage: { kind: string; count: number; bytes: number }[] }>('/api/storage'),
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
