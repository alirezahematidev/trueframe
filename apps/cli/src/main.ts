#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PixelForgeError } from '@pixelforge/shared-types';

const HELP = `pixelforge <command>

  mcp                            Serve the tools to a coding agent over stdin and stdout
  dashboard [--port 4777]        Open the dashboard on this machine
  run <figma link> <project>     Build a frame in a project, check it against Figma and correct it
      --allow write,run          What it may do; without this it only says what it needs
      --url <address>            Check and correct a page that exists, instead of writing a component
      --name, --directory, --max-iterations, --json
  test [project]                 Compare the project's pages with their approved pictures
      --only home,cart           Only these pages
      --approve                  Make the pictures of the last run the new baselines
      --json
  doctor                         Check that everything it needs is there

Exit codes of run: 0 matches the design, 1 does not or could not be verified, 2 failed.
Exit codes of test: 0 nothing changed, 1 something changed or has no baseline, 2 could not run.`;

/** Beside the sources, a \`.env\` holds what the user does not want to type each time. Real variables win. */
const own = fileURLToPath(new URL('../../../.env', import.meta.url));
const fromSources = import.meta.url.endsWith('/apps/cli/src/main.ts');
if (fromSources && existsSync(own)) process.loadEnvFile(own);

const onStop = (f: () => Promise<unknown>) => {
  let closing = false;
  const stop = () => { if (closing) return; closing = true; void f().finally(() => process.exit()); };
  process.on('SIGINT', stop).on('SIGTERM', stop);
};

async function dashboard(port: string | undefined) {
  const [{ createPlatform, loadConfig }, { DEFAULT_PORT, startApi }] = await Promise.all([import('@pixelforge/platform'), import('@pixelforge/api')]);
  const n = Number(port ?? DEFAULT_PORT);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new PixelForgeError('bad_request', `${port} is not a port`);
  const platform = createPlatform(loadConfig());
  const api = await startApi(platform, { port: n }).catch(async (e: unknown) => { await platform.close(); throw e; });
  console.log(`PixelForge dashboard\n\n  ${api.loginUrl}\n\nThis link signs you in, so keep it to yourself. Stop with Ctrl+C.`);
  onStop(async () => { await api.close(); await platform.close(); });
}

async function run(args: string[]): Promise<number> {
  const { values: v, positionals: [design, project] } = parseArgs({ args, allowPositionals: true, options: { allow: { type: 'string' }, url: { type: 'string' }, name: { type: 'string' }, directory: { type: 'string' }, 'max-iterations': { type: 'string' }, json: { type: 'boolean' } } });
  if (!design || !project) throw new PixelForgeError('bad_request', 'Give a Figma link and a project folder', 'pixelforge run <figma link> <project>');
  if (v.allow !== undefined) process.env['PIXELFORGE_PERMISSIONS'] = v.allow;
  // Naming a folder on the command line is the permission to use it.
  process.env['PIXELFORGE_PROJECT_ROOTS'] = project;
  const [{ createPlatform, loadConfig }, { describeRun }] = await Promise.all([import('@pixelforge/platform'), import('@pixelforge/agent-workflows')]);
  const p = createPlatform(loadConfig());
  try {
    const r = await p.tools.get('implementation_run_workflow')!.run({ design, project, waitSeconds: 0, ...(v.url ? { mode: 'existing', url: v.url } : {}), ...(v.name ? { name: v.name } : {}), ...(v.directory ? { directory: v.directory } : {}), ...(v['max-iterations'] ? { maxIterations: Number(v['max-iterations']) } : {}) });
    const first = JSON.parse(r.content[0]?.type === 'text' ? r.content[0].text : '{}') as { runId: string; error?: { code: string; message: string; hint?: string } };
    if (r.isError && first.error) throw new PixelForgeError(first.error.code, first.error.message, first.error.code === 'permission_required' ? 'Add --allow write,run' : first.error.hint);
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
      for (const u of d.unfixed) console.log(`  ${u.severity.padEnd(7)}${u.suggestion} (${u.reason})`);
      for (const a of d.approvals.filter((x) => x.status === 'pending')) console.log(`  decide ${a.title}`);
      if (d.approvals.some((a) => a.status === 'pending')) console.log('Decide in the dashboard: pixelforge dashboard');
      if (d.error) console.log(d.error);
    }
    return d.status === 'failed' ? 2 : d.verdict === 'pass' ? 0 : 1;
  } finally { await p.close(); }
}

async function test(args: string[]): Promise<number> {
  const { values: v, positionals: [project = '.'] } = parseArgs({ args, allowPositionals: true, options: { only: { type: 'string' }, approve: { type: 'boolean' }, json: { type: 'boolean' } } });
  const { approvePageTests, runPageTests } = await import('@pixelforge/agent-workflows');
  const only = v.only?.split(',').map((s) => s.trim()).filter(Boolean);
  if (v.approve) {
    if (process.env['CI'] && process.env['CI'] !== 'false') throw new PixelForgeError('not_in_ci', 'Baselines are not approved in CI', 'Approve them on your machine and commit them, so that someone reviews them.');
    const done = approvePageTests({ project, only });
    if (v.json) console.log(JSON.stringify(done, null, 2));
    else console.log(done.length ? `${done.map((d) => `${d.action.padEnd(9)}${d.file}`).join('\n')}\n\nCommit these files to use them.` : 'Nothing to approve: the last run found no change.');
    return 0;
  }
  const label = { pass: 'same', fail: 'changed', new: 'new', error: 'error' };
  // Only whoever starts the test may let it leave this machine, not the tested project.
  const allowedHosts = (process.env['PIXELFORGE_ALLOWED_HOSTS'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const stop = new AbortController();
  process.on('SIGINT', () => stop.abort()).on('SIGTERM', () => stop.abort());
  const r = await runPageTests({ project, only, allowedHosts, signal: stop.signal, onResult: (x) => { if (!v.json) console.log(`${label[x.status].padEnd(9)}${x.name} ${x.size}${x.message ? `: ${x.message}` : ''}`); } });
  if (v.json) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`\n${r.results.filter((x) => x.status === 'pass').length} of ${r.results.length} are the same as their baseline\nPictures: ${r.report}`);
    if (r.results.some((x) => x.status === 'fail' || x.status === 'new')) console.log('If the pictures are right: pixelforge test --approve');
  }
  return r.passed ? 0 : 1;
}

async function doctor(): Promise<number> {
  const [{ loadConfig }, { CoreClient, findCoreBinary }, { chromium }, { DASHBOARD }] = await Promise.all([import('@pixelforge/platform'), import('@pixelforge/core-client'), import('playwright'), import('@pixelforge/api')]);
  let bad = 0;
  const check = async (name: string, f: () => unknown, needed = true) => {
    try { console.log(`ok       ${name}: ${String(await f())}`); } catch (e) {
      if (needed) bad++;
      console.log(`${needed ? 'missing ' : 'optional'} ${name}: ${(e as Error).message.split('\n')[0]}${e instanceof PixelForgeError && e.hint ? ` ${e.hint}` : ''}`);
    }
  };
  const lacks = (what: string, hint?: string): never => { throw new PixelForgeError('missing', what, hint); };
  await check('Node', () => (Number(process.versions.node.split('.')[0]) >= 24 ? process.versions.node : lacks(`${process.versions.node} is too old`, 'Version 24 or newer is needed.')));
  await check('Core', async () => { const c = new CoreClient(); try { await c.call('ping'); return findCoreBinary(); } finally { c.close(); } });
  await check('Browser', async () => { const b = await chromium.launch().catch(() => lacks('Chromium is not installed', 'Run `npx playwright install --only-shell chromium`.')); const v = b.version(); await b.close(); return `Chromium ${v}`; });
  const config = loadConfig();
  await check('Data folder', () => config.dataDir);
  await check('Dashboard', () => (existsSync(`${DASHBOARD}index.html`) ? 'built' : lacks('not built', 'Run `pnpm build:dashboard`.')), false);
  await check('Figma token', () => (config.figmaToken ? 'set, not checked with Figma' : lacks('not set', 'Without it only the Figma plugin or desktop app can supply designs.')), false);
  await check('Figma desktop app', async () => { if (!config.desktopUrl) lacks('switched off'); await fetch(config.desktopUrl!, { signal: AbortSignal.timeout(1500) }).catch(() => lacks('its MCP server does not answer', 'Turn it on in Figma if you want to use it.')); return 'answers'; }, false);
  await check('Language model', () => (!config.settings.llm.enabled ? lacks('switched off', 'PixelForge works without one.') : config.anthropicApiKey ? config.settings.llm.model : lacks('on, but no API key is set')), false);
  console.log(`         Project folders: ${config.projectRoots.join(', ')}\n         Permissions: ${[...config.permissions].join(', ') || 'none; it reads and compares only'}`);
  return bad ? 1 : 0;
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'mcp') await import('@pixelforge/mcp-server');
  else if (command === 'dashboard') await dashboard(parseArgs({ args: rest, options: { port: { type: 'string' } } }).values.port);
  else if (command === 'run') process.exitCode = await run(rest);
  else if (command === 'test') process.exitCode = await test(rest);
  else if (command === 'doctor') process.exitCode = await doctor();
  else { console.log(HELP); process.exitCode = command === undefined || ['help', '--help', '-h'].includes(command) ? 0 : 2; }
} catch (e) {
  const usage = (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
  console.error(e instanceof PixelForgeError ? `${e.message}${e.hint ? `\n${e.hint}` : ''}` : usage ? `${(e as Error).message}\n\n${HELP}` : e);
  process.exitCode = 2;
}
