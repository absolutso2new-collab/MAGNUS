import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
    build: { rolldownOptions: { input: { index: resolve('src/app/main/index.ts'), agent: resolve('src/app/agent/entry.ts') } } },
  },
  preload: {
    build: {
      rolldownOptions: {
        input: { index: resolve('src/app/preload/index.ts'), approval: resolve('src/app/preload/approval.ts'), access: resolve('src/app/preload/access.ts') },
        // a sandboxed preload must be CommonJS even though the package is "type": "module"
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    define: { __APP_VERSION__: JSON.stringify((JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }).version) },
    root: resolve('src/app/renderer'),
    plugins: [react()],
    build: {
      assetsInlineLimit: 0, // no data: URLs: the CSP does not allow them
      rolldownOptions: { input: { index: resolve('src/app/renderer/index.html'), approval: resolve('src/app/renderer/approval.html'), access: resolve('src/app/renderer/access.html') } },
    },
  },
});
