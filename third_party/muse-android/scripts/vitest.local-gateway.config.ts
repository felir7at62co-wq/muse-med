// Runs scripts/local-gateway.e2e.ts, the emulator's local gateway (see that file). Unlike the
// repository's Web lane it loads no .env: the test computer gets no model key.
import { fileURLToPath } from 'node:url'
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'
import { standardDecoratorPlugin, vitestExecArgv } from '../../../vitest.shared.ts'

export default defineConfig({
  root: fileURLToPath(new URL('../../../', import.meta.url)),
  plugins: [tsconfigPaths({ projects: ['./tsconfig.base.json'] }), standardDecoratorPlugin()],
  test: {
    execArgv: vitestExecArgv,
    include: ['third_party/muse-android/scripts/local-gateway.e2e.ts'],
    hookTimeout: 120_000,
    fileParallelism: false,
  },
})
