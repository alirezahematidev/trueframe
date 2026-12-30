#!/usr/bin/env node
import { existsSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { Config } from '@trueframe/platform';
import type { Connection } from '@trueframe/platform/agents';
import { TrueframeError } from '@trueframe/shared-types';

const HELP = `trueframe <command>

  init                           Set Trueframe up in this app: its settings file, its folder and Claude Code
  dashboard [--port 4777]        Open the dashboard, and connect the agents that work in this app
  mcp                            Serve the tools to a coding agent over stdin and stdout
  connect [--print]              Add Trueframe to the app's .mcp.json, or show the entry for other agents
  run <figma link> <project>     Build a frame in a project, check it against Figma and correct it
      --allow write,run          What it may do; without this it only says what it needs
      --url <address>            Check and correct a page that exists, instead of writing a component
      --name, --directory, --max-iterations, --json
  test [project]                 Compare the project's pages with their approved pictures
      --only home,cart           Only these pages
      --approve                  Make the pictures of the last run the new baselines
      --json
  token                          Keep a Figma token for all your apps. It is read from stdin.
  doctor [--json]                Check that everything it needs is there

Exit codes of run: 0 matches the design, 1 does not or could not be verified, 2 failed.
Exit codes of test: 0 nothing changed, 1 something changed or has no baseline, 2 could not run.`;

/** Beside the sources, a \`.env\` holds what the user does not want to type each time. Real variables win. */
const own = fileURLToPath(new URL('../../../.env', import.meta.url));
const fromSources = import.meta.url.endsWith('/apps/cli/src/main.ts');
if (fromSources && existsSync(own)) process.loadEnvFile(own);

/** An editor can run this without Node. What is started from here must not be told to act as Node, too. */
delete process.env['ELECTRON_RUN_AS_NODE'];

const onStop = (f: () => Promise<unknown>) => {
  let closing = false;
  const stop = () => { if (closing) return; closing = true; void f().finally(() => process.exit()); };
  process.on('SIGINT', stop).on('SIGTERM', stop);
  // An editor that crashes cannot stop what it started.
  process.on('disconnect', stop);
};

/** How to call this again. A command installed in an app is only found through npx. */
const me = process.env['npm_command'] === 'exec' ? 'npx trueframe' : 'trueframe';
const near = (path: string) => { const r = relative(process.cwd(), path); return r && !r.startsWith('..') ? r : path; };
/** What to tell about Claude Code, or nothing if there is nothing to do. */
function sayConnection(c: Connection): string[] {
  switch (c.state) {
    case 'added': return [`Claude Code: Trueframe was added to ${near(c.file)}. Start Claude Code in this app and approve it once.`];
    case 'unreadable': return [`Claude Code: ${near(c.file)} is not valid, so it was left as it is. Correct it, then run: ${me} connect`];
    case 'not-installed': return [`Claude Code: Trueframe is not installed in this app, so it was not added to .mcp.json. Run \`npm install -D trueframe\`, or \`${me} connect --print\` for another way.`];
    default: return [];
  }
}

/** With `editor`, it is shown in a panel. Whoever started it gets the address, and connects the agents. */
async function dashboard(port: string | undefined, editor = false) {
  const [{ connectAgents, createPlatform, homeOf, knownProjects, loadConfig, reconnectAgents }, { startApi }] = await Promise.all([import('@trueframe/platform'), import('@trueframe/api')]);
  // Outside of an app, it opens the one that was chosen last.
  const here = loadConfig(process.env, process.cwd(), { adopt: true });
  const last = here.root ? undefined : knownProjects(homeOf(process.env))[0]?.root;
  const config = last === undefined ? here : here.forProject(last);
  const n = port === undefined ? config.port : Number(port);
  if (n !== undefined && (!Number.isInteger(n) || n < 0 || n > 65535)) throw new TrueframeError('bad_request', `${port} is not a port`);
  const platform = createPlatform(config);
  const api = await startApi(platform, { ...(n === undefined ? {} : { port: n }), embed: editor })
    // Another window can have the port of the app. A panel is as good with the next one.
    .catch((e: unknown) => { if (editor && e instanceof TrueframeError && e.code === 'port_in_use') return startApi(platform, { embed: editor }); throw e; })
    .catch(async (e: unknown) => { await platform.close(); throw e; });
  onStop(async () => { await api.close(); await platform.close(); });
  if (editor) {
    // One that works here already has this app's data. Others began before the app had its folder.
    if (config.root && config.autoConnect) reconnectAgents(config, undefined, { strayed: true });
    process.send?.({ url: api.url, loginUrl: api.loginUrl, root: config.root });
    return;
  }
  const notes = config.root ? [`Project: ${near(config.root)}`, `Data: ${near(config.dataDir)}`] : ['Choose your project in the dashboard. What Trueframe stores about it goes into .trueframe in its folder.'];
  if (config.imported) notes.push('Your settings for this app were taken over from ~/.trueframe.');
  if (config.asks.length) notes.push(`${config.asks[0]!.from} asks to ${config.asks.map((a) => a.label).join(', ')}. Nothing of that holds until you allow it in the dashboard.`);
  // Agents must not keep someone from opening the dashboard.
  const { claude, agents, error } = connectAgents(config);
  if (claude) notes.push(...sayConnection(claude));
  if (agents.length) notes.push(`Reconnecting ${agents.map((a) => a.client ?? 'an agent').join(', ')} with these settings.`);
  if (error) notes.push(`Agents could not be connected: ${error}`);
  console.log(`Trueframe dashboard\n\n  ${api.loginUrl}\n\nThis link signs you in, so keep it to yourself. Stop with Ctrl+C.\n\n${notes.join('\n')}`);
}

/** What is still missing, and then what all of this is for. */
function sayNext(config: Config, missing: number): string {
  const steps = [
    ...(missing ? ['Get what is marked as missing above. Nothing works without it.'] : []),
    ...(config.figmaToken ? [] : [`Let it read Figma: ${me} dashboard, then Settings › Figma. Or set FIGMA_TOKEN.`]),
    'Start your app as usual, so that a result can be checked on the running page.',
    'In Claude Code, paste the Figma link of a feature and say what you want.\n     /mcp__trueframe__design <link> goes through every step.',
  ];
  return `Next:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`;
}

async function connect(print: boolean): Promise<number> {
  const { AS_NODE, connectClaude, findRoot, MCP_ENTRY } = await import('@trueframe/platform');
  const root = findRoot(process.cwd(), process.env, true) ?? process.cwd();
  if (print) {
    // Without a package in the app, only this very file is known to be Trueframe.
    const installed = existsSync(join(root, 'node_modules/trueframe/package.json'));
    const entry = installed ? MCP_ENTRY : { type: 'stdio', command: process.execPath, args: [fileURLToPath(import.meta.url), 'mcp'], ...(Object.keys(AS_NODE).length ? { env: AS_NODE } : {}) };
    console.log(JSON.stringify({ mcpServers: { trueframe: entry } }, null, 2));
    return 0;
  }
  const c = connectClaude(root, { write: true });
  console.log([...sayConnection(c), ...(c.state === 'present' ? [`Claude Code already knows Trueframe from ${near(c.file)}.`] : [])].join('\n'));
  return c.state === 'added' || c.state === 'present' ? 0 : 2;
}

async function init(): Promise<number> {
  const { CONFIG_FILE, findRoot, loadConfig } = await import('@trueframe/platform');
  const root = findRoot(process.cwd(), process.env, true) ?? process.cwd();
  const file = join(root, CONFIG_FILE);
  if (existsSync(file)) console.log(`${near(file)} is there already and stays as it is.`);
  else {
    const schema = existsSync(join(root, 'node_modules/trueframe/schemas/config.schema.json')) ? { $schema: './node_modules/trueframe/schemas/config.schema.json' } : {};
    writeFileSync(file, `${JSON.stringify({ ...schema, port: 4777 }, null, 2)}\n`);
    console.log(`${near(file)} was written. Every setting it can hold is described in its schema.`);
  }
  const config = loadConfig(process.env, root, { adopt: true });
  console.log(`${near(config.dataDir)} holds what Trueframe stores. Git leaves it out.\n`);
  if (config.autoConnect) await connect(false);
  console.log('');
  return doctor();
}

async function run(args: string[]): Promise<number> {
  const { values: v, positionals: [design, project] } = parseArgs({ args, allowPositionals: true, options: { allow: { type: 'string' }, url: { type: 'string' }, name: { type: 'string' }, directory: { type: 'string' }, 'max-iterations': { type: 'string' }, json: { type: 'boolean' } } });
  if (!design || !project) throw new TrueframeError('bad_request', 'Give a Figma link and a project folder', 'trueframe run <figma link> <project>');
  if (v.allow !== undefined) process.env['TRUEFRAME_PERMISSIONS'] = v.allow;
  // Naming a folder on the command line is the permission to use it.
  process.env['TRUEFRAME_PROJECT_ROOTS'] = project;
  const [{ createPlatform, loadConfig }, { describeRun }] = await Promise.all([import('@trueframe/platform'), import('@trueframe/agent-workflows')]);
  const p = createPlatform(loadConfig(process.env, project));
  try {
    const r = await p.tools.get('implementation_run_workflow')!.run({ design, project, waitSeconds: 0, ...(v.url ? { mode: 'existing', url: v.url } : {}), ...(v.name ? { name: v.name } : {}), ...(v.directory ? { directory: v.directory } : {}), ...(v['max-iterations'] ? { maxIterations: Number(v['max-iterations']) } : {}) });
    const first = JSON.parse(r.content[0]?.type === 'text' ? r.content[0].text : '{}') as { runId: string; error?: { code: string; message: string; hint?: string } };
    if (r.isError && first.error) throw new TrueframeError(first.error.code, first.error.message, first.error.code === 'permission_required' ? 'Add --allow write,run' : first.error.hint);
    onStop(() => p.close());
    let after = 0;
    for (;;) {
      await p.workflows.wait(first.runId, 500);
      const now = p.store.getRun(first.runId);
      for (const e of p.store.listEvents({ runId: first.runId, after, limit: 1000 })) { after = e.seq; if (!v.json) console.error(`${e.kind.padEnd(9)} ${e.message}${typeof e.data['hint'] === 'string' ? `\n${' '.repeat(10)}${e.data['hint']}` : ''}`); }
      if (now.status !== 'running') break;
    }
    const d = describeRun(p.store, first.runId);
    if (v.json) console.log(JSON.stringify(d, null, 2));
    else {
      console.log(`\n${d.verdict === 'pass' ? 'Matches the design' : d.verdict === 'fail' ? 'Does not match the design yet' : 'Not verified'}${d.visibleDifferencePercent === null ? '' : `: ${Number(d.visibleDifferencePercent).toFixed(2)}% of pixels visibly differ`}`);
      for (const u of d.unfixed) console.log(`  ${u.severity.padEnd(7)}${u.name ? `${u.name}: ` : ''}${u.suggestion} (${u.reason})`);
      for (const a of d.approvals.filter((x) => x.status === 'pending')) console.log(`  decide ${a.title}`);
      if (d.approvals.some((a) => a.status === 'pending')) console.log(`Decide in the dashboard: ${me} dashboard`);
      if (d.error) console.log(d.error);
    }
    return d.status === 'failed' ? 2 : d.verdict === 'pass' ? 0 : 1;
  } finally { await p.close(); }
}

async function test(args: string[]): Promise<number> {
  const { values: v, positionals: [project = '.'] } = parseArgs({ args, allowPositionals: true, options: { only: { type: 'string' }, approve: { type: 'boolean' }, json: { type: 'boolean' } } });
  const { approvePageTests, runPageTests } = await import('@trueframe/agent-workflows');
  const only = v.only?.split(',').map((s) => s.trim()).filter(Boolean);
  if (v.approve) {
    if (process.env['CI'] && process.env['CI'] !== 'false') throw new TrueframeError('not_in_ci', 'Baselines are not approved in CI', 'Approve them on your machine and commit them, so that someone reviews them.');
    const done = approvePageTests({ project, only });
    if (v.json) console.log(JSON.stringify(done, null, 2));
    else console.log(done.length ? `${done.map((d) => `${d.action.padEnd(9)}${d.file}`).join('\n')}\n\nCommit these files to use them.` : 'Nothing to approve: the last run found no change.');
    return 0;
  }
  const label = { pass: 'same', fail: 'changed', new: 'new', error: 'error' };
  // Only whoever starts the test may let it leave this machine, not the tested project.
  const allowedHosts = (process.env['TRUEFRAME_ALLOWED_HOSTS'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const stop = new AbortController();
  process.on('SIGINT', () => stop.abort()).on('SIGTERM', () => stop.abort());
  const r = await runPageTests({ project, only, allowedHosts, signal: stop.signal, onResult: (x) => { if (!v.json) console.log(`${label[x.status].padEnd(9)}${x.name} ${x.size}${x.message ? `: ${x.message}` : ''}`); } });
  if (v.json) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`\n${r.results.filter((x) => x.status === 'pass').length} of ${r.results.length} are the same as their baseline\nPictures: ${r.report}`);
    if (r.results.some((x) => x.status === 'fail' || x.status === 'new')) console.log(`If the pictures are right: ${me} test --approve`);
  }
  return r.passed ? 0 : 1;
}

async function token(): Promise<number> {
  const { loadConfig } = await import('@trueframe/platform');
  let given = '';
  if (process.stdin.isTTY) console.error('Paste the token and press Enter, then Ctrl+D.');
  for await (const c of process.stdin) given += String(c);
  given = given.trim();
  if (!/^[\x21-\x7e]{8,1000}$/.test(given)) throw new TrueframeError('bad_settings', 'That is not a token: it is a single line without spaces', 'trueframe token < file, or paste it.');
  loadConfig().forNone().setCredentials({ figmaToken: given });
  console.log('The token is kept in ~/.trueframe, where only you can read it.');
  return 0;
}

async function doctor(json = false): Promise<number> {
  const [{ connectClaude, loadConfig }, { CoreClient, findCoreBinary }, { chromium }, { DASHBOARD }] = await Promise.all([import('@trueframe/platform'), import('@trueframe/core-client'), import('playwright'), import('@trueframe/api')]);
  let bad = 0;
  const found: { name: string; state: 'ok' | 'missing' | 'optional'; says: string }[] = [];
  const check = async (name: string, f: () => unknown, needed = true) => {
    try { const says = String(await f()); found.push({ name, state: 'ok', says }); if (!json) console.log(`ok       ${name}: ${says}`); } catch (e) {
      if (needed) bad++;
      const says = `${(e as Error).message.split('\n')[0]}${e instanceof TrueframeError && e.hint ? ` ${e.hint}` : ''}`;
      found.push({ name, state: needed ? 'missing' : 'optional', says });
      if (!json) console.log(`${needed ? 'missing ' : 'optional'} ${name}: ${says}`);
    }
  };
  const lacks = (what: string, hint?: string): never => { throw new TrueframeError('missing', what, hint); };
  await check('Node', () => (Number(process.versions.node.split('.')[0]) >= 24 ? process.versions.node : lacks(`${process.versions.node} is too old`, 'Version 24 or newer is needed.')));
  await check('Core', async () => { const c = new CoreClient(); try { await c.call('ping'); return findCoreBinary(); } finally { c.close(); } });
  await check('Browser', async () => { const b = await chromium.launch().catch(() => lacks('Chromium is not installed', 'Run `npx playwright install --only-shell chromium`.')); const v = b.version(); await b.close(); return `Chromium ${v}`; });
  const config = loadConfig();
  await check('Data folder', () => config.dataDir);
  if (config.file && !json) console.log(`ok       Settings file: ${config.file}`);
  await check('Claude Code', () => {
    if (!config.app) lacks('not looked for outside of an app');
    const c = connectClaude(config.app!, { write: false });
    return c.state === 'present' ? `knows Trueframe from ${near(c.file)}` : lacks(c.state === 'unreadable' ? `${near(c.file)} is not valid` : 'does not know Trueframe here', c.state === 'not-installed' ? `\`npm install -D trueframe\` and then \`${me} connect\`, or \`${me} connect --print\` for another way.` : c.state === 'unreadable' ? 'Correct it.' : `Run \`${me} connect\`.`);
  }, false);
  await check('Dashboard', () => (existsSync(`${DASHBOARD}index.html`) ? 'built' : lacks('not built', 'Run `pnpm build:dashboard`.')), false);
  await check('Figma token', () => (config.figmaToken ? `set${{ environment: ' by FIGMA_TOKEN', app: ' for this app', person: ' for all your apps' }[config.keyFrom('figmaToken')!]}, not checked with Figma` : lacks('not set', 'Without it only the Figma plugin or desktop app can supply designs.')), false);
  await check('Figma desktop app', async () => { if (!config.desktopUrl) lacks('switched off'); await fetch(config.desktopUrl!, { signal: AbortSignal.timeout(1500) }).catch(() => lacks('its MCP server does not answer', 'Turn it on in Figma if you want to use it.')); return 'answers'; }, false);
  await check('Language model', () => (!config.settings.llm.enabled ? lacks('switched off', 'Trueframe works without one.') : config.anthropicApiKey ? config.settings.llm.model : lacks('on, but no API key is set')), false);
  if (json) { console.log(JSON.stringify(found)); return bad ? 1 : 0; }
  console.log(`         Project folders: ${config.projectRoots.join(', ')}\n         Permissions: ${[...config.permissions].join(', ') || 'none; it reads and compares only'}`);
  if (config.asks.length) console.log(`         Waiting for you to allow in the dashboard: ${config.asks.map((a) => a.label).join(', ')}`);
  console.log(`\n${sayNext(config, bad)}`);
  return bad ? 1 : 0;
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'init') process.exitCode = await init();
  else if (command === 'connect') process.exitCode = await connect(!!parseArgs({ args: rest, options: { print: { type: 'boolean' } } }).values.print);
  else if (command === 'mcp') await import('@trueframe/mcp-server');
  else if (command === 'dashboard') {
    const { port, editor } = parseArgs({ args: rest, options: { port: { type: 'string' }, editor: { type: 'boolean' } } }).values;
    await dashboard(port, editor);
  } else if (command === 'token') process.exitCode = await token();
  else if (command === 'run') process.exitCode = await run(rest);
  else if (command === 'test') process.exitCode = await test(rest);
  else if (command === 'doctor') process.exitCode = await doctor(parseArgs({ args: rest, options: { json: { type: 'boolean' } } }).values.json);
  else { console.log(HELP); process.exitCode = command === undefined || ['help', '--help', '-h'].includes(command) ? 0 : 2; }
} catch (e) {
  const usage = (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
  console.error(e instanceof TrueframeError ? `${e.message}${e.hint ? `\n${e.hint}` : ''}` : usage ? `${(e as Error).message}\n\n${HELP}` : e);
  process.exitCode = 2;
}
