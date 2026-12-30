import { Fragment, useEffect, useState, type ReactNode } from 'react';

import { artifactUrl, type ApiError } from './api.ts';
import { Button, Disclosure, LinkButton } from './controls.tsx';
import { Icon, type IconName } from './icons.tsx';
import { signal } from './overlay.tsx';

/** The frame of every page: where you are, its state, and what you can do. */
export function Page({
  title,
  back,
  status,
  meta,
  actions,
  children,
  full = false,
  narrow = false,
}: {
  title: ReactNode;
  back?: { href: string; label: string } | undefined;
  status?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  full?: boolean;
  narrow?: boolean;
}) {
  return (
    <div className={full ? 'page full' : narrow ? 'page narrow' : 'page'}>
      <header className="top">
        <div className="heading">
          {back && (
            <a className="back" href={back.href}>
              <Icon name="left" size={14} />
              {back.label}
            </a>
          )}
          <div className="title">
            <h1 dir="auto">{title}</h1>
            {status}
          </div>
          {meta && <p className="meta">{meta}</p>}
        </div>
        {actions && <div className="actions">{actions}</div>}
      </header>
      {children}
    </div>
  );
}
export function Problem({ error, retry }: { error: ApiError | undefined; retry?: () => void }) {
  if (!error) return null;
  return (
    <div className="notice bad" role="alert">
      <Icon name="warn" />
      <div>
        <strong>{error.message}</strong>
        {error.hint && <span>{error.hint}</span>}
      </div>
      {['permission_required', 'project_not_allowed'].includes(error.code) ? (
        <LinkButton small href="#/settings/permissions">
          Open permissions
        </LinkButton>
      ) : ['figma_token_missing', 'figma_forbidden', 'figma_unauthorized'].includes(error.code) ? (
        <LinkButton small href="#/settings/figma">
          Open Figma settings
        </LinkButton>
      ) : (
        retry && (
          <Button small icon="refresh" onClick={retry}>
            Try again
          </Button>
        )
      )}
    </div>
  );
}
export const Notice = ({
  tone = 'info',
  children,
  action,
}: {
  tone?: 'info' | 'warn' | 'good';
  children: ReactNode;
  action?: ReactNode;
}) => (
  <div className={`notice ${tone}`}>
    <Icon name={tone === 'warn' ? 'warn' : tone === 'good' ? 'check' : 'info'} />
    <div>{children}</div>
    {action}
  </div>
);

const MARKS: Record<string, [string, IconName | null]> = {
  pass: ['good', 'check'],
  completed: ['good', 'check'],
  kept: ['good', 'check'],
  approved: ['good', 'check'],
  applied: ['good', 'check'],
  active: ['info', null],
  running: ['info live', null],
  fail: ['bad', 'cross'],
  failed: ['bad', 'cross'],
  high: ['bad', 'warn'],
  error: ['bad', 'cross'],
  inconclusive: ['warn', 'info'],
  waiting: ['warn', 'info'],
  pending: ['warn', 'info'],
  medium: ['warn', 'warn'],
  proposed: ['warn', 'info'],
  linked: ['good', 'check'],
  automatic: ['good', 'check'],
  incomplete: ['warn', 'warn'],
  review: ['warn', 'info'],
  broken: ['bad', 'warn'],
  interrupted: ['warn', 'info'],
  working: ['info live', null],
  idle: ['quiet', null],
  ended: ['quiet', null],
  done: ['good', 'check'],
  matches: ['good', 'check'],
  differs: ['bad', 'cross'],
  look: ['warn', 'eye'],
};
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
/** A state as mark, colour and word, so that colour never carries it alone. */
export function Status({ value, label }: { value: string | null | undefined; label?: string }) {
  if (!value) return <span className="status none">{cap(label ?? 'not measured')}</span>;
  const [tone, mark] = MARKS[value] ?? ['quiet', null];
  return (
    <span className={`status ${tone}`}>
      {mark ? <Icon name={mark} size={12} /> : <i aria-hidden="true" />}
      {cap(label ?? value)}
    </span>
  );
}
export const Empty = ({
  children,
  icon,
  title,
  action,
}: {
  children?: ReactNode;
  icon?: IconName;
  title?: string;
  action?: ReactNode;
}) =>
  title ? (
    <div className="empty big">
      {icon && <Icon name={icon} size={24} />}
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  ) : (
    <p className="empty">{children}</p>
  );
/** Stands in for something that is on its way, in about its size. */
export const Loading = ({ rows = 4, label = 'Loading' }: { rows?: number; label?: string }) => (
  <div className="loading" role="status" aria-label={label}>
    {[92, 74, 84, 60, 78, 88, 66, 81].slice(0, rows).map((width) => (
      <i key={width} style={{ width: `${width}%` }} />
    ))}
    {label !== 'Loading' && <p>{label}</p>}
  </div>
);
export const Section = ({ title, children, open = true }: { title: string; children: ReactNode; open?: boolean }) => (
  <section className="section">
    <Disclosure title={title} open={open}>
      {children}
    </Disclosure>
  </section>
);
export const Card = ({
  title,
  children,
  actions,
  flush = false,
}: {
  title: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  flush?: boolean;
}) => (
  <section className={`card${flush ? ' flush' : ''}`}>
    <header>
      <h2>{title}</h2>
      {actions && <div className="actions">{actions}</div>}
    </header>
    {children}
  </section>
);

export interface Pictures {
  reference: string;
  actual: string;
}
/** Design and page next to each other. */
export const Pair = ({ of, name }: { of: Pictures | null | undefined; name: string }) => (
  <span className="pair">
    {of ? (
      (['reference', 'actual'] as const).map((k) => (
        <span key={k}>
          <img
            src={artifactUrl(of[k])}
            alt={`${name} in ${k === 'reference' ? 'Figma' : 'the browser'}`}
            loading="lazy"
          />
          <em>{k === 'reference' ? 'Figma' : 'Browser'}</em>
        </span>
      ))
    ) : (
      <span className="nothing">
        <Icon name="image" size={20} />
        No picture kept
      </span>
    )}
  </span>
);
export const Result = ({
  href,
  name,
  verdict,
  pictures,
  at,
  extra,
  onRemove,
}: {
  href: string;
  name: string;
  verdict: string | null;
  pictures: Pictures | null | undefined;
  at: string;
  extra?: ReactNode;
  /** For the button that deletes it. */
  onRemove?: () => void;
}) => (
  <li className="result">
    <Pair of={pictures} name={name} />
    <div>
      <a className="cover" href={href} dir="auto" data-tip={name} data-tip-cut="">
        {name}
      </a>
      <span>
        <Status value={verdict} />
        {extra}
        <When at={at} />
        {onRemove && (
          <Button
            kind="ghost"
            small
            icon="trash"
            className="end"
            tip="Delete this comparison"
            aria-label={`Delete the comparison ${name}`}
            onClick={onRemove}
          />
        )}
      </span>
    </div>
  </li>
);

/** What few people need, in one line until somebody asks for it. */
export function Fold({
  title,
  count,
  open = false,
  className = '',
  children,
}: {
  title: string;
  count?: number;
  open?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`card fold ${className}`}>
      <Disclosure
        open={open}
        title={
          <>
            {title} {count !== undefined && <em className="count quiet">{count}</em>}
          </>
        }
      >
        {children}
      </Disclosure>
    </section>
  );
}

const round = (v: unknown) => Math.round(Number(v) * 100) / 100;
const plain = (v: unknown): string => {
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  const o = (typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const [size, at] = [
    'width' in o && 'height' in o ? `${round(o['width'])} × ${round(o['height'])}` : '',
    'x' in o && 'y' in o ? `x ${round(o['x'])}, y ${round(o['y'])}` : '',
  ];
  if (size || at) return [size, at].filter(Boolean).join(' at ');
  return Array.isArray(v) && v.every((x) => typeof x !== 'object')
    ? v.map((x) => (typeof x === 'number' ? round(x) : String(x))).join(', ')
    : value(v);
};
const value = (v: unknown): string =>
  typeof v === 'number'
    ? String(Math.round(v * 1000) / 1000)
    : typeof v === 'object' && v !== null
      ? JSON.stringify(v, (_, x: unknown) => (typeof x === 'number' ? Math.round(x * 1000) / 1000 : x))
      : String(v);
const words = (k: string) => (/^[a-z]+([A-Z][a-z]*)+$/.test(k) ? k.replace(/([A-Z])/g, ' $1').toLowerCase() : k);
const nothing = (v: unknown) =>
  v === null || v === undefined || v === '' || (typeof v === 'object' && !Object.keys(v).length);
const FEW = 5;
/** A long list of texts: the first few, and the rest when asked. */
function Several({ of }: { of: string[] }) {
  const [all, set] = useState(false);
  return (
    <>
      <ul>
        {(all ? of : of.slice(0, FEW)).map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
      <button type="button" className="more" aria-expanded={all} onClick={() => set(!all)}>
        {all ? 'Show fewer' : `Show all ${of.length}`}
      </button>
    </>
  );
}
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
/** Name and value rows. Empty values are left out, so what is shown is what is known. */
export function Facts({ of }: { of: Record<string, unknown> }) {
  const rows = Object.entries(of).filter(([, v]) => !nothing(v));
  return rows.length ? (
    <dl className="facts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{words(k)}</dt>
          <dd dir="auto">
            {typeof v === 'string' && /^#[0-9a-f]{6,8}$/i.test(v) ? (
              <Swatch v={v} />
            ) : texts(v) && v.length > FEW + 1 ? (
              <Several of={v} />
            ) : (
              plain(v)
            )}
          </dd>
        </div>
      ))}
    </dl>
  ) : (
    <Empty>Nothing here.</Empty>
  );
}
export const Swatch = ({ v }: { v: string }) => (
  <span className="colour">
    <i style={{ background: v }} />
    <code>{v}</code>
  </span>
);
export const percent = (v: number | null | undefined, digits = 2) =>
  v === null || v === undefined ? '–' : `${v.toFixed(digits)}%`;
export const ratio = (v: number | null | undefined) => (v === null || v === undefined ? '–' : v.toFixed(4));

const clock = signal(Date.now());
/** Keeps "3 min ago" true on a page that stays open. */
export const useClock = () =>
  useEffect(() => {
    const t = setInterval(() => clock.set(Date.now()), 20_000);
    return () => clearInterval(t);
  }, []);
/** The time, for what depends on how long ago something was. */
export const useNow = (): number => clock.use();
const ago = (iso: string) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  const [n, u] = s < 60 ? [0, ''] : s < 3600 ? [s / 60, 'min'] : s < 86_400 ? [s / 3600, 'h'] : [s / 86_400, 'd'];
  return u ? `${Math.floor(n)} ${u} ago` : 'just now';
};
export const When = ({ at }: { at: string }) => {
  clock.use();
  return (
    <time dateTime={at} data-tip={new Date(at).toLocaleString()}>
      {ago(at)}
    </time>
  );
};
/** A path that breaks at its folders rather than inside a name. */
export const Path = ({ of }: { of: string }) => (
  <>
    {of.split('/').map((p, i, all) => (
      <Fragment key={all.slice(0, i + 1).join('/')}>
        {i > 0 && (
          <>
            /<wbr />
          </>
        )}
        {p}
      </Fragment>
    ))}
  </>
);
export const shortPath = (p: unknown) =>
  String(p ?? '')
    .split('/')
    .slice(-2)
    .join('/');
export const bytes = (n: number) =>
  n < 1e6 ? `${(n / 1e3).toFixed(0)} kB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(2)} GB`;
