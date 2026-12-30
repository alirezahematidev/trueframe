/** Whether this is shown in a panel of an editor. */
export const embedded = window.parent !== window;

/** What the page cannot do by itself in there. The panel knows these, and nothing else. */
export const askEditor = (m: { open: string } | { copy: string } | { paste: true }): void =>
  window.parent.postMessage(m, '*');

type Field = HTMLInputElement | HTMLTextAreaElement;
const field = (): Field | null => {
  const e = document.activeElement;
  return e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement ? e : null;
};
const chosen = (f: Field | null): string =>
  f
    ? f.type === 'password'
      ? ''
      : f.value.slice(f.selectionStart ?? 0, f.selectionEnd ?? 0)
    : (getSelection()?.toString() ?? '');

/** The editor takes the keys of the clipboard for its own window and does not know what is chosen in here. */
function onKey(e: KeyboardEvent): void {
  const mac = navigator.platform.startsWith('Mac');
  if (e.altKey || e.shiftKey || e.metaKey !== mac || e.ctrlKey === mac) return;
  const [key, f] = [e.key.toLowerCase(), field()];
  if (key === 'c' || key === 'x') {
    const text = chosen(f);
    if (!text) return;
    askEditor({ copy: text });
    if (key === 'x' && f) document.execCommand('delete');
  } else if (key === 'v' && f) askEditor({ paste: true });
  else if (key === 'a' && f) f.select();
  else return;
  e.preventDefault();
}
function onClick(e: MouseEvent): void {
  const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!a || a.origin === location.origin || !/^https?:$/.test(a.protocol)) return;
  e.preventDefault();
  askEditor({ open: a.href });
}
/** The theme of the editor stands for that of the system. A theme chosen here wins, as it does over the system's. */
function paint(theme: unknown): void {
  if (theme !== 'light' && theme !== 'dark') return;
  document.documentElement.dataset['editor'] = theme;
  sessionStorage.setItem('editor', theme);
}
if (embedded) {
  paint(/&theme=(\w+)/.exec(location.hash)?.[1] ?? sessionStorage.getItem('editor'));
  addEventListener('keydown', onKey);
  addEventListener('click', onClick);
  addEventListener('message', (e: MessageEvent<{ paste?: unknown; theme?: unknown }>) => {
    if (e.source !== window.parent) return;
    paint(e.data?.theme);
    // As if it was typed, so that the field hears of it and it can be undone.
    if (typeof e.data?.paste === 'string' && field()) document.execCommand('insertText', false, e.data.paste);
  });
}
