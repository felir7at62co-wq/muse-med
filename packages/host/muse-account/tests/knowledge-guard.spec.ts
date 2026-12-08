/** knowledgeGuard: the shared 考题 fingerprint cases, the lines a file tool adds, and refusals through the real tool executor. */
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { defineContentToolFixture, executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addedLines, callChanges, createExamTextCheck, ExamGuard, GUARD_REFUSAL, idCandidates, mountKnowledgeGuard } from '../src/knowledge-guard.ts'

vi.mock('node:fs', async original => ({ ...await original<typeof import('node:fs')>() }))

interface Fixture { entry: number; cases: Array<{ about: string; text: string; hits: string[] }>; document: unknown }
const FIXTURE = JSON.parse(readFileSync(new URL('../../../../services/muse-console/fixtures/exam-guard.json', import.meta.url), 'utf8')) as Fixture
const NAME = '星河尽头的约定'
const COPIED = FIXTURE.cases[0]!.text

const signal = new AbortController().signal
const contexts: Context[] = []
const directories: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('the fingerprint file', () => {
  const guard = new ExamGuard(JSON.stringify(FIXTURE.document))
  it.each(FIXTURE.cases)('$about', ({ text, hits }) => {
    const found = guard.check(text)
    expect(found.map(hit => hit.kind).sort()).toEqual([...hits].sort())
    expect(found.every(hit => hit.entry === FIXTURE.entry)).toBe(true)
  })

  it('names the longest run of pieces for a copied passage', () => {
    expect(guard.check(COPIED)).toEqual([{ entry: FIXTURE.entry, kind: 'text', size: 7 }])
  })

  it('keeps a match when the original repeats the same piece many times', () => {
    const piece = createHash('sha256').update('a').digest().subarray(0, 8)
    const texts = [Buffer.concat(Array.from({ length: 20 }, () => piece)).toString('base64')]
    const repeated = new ExamGuard(JSON.stringify({ version: 1, salt: '', gram: 1, run: 1, entries: [{ id: 1, texts, names: {}, ids: [] }] }))
    expect(repeated.check('a')).toEqual([{ entry: 1, kind: 'text', size: 1 }])
  })

  it('refuses a file that is not a version 1 document', () => {
    expect(() => new ExamGuard('{"version":2}')).toThrow()
    expect(() => new ExamGuard('not json')).toThrow()
  })

  it('reads 剧壳 ids after 剧壳 or on a shells line, and every word as a work id', () => {
    expect(idCandidates('剧壳-007_a 和 hongguo:12-34')).toEqual(expect.arrayContaining(
      ['shell:007_a', 'shell:7_a', 'shell:007', 'shell:7', 'shell:a', 'work:hongguo', 'work:12-34', 'work:12', 'work:34']))
    expect(idCandidates('一共 625 元')).not.toContain('shell:625')
    expect(idCandidates('shells: [625]')).toContain('shell:625')
    expect(idCandidates('--- ___')).toEqual([])
  })
})

describe('the shared check', () => {
  it('checks any text, logs where a hit came from and never the text, and holds nothing while the file is unusable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'muse-exam-check-'))
    directories.push(dir)
    const fingerprints = join(dir, 'exam-guard.json')
    const ctx = new Context()
    contexts.push(ctx)
    const info = vi.spyOn(ctx.logger, 'info').mockImplementation(() => undefined)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const check = createExamTextCheck(ctx, fingerprints)
    expect(check(`第一集 ${NAME}`, '剧本/第1集.md')).toEqual([])
    expect(warn).toHaveBeenCalledOnce()
    writeFileSync(fingerprints, JSON.stringify(FIXTURE.document))
    expect(check(`第一集 ${NAME}`, '剧本/第1集.md')).toEqual([{ entry: FIXTURE.entry, kind: 'name', size: 7 }])
    expect(check(COPIED)).toEqual([{ entry: FIXTURE.entry, kind: 'text', size: 7 }])
    expect(check('今天复盘了节奏。', '剧本/第2集.md')).toEqual([])
    const lines = info.mock.calls.map(([line]) => String(line))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('剧本/第1集.md')
    expect(lines.join('\n')).not.toContain(NAME)
    expect(lines.join('\n')).not.toContain(COPIED.slice(0, 12))
    writeFileSync(fingerprints, 'not json')
    expect(check(NAME)).toEqual([])
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('needs an absolute fingerprint path', () => {
    expect(() => createExamTextCheck(new Context(), 'exam-guard.json')).toThrow(/absolute/)
  })

  it('logs an unreadable fingerprint file without exposing the returned error detail', () => {
    const dir = mkdtempSync(join(tmpdir(), 'muse-exam-check-'))
    directories.push(dir)
    const fingerprints = join(dir, 'exam-guard.json')
    const ctx = new Context()
    contexts.push(ctx)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const stat = vi.spyOn(fs, 'statSync').mockImplementationOnce(() => { throw new Error('no filesystem code') })
    const read = vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => { throw 'private read failure' })
    try { expect(createExamTextCheck(ctx, fingerprints)(NAME)).toEqual([]) }
    finally { read.mockRestore(); stat.mockRestore() }
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `exam guard: the fingerprint file ${fingerprints} cannot be used (unknown); texts are not checked`,
    )
  })
})

describe('the lines a call adds', () => {
  it('leaves out lines the file already held, as often as it held them', () => {
    expect(addedLines('a\nb\nb\n', 'a\nb\nc\nb\nb\n')).toBe('c\nb')
    expect(addedLines('a\r\nb', 'a\nb')).toBe('')
  })

  it('reads write, edit and apply_patch, and nothing for a call the tool would refuse', () => {
    const dir = mkdtempSync(join(tmpdir(), 'muse-knowledge-guard-'))
    directories.push(dir)
    writeFileSync(join(dir, 'page.md'), 'one\ntwo\n')
    expect(callChanges('write', { file_path: 'new.md', content: 'x' }, dir)).toEqual([{ path: join(dir, 'new.md'), before: '', after: 'x' }])
    expect(callChanges('edit', { file_path: 'page.md', old_string: 'two', new_string: 'three' }, dir))
      .toEqual([{ path: join(dir, 'page.md'), before: 'one\ntwo\n', after: 'one\nthree\n' }])
    expect(callChanges('edit', { file_path: 'page.md', old_string: 'absent', new_string: 'x' }, dir)).toEqual([])
    const patch = ['*** Begin Patch', '*** Add File: added.md', '+hello', '*** Update File: page.md', '*** Move to: moved.md', '@@', ' one', '-two',
      '+2', '*** End Patch'].join('\n')
    expect(callChanges('apply_patch', { input: patch }, dir)).toEqual([
      { path: join(dir, 'added.md'), before: '', after: 'hello\n' },
      { path: join(dir, 'moved.md'), before: '', after: 'one\n2\n' },
    ])
    expect(callChanges('apply_patch', { input: 'not a patch' }, dir)).toEqual([])
    expect(callChanges('bash', { command: 'echo' }, dir)).toEqual([])
  })

  it('tracks an all-occurrences edit and reports only updates that produce new content', () => {
    const dir = mkdtempSync(join(tmpdir(), 'muse-knowledge-guard-'))
    directories.push(dir)
    const file = join(dir, 'page.md')
    writeFileSync(file, 'one\none\n')
    expect(callChanges('edit', { file_path: 'page.md', old_string: 'one', new_string: 'new', replace_all: true }, dir))
      .toEqual([{ path: file, before: 'one\none\n', after: 'new\nnew\n' }])
    const patch = (...lines: string[]) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n')
    expect(callChanges('apply_patch', { input: patch('*** Delete File: page.md') }, dir)).toEqual([])
    expect(callChanges('apply_patch', { input: patch('*** Update File: missing.md', '@@', '-one', '+2') }, dir)).toEqual([])
    expect(callChanges('apply_patch', { input: patch('*** Update File: page.md', '@@', '-absent', '+2') }, dir)).toEqual([])
    expect(callChanges('apply_patch', { input: patch('*** Update File: page.md', '@@', '-one', '+2') }, dir))
      .toEqual([{ path: file, before: 'one\none\n', after: '2\none\n' }])
  })
})

async function mounted() {
  const dir = mkdtempSync(join(tmpdir(), 'muse-knowledge-guard-'))
  directories.push(dir)
  const root = join(dir, '知识库')
  const fingerprints = join(dir, 'exam-guard.json')
  mkdirSync(root)
  writeFileSync(fingerprints, JSON.stringify(FIXTURE.document))
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  const ran: string[] = []
  for (const name of ['write', 'edit', 'apply_patch']) {
    ctx.tools.register(defineContentToolFixture({
      name, description: `${name} fixture`,
      parameters: { file_path: { type: 'string' }, content: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' },
        input: { type: 'string' }, replace_all: { type: 'boolean' } },
      async execute() {
        ran.push(name)
        return [{ type: 'text', text: 'ran' }]
      },
    }))
  }
  const guard = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => { mountKnowledgeGuard(scope, root, createExamTextCheck(scope, fingerprints)) } })
  await guard
  let calls = 0
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await executeModelToolFixture(ctx, { signal, callId: ToolCallId(`k${++calls}`), name, arguments: args })
    return { refused: result.isError, text: JSON.stringify(result.content) }
  }
  return { dir, root, fingerprints, ran, call, guard }
}

describe('Muse file tools under knowledgeGuard', () => {
  it('delegates to the file tool for an edit with nothing to change', async () => {
    const { root, ran, call } = await mounted()
    expect((await call('edit', { file_path: join(root, 'absent.md'), old_string: 'one', new_string: NAME })).refused).toBe(false)
    expect(ran).toEqual(['edit'])
  })

  it('still checks the requested path when its ancestors cannot be resolved', async () => {
    const { root, ran, call } = await mounted()
    const realpath = vi.spyOn(fs, 'realpathSync').mockImplementation(() => { throw new Error('path lookup unavailable') })
    try { expect((await call('write', { file_path: join(root, 'a.md'), content: NAME })).refused).toBe(true) }
    finally { realpath.mockRestore() }
    expect(ran).toEqual([])
  })

  it('refuses a write into the knowledge base that names a held drama, saying only to write it another way', async () => {
    const { root, ran, call } = await mounted()
    const refused = await call('write', { file_path: join(root, '剧目', 'a.md'), content: `# 笔记\n${NAME} 的第一集\n` })
    expect(refused.refused).toBe(true)
    expect(refused.text).toContain(GUARD_REFUSAL)
    expect(refused.text).not.toContain(NAME)
    expect(ran).toEqual([])
    expect((await call('write', { file_path: join(root, '剧目', 'b.md'), content: '今天复盘了节奏。\n' })).refused).toBe(false)
    expect(ran).toEqual(['write'])
  })

  it('checks every way a call reaches the knowledge base, and nothing outside it', async () => {
    const { dir, root, ran, call } = await mounted()
    expect((await call('write', { file_path: join(dir, 'outside.md'), content: NAME })).refused).toBe(false)
    symlinkSync(root, join(dir, 'link'), 'dir')
    expect((await call('write', { file_path: join(dir, 'link', 'c.md'), content: NAME })).refused).toBe(true)
    const patch = ['*** Begin Patch', `*** Add File: ${join(root, 'd.md')}`, ...COPIED.split('\n').map(line => `+${line}`), '*** End Patch'].join('\n')
    expect((await call('apply_patch', { input: patch })).refused).toBe(true)
    expect(ran).toEqual(['write'])
  })

  it('lets an edit through when the held name was there before and the edit adds none', async () => {
    const { root, ran, call } = await mounted()
    writeFileSync(join(root, 'old.md'), `${NAME} 是以前写的\n节奏一般\n`)
    expect((await call('edit', { file_path: join(root, 'old.md'), old_string: '节奏一般', new_string: '节奏很快' })).refused).toBe(false)
    expect((await call('edit', { file_path: join(root, 'old.md'), old_string: '节奏一般', new_string: `又是${NAME}` })).refused).toBe(true)
    expect(ran).toEqual(['edit'])
  })

  it('reads the file again when it changes, lets writes through while it is missing, and stops when disposed', async () => {
    const { root, fingerprints, call, guard } = await mounted()
    const page = { file_path: join(root, 'e.md'), content: NAME }
    expect((await call('write', page)).refused).toBe(true)
    writeFileSync(fingerprints, JSON.stringify({ ...FIXTURE.document as object, entries: [] }))
    expect((await call('write', page)).refused).toBe(false)
    rmSync(fingerprints)
    expect((await call('write', page)).refused).toBe(false)
    writeFileSync(fingerprints, JSON.stringify(FIXTURE.document))
    expect((await call('write', page)).refused).toBe(true)
    await guard.dispose()
    expect((await call('write', page)).refused).toBe(false)
  })

  it('needs an absolute knowledge base path', () => {
    const ctx = new Context()
    expect(() => { mountKnowledgeGuard(ctx, '知识库', createExamTextCheck(ctx, '/x.json')) }).toThrow(/absolute/)
  })
})
