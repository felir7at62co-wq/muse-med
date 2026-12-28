/** Built Desktop Host, Bot opt-out, loopback device authorization, and optional company knowledge discovery. */
import { createServer, type Server } from 'node:http'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { composeEntries, loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
import { archiveDesktopUi, desktopProductPatches } from '../../desktop-host/src/index.ts'
import { prepareDevelopmentProject } from '../scripts/development-project.ts'
import { DesktopHostProcess } from '../src/host-process.ts'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import { authenticateWebHost, authenticatedWebHostRequest } from '../src/web-document.ts'

const repository = fileURLToPath(new URL('../../../', import.meta.url))
const artifacts = join(repository, 'apps/desktop/.desktop-build/development/community-plugins')
const electronPackage = createRequire(join(repository, 'apps/desktop/package.json'))
const accountModules = new URL('../../../services/muse-accounts/', import.meta.url)
const version = (file: string): string => (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version

it.skipIf(!existsSync(artifacts)).each(['fresh', 'stale', 'disabled'] as const)(
  'boots the built Dev Host, authorizes a synthetic device, and restores it (%s)', async (homeState) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'muse-dev-desktop-host-')))
    let server: Server | undefined
    let host: DesktopHostProcess | undefined
    try {
      const electron: unknown = electronPackage('electron')
      if (typeof electron !== 'string') throw new Error('Private Electron runtime is unavailable')
      const { openStore } = await import(new URL('store.mjs', accountModules).href) as {
        openStore: (file: string) => Promise<{ create(username: string, password: string): Promise<object> }>
      }
      const { createAccountServer } = await import(new URL('gateway.mjs', accountModules).href) as {
        createAccountServer: (options: Record<string, object | string | boolean>) => Server
      }
      const store = await openStore(join(root, 'accounts.json'))
      await store.create('dev-review', 'fixture-password')
      server = createServer()
      await new Promise<void>((resolve, reject) => { server!.once('error', reject); server!.listen(0, '127.0.0.1', resolve) })
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('No loopback gateway port')
      const origin = `http://127.0.0.1:${address.port}`
      createAccountServer({ httpServer: server, store, publicOrigin: origin, environment: 'development',
        cookieName: '__Host-muse-dev', devOnlyAdmin: false })
      let staleCookieSent = false
      let catalogReads = 0
      server.on('request', (request) => {
        if (request.headers.cookie?.includes('stale-fixture')) staleCookieSent = true
        if (request.url === '/api/muse/desktop/knowledge/mcp' && request.method === 'POST' &&
            request.headers['mcp-name'] === 'company_knowledge_search' && request.headers['x-muse-account-token']) catalogReads++
      })
      const project = prepareDevelopmentProject({
        repositoryRoot: repository, communityArtifactsDir: artifacts, projectDir: join(root, 'project'),
        cliDir: join(repository, 'apps/cli'), hostDir: join(repository, 'apps/desktop-host'),
        dependencyDir: join(repository, 'node_modules/.pnpm/node_modules'), target: 'mac-arm64',
        release: { schemaVersion: 1, version: version(join(repository, 'apps/desktop/package.json')),
          pnpmVersion: version(join(repository, 'apps/desktop/node_modules/pnpm/package.json')),
          nodeVersion: process.versions.node, hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION },
      })
      const disabled = homeState === 'disabled'
      if (disabled) writeFileSync(join(project, 'cordis.patch.yml'), '- id: bot\n  disabled: true\n')
      const source = loadProfileDirectory('muse-med', project, join(project, 'package.json'))
      expect(source.skippedBundles).toEqual([])
      // The shared bundle retains a disabled viewer for other profiles. Apply the same filters as Desktop before inspecting it.
      const { profile, patches } = archiveDesktopUi(source, [], {})
      const rows = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches, desktopProductPatches(), patches])
      expect(rows.find(row => row.id === 'bot')).toMatchObject({ name: 'ds-bot', config: { agentPreset: 'short-drama-v2' } })
      expect(rows.find(row => row.id === 'bot')?.disabled === true).toBe(disabled)
      expect(rows.find(row => row.id === 'ui-settings-general')?.disabled).toBe(!disabled)
      expect(rows.find(row => row.id === 'deep-view')).toMatchObject({ name: 'deep-view' })
      for (const id of ['dsh-visualize', 'dsh-visualize-bridge', 'ui-session-video', 'ui-muse-market']) {
        expect(rows.find(row => row.id === id), id).toBeUndefined()
      }
      expect(rows.find(row => row.id === 'session-video')).toMatchObject({ name: '@deepseek-ai/dsh-session-video' })
      expect(rows.find(row => row.id === 'agent-preset-registry')).toMatchObject({ config: { default: 'short-drama-v2' } })
      const home = join(root, 'home')
      mkdirSync(home)
      const oldSession = JSON.stringify({ baseUrl: 'https://muse.aigc-pipeline.cn', cookie: '__Host-muse=stale-fixture',
        username: 'old-fixture', revision: 'old-fixture-revision' })
      const officialFixture = join(root, 'official-session.json')
      writeFileSync(officialFixture, oldSession)
      if (homeState === 'stale') {
        mkdirSync(join(home, 'muse-account'))
        writeFileSync(join(home, 'muse-account/session.json'), oldSession)
      }
      const primaryRuntime = join(root, 'runtime/primary-runtime')
      const nodeBin = join(primaryRuntime, 'dependencies/node/bin')
      const pythonRoot = join(primaryRuntime, 'dependencies/python')
      mkdirSync(nodeBin, { recursive: true })
      mkdirSync(join(pythonRoot, 'bin'), { recursive: true })
      mkdirSync(join(pythonRoot, 'lib/python3.12/site-packages'), { recursive: true })
      cpSync(process.execPath, join(nodeBin, 'node'))
      writeFileSync(join(pythonRoot, 'bin/python3'), '')
      writeFileSync(join(primaryRuntime, 'runtime.json'), JSON.stringify({
        desktopVersion: '1.0.1', platform: process.platform, arch: process.arch, python: '3.12.14', pythonPackages: {},
      }))
      const environment = { ...process.env, DSH_HOME: home, MUSE_HOME: home, DSH_TELEMETRY_MODE: 'DISABLED',
        DSH_MUSE_DEVELOPMENT_CLIENT: '1', MUSE_DESKTOP_DEVELOPMENT: '1', MUSE_BASE_URL: origin }
      const boot = async () => {
        host = new DesktopHostProcess(electron, project, project, 0, environment, undefined, primaryRuntime)
        const { url } = await host.start()
        const cookie = await authenticateWebHost(url)
        return { origin: new URL(url).origin, request: authenticatedWebHostRequest(url, cookie) }
      }
      const rpc = async <T>(client: Awaited<ReturnType<typeof boot>>, method: string, args: object): Promise<T> => {
        const response = await client.request(client.origin + '/api/' + method, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', rpcId: 'dev-test', method, payload: { args } }),
        })
        if (!response.ok) throw new Error(`Desktop Host returned HTTP ${response.status} for ${method}`)
        const answer = await response.json() as { result: { ok: true; value: T } | { ok: false; error: { code: string } } }
        if (!answer.result.ok) throw new Error(`Desktop Host rejected ${method}: ${answer.result.error.code}`)
        return answer.result.value
      }
      let client = await boot()
      // This gateway has no company knowledge source. A failed discovery must leave native skills usable.
      const checkSession = async (signedIn: boolean) => {
        const before = catalogReads
        const { sessionId } = await rpc<{ sessionId: string }>(client, 'session/create', { request: { cwd: project } })
        const { skills } = await rpc<{ skills: { name: string; description: string }[] }>(client, 'skills/list', { request: { sessionId } })
        expect(skills.length).toBeGreaterThan(0)
        expect(new Set(skills.map(skill => skill.name)).size).toBe(skills.length)
        expect(skills.some(skill => skill.description.includes('公司知识页 '))).toBe(false)
        if (signedIn) expect(catalogReads).toBeGreaterThan(before)
        else expect(catalogReads).toBe(before)
      }
      expect(await rpc(client, 'museAccount/status', { request: { verify: true } })).toMatchObject({ state: 'signed-out' })
      if (homeState === 'stale') expect(readFileSync(join(home, 'muse-account/session.json'), 'utf8')).toBe(oldSession)
      const readBot = async () => {
        const state = rpc<{ ok: boolean; value: { bots: { id: string; name: string }[] } }>(client, 'dsBot/call', {
          endpoint: 'state', payload: { avatars: 'ref', locale: 'zh-CN' },
        })
        if (disabled) {
          await expect(state).rejects.toThrow('Desktop Host returned HTTP 404 for dsBot/call')
          return undefined
        }
        const answer = await state
        expect(answer.ok).toBe(true)
        const main = answer.value.bots.find(item => item.name === 'Muse')
        expect(main?.id).toBeTruthy()
        return main?.id
      }
      const mainBot = await readBot()
      await checkSession(false)
      expect(catalogReads).toBe(0)
      const attempt = await rpc<{ id: string; authorizeUrl: string }>(client, 'museAccount/startBrowserLogin', {})
      expect(attempt.authorizeUrl).toBe(`${origin}/desktop-login?attempt=${attempt.id}`)
      const signIn = await fetch(origin + '/login', { method: 'POST', redirect: 'manual', headers: { origin },
        body: new URLSearchParams({ username: 'dev-review', password: 'fixture-password', desktop_login: attempt.id }) })
      expect(signIn.status).toBe(303)
      const browserCookie = signIn.headers.getSetCookie()[0]?.split(';', 1)[0]
      if (browserCookie === undefined) throw new Error('No synthetic browser session')
      const approved = await fetch(origin + '/desktop-login', { method: 'POST', headers: { origin, cookie: browserCookie },
        body: new URLSearchParams({ attempt: attempt.id, decision: 'approve' }) })
      expect(approved.status).toBe(200)
      const signedIn = await rpc<{ state: string; status: { username: string } }>(client, 'museAccount/checkBrowserLogin', { id: attempt.id })
      expect(signedIn).toMatchObject({ state: 'signed-in', status: { username: 'dev-review' } })
      const stored = JSON.parse(readFileSync(join(home, 'muse-account/session.json'), 'utf8')) as { baseUrl: string; cookie: string }
      expect(stored.baseUrl).toBe(origin)
      expect(stored.cookie).toMatch(/^__Host-muse-dev=/u)
      expect(stored.cookie).not.toBe(browserCookie)
      expect(readFileSync(officialFixture, 'utf8')).toBe(oldSession)
      expect(staleCookieSent).toBe(false)
      await checkSession(true)
      await host!.stop()
      client = await boot()
      expect(await readBot()).toBe(mainBot)
      const restored = await rpc<{ state: string; username: string; verified: boolean }>(client, 'museAccount/status', { request: { verify: true } })
      expect(restored).toMatchObject({ state: 'signed-in', username: 'dev-review', verified: true })
      await checkSession(true)
      expect(await rpc(client, 'museAccount/logout', {})).toMatchObject({ state: 'signed-out' })
      await checkSession(false)
      expect(staleCookieSent).toBe(false)
      expect(readFileSync(officialFixture, 'utf8')).toBe(oldSession)
    } finally {
      await host?.stop()
      if (server !== undefined) {
        server.closeAllConnections()
        await new Promise<void>((resolve, reject) => {
          server!.close((error) => { if (error) reject(error); else resolve() })
        })
      }
      rmSync(root, { recursive: true, force: true })
    }
  }, 90_000)
