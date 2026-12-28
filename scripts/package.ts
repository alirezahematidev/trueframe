import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build } from 'vite';
import { corePackage } from '../packages/core-client/src/index.ts';

// Two npm packages in dist/: `pixelforge`, the same everywhere, and the Rust core for one kind of machine, which npm
// adds by itself. Nothing is published here; .github/workflows/release.yml does that, when you push a tag.
//   --portable     compile the core so that it runs on any machine of its kind (needs that Rust target)
//   --cores <dir>  take the cores of all machines from there, instead of compiling one
//   --check        install both in an empty app and use them from there
const { values: args } = parseArgs({ options: { portable: { type: 'boolean' }, cores: { type: 'string' }, check: { type: 'boolean' } } });
/** Machines a release is made for. On Linux without the C library of one distribution, so that it runs on all. */
const TARGETS: Record<string, string> = {
  'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin', 'linux-arm64': 'aarch64-unknown-linux-musl', 'linux-x64': 'x86_64-unknown-linux-musl',
};
const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const run = (cmd: string, a: string[], cwd = root) => execFileSync(cmd, a, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 64e6 });
interface Manifest { version: string; license?: string; dependencies?: Record<string, string>; [k: string]: unknown }
const manifest = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8')) as Manifest;
const own = manifest('package.json');
const { version } = own;
/** What the owner of the project says about it goes along. */
const about = Object.fromEntries(['license', 'author', 'repository', 'homepage', 'bugs', 'funding'].flatMap((k) => (own[k] ? [[k, own[k]]] : [])));
const licence = readdirSync(root).filter((f) => /^(LICEN[CS]E|NOTICE)/i.test(f));

function pack(dir: string, info: object): string {
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(info, null, 2)}\n`);
  for (const f of licence) cpSync(join(root, f), join(dir, f));
  const [made] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', dist], dir)) as { filename: string }[];
  const file = join(dist, made!.filename);
  console.log(`${file} (${(statSync(file).size / 1e6).toFixed(1)} MB)`);
  return file;
}
const empty = (name: string) => { const d = join(dist, name); rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); return d; };

/** Compiled into the core, whose licences ask to be passed on. */
function rustLicences(target: string): string {
  const used = new Set(run('cargo', ['tree', '-p', 'core-service', '-e', 'normal', '--prefix', 'none', '-f', '{p}', '--target', target]).split('\n').map((l) => l.trim().split(' ').slice(0, 2).join(' ')));
  const { packages } = JSON.parse(run('cargo', ['metadata', '--format-version', '1', '--filter-platform', target])) as { packages: { name: string; version: string; license: string | null; source: string | null; manifest_path: string }[] };
  const texts = new Map<string, string[]>();
  for (const p of packages.filter((x) => x.source && used.has(`${x.name} v${x.version}`))) {
    const dir = dirname(p.manifest_path);
    const files = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|unlicense)/i.test(f) && statSync(join(dir, f)).isFile());
    const text = files.map((f) => readFileSync(join(dir, f), 'utf8').trim()).join('\n\n') || 'The package comes without a text of its licence.';
    texts.set(text, [...(texts.get(text) ?? []), `${p.name} ${p.version} (${p.license ?? 'no licence given'})`]);
  }
  return `# Compiled into pixelforge-core\n\n${[...texts].map(([text, names]) => `## ${names.join(', ')}\n\n${text}\n`).join('\n')}`;
}
function packCore(): string {
  const [here, name] = [`${process.platform}-${process.arch}`, corePackage(process.platform, process.arch)];
  const target = TARGETS[here];
  if (args.portable && !target) throw new Error(`There is no release for ${here}`);
  run('cargo', ['build', '--release', '--locked', '-p', 'core-service', ...(args.portable ? ['--target', target!] : [])]);
  const exe = `pixelforge-core${process.platform === 'win32' ? '.exe' : ''}`;
  const dir = empty(name);
  cpSync(join(root, 'target', ...(args.portable ? [target!] : []), 'release', exe), join(dir, exe));
  chmodSync(join(dir, exe), 0o755);
  writeFileSync(join(dir, 'THIRD-PARTY.md'), rustLicences(target ?? /host: (\S+)/.exec(run('rustc', ['-vV']))![1]!));
  writeFileSync(join(dir, 'README.md'), `# ${name}\n\nThe compiled part of [pixelforge](https://www.npmjs.com/package/pixelforge) for ${here}. It is installed with it; there is no reason to add it yourself.\n`);
  return pack(dir, { name, version, description: `The compiled part of pixelforge for ${here}`, ...about, os: [process.platform], cpu: [process.arch] });
}

/** Used as published, so that they can be updated and keep their licences. Each version is the one tested here. */
const EXTERNAL = { '@anthropic-ai/sdk': 'integrations/llm', '@modelcontextprotocol/sdk': 'apps/mcp-server', 'oxc-parser': 'packages/project-analyzer', playwright: 'packages/browser-runner', zod: 'packages/platform' };
async function packMain(cores: string[]): Promise<string> {
  await Promise.all(['build:dashboard', 'build:plugin'].map((script) => promisify(execFile)('pnpm', [script], { cwd: root })));
  const out = empty('pixelforge');
  await build({
    root, configFile: false, logLevel: 'warn', publicDir: false,
    ssr: { noExternal: true, external: Object.keys(EXTERNAL) },
    build: { ssr: join(root, 'apps/cli/src/main.ts'), outDir: out, emptyOutDir: false, target: 'node24', minify: false, license: { fileName: 'THIRD-PARTY.md' }, rolldownOptions: { output: { entryFileNames: 'pixelforge.js', chunkFileNames: '[name]-[hash].js' } } },
  });
  chmodSync(join(out, 'pixelforge.js'), 0o755);
  cpSync(join(root, 'apps/dashboard/dist'), join(out, 'dashboard'), { recursive: true });
  for (const f of ['manifest.json', 'ui.html', 'dist/code.js']) cpSync(join(root, 'apps/figma-plugin', f), join(out, 'figma-plugin', f));
  for (const f of ['README.md', 'docs', 'schemas']) cpSync(join(root, f), join(out, f), { recursive: true });
  return pack(out, {
    name: 'pixelforge', version, type: 'module', description: 'Figma designs as facts, as code, and as a measured comparison with the running page',
    keywords: ['figma', 'design-to-code', 'visual-regression', 'visual-testing', 'screenshot', 'mcp', 'mcp-server', 'design-tokens', 'playwright'], ...about,
    bin: { pixelforge: 'pixelforge.js' }, engines: { node: '>=24' }, os: [...new Set([...Object.keys(TARGETS), ...cores].map((c) => c.split('-')[0]!))],
    dependencies: Object.fromEntries(Object.entries(EXTERNAL).map(([name, from]) => [name, manifest(`${from}/node_modules/${name}/package.json`).version])),
    optionalDependencies: Object.fromEntries(cores.map((c) => [`pixelforge-core-${c}`, version])),
  });
}

mkdirSync(dist, { recursive: true });
let core: string | undefined;
let cores = [`${process.platform}-${process.arch}`];
if (args.cores) {
  const dir = resolve(args.cores);
  const missing = Object.keys(TARGETS).filter((t) => !existsSync(join(dir, `pixelforge-core-${t}-${version}.tgz`)));
  if (missing.length) throw new Error(`${dir} has no core of version ${version} for ${missing.join(', ')}`);
  cores = Object.keys(TARGETS);
  core = join(dir, `${corePackage(process.platform, process.arch)}-${version}.tgz`);
} else core = packCore();
const main = await packMain(cores);
if (!licence.length || !own.license) console.warn('There is no licence: add a LICENSE file and "license" to package.json before publishing. Without one, nobody may use it.');

if (args.check) {
  // Vite's build sets it to "production", and npm leaves development dependencies out then.
  delete process.env['NODE_ENV'];
  const dir = mkdtempSync(join(tmpdir(), 'pixelforge-install-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"name":"app","private":true}');
    run('npm', ['install', '-D', '--no-audit', '--no-fund', '--loglevel=error', core, main], dir);
    const env = { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', PIXELFORGE_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PIXELFORGE_FIGMA_DESKTOP: 'off', npm_config_registry: 'http://127.0.0.1:9', npm_config_fetch_retries: '0' };
    // As its users do it. What is not installed must not be looked for elsewhere: npx asks the registry even with `--no`.
    const use = (...a: string[]) => { const r = spawnSync('npx', ['--no', '--', 'pixelforge', ...a], { cwd: dir, env, encoding: 'utf8' }); if (r.status) throw new Error(`pixelforge ${a.join(' ')} failed: ${r.stdout}${r.stderr}`); return r.stdout; };
    console.log(use('doctor'));
    console.log(use('init'));
    const { $schema } = JSON.parse(readFileSync(join(dir, 'pixelforge.config.json'), 'utf8')) as { $schema: string };
    if (!existsSync(join(dir, $schema))) throw new Error(`pixelforge.config.json names ${$schema}, which is not there`);
    const agent = async (more: Record<string, string>) => { const c = new Client({ name: 'check', version: '1' }); await c.connect(new StdioClientTransport({ command: 'npx', args: ['--no', '--', 'pixelforge', 'mcp'], cwd: dir, env: { ...env, ...more } })); return { c, tools: (await c.listTools()).tools }; };
    const [{ c, tools }, every] = await Promise.all([agent({}), agent({ PIXELFORGE_TOOLS: 'all' })]);
    // Goes through the parser, the browser and the core, which are the parts that can go missing.
    writeFileSync(join(dir, 'App.jsx'), 'export function Card() { return <p>Hi</p>; }');
    const project = await c.callTool({ name: 'project_get_conventions', arguments: {} });
    await Promise.all([c.close(), every.c.close()]);
    if (project.isError || !tools.length || tools.length > 20 || every.tools.length < 70) throw new Error(`The installed package does not work: ${JSON.stringify(project)}`);
    if (!existsSync(join(dir, '.pixelforge'))) throw new Error('Its data is not in .pixelforge');
    console.log(`Installed and used from ${dir}: ${tools.length} of ${every.tools.length} tools offered`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
