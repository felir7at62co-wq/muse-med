// A Muse gateway on this computer with one test account and one test computer behind it, for
// trying the Android app on an emulator without the company gateway or anyone's Feishu.
//
//   pnpm install                              (once, from the repository root: the gateway's packages)
//   node third_party/muse-android/scripts/local-gateway.ts
//   adb reverse tcp:19611 tcp:19611
//
// Build the test APK with MUSE_ORIGIN=http://127.0.0.1:19611 (scripts/build-apk.sh). The gateway
// has no Feishu, so the app's sign-in opens the gateway's password page: test account `tester`,
// password `test-password` (local only). The test computer, 「测试电脑」, is connected through the
// same tunnel Muse on a computer uses; it answers DS Bot's calls with the phone app's own demo
// team (mobile/src/team/demo.ts), so the app's screens fill without a model or a real team, and
// it streams a live feed the way DS Bot does. MUSE_LOCAL_GATEWAY_MONEY=1 adds a money card and MUSE_LOCAL_GATEWAY_CONSOLE=1
// answers the progress page's console reads. It stays up for MUSE_LOCAL_GATEWAY_MINUTES
// (default 120) or until the file third_party/muse-android/.local-gateway-stop appears.
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { cp, mkdtemp, rm, symlink } from 'node:fs/promises'
import http from 'node:http'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'

const repository = fileURLToPath(new URL('../../../', import.meta.url))
const PORT = Number(process.env.MUSE_LOCAL_GATEWAY_PORT ?? 19611)
const base = `http://127.0.0.1:${PORT}`

// The demo team is written as a React hook for the app; outside React its state lives in plain objects.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react') return { url: 'muse-stub:react', shortCircuit: true }
    if (specifier === './gate') return { url: 'muse-stub:gate', shortCircuit: true }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'muse-stub:react') return { format: 'module', shortCircuit: true, source: 'export const useMemo = make => make(); export const useRef = current => ({ current }); export const useState = value => [value, () => {}];' }
    if (url === 'muse-stub:gate') return { format: 'module', shortCircuit: true, source: 'export async function ensureUnlock() {}' }
    return nextLoad(url, context)
  },
})
const { demoLink } = await import(pathToFileURL(join(repository, 'third_party/muse-android/mobile/src/team/demo.ts')).href)
const demo = demoLink() as { team: { revision?: number; work?: { approvals?: Record<string, unknown>[] } }; call: (endpoint: string, payload: unknown) => Promise<unknown> }
const revisionOf = async () => Number(((await demo.call('state', {})) as { revision?: number }).revision ?? 0)
// MUSE_LOCAL_GATEWAY_MONEY=1: the demo team also holds a card that spends money in a Bot's own chat, as a Muse
// computer lists one (`money: true`), so the app's money card can be tried. The demo answers it like any approval.
if (process.env.MUSE_LOCAL_GATEWAY_MONEY === '1') {
  demo.team.work?.approvals?.push({
    id: 'a-money', sessionId: 's-coder', botId: 'b-coder', tool: 'video_generate', answerable: true, money: true, amount: { fen: 124_000 }, at: Date.now(),
    reason: '生成《误入婚房》第 1–20 集：312 个镜头，约 30 分钟，真人竖屏 720p。预计 ¥1,240，达到了确认门槛 ¥1,000。',
  })
}

// The test computer: POST api/bot answers as DS Bot does ({ ok, value } or { ok: false, error }),
// GET api/bot/feed streams `hello`, then `revision` whenever the demo team changes, and ends after
// 6 s as DS Bot's feed does.
const computer = http.createServer(async (request, response) => {
  const path = new URL(request.url ?? '/', 'http://computer').pathname
  if (request.method === 'POST' && path === '/api/bot') {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    let body: { endpoint?: string; payload?: unknown } = {}
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { body = {} }
    let answer: unknown
    try {
      let value = await demo.call(String(body.endpoint ?? ''), body.payload ?? {})
      // A Muse computer also lists its plain-session chat, 「Muse 会话」 (DS Bot's agent); the app shows none.
      if (body.endpoint === 'state' && value !== null && typeof value === 'object' && !('unchanged' in value)) {
        value = { ...value, agents: [{ id: 'a-muse', name: 'Muse 会话', sessions: ['s-muse'] }] }
      }
      answer = { ok: true, value }
      // Through the company gateway a sent message's echo often comes on the live feed before
      // the send call answers; the test computer answers `send` late to show the same order.
      if (body.endpoint === 'send') await new Promise(resolve => setTimeout(resolve, Number(process.env.MUSE_LOCAL_GATEWAY_SEND_DELAY_MS ?? 2000)))
    } catch (error) {
      answer = { ok: false, error: { code: (error as { code?: string }).code ?? 'bot/failed', message: (error as Error).message } }
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(answer))
    return
  }
  if (request.method === 'GET' && path === '/api/bot/feed') {
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' })
    let seen = await revisionOf()
    response.write(`event: hello\ndata: ${JSON.stringify({ revision: seen, api: 1, boot: 'demo', seq: 0 })}\n\n`)
    const timer = setInterval(() => {
      void revisionOf().then(revision => {
        if (revision === seen) return
        seen = revision
        response.write(`event: revision\ndata: ${JSON.stringify({ revision })}\n\n`)
      })
    }, 300)
    const end = setTimeout(() => { clearInterval(timer); response.end(': rotate\n\n') }, 6000)
    request.on('close', () => { clearInterval(timer); clearTimeout(end) })
    return
  }
  response.writeHead(404)
  response.end()
})
computer.listen(0, '127.0.0.1')
await once(computer, 'listening')
const computerPort = (computer.address() as { port: number }).port

const root = await mkdtemp(join(tmpdir(), 'muse-android-gateway-'))
const stops: (() => Promise<unknown>)[] = [
  () => rm(root, { recursive: true, force: true }),
  () => new Promise(resolve => { computer.closeAllConnections(); computer.close(resolve) }),
]

// The computer's tunnel to the gateway, as Muse on a computer runs it (dsh-bridge).
const { openStore } = await import(pathToFileURL(join(repository, 'services/muse-accounts/store.mjs')).href)
const { createAccountServer } = await import(pathToFileURL(join(repository, 'services/muse-accounts/gateway.mjs')).href)
const { applyBridgeDesktopCompatibility } = await import(pathToFileURL(join(repository, 'third_party/plugins/compatibility/bridge-desktop.mjs')).href)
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
for (const event of ['upgrade', 'close'] as const) for (const handler of gateway.listeners(event)) listener.on(event, handler as (...args: unknown[]) => void)
const gatewayRequests = gateway.listeners('request') as ((request: http.IncomingMessage, response: http.ServerResponse) => void)[]
// MUSE_LOCAL_GATEWAY_CONSOLE=1: a stand-in for the web console's interface (services/muse-console/api.mjs) with
// the two answers the progress page reads, so 「组里」 fills: it takes the session in x-muse-account-token and
// refuses an Origin, as the console does.
const consoleDemo = process.env.MUSE_LOCAL_GATEWAY_CONSOLE === '1'
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const consoleAnswers: Record<string, unknown> = {
  'muse/abilities': { version: 2, me: { id: 'tester', name: 'tester', role: 'lead' }, abilities: [] },
  tasks: {
    version: 2,
    names: { tester: 'tester', lin: '小林', jie: '阿杰' },
    rows: [
      { id: 1, title: '误入婚房', editor: 'tester', gens: ['lin'], due: day(3), stage: { name: '出片', done: 5, total: 20 } },
      { id: 2, title: '闪婚老公是大佬', editor: 'tester', due: day(7), stage: { name: '剧本', done: 12, total: 60 } },
      { id: 3, title: '重生之我在豪门当保姆', asset: 'lin', due: day(5), stage: { name: '资产', done: 3, total: 8 } },
      { id: 4, title: '离婚后她惊艳全城', editor: 'jie', due: day(-2), stage: { name: '出片', done: 48, total: 60 } },
    ],
  },
}
listener.on('request', (request, response) => {
  const path = new URL(request.url ?? '/', base).pathname
  if (consoleDemo && path.startsWith('/console/api/')) {
    const answer = consoleAnswers[path.slice('/console/api/'.length)]
    const status = request.headers.origin !== undefined ? 403 : typeof request.headers['x-muse-account-token'] !== 'string' ? 401 : answer === undefined ? 404 : 200
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(status === 200 ? answer : { error: status }))
    return
  }
  for (const handler of gatewayRequests) handler(request, response)
})
listener.listen(PORT, '127.0.0.1')
await once(listener, 'listening')
stops.unshift(() => new Promise(resolve => { listener.closeAllConnections(); listener.close(resolve) }))

const signIn = await fetch(`${base}/login`, { method: 'POST', headers: { origin: base }, body: new URLSearchParams({ username: 'tester', password: 'test-password' }), redirect: 'manual' })
const testerCookie = signIn.headers.get('set-cookie')?.split(';')[0]
if (signIn.status !== 303 || testerCookie === undefined) throw new Error(`local gateway: test sign-in failed (${signIn.status})`)
const tunnel = createMuseDesktopTunnel({
  serverUrl: `${base.replace('http:', 'ws:')}/api/desktop/connect`,
  headers: { cookie: testerCookie, origin: base },
  localHost: '127.0.0.1',
  localPort: computerPort,
  loopbackCookie: 'host=local-private',
  deviceId: randomUUID(),
  chunkBytes: 32768,
  ackTimeoutMs: 5000,
  reconnectMaxIntervalMs: 1000,
  deviceName: '测试电脑',
  platform: 'darwin',
})
stops.unshift(() => tunnel.stop())
await tunnel.start()

console.log(`local gateway: ${base} (test account tester), test computer 测试电脑 (demo team)`)
console.log('local gateway: run `adb reverse tcp:19611 tcp:19611` for the emulator; create third_party/muse-android/.local-gateway-stop to stop')

const stopFile = join(repository, 'third_party/muse-android/.local-gateway-stop')
const until = Date.now() + Number(process.env.MUSE_LOCAL_GATEWAY_MINUTES ?? 120) * 60_000
while (Date.now() < until && !existsSync(stopFile)) await new Promise(resolve => setTimeout(resolve, 2000))
for (const step of stops) await step().catch(() => undefined)
await rm(stopFile, { force: true })
process.exit(0)
