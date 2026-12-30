import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

/** What the page asks of the editor. */
type Asks = { open: string } | { copy: string } | { paste: true };

/** The dashboard beside the code. There is one, whichever project it shows. */
export class Panel {
  #panel: vscode.WebviewPanel | undefined;
  /** The address of the dashboard in it. */
  #shows = '';
  readonly #icon: vscode.Uri;
  constructor(icon: vscode.Uri) { this.#icon = icon; }

  get open(): boolean { return !!this.#panel; }
  /** `to`: the page to open, or the one that is open already. The keyboard stays with whoever has it, unless `focus`. */
  show(d: { url: string; loginUrl: string }, to: string | null, focus: boolean): void {
    if (this.#panel && this.#shows === d.url) {
      this.#panel.reveal(undefined, !focus);
      if (to) void this.#panel.webview.postMessage({ go: `${d.url}/#${to}` });
      return;
    }
    const p = this.#panel ??= this.#make(focus);
    this.#shows = d.url;
    p.webview.html = html(d.url, d.loginUrl, to);
    p.reveal(undefined, !focus);
  }
  /** Its dashboard has stopped, so there is nothing to show. */
  gone(url: string): void { if (this.#shows === url) this.#panel?.dispose(); }

  #make(focus: boolean): vscode.WebviewPanel {
    const p = vscode.window.createWebviewPanel('trueframe.dashboard', 'Trueframe', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: !focus }, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
    p.iconPath = this.#icon;
    p.onDidDispose(() => { this.#panel = undefined; this.#shows = ''; });
    p.webview.onDidReceiveMessage(async (m: Asks) => {
      // Links of a design lead anywhere. Only web pages are opened, and the editor asks first where it does not know them.
      if ('open' in m && /^https?:\/\//.test(m.open)) await vscode.env.openExternal(vscode.Uri.parse(m.open));
      else if ('copy' in m) await vscode.env.clipboard.writeText(m.copy);
      else if ('paste' in m) await p.webview.postMessage({ paste: await vscode.env.clipboard.readText() });
    });
    return p;
  }
}

function html(origin: string, login: string, to: string | null): string {
  const nonce = randomBytes(16).toString('base64');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="content-security-policy" content="default-src 'none'; frame-src ${origin}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">html, body { height: 100%; margin: 0; padding: 0; overflow: hidden } iframe { display: block; width: 100%; height: 100%; border: 0 }</style>
</head>
<body>
<iframe title="Trueframe dashboard"></iframe>
<script nonce="${nonce}">
const editor = acquireVsCodeApi();
const frame = document.querySelector('iframe');
const origin = ${JSON.stringify(origin)};
const theme = () => (document.body.classList.contains('vscode-light') || document.body.classList.contains('vscode-high-contrast-light') ? 'light' : 'dark');
frame.src = ${JSON.stringify(login)} + '&theme=' + theme() + ${JSON.stringify(to ? `&to=${to}` : '')};
new MutationObserver(() => frame.contentWindow.postMessage({ theme: theme() }, origin)).observe(document.body, { attributeFilter: ['class'] });
addEventListener('message', (e) => {
  if (e.source === frame.contentWindow) { if (e.origin === origin) editor.postMessage(e.data); return; }
  if (e.data.go) frame.src = e.data.go;
  else if (typeof e.data.paste === 'string') frame.contentWindow.postMessage({ paste: e.data.paste }, origin);
});
addEventListener('focus', () => frame.focus());
</script>
</body>
</html>`;
}
