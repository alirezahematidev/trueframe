import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build } from 'vite';

// One installable file for this kind of machine: the TypeScript as one bundle, the Rust core, the dashboard and the
// Figma plugin. With --check it is installed in an empty folder and used from there.
const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'dist/pixelforge');
const run = (cmd: string, args: string[], cwd = root) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
const manifest = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8')) as { version: string; dependencies?: Record<string, string> };

/** Used as published, so that they can be updated and keep their licences. Each version is the one tested here. */
const EXTERNAL = { '@anthropic-ai/sdk': 'integrations/llm', '@modelcontextprotocol/sdk': 'apps/mcp-server', 'oxc-parser': 'packages/project-analyzer', playwright: 'packages/browser-runner', zod: 'packages/platform' };

await Promise.all(['build:core', 'build:dashboard', 'build:plugin'].map((script) => promisify(execFile)('pnpm', [script], { cwd: root })));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  root, configFile: false, logLevel: 'warn', publicDir: false,
  ssr: { noExternal: true, external: Object.keys(EXTERNAL) },
  build: { ssr: join(root, 'apps/cli/src/main.ts'), outDir: out, emptyOutDir: false, target: 'node24', minify: false, rolldownOptions: { output: { entryFileNames: 'pixelforge.js', chunkFileNames: '[name]-[hash].js' } } },
});
chmodSync(join(out, 'pixelforge.js'), 0o755);
cpSync(join(root, 'target/release/pixelforge-core'), join(out, 'pixelforge-core'));
cpSync(join(root, 'apps/dashboard/dist'), join(out, 'dashboard'), { recursive: true });
for (const f of ['manifest.json', 'ui.html', 'dist/code.js']) cpSync(join(root, 'apps/figma-plugin', f), join(out, 'figma-plugin', f));
for (const f of ['README.md', 'docs', 'schemas']) if (existsSync(join(root, f))) cpSync(join(root, f), join(out, f), { recursive: true });
const { version } = manifest('package.json');
writeFileSync(join(out, 'package.json'), `${JSON.stringify({
  name: 'pixelforge', version, private: true, type: 'module', description: 'Figma designs as facts, as code, and as a measured comparison', bin: { pixelforge: 'pixelforge.js' }, engines: { node: '>=24' },
  // The core is compiled for one kind of machine.
  os: [process.platform], cpu: [process.arch],
  dependencies: Object.fromEntries(Object.entries(EXTERNAL).map(([name, from]) => [name, manifest(`${from}/node_modules/${name}/package.json`).version])),
}, null, 2)}\n`);
const name = (JSON.parse(run('npm', ['pack', '--json', '--pack-destination', join(root, 'dist')], out)) as { filename: string }[])[0]!.filename;
const file = join(root, 'dist', `pixelforge-${version}-${process.platform}-${process.arch}.tgz`);
cpSync(join(root, 'dist', name), file);
if (join(root, 'dist', name) !== file) rmSync(join(root, 'dist', name));
console.log(`${file} (${(statSync(file).size / 1e6).toFixed(1)} MB)`);

if (process.argv.includes('--check')) {
  const dir = mkdtempSync(join(tmpdir(), 'pixelforge-install-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"private":true}');
    run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', file], dir);
    const bin = join(dir, 'node_modules/.bin/pixelforge');
    const env = { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', PIXELFORGE_DATA: join(dir, 'data'), PIXELFORGE_FIGMA_DESKTOP: 'off' };
    console.log(execFileSync(bin, ['doctor'], { cwd: dir, env, encoding: 'utf8' }));
    const c = new Client({ name: 'check', version: '1' });
    await c.connect(new StdioClientTransport({ command: bin, args: ['mcp'], cwd: dir, env }));
    const { tools } = await c.listTools();
    // Goes through the parser, the browser and the core, which are the parts that can go missing.
    writeFileSync(join(dir, 'App.jsx'), 'export function Card() { return <p>Hi</p>; }');
    const project = await c.callTool({ name: 'project_inspect', arguments: { project: dir } });
    await c.close();
    if (project.isError || tools.length < 55) throw new Error(`The installed package does not work: ${JSON.stringify(project)}`);
    console.log(`Installed and used from ${dir}: ${tools.length} tools`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
