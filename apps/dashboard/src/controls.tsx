import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import { askEditor, embedded } from './editor.ts';
import { Icon, type IconName } from './icons.tsx';
import { Popover, toast } from './overlay.tsx';

type Kind = 'primary' | 'ghost' | 'danger';
interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> {
  kind?: Kind;
  icon?: IconName;
  busy?: boolean;
  tip?: string;
  small?: boolean;
}
export function Button({
  kind,
  icon,
  busy = false,
  tip,
  small = false,
  children,
  className = '',
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled}
      aria-disabled={busy || undefined}
      data-tip={tip}
      onClick={(e) => {
        if (busy) e.preventDefault();
        else rest.onClick?.(e);
      }}
      className={`btn ${kind ?? ''}${small ? ' small' : ''}${children ? '' : ' only'} ${className}`}
      aria-label={rest['aria-label'] ?? (children ? undefined : tip)}
    >
      {busy ? <i className="spin" aria-hidden="true" /> : icon && <Icon name={icon} />}
      {children}
    </button>
  );
}
export const LinkButton = ({
  href,
  kind,
  icon,
  children,
  small = false,
}: {
  href: string;
  kind?: Kind;
  icon?: IconName;
  children: ReactNode;
  small?: boolean;
}) => (
  <a className={`btn ${kind ?? ''}${small ? ' small' : ''}`} href={href}>
    {icon && <Icon name={icon} />}
    {children}
  </a>
);

export async function copy(text: string, what: string): Promise<void> {
  try {
    if (embedded) askEditor({ copy: text });
    else await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast('The browser did not allow copying', 'bad');
  }
}
export const CopyButton = ({
  text,
  what,
  children,
  small = false,
}: {
  text: string;
  what: string;
  children?: ReactNode;
  small?: boolean;
}) => (
  <Button
    icon="copy"
    small={small}
    {...(children ? {} : { kind: 'ghost' as const, tip: `Copy ${what.toLowerCase()}` })}
    onClick={() => void copy(text, what)}
  >
    {children}
  </Button>
);

/** On or off, with its meaning beside it. */
export function Switch({
  checked,
  onChange,
  label,
  hint,
  disabled = false,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={`switch-row${disabled ? ' off' : ''}`}>
      <label className="switch-text" htmlFor={`${id}s`}>
        <span id={id}>{label}</span>
        {hint && <small id={`${id}h`}>{hint}</small>}
      </label>
      <button
        id={`${id}s`}
        type="button"
        role="switch"
        className="switch"
        aria-checked={checked}
        aria-labelledby={id}
        aria-describedby={hint ? `${id}h` : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <i />
      </button>
    </div>
  );
}
export const Toggle = ({
  on,
  onChange,
  icon,
  tip,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  icon: IconName;
  tip: string;
}) => (
  <button
    type="button"
    className="btn ghost only"
    aria-pressed={on}
    aria-label={tip}
    data-tip={tip}
    onClick={() => onChange(!on)}
  >
    <Icon name={icon} />
  </button>
);

/** Moves focus along a row with the arrow keys. Returns the next index, or null for other keys. */
const along = (e: KeyboardEvent, i: number, n: number): number | null =>
  (
    {
      ArrowRight: (i + 1) % n,
      ArrowDown: (i + 1) % n,
      ArrowLeft: (i - 1 + n) % n,
      ArrowUp: (i - 1 + n) % n,
      Home: 0,
      End: n - 1,
    } as Record<string, number>
  )[e.key] ?? null;
export interface Option<T extends string = string> {
  value: T;
  label: string;
  detail?: string;
  icon?: IconName;
  tip?: string;
}

/** Chooses one of a few, all visible. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  iconOnly = false,
}: {
  options: readonly Option<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  iconOnly?: boolean;
}) {
  const row = useRef<HTMLDivElement>(null);
  return (
    <div className="segmented" role="radiogroup" aria-label={label} ref={row}>
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          aria-label={o.label}
          data-tip={o.tip ?? (iconOnly ? o.label : undefined)}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            const n = along(e, i, options.length);
            if (n === null) return;
            e.preventDefault();
            e.stopPropagation();
            onChange(options[n]!.value);
            (row.current!.children[n] as HTMLElement).focus();
          }}
        >
          {o.icon && <Icon name={o.icon} />}
          {!iconOnly && o.label}
        </button>
      ))}
    </div>
  );
}
/** The same as cards, for a choice that needs explaining. */
export function Cards<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly Option<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  const id = useId();
  const row = useRef<HTMLDivElement>(null);
  return (
    <div className="choice" role="radiogroup" aria-label={label} ref={row}>
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          aria-label={o.label}
          aria-describedby={`${id}${o.value}`}
          tabIndex={o.value === value ? 0 : -1}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            const n = along(e, i, options.length);
            if (n === null) return;
            e.preventDefault();
            onChange(options[n]!.value);
            (row.current!.children[n] as HTMLElement).focus();
          }}
        >
          <i className="dot" />
          <span>
            <b>{o.label}</b>
            <small id={`${id}${o.value}`}>{o.detail}</small>
          </span>
        </button>
      ))}
    </div>
  );
}
export function Tabs<T extends string>({
  options,
  value,
  onChange,
  label,
  panel,
}: {
  options: readonly (Option<T> & { count?: number })[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  panel: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  return (
    <div className="tabs" role="tablist" aria-label={label} ref={row}>
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          aria-controls={panel}
          tabIndex={o.value === value ? 0 : -1}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            const n = along(e, i, options.length);
            if (n === null) return;
            e.preventDefault();
            onChange(options[n]!.value);
            (row.current!.children[n] as HTMLElement).focus();
          }}
        >
          {o.label}
          {o.count !== undefined && <em>{o.count}</em>}
        </button>
      ))}
    </div>
  );
}
const name = (s: string, i: number) => (
  // The pieces of one sentence never change places.
  // oxlint-disable-next-line react/no-array-index-key
  <Fragment key={i}>
    {'"'}
    <bdi>{s}</bdi>
    {'"'}
  </Fragment>
);
/**
 * A sentence of ours with names from a design in it. A name in another script keeps its own direction, and the
 * sentence around it its order: without this, a line that starts with such a name is laid out backwards.
 */
export function Named({ children }: { children: string }) {
  return <>{children.split(/"([^"]*)"/).map((s, i) => (i % 2 ? name(s, i) : s))}</>;
}

export function Disclosure({
  title,
  children,
  open = false,
  small = false,
  extra,
}: {
  title: ReactNode;
  children: ReactNode;
  open?: boolean;
  small?: boolean;
  extra?: ReactNode;
}) {
  const [on, set] = useState(open);
  const id = useId();
  return (
    <div className={`disclosure${small ? ' small' : ''}`}>
      <button type="button" aria-expanded={on} aria-controls={id} onClick={() => set(!on)}>
        <Icon name="right" size={14} />
        <span>{title}</span>
        {extra}
      </button>
      {on && (
        <div id={id} className="disclosure-body">
          {children}
        </div>
      )}
    </div>
  );
}

export type Lock = 'environment' | 'file' | undefined;
export const FIXED_BY = {
  environment: 'Set by an environment variable, so it cannot be changed here.',
  file: 'Set in trueframe.config.json, so it is changed there.',
};
export interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: string | undefined;
  /** What fixes the value, if it cannot be changed here. */
  locked?: Lock;
  hideLabel?: boolean;
}
const Hint = ({ id, hint, error, locked }: { id: string } & Omit<FieldProps, 'label'>) =>
  error ? (
    <p id={`${id}h`} className="field-error">
      <Icon name="warn" size={14} />
      {error}
    </p>
  ) : locked ? (
    <p id={`${id}h`} className="field-hint">
      <Icon name="lock" size={14} />
      {FIXED_BY[locked]}
    </p>
  ) : hint ? (
    <p id={`${id}h`} className="field-hint">
      {hint}
    </p>
  ) : null;
const about = (id: string, p: Omit<FieldProps, 'label'>) => (p.error || p.locked || p.hint ? `${id}h` : undefined);

export function TextField({
  value,
  onChange,
  placeholder,
  icon,
  secret = false,
  mono = false,
  onEnter,
  clear = false,
  ...f
}: FieldProps & {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string | undefined;
  icon?: IconName;
  secret?: boolean;
  mono?: boolean;
  onEnter?: () => void;
  clear?: boolean;
}) {
  const id = useId();
  const own = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState(false);
  return (
    <div className="field">
      {!f.hideLabel && <label htmlFor={id}>{f.label}</label>}
      <div className={`field-box${f.error ? ' bad' : ''}${f.locked ? ' off' : ''}`}>
        {icon && <Icon name={icon} />}
        <input
          ref={own}
          id={id}
          className={mono ? 'mono' : ''}
          type={secret && !shown ? 'password' : 'text'}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label={f.hideLabel ? f.label : undefined}
          aria-invalid={!!f.error || undefined}
          aria-describedby={about(id, f)}
          value={value}
          placeholder={placeholder}
          disabled={!!f.locked}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && onEnter) {
              e.preventDefault();
              onEnter();
            }
            if (e.key === 'Escape' && clear && value) {
              e.stopPropagation();
              onChange('');
            }
          }}
        />
        {clear && value && (
          <button
            type="button"
            className="inbox"
            aria-label="Clear"
            onClick={() => {
              onChange('');
              own.current?.focus();
            }}
          >
            <Icon name="cross" size={14} />
          </button>
        )}
        {secret && value && (
          <button
            type="button"
            className="inbox"
            aria-label={shown ? 'Hide' : 'Show'}
            aria-pressed={shown}
            onClick={() => setShown(!shown)}
          >
            <Icon name={shown ? 'hidden' : 'eye'} />
          </button>
        )}
      </div>
      <Hint id={id} {...f} />
    </div>
  );
}
const fit = (t: HTMLTextAreaElement | null) => {
  if (!t) return;
  t.style.height = 'auto';
  t.style.height = `${t.scrollHeight}px`;
};
/** Several lines in one's own words. As tall as what is written, up to a point. */
export function TextArea({
  value,
  onChange,
  placeholder,
  max,
  ...f
}: FieldProps & { value: string; onChange: (v: string) => void; placeholder?: string; max: number }) {
  const id = useId();
  const left = max - value.length;
  return (
    <div className="field">
      {!f.hideLabel && <label htmlFor={id}>{f.label}</label>}
      <div className={`field-box lines${f.error ? ' bad' : ''}${f.locked ? ' off' : ''}`}>
        <textarea
          ref={fit}
          id={id}
          rows={2}
          maxLength={max}
          dir="auto"
          aria-label={f.hideLabel ? f.label : undefined}
          aria-invalid={!!f.error || undefined}
          aria-describedby={about(id, f)}
          value={value}
          placeholder={placeholder}
          disabled={!!f.locked}
          onChange={(e) => {
            fit(e.target);
            onChange(e.target.value);
          }}
          onKeyDown={(e) => {
            // Enter is a new line here, so the form needs another way.
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        {left <= max / 5 && (
          <small className="left" aria-live="polite">
            {left} left
          </small>
        )}
      </div>
      <Hint id={id} {...f} />
    </div>
  );
}
export const SearchField = (p: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) => <TextField {...p} placeholder={p.placeholder ?? p.label} icon="search" hideLabel clear />;

/** What is wrong with a typed number, or nothing. */
export function numberError(
  v: string,
  o: { min?: number; max?: number; whole?: boolean; optional?: boolean },
): string | undefined {
  if (v.trim() === '') return o.optional ? undefined : 'Enter a number';
  const n = Number(v);
  if (!Number.isFinite(n)) return 'That is not a number';
  if (o.whole && !Number.isInteger(n)) return 'Use a whole number';
  if (o.min !== undefined && n < o.min) return `At least ${o.min}`;
  return o.max !== undefined && n > o.max ? `At most ${o.max}` : undefined;
}
export function NumberField({
  value,
  onChange,
  min,
  max,
  step = 1,
  placeholder,
  unit,
  ...f
}: FieldProps & {
  value: string;
  onChange: (v: string) => void;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  unit?: string;
}) {
  const id = useId();
  const by = (d: number) => {
    const from = value.trim() === '' || !Number.isFinite(Number(value)) ? Number(placeholder) || 0 : Number(value);
    const digits = Math.max(String(step).split('.')[1]?.length ?? 0, String(from).split('.')[1]?.length ?? 0);
    onChange(String(Number(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, from + d * step)).toFixed(digits))));
  };
  return (
    <div className="field">
      <label htmlFor={id}>{f.label}</label>
      <div className={`field-box number${f.error ? ' bad' : ''}${f.locked ? ' off' : ''}`}>
        <input
          id={id}
          role="spinbutton"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          placeholder={placeholder}
          disabled={!!f.locked}
          aria-valuenow={value.trim() && Number.isFinite(Number(value)) ? Number(value) : undefined}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-invalid={!!f.error || undefined}
          aria-describedby={about(id, f)}
          onChange={(e) => onChange(e.target.value.replace(',', '.'))}
          onKeyDown={(e) => {
            const d = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key];
            if (d) {
              e.preventDefault();
              by(e.shiftKey ? d * 10 : d);
            }
          }}
        />
        {unit && <span className="unit">{unit}</span>}
        <span className="steps">
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Less: ${f.label}`}
            disabled={!!f.locked}
            onClick={() => by(-1)}
          >
            <Icon name="minus" size={14} />
          </button>
          <button
            type="button"
            tabIndex={-1}
            aria-label={`More: ${f.label}`}
            disabled={!!f.locked}
            onClick={() => by(1)}
          >
            <Icon name="plus" size={14} />
          </button>
        </span>
      </div>
      <Hint id={id} {...f} />
    </div>
  );
}

function List({
  id,
  options,
  active,
  value,
  onPick,
  onActive,
  label,
}: {
  id: string;
  options: readonly Option[];
  active: number;
  value: string;
  onPick: (o: Option) => void;
  onActive: (i: number) => void;
  label: string;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return (
    <ul ref={list} id={id} role="listbox" aria-label={label}>
      {options.map((o, i) => (
        // The field that owns the list keeps the focus and handles the keys.
        // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
        <li
          key={o.value}
          id={`${id}-${i}`}
          role="option"
          aria-selected={o.value === value}
          className={i === active ? 'active' : ''}
          onPointerMove={() => {
            if (i !== active) onActive(i);
          }}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onPick(o)}
        >
          <span>
            <b dir="auto">{o.label}</b>
            {o.detail && <small>{o.detail}</small>}
          </span>
          {o.value === value && <Icon name="check" size={14} />}
        </li>
      ))}
    </ul>
  );
}
/** One of a list. Works like a system menu: arrows, Home, End, Enter, Escape and typing the first letters. */
export function Select<T extends string>({
  options,
  value,
  onChange,
  small = false,
  ...f
}: FieldProps & { options: readonly Option<T>[]; value: T; onChange: (v: T) => void; small?: boolean }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const typed = useRef({ text: '', at: 0 });
  const now = options.findIndex((o) => o.value === value);
  const show = () => {
    setActive(Math.max(0, now));
    setOpen(true);
  };
  const pick = (o: Option | undefined) => {
    if (o) onChange(o.value as T);
    setOpen(false);
    button.current?.focus();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Tab') {
      setOpen(false);
      return;
    }
    if (e.key === 'Escape') {
      if (open) {
        e.stopPropagation();
        e.preventDefault();
        setOpen(false);
      }
      return;
    }
    const to = {
      ArrowDown: Math.min(active + 1, options.length - 1),
      ArrowUp: Math.max(active - 1, 0),
      Home: 0,
      End: options.length - 1,
    }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      if (open) setActive(to);
      else show();
      return;
    }
    if (e.key === 'Enter' || (e.key === ' ' && !typed.current.text)) {
      e.preventDefault();
      if (open) pick(options[active]);
      else show();
      return;
    }
    if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
    typed.current = {
      text: (e.timeStamp - typed.current.at < 700 ? typed.current.text : '') + e.key.toLowerCase(),
      at: e.timeStamp,
    };
    setTimeout(() => {
      if (performance.now() - typed.current.at >= 700) typed.current.text = '';
    }, 720);
    const hit = options.findIndex((o) => o.label.toLowerCase().startsWith(typed.current.text));
    if (hit >= 0) {
      if (open) setActive(hit);
      else onChange(options[hit]!.value);
    }
  };
  return (
    <div className="field">
      {!f.hideLabel && (
        <span className="field-label" id={`${id}l`}>
          {f.label}
        </span>
      )}
      <button
        ref={button}
        type="button"
        role="combobox"
        className={`picker${small ? ' small' : ''}`}
        aria-label={f.hideLabel ? f.label : undefined}
        aria-labelledby={f.hideLabel ? undefined : `${id}l`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}o` : undefined}
        aria-activedescendant={open ? `${id}o-${active}` : undefined}
        aria-describedby={about(id, f)}
        disabled={!!f.locked}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={key}
      >
        <span>{options[now]?.label ?? value}</span>
        <Icon name="down" size={14} />
      </button>
      {open && (
        <Popover anchor={button} onClose={() => setOpen(false)}>
          <List
            id={`${id}o`}
            options={options}
            active={active}
            value={value}
            onPick={pick}
            onActive={setActive}
            label={f.label}
          />
        </Popover>
      )}
      <Hint id={id} {...f} />
    </div>
  );
}
/** Free text with suggestions. `named` shows the name of a chosen suggestion instead of its value. */
export function Combobox({
  value,
  onChange,
  options,
  placeholder,
  onEnter,
  named = false,
  icon,
  action,
  ...f
}: FieldProps & {
  value: string;
  onChange: (v: string) => void;
  options: readonly Option[];
  placeholder?: string;
  onEnter?: (v: string) => void;
  named?: boolean;
  icon?: IconName;
  /** A button inside the field, at its end. */
  action?: ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const chosen = options.find((o) => o.value === value);
  const shown = useMemo(() => {
    const q = value.trim().toLowerCase();
    return !q || chosen
      ? options
      : options.filter((o) => `${o.label} ${o.detail ?? ''} ${o.value}`.toLowerCase().includes(q));
  }, [options, value, chosen]);
  const list = open && shown.length > 0;
  const pick = (o: Option) => {
    onChange(o.value);
    setOpen(false);
    setActive(-1);
    onEnter?.(o.value);
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!shown.length) return;
      e.preventDefault();
      if (!list) {
        setOpen(true);
        setActive(0);
      } else setActive((active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
    }
    if (e.key === 'Escape' && list) {
      e.stopPropagation();
      setOpen(false);
      setActive(-1);
    }
    if (e.key === 'Tab') setOpen(false);
    if (e.key === 'Enter') {
      const o = list ? shown[active] : undefined;
      if (o) {
        e.preventDefault();
        pick(o);
      } else if (onEnter) {
        e.preventDefault();
        setOpen(false);
        onEnter(value);
      }
    }
  };
  return (
    <div className="field">
      {!f.hideLabel && <label htmlFor={id}>{f.label}</label>}
      <div ref={box} className={`field-box${f.error ? ' bad' : ''}${f.locked ? ' off' : ''}`}>
        {icon && <Icon name={icon} />}
        <input
          id={id}
          role="combobox"
          dir={named && chosen ? 'auto' : undefined}
          aria-label={f.hideLabel ? f.label : undefined}
          aria-expanded={list}
          aria-controls={list ? `${id}o` : undefined}
          aria-autocomplete="list"
          aria-activedescendant={list && active >= 0 ? `${id}o-${active}` : undefined}
          aria-invalid={!!f.error || undefined}
          aria-describedby={about(id, f)}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={placeholder}
          disabled={!!f.locked}
          value={named && chosen ? chosen.label : value}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={(e) => {
            if (named && chosen) e.target.select();
          }}
          onClick={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={key}
        />
        {value && (
          <button
            type="button"
            className="inbox"
            tabIndex={-1}
            aria-label={`Clear ${f.label}`}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              onChange('');
              box.current?.querySelector('input')?.focus();
            }}
          >
            <Icon name="cross" size={14} />
          </button>
        )}
        {action}
      </div>
      {list && (
        <Popover anchor={box} match onClose={() => setOpen(false)}>
          <List
            id={`${id}o`}
            options={shown}
            active={active}
            value={value}
            onPick={pick}
            onActive={setActive}
            label={`Suggestions: ${f.label}`}
          />
        </Popover>
      )}
      <Hint id={id} {...f} />
    </div>
  );
}
/** A list of short texts, one row each. */
export function ListField({
  items,
  onChange,
  add,
  placeholder,
  check,
  empty,
  pick,
  ...f
}: FieldProps & {
  items: string[];
  onChange: (v: string[]) => void;
  add: string;
  placeholder?: string;
  check?: (v: string) => string | undefined;
  empty: string;
  /** Asks for the next entry in a window of its own, instead of a field to type in. */
  pick?: () => Promise<string | null>;
}) {
  const id = useId();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string>();
  const put = () => {
    const v = draft.trim();
    if (!v) return;
    const e = items.includes(v) ? 'Already in the list' : check?.(v);
    setError(e);
    if (!e) {
      onChange([...items, v]);
      setDraft('');
    }
  };
  return (
    <div className="field">
      <span className="field-label">{f.label}</span>
      {items.length ? (
        <ul className="chosen">
          {items.map((v) => (
            <li key={v}>
              <code data-tip={v} data-tip-cut="">
                {v}
              </code>
              {!f.locked && (
                <Button
                  kind="ghost"
                  small
                  icon="cross"
                  tip={`Remove ${v}`}
                  onClick={() => onChange(items.filter((x) => x !== v))}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="field-hint">{empty}</p>
      )}
      {pick && !f.locked && (
        <div>
          <Button
            icon="plus"
            onClick={() =>
              void pick().then((v) => {
                if (v && !items.includes(v)) onChange([...items, v]);
              })
            }
          >
            {add}
          </Button>
        </div>
      )}
      {/* Leaving the field adds what was typed, so that saving does not lose it. */}
      {!pick && !f.locked && (
        <div
          className="add"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) put();
          }}
        >
          <TextField
            label={add}
            hideLabel
            value={draft}
            placeholder={placeholder}
            mono
            onChange={(v) => {
              setDraft(v);
              setError(undefined);
            }}
            onEnter={put}
            error={error}
          />
          <Button disabled={!draft.trim()} onClick={put}>
            Add
          </Button>
        </div>
      )}
      <Hint id={id} locked={f.locked} hint={f.hint} />
    </div>
  );
}
/** A field with a button, for the page that opens something. Give it a `key` of what is open, so that it follows. */
export function Opener({
  start,
  check,
  onOpen,
  button,
  browse,
  busy = false,
  ...field
}: {
  start: string;
  check: (v: string) => string | undefined;
  onOpen: (v: string) => void;
  button: string;
  /** Lets someone point at what to open. */
  browse?: (now: string) => Promise<string | null>;
  busy?: boolean;
  label: string;
  icon: IconName;
  placeholder: string;
  options: readonly Option[];
  named?: boolean;
}) {
  const [v, set] = useState(start);
  const [error, setError] = useState<string>();
  const open = (x = v) => {
    const e = check(x);
    setError(e);
    if (!e && !busy) onOpen(x.trim());
  };
  return (
    <form
      className="open"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        open();
      }}
    >
      <Combobox
        {...field}
        hideLabel
        value={v}
        error={error}
        onChange={(x) => {
          set(x);
          setError(undefined);
        }}
        onEnter={open}
        action={
          browse && (
            <Button
              small
              kind="ghost"
              onClick={() =>
                void browse(v).then((x) => {
                  if (!x) return;
                  set(x);
                  open(x);
                })
              }
            >
              Browse…
            </Button>
          )
        }
      />
      <Button kind={start ? undefined : 'primary'} type="submit" busy={busy}>
        {button}
      </Button>
    </form>
  );
}
