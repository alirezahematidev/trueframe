import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

import { Icon } from './icons.tsx';

/** A value that components can watch and anything can change. */
export function signal<T>(start: T) {
  let v = start;
  const all = new Set<() => void>();
  return {
    get: () => v,
    set: (n: T) => {
      v = n;
      for (const f of all) f();
    },
    use: () =>
      useSyncExternalStore(
        (f) => {
          all.add(f);
          return () => {
            all.delete(f);
          };
        },
        () => v,
      ),
  };
}

/** Something that floats next to `anchor`, above everything else and always inside the window. */
export function Popover({
  anchor,
  onClose,
  children,
  match = false,
  className = '',
}: {
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
  match?: boolean;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);
  const place = useEffectEvent(() => {
    const [a, b] = [anchor.current?.getBoundingClientRect(), box.current];
    if (!a || !b) return;
    // The field scrolled away, so its list goes too.
    if (a.bottom < 0 || a.top > innerHeight) {
      close();
      return;
    }
    b.style.minWidth = `${Math.min(a.width, innerWidth - 16)}px`;
    b.style.maxWidth = `${match ? Math.max(a.width, 240) : Math.min(420, innerWidth - 16)}px`;
    const [below, above] = [innerHeight - a.bottom - 12, a.top - 12];
    b.style.maxHeight = `${Math.min(320, Math.max(below, above))}px`;
    const h = b.offsetHeight;
    b.style.top = `${h <= below || below >= above ? a.bottom + 4 : a.top - h - 4}px`;
    b.style.left = `${Math.max(8, Math.min(a.left, innerWidth - b.offsetWidth - 8))}px`;
  });
  useLayoutEffect(() => place());
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) close();
    };
    const scroll = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) place();
    };
    addEventListener('pointerdown', down, true);
    addEventListener('scroll', scroll, true);
    addEventListener('resize', place);
    return () => {
      removeEventListener('pointerdown', down, true);
      removeEventListener('scroll', scroll, true);
      removeEventListener('resize', place);
    };
  }, [anchor]);
  return createPortal(
    <div ref={box} className={`popover ${className}`}>
      {children}
    </div>,
    document.body,
  );
}

interface Toast {
  id: number;
  text: string;
  tone: 'good' | 'bad';
}
const toasts = signal<Toast[]>([]);
let next = 0;
/** A short message that goes away by itself. Errors that need reading belong on the page instead. */
export function toast(text: string, tone: Toast['tone'] = 'good'): void {
  const id = next++;
  toasts.set([...toasts.get().slice(-2), { id, text, tone }]);
  setTimeout(() => toasts.set(toasts.get().filter((t) => t.id !== id)), tone === 'bad' ? 7000 : 3200);
}
export const Toasts = () =>
  createPortal(
    <div className="toasts" role="status">
      {toasts.use().map((t) => (
        <div key={t.id} className={`toast ${t.tone}`}>
          <Icon name={t.tone === 'good' ? 'check' : 'warn'} />
          {t.text}
        </div>
      ))}
    </div>,
    document.body,
  );

/** How many windows are open. Only the one on top answers to keys. */
let windows = 0;
/** A window over the page. Focus stays inside and returns to where it was. */
export function Dialog({
  title,
  children,
  actions,
  onClose,
  wide = false,
  className = '',
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
  wide?: boolean;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useEffectEvent(onClose);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const inside = () => [
      ...box.current!.querySelectorAll<HTMLElement>(
        'button:not(:disabled),a[href],input:not(:disabled),[tabindex="0"]',
      ),
    ];
    (box.current!.querySelector<HTMLElement>('[data-first]') ?? box.current!).focus();
    const level = ++windows;
    const key = (e: KeyboardEvent) => {
      if (level !== windows) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
      if (e.key !== 'Tab') return;
      const all = inside();
      const [first, last] = [all[0], all.at(-1)];
      if (
        !box.current!.contains(document.activeElement) ||
        (e.shiftKey
          ? document.activeElement === first || document.activeElement === box.current
          : document.activeElement === last)
      ) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    document.addEventListener('keydown', key, true);
    document.documentElement.classList.add('locked');
    return () => {
      document.removeEventListener('keydown', key, true);
      if (!--windows) document.documentElement.classList.remove('locked');
      before?.focus?.();
    };
  }, []);
  return createPortal(
    <div
      className="backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={box}
        className={`dialog ${wide ? 'wide' : ''} ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
      >
        <header>
          <h2 id={id}>{title}</h2>
          <button type="button" className="btn ghost only" aria-label="Close" onClick={onClose}>
            <Icon name="cross" />
          </button>
        </header>
        <div className="dialog-body">{children}</div>
        {actions && <footer>{actions}</footer>}
      </div>
    </div>,
    document.body,
  );
}

interface Question {
  title: string;
  body: ReactNode;
  action: string;
  danger?: boolean;
  cancel?: string;
  answer: (yes: boolean) => void;
}
const question = signal<Question | null>(null);
/** Asks before something that is hard to take back. */
export const ask = (q: Omit<Question, 'answer'>): Promise<boolean> =>
  new Promise((r) => {
    question.get()?.answer(false);
    question.set({
      ...q,
      answer: (yes) => {
        question.set(null);
        r(yes);
      },
    });
  });
export function Questions() {
  const q = question.use();
  return (
    q && (
      <Dialog
        title={q.title}
        onClose={() => q.answer(false)}
        actions={
          <>
            <button type="button" className="btn" data-first={q.danger || undefined} onClick={() => q.answer(false)}>
              {q.cancel ?? 'Cancel'}
            </button>
            <button
              type="button"
              className={`btn ${q.danger ? 'danger' : 'primary'}`}
              data-first={!q.danger || undefined}
              onClick={() => q.answer(true)}
            >
              {q.action}
            </button>
          </>
        }
      >
        {q.body}
      </Dialog>
    )
  );
}

/** Shows `data-tip` of whatever is pointed at or focused with the keyboard. With `data-tip-cut`, only when its text does not fit;
 * with `data-tip-rail`, only when the navigation shows icons alone. */
export function Tips() {
  const [tip, setTip] = useState<{ text: string; at: DOMRect } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer: number | undefined;
    let now: HTMLElement | null = null;
    const find = (e: Element | null | undefined) => e?.closest<HTMLElement>('[data-tip]') ?? null;
    const fits = (t: HTMLElement) =>
      ('tipCut' in t.dataset && t.scrollWidth <= t.clientWidth) ||
      ('tipRail' in t.dataset && (t.querySelector('span')?.offsetWidth ?? 0) > 1);
    const show = (t: HTMLElement | null, wait: number) => {
      if (t === now) return;
      now = t;
      clearTimeout(timer);
      setTip(null);
      if (t?.dataset['tip'] && !fits(t))
        timer = window.setTimeout(() => {
          if (t.isConnected) setTip({ text: t.dataset['tip']!, at: t.getBoundingClientRect() });
        }, wait);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || e.buttons) return;
      const on = e.target as Element;
      // A link that covers its whole row must not hide what the parts of the row have to say.
      show(
        on.classList.contains('cover')
          ? (find(document.elementsFromPoint(e.clientX, e.clientY).find((x) => x !== on && find(x))) ?? find(on))
          : find(on),
        350,
      );
    };
    const focus = (e: FocusEvent) => {
      const t = e.target as Element;
      if (t.matches(':focus-visible')) show(find(t), 0);
    };
    const hide = () => {
      clearTimeout(timer);
      setTip(null);
    };
    const leave = () => {
      hide();
      now = null;
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    const on: [keyof DocumentEventMap, (e: never) => void, boolean][] = [
      ['pointermove', move, false],
      ['focusin', focus, false],
      ['focusout', leave, false],
      ['pointerdown', hide, false],
      ['scroll', leave, true],
      ['keydown', key, false],
    ];
    for (const [name, f, capture] of on) document.addEventListener(name, f as EventListener, capture);
    return () => {
      clearTimeout(timer);
      for (const [name, f, capture] of on) document.removeEventListener(name, f as EventListener, capture);
    };
  }, []);
  useLayoutEffect(() => {
    const b = box.current;
    if (!b || !tip) return;
    const side = tip.at.width < 60 && tip.at.left < 60 && innerWidth > 900;
    b.style.left = `${side ? tip.at.right + 8 : Math.max(8, Math.min(tip.at.left + tip.at.width / 2 - b.offsetWidth / 2, innerWidth - b.offsetWidth - 8))}px`;
    b.style.top = `${side ? tip.at.top + tip.at.height / 2 - b.offsetHeight / 2 : tip.at.bottom + b.offsetHeight + 12 > innerHeight ? tip.at.top - b.offsetHeight - 6 : tip.at.bottom + 6}px`;
  }, [tip]);
  return (
    tip &&
    createPortal(
      <div ref={box} className="tooltip" aria-hidden="true">
        {tip.text}
      </div>,
      document.body,
    )
  );
}
