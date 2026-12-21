import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyLoopbackServerEffect } from '../loopback-fixture-server.mjs'
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const account = await importSnapshotModule(new URL('../../../packages/host/muse-account/src/index.ts', import.meta.url),
  new URL('../../../packages/host/muse-account/lib/types/index.js', import.meta.url))
export const name = 'snapshot-muse-malformed-response'
export const inject = ['llm', 'agentDefaultModel']

export async function apply(ctx) {
  const home = await mkdtemp(join(tmpdir(), 'muse-invalid-response-'))
  ctx.effect(() => () => rm(home, { recursive: true, force: true }))
  const model = { id: 'deepseek-flash', name: 'Flash', contextWindow: 128000, maxTokens: 2048,
    input: ['text'], reasoningEfforts: { low: 'low' }, defaultReasoningEffort: 'low' }
  let baseUrl
  let requests = 0
  await applyLoopbackServerEffect(ctx, {
    label: name,
    onListening(address) { baseUrl = 'http://127.0.0.1:' + address.port },
    onCleanup() { assert.equal(requests, 1) },
    requestListener(request, response) {
      request.resume()
      const json = value => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      switch (request.url) {
        case '/api/desktop-login/start':
          return json({ id: 'a'.repeat(43), secret: 's'.repeat(43), code: 'A1B2C3D4', expiresAt: Date.now() + 600000,
            pollIntervalMs: 2000, authorizeUrl: baseUrl + '/desktop-login?attempt=' + 'a'.repeat(43) })
        case '/api/desktop-login/check':
          response.setHeader('set-cookie', '__Host-muse=fixture; Path=/; HttpOnly')
          return json({ state: 'signed-in' })
        case '/api/muse.account':
          return json({ username: 'fixture' })
        case '/api/desktop-models/providers':
          return json({ providers: [{ id: 'deepseek-official', name: 'DeepSeek', models: [model] }] })
        case '/api/desktop-models/deepseek-official/chat/completions': {
          requests++
          const call = { index: 0, id: 'call_invalid', type: 'function', function: { name: 'write', arguments: '[]' } }
          const frames = [{ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] }, finish_reason: null }] },
            { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3, completion_tokens: 2 } }]
          response.writeHead(200, { 'content-type': 'text/event-stream' })
          for (const frame of frames) response.write('data: ' + JSON.stringify(frame) + '\n\n')
          response.end('data: [DONE]\n\n')
          return
        }
        default: response.writeHead(404).end()
      }
    },
  })
  await ctx.plugin(account, { baseUrl, accountHome: home, remoteAccess: false }).await()
  const service = ctx.get('museAccount')
  assert.ok(service instanceof account.MuseAccountService)
  ctx.on('agent/created', async () => {
    const attempt = await service.startBrowserLogin()
    assert.equal((await service.checkBrowserLogin(attempt.id)).state, 'signed-in')
  })
}
