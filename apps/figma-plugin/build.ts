import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// The plugin is one script without imports, so removing its types is all it needs.
const at = (p: string) => new URL(p, import.meta.url);
mkdirSync(at('dist/'), { recursive: true });
writeFileSync(at('dist/code.js'), stripTypeScriptTypes(readFileSync(at('src/code.ts'), 'utf8')));
