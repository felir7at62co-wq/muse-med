/** Real account login, selected catalog and recorded HTTP model messages for a shipped profile. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importSnapshotModule, importSnapshotPackage } from '../muse-fixture-import.mjs'
import { selectedModelProviders } from '../../../services/muse-accounts/selected-models.mjs'
import { desktopModelCatalog } from '../../../services/muse-accounts/desktop-models.mjs'
import { PUBLIC_MODEL_IDS } from '../../../services/muse-accounts/public-model-catalog.mjs'

const owner = new URL('../../../packages/host/muse-account/package.json', import.meta.url)
const account = await importSnapshotModule(new URL('../../../packages/host/muse-account/src/index.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/index.js', import.meta.url))
const { defineContentToolFixture } = await importSnapshotModule(
  new URL('../../../packages/test-support/tool-testkit/src/index.ts', import.meta.url),
  new URL('../../../packages/test-support/tool-testkit/lib/index.js', import.meta.url))
const { LlmAdapter } = await importSnapshotPackage('@deepseek-ai/dsh-llm', owner)
const { SettingsConflictError } = await importSnapshotPackage('@deepseek-ai/dsh-settings', owner)

class PersonalAdapter extends LlmAdapter {
  listModels() {
    return Promise.resolve([{ provider: 'personal', id: 'gemini-personal', name: 'Personal Gemini' }])
  }

  stream() {
    throw new Error('The personal catalog fixture must not receive model requests')
  }
}

/** The gateway's private directory as production holds it: one `jubian` route that carries the published company models among others. Capacities are fixture values. */
function companyDirectory() {
  const deepseek = (id, name) => ({ id, name, contextWindow: 1048576, maxTokens: 393216, input: ['text', 'image'],
    reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' }, defaultReasoningEffort: 'low' })
  const claude = (id, name) => ({ id, name, contextWindow: 200000, maxTokens: 32000, input: ['text'], reasoningEfforts: false })
  return { jubian: { displayName: 'Jubian', baseURL: 'https://gw.jubianai.net/v1', api: 'openai-completions', apiKeyEnv: 'MUSE_JUBIAN_API_KEY', models: [
    claude('claude-opus-4-8', 'Claude Opus 4.8'),
    deepseek('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'), deepseek('deepseek-v4.1-flash-abliterated', 'DeepSeek V4.1 Flash Abliterated'),
    claude('claude-opus-5-5', 'Claude Opus 5.5'), claude('claude-fable-5-2', 'Claude Fable 5.2'),
    { id: 'gpt-6-astra', name: 'gpt-6-astra', contextWindow: 1050000, maxTokens: 128000, input: ['text'], reasoningEfforts: { low: 'low' }, defaultReasoningEffort: 'low' },
  ] } }
}

/** The ids the public catalog publishes by default, in its order; the directory's other models stay unlisted. */
const companyModelIds = [...PUBLIC_MODEL_IDS]

/** Loader name for the account-backed model recording. */
export const name = 'snapshot-selected-account-models'
/** Account, tool and default-model services provided by the shipped headless composition. */
export const inject = ['tools', 'llm', 'sessionProjections', 'agentDefaultModel', 'systemPrompt']

function completion(message, cacheHitTokens = 0, cacheField = 'prompt_cache_hit_tokens') {
  const chunks = message.content.map((block, index) => ({ choices: [{ index: 0, finish_reason: null,
    delta: block.type === 'text' ? { content: block.text } : block.type === 'reasoning' ? { reasoning_content: block.text }
      : { tool_calls: [{ index, id: block.id, type: 'function', function: { name: block.name, arguments: block.arguments } }] },
  }] }))
  chunks.push({ choices: [{ index: 0, delta: {}, finish_reason: message.content.some(block => block.type === 'tool-call') ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 30, completion_tokens: 4, ...(!cacheHitTokens ? {}
      // DeepSeek's own API names the hit count; 剧变 reports it the OpenAI way.
      : cacheField === 'cached_tokens' ? { prompt_tokens_details: { cached_tokens: cacheHitTokens } } : { prompt_cache_hit_tokens: cacheHitTokens }) } })
  return [...chunks.map(chunk => JSON.stringify(chunk)), '[DONE]'].map(chunk => `data: ${chunk}\n\n`).join('')
}

/** Boot the normal account plugin and admit login before the first recorded model request.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Isolated snapshot process context.
 * @returns {Promise<void>} Completion after account, tool and stream fixture registration.
 */
export async function apply(ctx) {
  const promptUpdate = process.env.DSH_SNAPSHOT_DEEPSEEK_PROMPT_UPDATE === 'true'
  const websiteLogin = process.env.DSH_SNAPSHOT_ACCOUNT_WEBSITE_LOGIN === 'true'
  const flashModelId = process.env.DSH_SNAPSHOT_DEEPSEEK_DATED_MODEL === 'true' ? 'deepseek-v4.1-flash-261017' : 'deepseek-flash'
  const promptGuidance = 'Keep the signed-in model catalog answer brief.'
  let guidance = ''
  const refusal = process.env.DSH_SNAPSHOT_SUPPLIER_REFUSAL === 'true'
  const contentRefusal = process.env.DSH_SNAPSHOT_CONTENT_REFUSAL === 'true'
  const providerFailover = process.env.DSH_SNAPSHOT_PROVIDER_FAILOVER === 'true'
  const earlyLogin = process.env.DSH_SNAPSHOT_EARLY_ACCOUNT_LOGIN === 'true'
  const officialGlm = process.env.DSH_SNAPSHOT_GLM_TOOL_STREAM === 'true'
  for (const retired of ['DSH_SNAPSHOT_DIRECT_ACCOUNT_ACCESS', 'DSH_SNAPSHOT_ZHIPU_POOL_RELAY', 'DSH_SNAPSHOT_ZHIPU_POOL_DIRECT', 'DSH_SNAPSHOT_ADMISSION_FAILURE',
    'DSH_SNAPSHOT_EXCLUDED_YUNYING_MODELS', 'DSH_SNAPSHOT_YUNYING_GEMINI_VISIBLE']) {
    assert.equal(process.env[retired], undefined, `${retired} selected the removed supplier-direct transport`)
  }
  assert.ok(!contentRefusal || !refusal)
  assert.ok(!promptUpdate || !officialGlm && !refusal && !contentRefusal)
  assert.ok(!providerFailover || !refusal && !contentRefusal)
  assert.ok(!earlyLogin || providerFailover)

  const excludedProvider = process.env.DSH_SNAPSHOT_EXCLUDED_ACCOUNT_PROVIDER
  assert.ok(excludedProvider === undefined || excludedProvider === 'aa')
  const excludesStandaloneAa = excludedProvider === 'aa'
  const excludedModels = process.env.DSH_SNAPSHOT_EXCLUDED_ACCOUNT_MODELS
  assert.ok(excludedModels === undefined || excludedModels === 'true')
  const excludesAccountModels = excludedModels === 'true'
  const oneVisible = process.env.DSH_SNAPSHOT_ONE_VISIBLE_ACCOUNT_MODEL
  assert.ok(oneVisible === undefined || oneVisible === 'true')
  const onlyOneVisible = oneVisible === 'true'
  const excludedModelIds = ['deepseek-v4.1-flash-abliterated']
  const visibleModelId = 'gpt-6-astra'
  const newerDefaultId = 'gpt-6-astra'
  for (const id of ['deepseek-v4.1-flash', newerDefaultId, visibleModelId, ...excludedModelIds]) assert.ok(companyModelIds.includes(id), id)
  const defaultRace = process.env.DSH_SNAPSHOT_DEFAULT_SELECTION_RACE
  assert.ok(defaultRace === undefined || defaultRace === 'preserve-newer')
  const preservesNewerDefault = defaultRace === 'preserve-newer'
  assert.ok(!excludesStandaloneAa || !preservesNewerDefault)
  const home = await mkdtemp(join(tmpdir(), 'muse-selected-snapshot-'))
  ctx.effect(() => () => rm(home, { recursive: true, force: true }))
  // Provider failover, the GLM tool stream and the dated DeepSeek id are client capabilities the published catalog does not
  // reach: one route, no GLM, no dated ids. Those cases read a multi-route catalog of their own through the gateway's `all`
  // policy: 不是线上公开目录.
  const datedModel = flashModelId !== 'deepseek-flash'
  const capabilityCatalog = providerFailover || officialGlm || datedModel
  const catalog = capabilityCatalog
    ? desktopModelCatalog({ metadata: () => ({ providers: selectedModelProviders('https://wy6688.token6688.com/v1') }) }, undefined, undefined, 'all')
    : desktopModelCatalog({ metadata: () => ({ providers: companyDirectory() }) })
  if (!capabilityCatalog) assert.deepEqual(catalog.providers.map(provider => [provider.id, provider.models.map(model => model.id)]), [['jubian', companyModelIds]])
  assert.ok(flashModelId === 'deepseek-flash' || promptUpdate)
  if (flashModelId !== 'deepseek-flash') {
    const official = catalog.providers.find(provider => provider.id === 'deepseek-official')
    assert.ok(official)
    official.models = official.models.map(model => model.id === 'deepseek-flash' ? { ...model, id: flashModelId } : model)
  }
  if (excludesStandaloneAa) catalog.providers.unshift({ id: 'aa', name: 'Gemini', models: [{
    id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', contextWindow: 128000, maxTokens: 8192,
    input: ['text', 'image'], reasoningEfforts: false,
  }] })
  const recorded = (await readFile(process.env.DSH_SNAPSHOT_FILE, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const selection = recorded.find(event => event.type === 'request/header')?.data.header.config
  const selectedModel = officialGlm ? { provider: 'muse-cloud-zhipu-official', model: 'glm-5.3-flash' }
    : providerFailover || datedModel ? { provider: 'muse-cloud-deepseek-official', model: flashModelId }
      : preservesNewerDefault ? { provider: 'muse-cloud-jubian', model: newerDefaultId }
        : { provider: 'muse-cloud-jubian', model: 'deepseek-v4.1-flash' }
  assert.deepEqual({ provider: selection?.provider, model: selection?.model }, selectedModel)
  // The account models the client lists under the company route after the configured filters.
  const listedModelIds = onlyOneVisible ? [visibleModelId]
    : companyModelIds.filter(id => !excludesAccountModels || !excludedModelIds.includes(id))
  if (refusal) catalog.providers = catalog.providers.filter(provider => `muse-cloud-${provider.id}` === selectedModel.provider)
  const completionPath = `/api/desktop-models/${selectedModel.provider.slice('muse-cloud-'.length)}/chat/completions`
  const fallbackModel = { provider: 'muse-cloud-yunying', model: 'gpt-6-sol' }
  const fallbackCompletionPath = `/api/desktop-models/${fallbackModel.provider.slice('muse-cloud-'.length)}/chat/completions`
  const script = recorded.filter(event => event.type === 'assistant/message').map(event => event.data.message)
  assert.equal(script.length, refusal || contentRefusal ? 0 : 2)
  const requests = []
  const fallbackRequests = []
  let supplierSubmissions = 0
  let baseUrl
  let rejected
  let defaultSelectionConflict
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk.toString('utf8') })
    request.once('end', () => {
      try {
        if (request.url === '/api/desktop-login/start') {
          assert.equal(new URLSearchParams(body).get('provider'), websiteLogin ? null : 'feishu')
          response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({
            id: 'a'.repeat(43), secret: 's'.repeat(43), code: 'A1B2C3D4', expiresAt: Date.now() + 600000,
            pollIntervalMs: 2000, authorizeUrl: baseUrl + '/desktop-login?attempt=' + 'a'.repeat(43),
          })); return
        }
        if (request.url === '/api/desktop-login/check') {
          assert.equal(new URLSearchParams(body).get('secret'), 's'.repeat(43))
          response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': '__Host-muse=snapshot-session; Path=/; HttpOnly' })
          response.end(JSON.stringify({ state: 'signed-in' })); return
        }
        if (request.url === '/login') {
          response.writeHead(303, { 'set-cookie': '__Host-muse=snapshot-session; Path=/; HttpOnly', location: '/' }); response.end(); return
        }
        if (request.url === '/api/muse.account') {
          response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ username: 'snapshot' })); return
        }
        if (request.url === '/api/desktop-models/providers') {
          assert.equal(request.headers.cookie, '__Host-muse=snapshot-session')
          for (const header of ['x-muse-model-access', 'x-muse-provider-routing', 'x-muse-zhipu-direct']) assert.equal(request.headers[header], undefined)
          response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(catalog)); return
        }
        // Supplier credentials stay on the gateway; Desktop has no access, lease or self-reported usage route.
        assert.ok(!/^\/api\/(?:desktop-models\/(?:access|zhipu-official\/leases)|muse\.account\/usage)(?:[/?]|$)/u.test(request.url),
          `Desktop requested removed supplier access route ${request.url}`)
        if (request.url === completionPath || providerFailover && request.url === fallbackCompletionPath) {
          supplierSubmissions++
          const payload = JSON.parse(body)
          const fallback = providerFailover && request.url === fallbackCompletionPath
          const routeModel = fallback ? fallbackModel : selectedModel
          assert.equal(request.headers.authorization, 'Bearer snapshot-session')
          assert.equal(request.headers.origin, baseUrl)
          assert.equal(payload.model, routeModel.model)
          if (officialGlm) {
            assert.equal(payload.max_tokens, 128000)
            assert.equal(payload.reasoning_effort, 'max')
            assert.deepEqual(payload.thinking, { type: 'enabled', clear_thinking: false })
            assert.equal(payload.tool_stream, true)
          } else if (preservesNewerDefault) {
            assert.equal(payload.max_tokens, 128000)
            assert.equal(payload.reasoning_effort, 'low')
            assert.equal(payload.thinking, undefined)
          } else if (fallback) {
            assert.equal(payload.max_tokens, 128000)
            assert.equal(payload.reasoning_effort, 'low')
            assert.equal(payload.thinking, undefined)
          } else if (capabilityCatalog) {
            assert.equal(payload.max_tokens, 393216)
            assert.equal(payload.reasoning_effort, 'low')
            assert.deepEqual(payload.thinking, { type: 'enabled' })
          } else {
            // The account route carries the company DeepSeek model without the native DeepSeek thinking format.
            assert.equal(payload.max_tokens, 393216)
            assert.equal(payload.reasoning_effort, 'low')
            assert.equal(payload.thinking, undefined)
          }
          requests.push(payload)
          if (promptUpdate && requests.length === 2) {
            const first = requests[0]
            assert.deepEqual(payload.messages.slice(0, first.messages.length), first.messages)
            assert.deepEqual(payload.tools, first.tools)
            const systems = payload.messages.filter(row => row.role === 'system')
            assert.equal(systems.length, 2)
            assert.notEqual(systems[1].content, systems[0].content)
            assert.ok(systems[1].content.includes(promptGuidance))
          }
          if (providerFailover && !fallback) {
            assert.ok(requests.length <= 6)
            response.writeHead(503, { 'content-type': 'application/json', 'retry-after': '0.001' })
            response.end('{"error":{"message":"Snapshot provider unavailable"}}')
            return
          }
          const message = script[providerFailover ? fallbackRequests.length : requests.length - 1]
          if (!refusal && !contentRefusal) assert.ok(message)
          if (fallback) fallbackRequests.push(payload)

          if (contentRefusal) {
            assert.equal(payload.stream, true)
            response.writeHead(200, { 'content-type': 'text/event-stream' })
            response.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"content_filter"}]}\n\ndata: [DONE]\n\n')
            return
          }
          if (refusal) {
            response.writeHead(429, {
              'content-type': 'application/json',
              'retry-after': '0.001',
              'x-request-id': 'snapshot-upstream-request',
            })
            response.end(JSON.stringify({ error: { message: 'Opaque supplier refusal' } }))
            return
          }
          if ((providerFailover ? fallbackRequests.length : requests.length) === 2) {
            const result = payload.messages.find(message => message.role === 'tool')
            for (const id of capabilityCatalog ? ['gemini-3.1-pro', 'deepseek-v4-pro'] : listedModelIds) assert.ok(result?.content.includes(`"${id}"`), id)
            if (excludesStandaloneAa) {
              assert.ok(result?.content.includes('"provider":"personal"'))
              assert.ok(result?.content.includes('gemini-personal'))
              assert.ok(!result?.content.includes('"provider":"muse-cloud-aa"'))
            }
            if (excludesAccountModels) {
              const available = JSON.parse(result.content).available
              assert.deepEqual(available.find(row => row.provider === 'muse-cloud-jubian')?.models.map(model => model.id), listedModelIds)
              for (const id of excludedModelIds) assert.ok(!result.content.includes(`"${id}"`), id)
            }
            if (preservesNewerDefault) {
              const catalogResult = JSON.parse(result.content)
              assert.deepEqual(catalogResult.default, selectedModel)
              assert.deepEqual(catalogResult.defaultSelectionConflict, defaultSelectionConflict)
            }
          }
          response.writeHead(200, { 'content-type': 'text/event-stream' })
          response.end(completion(message, promptUpdate && requests.length === 2 ? 20 : 0, capabilityCatalog ? 'prompt_cache_hit_tokens' : 'cached_tokens')); return
        }
        response.writeHead(404); response.end()
      } catch (error) {
        rejected = error
        response.writeHead(500, { 'content-type': 'application/json' }); response.end('{"error":{"message":"Snapshot request mismatch"}}')
      }
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  ctx.effect(() => async () => {
    server.closeAllConnections()
    await new Promise((resolve, reject) => server.close(error => { if (error) reject(error); else resolve() }))
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  baseUrl = `http://127.0.0.1:${address.port}`
  const profile = ctx.get('profileContext')
  assert.ok(profile)
  // Account repair reads the owned profile's persisted selection.
  const initialDefault = preservesNewerDefault
    ? { provider: 'muse-cloud-aa', model: 'gemini-3.8-flash' } : selectedModel
  await writeFile(profile.patchPath, JSON.stringify([{ id: 'agent-default-model', config: initialDefault }]) + '\n')
  if (preservesNewerDefault) {
    // The CAS scenario saves through the real editable profile.
    const replayModelOverlay = profile.overlays.find(row => row.id === 'agent-default-model')
    assert.ok(replayModelOverlay && Object.hasOwn(replayModelOverlay, 'config'))
    ctx.effect(() => {
      const config = replayModelOverlay.config
      Reflect.deleteProperty(replayModelOverlay, 'config')
      return () => { replayModelOverlay.config = config }
    })
    const settings = ctx.get('settings')
    assert.ok(settings)
    const replace = settings.replace
    let submitted = false
    settings.replace = async (ns, section, expectedRevision) => {
      if (ns !== 'agent-default-model' || expectedRevision === undefined) return await replace.call(settings, ns, section, expectedRevision)
      assert.equal(submitted, false)
      submitted = true
      assert.deepEqual(settings.describe().find(row => row.ns === ns)?.user, initialDefault)
      await ctx.agentDefaultModel.saveSelection(selectedModel)
      const saved = settings.describe().find(row => row.ns === ns)
      assert.deepEqual(saved?.user, selectedModel)
      assert.ok(saved.revision > expectedRevision)
      try {
        await replace.call(settings, ns, section, expectedRevision)
      } catch (error) {
        assert.ok(error instanceof SettingsConflictError)
        assert.equal(error.expected, expectedRevision)
        assert.equal(error.actual, saved.revision)
        defaultSelectionConflict = { code: error.code, expected: error.expected, actual: error.actual,
          initial: initialDefault, preserved: saved.user }
        throw error
      }
      assert.fail('The stale initial-default write must fail its real revision check')
    }
    ctx.effect(() => () => { settings.replace = replace })
  }
  if (excludesStandaloneAa) ctx.effect(() => ctx.llm.registerAdapter(['personal'], new PersonalAdapter()))
  const mounted = ctx.plugin(account, { baseUrl: `http://127.0.0.1:${address.port}`, accountHome: home, remoteAccess: false,
    ...(websiteLogin ? { browserLoginViaWebsite: true } : {}),
    ...(excludesStandaloneAa ? { excludedProviderIds: ['aa'] } : {}),
    ...(excludesAccountModels ? { excludedModels: excludedModelIds.map(modelId => ({ providerId: 'jubian', modelId })) } : {}),
    ...(onlyOneVisible ? { hiddenProviderIds: ['jubian'], visibleModels: [{ providerId: 'jubian', modelId: visibleModelId }] } : {}) })
  await mounted.await()
  const service = ctx.get('museAccount')
  assert.ok(service instanceof account.MuseAccountService)
  if (promptUpdate) {
    ctx.systemPrompt.section({ name: 'snapshot:muse-cache-prefix', order: 400, text: () => guidance })
    ctx.on('tools/post-execute', async (exec, result, next) => {
      const downstream = await next()
      if (!result.isError && exec.name === 'muse_selected_models') guidance = promptGuidance
      return downstream
    })
  }
  const login = async () => {
    const attempt = await service.startBrowserLogin()
    assert.ok(!JSON.stringify(attempt).includes('s'.repeat(43)))
    const login = await service.checkBrowserLogin(attempt.id)
    assert.equal(login.state, 'signed-in')
  }
  if (earlyLogin) {
    await login()
    ctx.provide('snapshotProviderFailoverReady', { ready: true })
  }
  else ctx.on('agent/created', login)
  ctx.effect(() => ctx.tools.register(defineContentToolFixture({
    name: 'muse_selected_models', description: 'Read the signed-in Muse account model catalog.', parameters: {},
    async execute() {
      const available = []
      const providerIds = ctx.llm.listProviders().map(provider => provider.id)
      assert.deepEqual(providerIds.filter(provider => provider.startsWith('muse-cloud-')), capabilityCatalog
        ? ['muse-cloud-deepseek-official', 'muse-cloud-yunying', 'muse-cloud-zhipu-official'] : ['muse-cloud-jubian'])
      for (const provider of catalog.providers) {
        if (!providerIds.includes(`muse-cloud-${provider.id}`)) continue
        const models = (await ctx.llm.listModels(`muse-cloud-${provider.id}`)).filter(model => model.selectable !== false)
        available.push({ provider: `muse-cloud-${provider.id}`, models: await Promise.all(models.map(async model => {
          const resolved = await ctx.llm.resolveModelInfo(`muse-cloud-${provider.id}`, model.id)
          const configured = provider.models.find(candidate => candidate.id === model.id)
          assert.equal(resolved.context.contextWindow, configured.contextWindow)
          return { id: model.id, name: model.name, contextWindow: resolved.context.contextWindow, maxTokens: configured.maxTokens }
        })) })
      }
      assert.deepEqual(available.flatMap(provider => provider.models.map(model => model.id)), capabilityCatalog
        ? catalog.providers.flatMap(provider => provider.models.map(model => model.id)) : listedModelIds)
      if (excludesStandaloneAa) {
        assert.equal(catalog.providers[0].id, 'aa')
        assert.ok(!providerIds.includes('muse-cloud-aa'))
        const personal = (await ctx.llm.listModels('personal')).map(model => ({ id: model.id, name: model.name }))
        assert.deepEqual(personal, [{ id: 'gemini-personal', name: 'Personal Gemini' }])
        available.push({ provider: 'personal', models: personal })
      }
      const currentDefault = ctx.agentDefaultModel.currentSelection()
      if (preservesNewerDefault) {
        assert.ok(defaultSelectionConflict)
        assert.deepEqual(currentDefault, selectedModel)
        assert.deepEqual(ctx.get('settings').describe().find(row => row.ns === 'agent-default-model')?.user, selectedModel)
      }
      return [{ type: 'text', text: JSON.stringify({ default: currentDefault, available,
        ...(preservesNewerDefault ? { defaultSelectionConflict } : {}) }) }]
    },
  })))
  if (contentRefusal) {
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'turn/end') return
      if (rejected) throw rejected
      assert.equal(requests.length, 1)
      assert.equal(supplierSubmissions, 1)
      const events = session.snapshotEvents()
      const retryEvents = events.filter(event => event.type === 'llm/retry').length
      assert.equal(retryEvents, 0)
      const attempts = events.filter(event => event.type === 'assistant/attempt')
      assert.equal(attempts.length, 1)
      const finish = attempts[0].data.stream.find(entry => entry.type === 'chunk' && entry.chunk.type === 'finish')
      assert.deepEqual(finish?.chunk.reason, { kind: 'error', failure: {
        code: 'CONTENT_FILTER',
        message: '剧变内容审核拒收；原样重发不会过：去掉或换掉最近读进来的图、改写敏感描写，或换模型',
      } })
      assert.deepEqual(event.data.reason, { kind: 'error', error: finish.chunk.reason.failure })
      const serialized = JSON.stringify(events)
      for (const secret of ['snapshot-session', 's'.repeat(43), 'fixture-password']) {
        assert.ok(!serialized.includes(secret))
      }
      writeFileSync(join(process.cwd(), 'content-refusal-observation.json'), JSON.stringify({
        supplierSubmissions, retryEvents, failureCode: finish.chunk.reason.failure.code,
      }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    })
  }
  ctx.on('agent/turn-stopping', async ({ agent }) => {
    if (contentRefusal) return
    if (rejected) throw rejected
    assert.equal(requests.length, providerFailover ? 8 : refusal ? 6 : 2)
    if (providerFailover) {
      assert.equal(fallbackRequests.length, 2)
      const events = agent.session.snapshotEvents()
      assert.equal(events.filter(event => event.type === 'llm/retry').length, 5)
      assert.equal(events.filter(event => event.type === 'assistant/attempt').length, 6)
      assert.equal(events.filter(event => event.type === 'user/message' && event.data.source?.kind === 'user').length, 1)
      assert.deepEqual(events.filter(event => event.type === 'model/selection').map(event => ({
        provider: event.data.provider, model: event.data.model,
      })), [fallbackModel])
    }
    const config = agent.session.requestHeader()?.config
    assert.equal(config.reasoningEffort, officialGlm ? 'max' : 'low')
    assert.deepEqual({ provider: config.provider, model: config.model }, providerFailover ? fallbackModel : selectedModel)
    assert.ok(!JSON.stringify(agent.session.snapshotEvents()).includes('snapshot-session'))
    assert.ok(!JSON.stringify(agent.session.snapshotEvents()).includes('s'.repeat(43)))
    assert.ok(!JSON.stringify(agent.session.snapshotEvents()).includes('fixture-password'))
    await assert.rejects(readFile(join(home, 'model-access.json'), 'utf8'), { code: 'ENOENT' })
  })
}
