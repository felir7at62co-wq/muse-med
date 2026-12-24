/** Live host requests and inbox claims, with the test owning the loop boundaries so no model runs. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionHeader } from '@deepseek-ai/dsh-session'
import type { PeerScope, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { afterEach, expect, it, vi } from 'vitest'
import { provideBrowserCredentials } from '../../gateway/tests/browser-credentials.ts'
import type { SessionRequestId } from '../src/types.ts'
import { createSessionTestController } from './test-remote.ts'

const contexts = new Set<Context>()
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all([...contexts].map(ctx => ctx.fiber.dispose()))
  contexts.clear()
})

async function desktop(child = false) {
  const ctx = new Context()
  contexts.add(ctx)
  await ctx.plugin(TypertRegistry)
  await mountAgentLoopTestDependencies(ctx)
  const loop = await mountAgentLoopTestHarness(ctx)
  const sessionId = SessionId('native-turn')
  const meta: Partial<SessionHeader> = child
    ? { origin: 'subagent', parentSession: SessionId('parent'), delegationDepth: 1 }
    : {}
  const agent = await loop.create(sessionId, {}, meta)
  const controller = await createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
  provideBrowserCredentials(ctx)
  await ctx.plugin(Connection)
  ctx.connection.authenticatedDesktopUrl('http://127.0.0.1:4321')
  const { desktopPeer: shell, browserPeer: browser } = ctx.connection
  if (shell === undefined) throw new Error('native shell was not registered')
  vi.spyOn(agent, 'followup').mockImplementation((message) => { agent.inbox.append('next-turn', message) })
  vi.spyOn(agent, 'steer').mockImplementation((message) => { agent.inbox.append('next-step', message) })
  const remote = (peer: PeerScope, method: string) => {
    const invocation: RemoteInvocation = {
      request: { namespace: 'session', method, args: {} }, peer, service: 'sessionController',
      signal: new AbortController().signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    }
    return ctx.extend({ invocation }).sessionController
  }
  const send = (id: string, peer: PeerScope = shell, mode: 'queue' | 'steer' = 'queue') =>
    remote(peer, 'prompt').prompt({ sessionId, requestId: id as SessionRequestId, mode, content: [{ type: 'text', text: id }] }, peer.signal)
  const change = (peer: PeerScope, action: 'edit' | 'steer') => remote(peer, 'updateQueue').updateQueue({
    sessionId, itemId: agent.inbox.nextTurn[0]!.id, action: action === 'steer'
      ? { kind: 'steer' } : { kind: 'edit', content: [{ type: 'text', text: 'edited' }] },
  })
  const { session } = agent
  let turn = 0
  const owns = () => controller.isDesktopOwnerTurn(agent)
  const admit = (steer = false) => {
    if (!steer) session.append('turn/start', { turn: ++turn })
    for (const input of loop.claim(agent, steer ? 'next-step' : 'next-turn', turn)) {
      session.append('user/message', input, { surfaceOp: 'append' })
    }
    return owns()
  }
  const close = () => { session.append('turn/end', { turn, reason: { kind: 'completed' } }) }
  return { agent, shell, browser, session, controller, send, change, admit, owns, close, loop }
}

it('binds first and subsequent native requests to their consumed turn, never to repeated requests or copied messages', async () => {
  const f = await desktop()
  await f.send('first')
  const original = f.agent.inbox.nextTurn[0]!
  expect(f.owns()).toBe(false)
  expect(f.admit()).toBe(true)
  await f.send('second')
  await f.send('first')
  expect(f.agent.inbox.nextTurn).toHaveLength(1)
  f.close()
  expect(f.owns()).toBe(false)
  expect(f.admit()).toBe(true)
  f.close()
  f.agent.inbox.append('next-turn', original)
  expect(f.admit()).toBe(false)
  f.close()
  await f.send('new native request')
  expect(f.admit()).toBe(true)
  await f.shell.dispose()
  expect(f.owns()).toBe(false)
  f.close()
})

it('does not grant a browser with an owner principal or trust a mixed or background turn', async () => {
  const f = await desktop()
  await f.send('f292689b-45cc-4d49-825b-4db2d848a0dd', f.browser)
  expect(f.admit()).toBe(false)
  await f.send('steer', f.shell, 'steer')
  expect(f.admit(true)).toBe(false)
  f.close()
  await f.send('direct')
  expect(f.admit()).toBe(true)
  await f.send('browser', f.browser, 'steer')
  expect(f.admit(true)).toBe(false)
  f.close()
  f.agent.inbox.append('next-step', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'forwarded' }] }))
  await f.send('mixed')
  expect(f.admit()).toBe(false)
  f.close()
})

it('preserves only native edits and queued steering, revoking an owner receipt on foreign replacement', async () => {
  const f = await desktop()
  await f.send('root')
  await f.change(f.shell, 'edit')
  expect(f.admit()).toBe(true)
  await f.send('later')
  const status = vi.spyOn(f.agent, 'status', 'get').mockReturnValue('running')
  await f.change(f.shell, 'steer')
  status.mockRestore()
  expect(f.admit(true)).toBe(true)
  f.close()
  await f.send('queued')
  await f.change(f.browser, 'edit')
  expect(f.admit()).toBe(false)
  f.close()
})

it('revokes live, queued and validating prompts together and permits the next fresh prompt', async () => {
  const f = await desktop()
  await f.send('one')
  expect(f.admit()).toBe(true)
  await f.send('two')
  const validating = f.send('three')
  f.controller.revokeDesktopTurns()
  await validating
  expect(f.owns()).toBe(false)
  f.close()
  expect(f.admit()).toBe(false)
  f.close()
  expect(f.admit()).toBe(false)
  f.close()
  await f.send('fresh')
  expect(f.admit()).toBe(true)
  f.close()
})

it('rejects the same message on another live Agent, even before the original queue item is claimed', async () => {
  const f = await desktop()
  const other = await f.loop.create(SessionId('second-native-turn'), {}, {})
  await f.send('shared-id')
  other.inbox.append('next-turn', f.agent.inbox.nextTurn[0]!)
  other.session.append('turn/start', { turn: 1 })
  for (const input of f.loop.claim(other, 'next-turn', 1)) {
    other.session.append('user/message', input, { surfaceOp: 'append' })
  }
  expect(f.admit()).toBe(true)
  expect(f.controller.isDesktopOwnerTurn(other)).toBe(false)
  other.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(f.owns()).toBe(true)
  f.close()
})

it('does not elevate a direct Host prompt, a recovery retry, or a forwarded input with user fields', async () => {
  const f = await desktop()
  await f.controller.prompt({
    sessionId: f.session.id, requestId: 'ordinary-host' as SessionRequestId, mode: 'queue',
    content: [{ type: 'text', text: 'desktopOnly true' }],
  }, f.shell.signal)
  expect(f.admit()).toBe(false)
  f.close()
  f.agent.inbox.append('next-turn', createUserMessage({
    source: { kind: 'retry', rpcId: 'recovery' as SessionRequestId }, content: [],
  }))
  expect(f.admit()).toBe(false)
  await f.send('native-steer', f.shell, 'steer')
  expect(f.admit(true)).toBe(false)
  f.close()
  await f.send('native')
  expect(f.admit()).toBe(true)
  f.session.append('user/message', createUserMessage({
    source: { kind: 'user', rpcId: 'native' as SessionRequestId }, content: [{ type: 'text', text: 'copied' }],
  }), { surfaceOp: 'append' })
  expect(f.owns()).toBe(false)
  f.close()
})

it('keeps a native prompt across workspace, model, skill and clock context, which never grant authority themselves', async () => {
  const f = await desktop()
  const appendContext = () => {
    const sources = [
      { kind: 'runtime-context', form: 'snapshot', sections: [] },
      { kind: 'skill-catalog', form: 'catalog', entries: [] },
      { kind: 'time-context', form: 'snapshot', sections: [] },
      { kind: 'skill-invocation', form: 'instructions', name: 'example' },
      { kind: 'model-selection', form: 'notice', summary: 'changed' },
      { kind: 'agent-instructions', form: 'instructions', changes: [] as [] },
      { kind: 'muse-manuscript', form: 'notice', summary: 'source' },
      { kind: 'muse-file-history', form: 'notice', summary: 'file' },
    ] as const
    for (const source of sources) {
      f.session.append('user/message', createUserMessage({
        source, content: [{ type: 'text', text: 'context' }],
      }), { surfaceOp: 'append' })
    }
  }
  await f.send('native')
  expect(f.admit()).toBe(true)
  appendContext()
  expect(f.owns()).toBe(true)
  f.close()
  expect(f.admit()).toBe(false)
  appendContext()
  expect(f.owns()).toBe(false)
  f.close()
  await f.send('external', f.browser)
  expect(f.admit()).toBe(false)
  appendContext()
  expect(f.owns()).toBe(false)
  f.close()
})

it('distinguishes local policy notices from copied inbox messages and scheduled work', async () => {
  const f = await desktop()
  const notice = () => createUserMessage({ source: { kind: 'user-approval' }, content: [] })
  f.agent.inject(notice())
  expect(f.admit()).toBe(false)
  f.close()
  f.agent.inject(notice())
  await f.send('personal')
  expect(f.admit()).toBe(true)
  f.agent.inject(createUserMessage({ source: { kind: 'output-continuation' }, content: [] }))
  expect(f.admit(true)).toBe(true)
  f.agent.inject(createUserMessage({ source: { kind: 'schedule' }, content: [] }))
  expect(f.admit(true)).toBe(false)
  f.close()
  f.agent.inbox.append('next-step', notice())
  await f.send('mixed')
  expect(f.admit()).toBe(false)
  f.close()
  f.agent.inject(notice())
  await f.send('other', f.browser)
  expect(f.admit()).toBe(false)
  f.close()
})

it('never carries continuation evidence into a different turn or across an inbox replacement', async () => {
  const f = await desktop()
  await f.send('first')
  expect(f.admit()).toBe(true)
  f.agent.inject(createUserMessage({ source: { kind: 'output-continuation' }, content: [] }))
  f.close()
  await f.send('second')
  expect(f.admit()).toBe(false)
  f.close()
  const message = createUserMessage({ source: { kind: 'user-approval' }, content: [] })
  f.agent.inject(message)
  expect(f.agent.inbox.replace(message.id, message)).toBe(true)
  await f.send('third')
  expect(f.admit()).toBe(false)
  f.close()
})

it('cannot authorize a subagent even if the desktop can reach the child', async () => {
  const f = await desktop(true)
  await expect(f.send('child')).rejects.toMatchObject({ code: 'session/agent-busy' })
  f.agent.inbox.append('next-turn', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'child' }] }))
  expect(f.admit()).toBe(false)
  f.close()
})
