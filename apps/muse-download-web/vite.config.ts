/** Build the Muse download page as static files that the console serves under /console/download/. */
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/console/download/',
  esbuild: { jsx: 'automatic' },
  build: { outDir: fileURLToPath(new URL('../../tmp/muse-download-web', import.meta.url)), emptyOutDir: true },
})
