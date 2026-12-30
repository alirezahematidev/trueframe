import { builtinModules } from 'node:module';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true, external: ['vscode'] },
  build: {
    ssr: true, outDir: 'dist', target: 'node22', minify: false, sourcemap: false,
    rolldownOptions: {
      input: { extension: 'src/extension.ts', uninstall: 'src/uninstall.ts' },
      external: ['vscode', ...builtinModules, /^node:/],
      output: { format: 'cjs', entryFileNames: '[name].cjs', chunkFileNames: '[name]-[hash].cjs' },
    },
  },
});
