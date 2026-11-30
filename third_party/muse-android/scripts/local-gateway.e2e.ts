// A Muse gateway on this computer with one test account and one Muse Web computer behind it,
// for trying the Android app on an emulator without the company gateway or anyone's Feishu.
//
//   pnpm run build:artifacts                                   (once, from the repository root)
//   pnpm exec vitest run --config third_party/muse-android/scripts/vitest.local-gateway.config.ts
//   adb reverse tcp:19611 tcp:19611
//
// It runs as a Vitest file because the Web scaffold it starts the computer with is Vitest
// code. It stays up for MUSE_LOCAL_GATEWAY_MINUTES (default 120) or until the file
// third_party/muse-android/.local-gateway-stop appears, then stops everything.
//
// Build the test APK with EXPO_PUBLIC_MUSE_ORIGIN=http://127.0.0.1:19611. The gateway has no
// Feishu, so the app's sign-in opens the gateway's password page: test account `tester`,
// password `test-password` (local only). The computer is the scaffold's isolated Muse Web
// profile in a temporary folder; it has no model key, so a Bot's reply fails with a key error,
// which still shows that the message went through.
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { cp, mkdtemp, rm, symlink } from 'node:fs/promises'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { it } from 'vitest'

const repository = fileURLToPath(new URL('../../../', import.meta.url))
const PORT = Number(process.env.MUSE_LOCAL_GATEWAY_PORT ?? 19611)
const base = `http://127.0.0.1:${PORT}`

it('serves the Android app a gateway and one computer until stopped', async () => {
  const { openStore } = await import(pathToFileURL(join(repository, 'services/muse-accounts/store.mjs')).href)
  const { createAccountServer } = await import(pathToFileURL(join(repository, 'services/muse-accounts/gateway.mjs')).href)
  const { applyBridgeDesktopCompatibility } = await import(pathToFileURL(join(repository, 'third_party/plugins/compatibility/bridge-desktop.mjs')).href)
  const { launchWebScaffold } = await import(pathToFileURL(join(repository, 'apps/web/tests/scaffold.ts')).href)

  const root = await mkdtemp(join(tmpdir(), 'muse-android-gateway-'))
  const stops: (() => Promise<unknown>)[] = [() => rm(root, { recursive: true, force: true })]

  // The computer's tunnel to the gateway, as Muse on a computer runs it (dsh-bridge).
  const plugin = join(root, 'plugin')
  await cp(join(repository, 'third_party/plugins/dsh-bridge'), plugin, { recursive: true })
  applyBridgeDesktopCompatibility(plugin)
  const wsPackage = createRequire(join(repository, 'services/muse-accounts/gateway.mjs')).resolve('ws/package.json')
  await symlink(dirname(dirname(wsPackage)), join(plugin, 'node_modules'), 'dir')
  const { createMuseDesktopTunnel } = await import(pathToFileURL(join(plugin, 'lib/muse-desktop-tunnel.mjs')).href)

  const store = await openStore(join(root, 'accounts.json'))
  await store.create('tester', 'test-password')
  const gateway = createAccountServer({ store, workspaceMode: 'desktop', publicOrigin: base })
  const listener = http.createServer()
  for (const event of ['request', 'upgrade', 'close'] as const) for (const handler of gateway.listeners(event)) listener.on(event, handler as (...args: unknown[]) => void)
  listener.listen(PORT, '127.0.0.1')
  await once(listener, 'listening')
  stops.unshift(() => new Promise(resolve => { listener.closeAllConnections(); listener.close(resolve) }))

  const signIn = await fetch(`${base}/login`, { method: 'POST', headers: { origin: base }, body: new URLSearchParams({ username: 'tester', password: 'test-password' }), redirect: 'manual' })
  const testerCookie = signIn.headers.get('set-cookie')?.split(';')[0]
  if (signIn.status !== 303 || testerCookie === undefined) throw new Error(`local gateway: test sign-in failed (${signIn.status})`)

  // Muse's Bot product: the DS Bot plugin from this checkout (run `npm ci` in third_party/plugins/ds-bot first).
  const computer = await launchWebScaffold({
    firstUse: true,
    profile: { packages: [{ dir: join(repository, 'third_party/plugins/ds-bot') }], bundles: ['ds-bot'] },
  })
  stops.unshift(() => computer.close())
  const exchange = await fetch(computer.authenticatedUrl, { redirect: 'manual' })
  const hostCookie = exchange.headers.get('set-cookie')?.split(';')[0]
  if (hostCookie === undefined) throw new Error('local gateway: the Muse Web computer did not sign the tunnel in')
  const tunnel = createMuseDesktopTunnel({
    serverUrl: `${base.replace('http:', 'ws:')}/api/desktop/connect`,
    headers: { cookie: testerCookie, origin: base },
    localHost: '127.0.0.1',
    localPort: Number(new URL(computer.baseUrl).port),
    loopbackCookie: hostCookie,
    deviceId: randomUUID(),
    chunkBytes: 32768,
    ackTimeoutMs: 5000,
    reconnectMaxIntervalMs: 1000,
    deviceName: '测试电脑',
    platform: 'darwin',
  })
  stops.unshift(() => tunnel.stop())
  await tunnel.start()

  console.log(`local gateway: ${base} (test account tester), computer 测试电脑 at ${computer.baseUrl}`)
  console.log('local gateway: run `adb reverse tcp:19611 tcp:19611` for the emulator; create third_party/muse-android/.local-gateway-stop to stop')

  const stopFile = join(repository, 'third_party/muse-android/.local-gateway-stop')
  const until = Date.now() + Number(process.env.MUSE_LOCAL_GATEWAY_MINUTES ?? 120) * 60_000
  while (Date.now() < until && !existsSync(stopFile)) await new Promise(resolve => setTimeout(resolve, 2000))
  for (const step of stops) await step().catch(() => undefined)
  await rm(stopFile, { force: true })
}, 24 * 60 * 60_000)
