import { mkdirSync, watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { listAgents, type Agent } from '@trueframe/platform/agents';
import { findClaude } from '@trueframe/platform/claude';
import { DATA_FOLDER, homeOf } from '@trueframe/platform/home';
import * as vscode from 'vscode';
import { addToClaude, knownToClaude, launcherOf, removeFromClaude, serversOf, writeLauncher, type Entry } from './claude.ts';
import { Panel } from './panel.ts';
import { finish, findRuntime, programs, startDashboard, type Dashboard, type Runtime } from './runtime.ts';

const settings = () => vscode.workspace.getConfiguration('trueframe');
const folders = () => (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
/** Cursor has its own way to be told about a server. */
interface Cursor { cursor?: { mcp?: { registerServer?(server: { name: string; server: Entry }): void } } }

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const log = vscode.window.createOutputChannel('Trueframe');
  const status = vscode.window.createStatusBarItem('trueframe', vscode.StatusBarAlignment.Right, 90);
  status.name = 'Trueframe';
  status.command = 'trueframe.openDashboard';
  status.text = '$(inspect) Trueframe';
  status.show();
  const app = new Extension(context, log, status);
  const on = (id: string, f: () => unknown) => vscode.commands.registerCommand(`trueframe.${id}`, async () => {
    try { await f(); } catch (e) { app.complain((e as Error).message); }
  });
  context.subscriptions.push(
    log, status, app,
    on('openDashboard', () => app.open(null, null, 'panel', true)),
    on('openInBrowser', () => app.open(null, null, 'browser', true)),
    on('setToken', () => app.setToken()),
    on('connect', () => app.connect(true)),
    on('copyConfig', () => app.copyConfig()),
    on('check', () => app.check(true)),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('trueframe.connectClaudeCode') || e.affectsConfiguration('trueframe.nodePath')) void app.begin(); }),
  );
  await app.begin();
}

class Extension implements vscode.Disposable {
  readonly #context: vscode.ExtensionContext;
  readonly #log: vscode.OutputChannel;
  readonly #status: vscode.StatusBarItem;
  readonly #home = homeOf(process.env);
  readonly #panel: Panel;
  /** By the folder they were started in. */
  readonly #dashboards = new Map<string, Promise<Dashboard>>();
  /** The one that was opened last, for commands that name none. */
  #last: string | null = null;
  #runtime: Runtime | null = null;
  #watcher: FSWatcher | undefined;
  #timer: NodeJS.Timeout | undefined;
  /** Work that was begun before, or is shown already. */
  readonly #seen = new Set<string>();
  #claude = 'Starting';
  #found = true;
  readonly #changed = new vscode.EventEmitter<void>();

  constructor(context: vscode.ExtensionContext, log: vscode.OutputChannel, status: vscode.StatusBarItem) {
    [this.#context, this.#log, this.#status] = [context, log, status];
    this.#panel = new Panel(vscode.Uri.joinPath(context.extensionUri, 'media/icon.svg'));
    context.subscriptions.push(this.#changed, vscode.lm.registerMcpServerDefinitionProvider('trueframe', {
      onDidChangeMcpServerDefinitions: this.#changed.event,
      provideMcpServerDefinitions: () => {
        if (!this.#runtime) return [];
        const { command, args, env } = this.#entry();
        const s = new vscode.McpStdioServerDefinition('Trueframe', command, args, env, String(context.extension.packageJSON.version));
        const [first] = folders();
        if (first) s.cwd = vscode.Uri.file(first);
        return [s];
      },
    }));
    // Whatever an agent does, it says so in its own file, whichever program started it.
    const seats = join(this.#home, 'agents');
    mkdirSync(seats, { recursive: true, mode: 0o700 });
    for (const a of this.#agents()) if (a.work) this.#seen.add(mark(a));
    this.#watcher = watch(seats, () => { this.#timer ??= setTimeout(() => { this.#timer = undefined; this.#look(); }, 100); });
    this.#watcher.on('error', (e) => this.#say(`Agents are not followed: ${e.message}`));
  }

  // ---- setting up ----
  /** Finds what it runs with, connects the agents, and says what is missing. */
  async begin(): Promise<void> {
    this.#runtime = await findRuntime(settings().get('nodePath', '').trim());
    this.#found = !!this.#runtime;
    if (!this.#runtime) {
      this.#show();
      const pick = await vscode.window.showErrorMessage('Trueframe needs Node 24, which this editor does not have. Update the editor, or name a Node 24 in the settings.', 'Open Settings');
      if (pick) await vscode.commands.executeCommand('workbench.action.openSettings', 'trueframe.nodePath');
      return;
    }
    this.#say(`Runs with ${this.#runtime.command}`);
    try { await this.connect(false); } catch (e) { this.#say(`Claude Code could not be connected: ${(e as Error).message}`); }
    this.#show();
    // Everything was there with this version, so nobody has to wait for a browser to start.
    if (this.#context.globalState.get('checked') !== this.#version) await this.check(false);
  }
  get #version(): string { return String(this.#context.extension.packageJSON.version); }
  #entry(): Entry { const { command, env } = this.#runtime!; return { command, args: [launcherOf(process.env), 'mcp'], env: { ...env, TRUEFRAME_ADOPT: '1' } }; }
  /** The one people use in a terminal, or the one inside its extension. */
  #claudeProgram(): string | null {
    const inside = vscode.extensions.getExtension('anthropic.claude-code')?.extensionPath;
    return findClaude() ?? (inside ? findClaude({ TRUEFRAME_CLAUDE: join(inside, 'resources/native-binary/claude') }) : null);
  }

  async connect(asked: boolean): Promise<void> {
    if (!this.#runtime) throw new Error('Trueframe needs Node 24 first');
    const { server } = programs(this.#context.extensionPath);
    writeLauncher(process.env, [server, ...serversOf(process.env)]);
    this.#changed.fire();
    const [first] = folders();
    const entry = this.#entry();
    (vscode as unknown as Cursor).cursor?.mcp?.registerServer?.({ name: 'trueframe', server: { ...entry, env: { ...entry.env, ...(first ? { TRUEFRAME_APP: first } : {}) } } });
    const claude = this.#claudeProgram();
    if (!claude) this.#claude = 'Claude Code was not found';
    else if (!settings().get('connectClaudeCode', true)) {
      if (await removeFromClaude(claude, process.env)) this.#say('Taken out of Claude Code');
      this.#claude = 'Not connected to Claude Code: turned off in the settings';
    } else {
      const added = await addToClaude(claude, entry, process.env);
      this.#claude = knownToClaude(process.env)?.by === 'other' ? 'Claude Code uses a Trueframe that you set up yourself' : 'Connected to Claude Code';
      if (added) {
        this.#say('Added to Claude Code');
        // Not waited for: what comes next does not depend on it.
        void vscode.window.showInformationMessage('Trueframe is connected. Start a new Claude Code conversation and paste a Figma link.');
      }
    }
    this.#show();
    if (asked) void vscode.window.showInformationMessage(`${this.#claude}. For any other agent, copy the MCP configuration.`, 'Copy').then((p) => (p ? this.copyConfig() : undefined));
  }
  async copyConfig(): Promise<void> {
    if (!this.#runtime) throw new Error('Trueframe needs Node 24 first');
    await vscode.env.clipboard.writeText(JSON.stringify({ mcpServers: { trueframe: { type: 'stdio', ...this.#entry() } } }, null, 2));
    void vscode.window.showInformationMessage('The MCP configuration was copied. Paste it into the settings of your agent.');
  }
  async setToken(): Promise<void> {
    if (!this.#runtime) throw new Error('Trueframe needs Node 24 first');
    const token = await vscode.window.showInputBox({
      title: 'Figma token', password: true, ignoreFocusOut: true, placeHolder: 'figd_…',
      prompt: 'In Figma: Settings › Security › Personal access tokens, with "File content: read". It stays on this computer.',
      validateInput: (v) => (/^[\x21-\x7e]{8,1000}$/.test(v.trim()) ? null : 'A token is a single line without spaces'),
    });
    if (!token) return;
    const { server } = programs(this.#context.extensionPath);
    const r = await finish(this.#runtime, [server, 'token'], { input: token.trim(), cwd: folders()[0] });
    if (r.code) throw new Error(r.err.trim() || 'The token could not be kept');
    void vscode.window.showInformationMessage('The Figma token is saved for all your projects.');
  }
  /** Looks for what is missing and offers to get it. */
  async check(asked: boolean): Promise<void> {
    if (!this.#runtime) throw new Error('Trueframe needs Node 24 first');
    const { server, playwright } = programs(this.#context.extensionPath);
    const r = await finish(this.#runtime, [server, 'doctor', '--json'], { cwd: folders()[0] });
    let found: { name: string; state: string; says: string }[];
    try { found = JSON.parse(r.out) as typeof found; } catch { throw new Error(`The setup could not be checked: ${r.err.trim() || r.out.trim() || `code ${r.code}`}`); }
    this.#say(found.map((f) => `${f.state.padEnd(8)} ${f.name}: ${f.says}`).join('\n'));
    const lacks = (name: string) => found.some((f) => f.name === name && f.state !== 'ok');
    const broken = found.find((f) => f.state === 'missing' && f.name !== 'Browser');
    if (broken) { this.complain(`${broken.name}: ${broken.says}`); return; }
    if (lacks('Browser')) {
      const pick = await vscode.window.showWarningMessage('Trueframe opens your pages in its own Chromium to measure them. It has to be downloaded once, about 100 MB.', 'Download');
      if (!pick) return;
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Trueframe: downloading Chromium' }, async (p) => {
        const d = await finish(this.#runtime!, [playwright, 'install', '--only-shell', 'chromium'], { log: (t) => { const n = /(\d+)% of/.exec(t); if (n) p.report({ message: `${n[1]}%` }); else this.#say(t.trim()); } });
        if (d.code) throw new Error(`Chromium could not be downloaded: ${d.err.trim().split('\n')[0]}`);
      });
    }
    await this.#context.globalState.update('checked', this.#version);
    if (lacks('Figma token')) {
      if (await vscode.window.showInformationMessage('Trueframe needs a Figma token to read designs.', 'Set Token')) await this.setToken();
    } else if (asked) void vscode.window.showInformationMessage('Everything that Trueframe needs is there.');
  }

  // ---- agents ----
  /** Those that work in a folder of this window. */
  #agents(): Agent[] {
    const all = folders().flatMap((root) => listAgents({ home: this.#home, root, dataDir: join(root, DATA_FOLDER) }));
    return all.filter((a, i) => all.findIndex((x) => x.id === a.id) === i);
  }
  #look(): void {
    const agents = this.#agents();
    this.#show(agents);
    const fresh = agents.filter((a) => a.work && !this.#seen.has(mark(a))).sort((a, b) => a.work!.at.localeCompare(b.work!.at));
    for (const a of fresh) this.#seen.add(mark(a));
    const newest = fresh.at(-1);
    const where = settings().get<'panel' | 'browser' | 'never'>('openDashboard', 'panel');
    if (!newest || where === 'never') return;
    const { run, root } = newest.work!;
    this.#say(`${newest.client ?? 'An agent'} began to work on a design in ${root ?? newest.cwd}`);
    void this.open(root, root ? `/runs/${encodeURIComponent(run)}` : null, where, false).catch((e: Error) => this.complain(e.message));
  }
  #show(agents = this.#agents()): void {
    const names = [...new Set(agents.map((a) => a.client ?? 'an agent'))];
    this.#status.tooltip = [this.#found ? this.#claude : 'Node 24 is missing', names.length ? `At work here: ${names.join(', ')}` : 'No agent is using it here right now', 'Click to open the dashboard'].filter(Boolean).join('\n');
    this.#status.backgroundColor = this.#found ? undefined : new vscode.ThemeColor('statusBarItem.warningBackground');
  }

  // ---- the dashboard ----
  async open(root: string | null, to: string | null, where: 'panel' | 'browser', focus: boolean): Promise<void> {
    const at = root ?? this.#last ?? this.#folder();
    const d = await this.#dashboard(at);
    this.#last = at;
    if (where === 'panel') this.#panel.show(d, to, focus);
    else await vscode.env.openExternal(vscode.Uri.parse(`${d.loginUrl}${to ? `&to=${to}` : ''}`));
  }
  /** The folder of the file that is open, or the first one. */
  #folder(): string {
    const file = vscode.window.activeTextEditor?.document.uri;
    return (file && vscode.workspace.getWorkspaceFolder(file)?.uri.fsPath) ?? folders()[0] ?? '';
  }
  #dashboard(at: string): Promise<Dashboard> {
    const known = this.#dashboards.get(at);
    if (known) return known;
    if (!this.#runtime) throw new Error('Trueframe needs Node 24 first');
    const claude = this.#claudeProgram();
    const started = startDashboard(this.#runtime, programs(this.#context.extensionPath).server, { cwd: at || undefined, env: claude ? { TRUEFRAME_CLAUDE: claude } : {}, log: (t) => this.#say(t.trimEnd()) });
    this.#dashboards.set(at, started);
    const drop = () => { if (this.#dashboards.get(at) === started) this.#dashboards.delete(at); };
    started.then((d) => { this.#say(`Dashboard of ${at || 'no project'}: ${d.url}`); void d.closed.then(() => { drop(); this.#panel.gone(d.url); }); }, drop);
    return started;
  }

  complain(message: string): void {
    this.#say(message);
    void vscode.window.showErrorMessage(`Trueframe: ${message}`, 'Show Log').then((p) => { if (p) this.#log.show(); });
  }
  #say(text: string): void { if (text) this.#log.appendLine(text); }
  dispose(): void {
    clearTimeout(this.#timer);
    this.#watcher?.close();
    for (const d of this.#dashboards.values()) void d.then((x) => x.close(), () => undefined);
  }
}
/** An agent can go on with something that was done, which begins it anew. */
const mark = (a: Agent) => `${a.work!.run} ${a.work!.at}`;
