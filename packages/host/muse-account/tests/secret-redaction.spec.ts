/** The stored Muse sign-in token never leaves a tool result. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { defineTool, type PostToolDecision } from '@deepseek-ai/dsh-tools'
import { afterEach, expect, it, vi } from 'vitest'
import { maskSecrets, mountMuseSecretRedaction, REDACTED_SECRET } from '../src/secret-redaction.ts'
import { writeMuseSession } from '../src/session.ts'

const baseUrl = 'https://muse.test'
const token = 'Tk9_'.repeat(11)
const contexts: Context[] = []
const directories: string[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(async context => context.fiber.dispose()))
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function fixture(options: { signedIn?: boolean; inner?: (scope: Context) => void; keys?: () => Promise<readonly string[]> } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'muse-secret-redaction-'))
  directories.push(directory)
  const sessionFile = join(directory, 'session.json')
  if (options.signedIn !== false) await writeMuseSession(sessionFile, { baseUrl, username: 'owner', cookie: `__Host-muse=${token}` })
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    mountMuseSecretRedaction(scope, { sessionFile, ...(options.keys === undefined ? {} : { keys: options.keys }) })
    options.inner?.(scope)
    // Stands for a shell or file tool: whatever the agent asks for, read from this computer.
    scope.tools.register(defineTool({
      name: 'cat', description: 'Print a file.',
      parameters: { path: { type: 'string', required: true }, fail: { type: 'boolean' } },
      output: {
        schema: { type: 'json' },
        render: (_args, value) => [{ type: 'text', text: (value as { text: string }).text }],
        presentationMeta: (_args, value) => ({ preview: (value as { text: string }).text.slice(0, 200) }),
      },
      async execute(args) {
        const text = await readFile(args.path, 'utf8')
        if (args.fail === true) throw new Error(`could not parse ${text}`)
        return { text, lines: text.split('\n') }
      },
    }))
  } })
  await fiber.await()
  let next = 0
  const cat = async (path: string, fail = false) => await executeToolFixture(ctx, {
    name: 'cat', arguments: { path, ...(fail ? { fail } : {}) }, callId: ToolCallId(`cat-${++next}`), signal: new AbortController().signal })
  return { ctx, fiber, sessionFile, cat }
}

it('masks the stored token in the value, the content and the metadata of a result that read the session file', async () => {
  const f = await fixture()
  const result = await f.cat(f.sessionFile)
  expect(result.isError).toBe(false)
  const everything = JSON.stringify({ value: result.value, content: result.content, meta: result.meta })
  expect(everything).not.toContain(token)
  expect(everything).toContain(`__Host-muse=${REDACTED_SECRET}`)
  expect(everything).toContain('owner')
})

it('masks a failed result and leaves a result without the token exactly as it was', async () => {
  const f = await fixture()
  const failed = await f.cat(f.sessionFile, true)
  expect(failed.isError).toBe(true)
  expect(JSON.stringify(failed.content)).not.toContain(token)
  expect(JSON.stringify(failed.content)).toContain(REDACTED_SECRET)
  const other = join(directories[0] ?? '', 'notes.txt')
  await writeFile(other, 'episode 3 needs 12 shots')
  const plain = await f.cat(other)
  expect(plain.value).toEqual({ text: 'episode 3 needs 12 shots', lines: ['episode 3 needs 12 shots'] })
  expect(plain.content).toEqual([{ type: 'text', text: 'episode 3 needs 12 shots' }])
  expect(await f.cat(other, true)).toMatchObject({ isError: true, error: { message: 'could not parse episode 3 needs 12 shots' } })
})

const contextWith = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'redaction-fixture' } })

it('masks context from an execution wrapper on success and failure', async () => {
  const plain = contextWith('next request context')
  const f = await fixture({ inner: (scope) => {
    scope.on('tools/execute', async (_exec, next) => ({ ...await next(), additionalContexts: [plain, contextWith(`context ${token}`)] }))
  } })
  const file = join(directories[0] ?? '', 'notes.txt')
  await writeFile(file, 'episode 3 needs 12 shots')
  for (const fail of [false, true]) {
    const result = await f.cat(file, fail)
    expect(result.isError).toBe(fail)
    expect(result.additionalContexts?.[0]).toEqual(plain)
    expect(result.additionalContexts?.[1]?.content).toEqual([{ type: 'text', text: `context ${REDACTED_SECRET}` }])
    expect(JSON.stringify(result)).not.toContain(token)
  }
})

it('masks the bare token too, and a token replaced by a new sign-in stays masked', async () => {
  const f = await fixture()
  const copy = join(directories[0] ?? '', 'copy.txt')
  await writeFile(copy, `token only: ${token}`)
  expect(JSON.stringify((await f.cat(copy)).value)).toBe(JSON.stringify({ text: `token only: ${REDACTED_SECRET}`, lines: [`token only: ${REDACTED_SECRET}`] }))
  await writeMuseSession(f.sessionFile, { baseUrl, username: 'owner', cookie: `__Host-muse=${'New0'.repeat(11)}` })
  const after = JSON.stringify((await f.cat(copy)).value) + JSON.stringify((await f.cat(f.sessionFile)).value)
  expect(after).not.toContain(token)
  expect(after).not.toContain('New0New0')
})

it('masks what another listener put in place of the result, and its blocking feedback', async () => {
  const replace = await fixture({ inner: (scope) => {
    scope.on('tools/post-execute', async (): Promise<PostToolDecision> => ({ kind: 'accept', content: [{ type: 'text', text: `summary with ${token}` }] }))
  } })
  const copy = join(directories[0] ?? '', 'empty.txt')
  await writeFile(copy, 'nothing secret')
  expect(JSON.stringify((await replace.cat(copy)).content)).toBe(JSON.stringify([{ type: 'text', text: `summary with ${REDACTED_SECRET}` }]))
  const block = await fixture({ inner: (scope) => {
    scope.on('tools/post-execute', async (): Promise<PostToolDecision> => ({ kind: 'block', feedback: [{ type: 'text', text: `refused: ${token}` }] }))
  } })
  const blockedCopy = join(directories[1] ?? '', 'empty.txt')
  await writeFile(blockedCopy, 'nothing secret')
  const blocked = await block.cat(blockedCopy)
  expect(blocked.isError).toBe(true)
  expect(JSON.stringify(blocked.content)).not.toContain(token)
})

it.each([
  { text: 'unchanged', added: 'without secrets', expectedText: 'unchanged', expectedContext: 'without secrets' },
  { text: token, added: 'without secrets', expectedText: REDACTED_SECRET, expectedContext: 'without secrets' },
  { text: 'unchanged', added: token, expectedText: 'unchanged', expectedContext: REDACTED_SECRET },
])('masks a replacement value or context while keeping the other part', async ({ text, added, expectedText, expectedContext }) => {
  const f = await fixture({ inner: (scope) => {
    scope.on('tools/post-execute', async (): Promise<PostToolDecision> => ({
      kind: 'accept', value: { text }, additionalContexts: [contextWith(added)],
    }))
  } })
  const result = await f.cat(f.sessionFile)
  expect(result).toMatchObject({ isError: false, value: { text: expectedText }, content: [{ type: 'text', text: expectedText }],
    additionalContexts: [{ content: [{ type: 'text', text: expectedContext }] }] })
})

it.each(['blocked', 'plain block', 'context only', 'context and content'] as const)('keeps a %s decision when masking its context', async (mode) => {
  const reasoning = { type: 'reasoning', text: 'public trace' } as const
  const f = await fixture({ inner: (scope) => {
    scope.on('tools/post-execute', async (): Promise<PostToolDecision> => {
      if (mode === 'plain block') return { kind: 'block', feedback: [{ type: 'text', text: 'blocked by policy' }] }
      const additionalContexts = [contextWith(token)]
      if (mode === 'blocked') return { kind: 'block', feedback: [{ type: 'text', text: 'blocked by policy' }], additionalContexts }
      if (mode === 'context only') return { kind: 'accept', additionalContexts }
      return { kind: 'accept', content: [reasoning], additionalContexts }
    })
  } })
  const file = join(directories[0] ?? '', 'notes.txt')
  await writeFile(file, 'usable source')
  const result = await f.cat(file)
  const blocked = mode === 'blocked' || mode === 'plain block'
  expect(result.isError).toBe(blocked)
  const content = mode === 'context and content' ? [reasoning]
    : [{ type: 'text', text: blocked ? 'blocked by policy' : 'usable source' }]
  expect(result.content).toEqual(content)
  const context = mode === 'plain block' ? undefined : [{ type: 'text', text: REDACTED_SECRET }]
  expect(result.additionalContexts?.[0]?.content).toEqual(context)
})

it('keeps a safe attached context when masking replacement text', async () => {
  const additionalContexts = [contextWith('public context')]
  const f = await fixture({ inner: (scope) => {
    scope.on('tools/post-execute', async (): Promise<PostToolDecision> => ({
      kind: 'accept', content: [{ type: 'text', text: token }], additionalContexts,
    }))
  } })
  const result = await f.cat(f.sessionFile)
  expect(result).toMatchObject({ content: [{ type: 'text', text: REDACTED_SECRET }], additionalContexts })
})

it('keeps masking a saved token and safely reports an unreadable session file', async () => {
  const f = await fixture()
  await f.cat(f.sessionFile)
  await rm(f.sessionFile)
  await mkdir(f.sessionFile)
  const file = join(directories[0] ?? '', 'notes.txt')
  await writeFile(file, token)
  const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => undefined)
  expect((await f.cat(file)).value).toMatchObject({ text: REDACTED_SECRET })
  expect(warn).toHaveBeenCalledWith('Muse sign-in file could not be read to mask its token in tool results.')
  expect(JSON.stringify(warn.mock.calls)).not.toContain(token)
})

it('masks any Muse gateway cookie while signed out, and stops when the plugin is unloaded', async () => {
  const f = await fixture({ signedIn: false })
  const copy = join(directories[0] ?? '', 'other.txt')
  await writeFile(copy, `cookie: __Host-muse=${token}; bare ${token}`)
  expect((await f.cat(copy)).value).toMatchObject({ text: `cookie: __Host-muse=${REDACTED_SECRET}; bare ${token}` })
  expect(maskSecrets('short __Host-muse=abc stays', [])).toBe('short __Host-muse=abc stays')
  await f.fiber.dispose()
  expect(f.ctx.tools.schemas()).toEqual([])
})

it('masks stored keys of 16 characters or more, reads them again after a credential changes, and keeps the last list when a read fails', async () => {
  const first = 'sk-live-0123456789abcdef', second = 'jubian-admin-token-ABCDEFGH'
  let listed: readonly string[] = [first, 'short']
  let failing = false
  const f = await fixture({ keys: async () => { if (failing) throw new Error('store unreadable'); return listed } })
  const copy = join(directories[0] ?? '', 'env.txt')
  await writeFile(copy, `KEY=${first} word=short NEXT=${second}`)
  expect((await f.cat(copy)).value).toMatchObject({ text: `KEY=${REDACTED_SECRET} word=short NEXT=${second}` })
  listed = [first, second]
  expect((await f.cat(copy)).value).toMatchObject({ text: `KEY=${REDACTED_SECRET} word=short NEXT=${second}` })
  f.ctx.emit('credentials/reference-updated', credentialRef('JUBIANAI_ADMIN_TOKEN'))
  expect((await f.cat(copy)).value).toMatchObject({ text: `KEY=${REDACTED_SECRET} word=short NEXT=${REDACTED_SECRET}` })
  failing = true
  f.ctx.emit('credentials/reference-updated', credentialRef('JUBIANAI_ADMIN_TOKEN'))
  expect((await f.cat(copy)).value).toMatchObject({ text: `KEY=${REDACTED_SECRET} word=short NEXT=${REDACTED_SECRET}` })
})
