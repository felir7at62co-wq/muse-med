/** File history copies what file tools touch and tells a session when another one changed its file. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as FileHistory from '../src/file-history.ts'
import { FileHistoryBudget, FileHistoryStore } from '../src/file-history-store.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
})

let calls = 0

async function boot(config: FileHistory.Config = {}, options: { withoutRoot?: boolean; bots?: Record<string, string> } = {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'muse-file-history-')))
  const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-file-history-root-')))
  cleanups.push(() => rm(cwd, { recursive: true, force: true }), () => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(FileHistory, options.withoutRoot === true ? config : Object.assign({ root }, config))
  const bots = options.bots
  // The Host's Bot team (DS Bot) names the Bot a session belongs to.
  if (bots !== undefined) ctx.effect(() => ctx.provide('museCallLabels', { bot: (id: string) => bots[id] === undefined ? undefined : { id, name: bots[id] } }))
  // File tools as the real ones behave: intent waterfall before a write, observation after a read or write.
  ctx.effect(() => ctx.tools.register(defineContentToolFixture({
    name: 'fake_write', description: 'Fixture write',
    parameters: { path: { type: 'string' }, text: { type: 'string' } },
    async execute(args: { path: string; text: string }, exec) {
      const target = await ctx.fs.resolve(join(cwd, args.path))
      const intent = await ctx.waterfall('fs/write-intent', target, exec, () => undefined)
      const outcome = await ctx.fs.writeText(target, args.text, intent, exec.signal)
      ctx.emit('fs/observed', target, { kind: 'present', version: outcome.version }, exec)
      return [{ type: 'text', text: 'written' }]
    },
  })))
  ctx.effect(() => ctx.tools.register(defineContentToolFixture({
    name: 'fake_read', description: 'Fixture read',
    parameters: { path: { type: 'string' } },
    async execute(args: { path: string }, exec) {
      const target = await ctx.fs.resolve(join(cwd, args.path))
      const info = await ctx.fs.stat(target)
      if (info === undefined) {
        ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
        throw new Error(`cannot read "${args.path}": not found`)
      }
      const text = await ctx.fs.readText(target)
      ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)
      return [{ type: 'text', text }]
    },
  })))
  // A shell command writing the disk directly.
  ctx.effect(() => ctx.tools.register(defineContentToolFixture({
    name: 'bash', description: 'Fixture shell',
    parameters: { path: { type: 'string' }, text: { type: 'string' }, command: { type: 'string' }, workdir: { type: 'string' } },
    async execute(args: { path: string; text: string }) {
      await writeFile(join(cwd, args.path), args.text)
      return [{ type: 'text', text: 'ran' }]
    },
  })))
  const session = (id: string, parent?: string) => {
    const sessionId = SessionId(id)
    return Session.create(sessionId, [], { id: sessionId, version: SESSION_FORMAT_VERSION, createdAt: 0, cwd, isSeeded: false,
      ...parent === undefined ? {} : { parentSession: SessionId(parent) } })
  }
  const run = (owner: Session, name: string, args: Record<string, string>) => executeToolFixture(ctx, {
    callId: ToolCallId(`file-history-${++calls}`), name, arguments: args, signal: new AbortController().signal,
    agent: { session: owner } as never,
  })
  const rawNotice = (result: { additionalContexts?: readonly UserMessage[] }) => result.additionalContexts
    ?.filter(message => message.source.kind === 'muse-file-history')
    .flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : []))
    .join('\n')
  // The notice lines without the reminder every notice ends with.
  const notice = (result: { additionalContexts?: readonly UserMessage[] }) => rawNotice(result)?.replace(`\n${REREAD_ADVICE}`, '')
  return { ctx, cwd, root, session, run, notice, rawNotice }
}

const REREAD_ADVICE = '要改这些文件，先重读再写；这条提示不是要你停手。'

describe('file history notices', () => {
  it('tells the session whose file another session rewrote with a file tool, once', async () => {
    const t = await boot({}, { bots: { other: '转写24' } })
    const editor = t.session('editor'), other = t.session('other')
    await t.run(editor, 'fake_write', { path: 'release.md', text: '挂起\n' })
    await t.run(other, 'fake_read', { path: 'release.md' })
    const rewrite = await t.run(other, 'fake_write', { path: 'release.md', text: '照发\n' })
    expect(t.notice(rewrite)).toBeFalsy()
    const next = await t.run(editor, 'fake_read', { path: 'release.md' })
    const line = t.notice(next)!
    expect(line).toMatch(/^release\.md：该文件已被 Bot 转写24 于 \d{4}-\d\d-\d\d \d\d:\d\d:\d\d 改写；你上次看到的版本留在 (\S+)$/u)
    const kept = /留在 (\S+)$/u.exec(line)![1]!
    expect(kept.startsWith(t.root)).toBe(true)
    expect(await readFile(kept, 'utf8')).toBe('挂起\n')
    expect(t.notice(await t.run(editor, 'fake_read', { path: 'release.md' }))).toBeFalsy()
  })

  it('names the session whose shell call rewrote the file', async () => {
    const t = await boot({}, { bots: { shell: '转写24' } })
    const editor = t.session('editor'), shell = t.session('shell')
    await t.run(editor, 'fake_write', { path: 'frames.md', text: 'F00001\n' })
    expect(t.notice(await t.run(shell, 'bash', { path: 'frames.md', text: 'tNNN\n' }))).toBeFalsy()
    const seen = await t.run(editor, 'fake_write', { path: 'other.md', text: 'x' })
    expect(t.notice(seen)).toMatch(/frames\.md：该文件已被 Bot 转写24（运行命令期间）于 .* 改写；你上次看到的版本留在 /u)
  })

  it('lists every session whose command was running and marks the reader as one of them', async () => {
    const t = await boot({}, { bots: { other: '审稿3', editor: '转写24' } })
    const editor = t.session('editor'), other = t.session('other')
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let started!: () => void
    const running = new Promise<void>((resolve) => { started = resolve })
    // A second shell call of another session that is still running when the reader's own command writes.
    t.ctx.effect(() => t.ctx.tools.register(defineContentToolFixture({
      name: 'pwsh', description: 'Fixture held shell call',
      parameters: { path: { type: 'string' }, text: { type: 'string' } },
      async execute() {
        started()
        await held
        return [{ type: 'text', text: 'ran' }]
      },
    })))
    await t.run(editor, 'fake_write', { path: 'frames.md', text: 'F00001\n' })
    const background = t.run(other, 'pwsh', { path: 'side.md', text: 'x' })
    await running
    const result = await t.run(editor, 'bash', { path: 'frames.md', text: 'F00001 tNNN\n' })
    release()
    await background
    expect(t.notice(result)).toMatch(
      /^frames\.md：该文件已被 Bot 审稿3 或 Bot 转写24（你自己）（运行命令期间，当时共 2 个会话在跑命令，分不清是哪个；其中有你自己这一条线，也可能是你自己写的）于 .* 改写；你上次看到的版本留在 /u,
    )
  })

  it('names at most five sessions, marks the reader family, and counts the rest', () => {
    const sessions = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const names = (id: string): string => id.toUpperCase()
    const line = FileHistory.noticeLine('f.md', 'rewritten', { kind: 'shell', sessions }, 0, undefined, id => id === 'b' ? 'family' : undefined, names)
    expect(line).toContain('该文件已被 Bot A 或 Bot B（你的上级或下级会话） 或 Bot C 或 Bot D 或 Bot E 等 7 个（运行命令期间，当时共 7 个会话在跑命令，分不清是哪个；其中有你自己这一条线，也可能是你自己写的）于 ')
    expect(FileHistory.noticeLine('f.md', 'rewritten', { kind: 'shell', sessions }, 0, undefined, () => undefined, names)).not.toContain('你自己')
  })

  it('ends every notice by asking the session to reread before writing', async () => {
    const t = await boot()
    const editor = t.session('editor'), other = t.session('other')
    await t.run(editor, 'fake_write', { path: 'a.md', text: '1' })
    await t.run(editor, 'fake_write', { path: 'b.md', text: '1' })
    await t.run(other, 'fake_write', { path: 'a.md', text: '2' })
    await t.run(other, 'fake_write', { path: 'b.md', text: '2' })
    const text = t.rawNotice(await t.run(editor, 'fake_read', { path: 'a.md' }))!
    expect(text.split('\n')).toHaveLength(3)
    expect(text.endsWith(`\n${REREAD_ADVICE}`)).toBe(true)
  })

  it('names the command that redirects into a file when the write is found after it returned, for a minute', async () => {
    const t = await boot({}, { bots: { shell: '转写24' } })
    const editor = t.session('editor'), shell = t.session('shell')
    await t.run(editor, 'fake_write', { path: 'frames.md', text: 'F00001\n' })
    await t.run(editor, 'fake_write', { path: 'late.md', text: 'a\n' })
    // Both commands return before the file they redirect into changes.
    await t.run(shell, 'bash', { path: 'side.md', text: 'x', command: 'cat >> frames.md' })
    await writeFile(join(t.cwd, 'frames.md'), 'F00001\nF00002\n')
    expect(t.notice(await t.run(editor, 'fake_write', { path: 'other.md', text: 'x' })))
      .toMatch(/^frames\.md：该文件已被 Bot 转写24（运行命令期间）于 /u)
    await t.run(shell, 'bash', { path: 'side.md', text: 'y', command: 'echo b >> late.md' })
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 61_000)
    await writeFile(join(t.cwd, 'late.md'), 'b\n')
    expect(t.notice(await t.run(editor, 'fake_write', { path: 'other.md', text: 'z' })))
      .toMatch(/^late\.md：该文件已被其他程序/u)
  })

  it('names only the command that redirects into the file when other commands are running too', async () => {
    const t = await boot({}, { bots: { other: '审稿3', writer: '转写24' } })
    const editor = t.session('editor'), other = t.session('other'), writer = t.session('writer')
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let started!: () => void
    const running = new Promise<void>((resolve) => { started = resolve })
    t.ctx.effect(() => t.ctx.tools.register(defineContentToolFixture({
      name: 'pwsh', description: 'Fixture held shell call',
      parameters: { command: { type: 'string' } },
      async execute() {
        started()
        await held
        return [{ type: 'text', text: 'ran' }]
      },
    })))
    await t.run(editor, 'fake_write', { path: 'ep/frames.md', text: 'F00001\n' })
    const background = t.run(other, 'pwsh', { command: 'sleep 60' })
    await running
    await t.run(writer, 'bash', { path: 'ep/frames.md', text: 'F00001\nF00002\n', command: 'cd ep && echo F00002 >> frames.md' })
    const next = await t.run(editor, 'fake_write', { path: 'other.md', text: 'x' })
    release()
    await background
    expect(t.notice(next)).toMatch(/^ep\/frames\.md：该文件已被 Bot 转写24（运行命令期间）于 /u)
  })

  it('names a file tool\'s session for a write another call sees before the tool reports it', async () => {
    const t = await boot({}, { bots: { slow: '审稿3' } })
    const editor = t.session('editor'), slow = t.session('slow')
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let wrote!: () => void
    const written = new Promise<void>((resolve) => { wrote = resolve })
    // A file tool whose write is on disk but not yet observed.
    t.ctx.effect(() => t.ctx.tools.register(defineContentToolFixture({
      name: 'slow_write', description: 'Fixture write observed late',
      parameters: { path: { type: 'string' }, text: { type: 'string' } },
      async execute(args: { path: string; text: string }, exec) {
        const target = await t.ctx.fs.resolve(join(t.cwd, args.path))
        const intent = await t.ctx.waterfall('fs/write-intent', target, exec, () => undefined)
        const outcome = await t.ctx.fs.writeText(target, args.text, intent, exec.signal)
        wrote()
        await held
        t.ctx.emit('fs/observed', target, { kind: 'present', version: outcome.version }, exec)
        return [{ type: 'text', text: 'written' }]
      },
    })))
    await t.run(editor, 'fake_write', { path: 'cards.md', text: 'a\n' })
    const pending = t.run(slow, 'slow_write', { path: 'cards.md', text: 'b\n' })
    await written
    const seen = await t.run(editor, 'fake_write', { path: 'other.md', text: 'x' })
    release()
    await pending
    expect(t.notice(seen)).toMatch(/^cards\.md：该文件已被 Bot 审稿3 于 /u)
  })

  it('says another program when the file changed outside every call', async () => {
    const t = await boot()
    const editor = t.session('editor')
    await t.run(editor, 'fake_write', { path: 'ledger.md', text: 'a\n' })
    await writeFile(join(t.cwd, 'ledger.md'), 'b\n')
    expect(t.notice(await t.run(editor, 'fake_write', { path: 'note.md', text: 'n' })))
      .toMatch(/ledger\.md：该文件已被其他程序（没有会话的命令对得上，可能是后台命令或别的进程）于 /u)
  })

  it('says a file was removed or moved away and keeps the version the session saw', async () => {
    const t = await boot()
    const editor = t.session('editor')
    await t.run(editor, 'fake_write', { path: 'frame-0001.md', text: 'F00001\n' })
    await rm(join(t.cwd, 'frame-0001.md'))
    const line = t.notice(await t.run(editor, 'fake_write', { path: 'note.md', text: 'n' }))!
    expect(line).toMatch(/^frame-0001\.md：该文件已被其他程序（没有会话的命令对得上，可能是后台命令或别的进程）于 \d{4}-\d\d-\d\d \d\d:\d\d:\d\d 删除或移走；你上次看到的版本留在 (\S+)$/u)
    expect(await readFile(/留在 (\S+)$/u.exec(line)![1]!, 'utf8')).toBe('F00001\n')
    expect(t.notice(await t.run(editor, 'fake_write', { path: 'note.md', text: 'm' }))).toBeFalsy()
  })

  it('says a file the session found missing was created', async () => {
    const t = await boot({}, { bots: { other: '审稿3' } })
    const editor = t.session('editor'), other = t.session('other')
    await t.run(editor, 'fake_read', { path: 'reply.md' }).catch(() => undefined)
    await t.run(other, 'fake_write', { path: 'reply.md', text: '收到\n' })
    const line = t.notice(await t.run(editor, 'fake_write', { path: 'note.md', text: 'n' }))
    expect(line).toMatch(/^reply\.md：该文件已被 Bot 审稿3 于 \d{4}-\d\d-\d\d \d\d:\d\d:\d\d 创建$/u)
  })

  it('stays quiet about its own writes and its family', async () => {
    const t = await boot()
    const lead = t.session('lead'), child = t.session('child', 'lead'), grandchild = t.session('grandchild', 'child')
    await t.run(child, 'fake_read', { path: 'draft.md' }).catch(() => undefined)
    await t.run(lead, 'fake_write', { path: 'draft.md', text: '1' })
    await t.run(child, 'fake_write', { path: 'draft.md', text: '2' })
    await t.run(grandchild, 'bash', { path: 'draft.md', text: '3' })
    expect(t.notice(await t.run(lead, 'fake_write', { path: 'draft.md', text: '4' }))).toBeFalsy()
    expect(t.notice(await t.run(child, 'fake_read', { path: 'draft.md' }))).toBeFalsy()
  })

  it('names no session id: a writer without a Bot name is another session', async () => {
    const t = await boot()
    const editor = t.session('editor-1'), other = t.session('other-2'), shell = t.session('shell-3')
    await t.run(editor, 'fake_write', { path: 'a.md', text: '1' })
    await t.run(editor, 'fake_write', { path: 'b.md', text: '1' })
    await t.run(other, 'fake_write', { path: 'a.md', text: '2' })
    await t.run(shell, 'bash', { path: 'b.md', text: '2' })
    const text = t.rawNotice(await t.run(editor, 'fake_read', { path: 'a.md' }))!
    expect(text).toMatch(/a\.md：该文件已被其他会话于 \d{4}-/u)
    expect(text).toMatch(/b\.md：该文件已被其他会话（运行命令期间）于 \d{4}-/u)
    expect(text).not.toMatch(/editor-1|other-2|shell-3|会话 /u)
  })

  it('does not report a file the session changed with its own shell command, nor one a family member changed', async () => {
    const t = await boot({}, { bots: { editor: '转写24', helper: '转写25' } })
    const editor = t.session('editor'), helper = t.session('helper', 'editor')
    await writeFile(join(t.cwd, 'frames.md'), 'F00001\n')
    await t.run(editor, 'bash', { command: 'cat frames.md', path: 'readme.md', text: 'x' })
    await t.run(editor, 'bash', { command: 'echo F00002 >> frames.md', path: 'frames.md', text: 'F00001\nF00002\n' })
    expect(t.notice(await t.run(editor, 'fake_write', { path: 'note.md', text: 'n' }))).toBeFalsy()
    await t.run(helper, 'bash', { command: 'echo F00003 >> frames.md', path: 'frames.md', text: 'F00001\nF00002\nF00003\n' })
    expect(t.notice(await t.run(editor, 'fake_write', { path: 'note.md', text: 'm' }))).toBeFalsy()
  })

  it('notices another Bot\'s rewrite of a file the session only named in a shell command', async () => {
    const t = await boot({}, { bots: { editor: '转写24', other: '转写25' } })
    const editor = t.session('editor'), other = t.session('other')
    await writeFile(join(t.cwd, 'frames.md'), 'F00001\n')
    // No file tool ever read the file; the first command only names it.
    await t.run(editor, 'bash', { command: 'cat frames.md', path: 'readme.md', text: 'x' })
    await t.run(other, 'bash', { command: 'echo F00002 > frames.md', path: 'frames.md', text: 'F00002\n' })
    const line = t.notice(await t.run(editor, 'fake_write', { path: 'note.md', text: 'n' }))!
    expect(line).toMatch(/^frames\.md：该文件已被 Bot 转写25（运行命令期间）于 \d{4}-\d\d-\d\d \d\d:\d\d:\d\d 改写$/u)
    expect(t.notice(await t.run(editor, 'fake_write', { path: 'note.md', text: 'm' }))).toBeFalsy()
  })

  it('looks for the files a command names under its workdir, and only inside the working directory', async () => {
    const t = await boot({}, { bots: { other: '转写25' } })
    const editor = t.session('editor'), other = t.session('other')
    await mkdir(join(t.cwd, 'ep1'))
    await writeFile(join(t.cwd, 'ep1', 'frames.md'), 'F00001\n')
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'muse-file-history-outside-')))
    cleanups.push(() => rm(outside, { recursive: true, force: true }))
    await writeFile(join(outside, 'far.md'), 'x\n')
    await t.run(editor, 'bash', { command: `cat frames.md ${join(outside, 'far.md')}`, workdir: 'ep1', path: 'readme.md', text: 'x' })
    await writeFile(join(outside, 'far.md'), 'y\n')
    await t.run(other, 'bash', { command: 'echo F00002 > ep1/frames.md', path: 'ep1/frames.md', text: 'F00002\n' })
    const text = t.notice(await t.run(editor, 'fake_write', { path: 'note.md', text: 'n' }))!
    expect(text).toMatch(/^ep1\/frames\.md：该文件已被 Bot 转写25（运行命令期间）于 /u)
    expect(text).not.toContain('far.md')
  })

  it('does not take a command it cannot read for a file: options, variables, globs, URLs and missing words', async () => {
    const t = await boot()
    const editor = t.session('editor')
    await writeFile(join(t.cwd, 'real.md'), 'x\n')
    await t.run(editor, 'bash', { command: 'grep -rn $HOME *.md https://example.com/a.md ghost.md real.md', path: 'readme.md', text: 'x' })
    await writeFile(join(t.cwd, 'real.md'), 'y\n')
    expect(t.notice(await t.run(editor, 'fake_write', { path: 'note.md', text: 'n' }))).toMatch(/^real\.md：该文件已被其他程序/u)
  })

  it('keeps a copy of the content a file tool replaces', async () => {
    const t = await boot()
    const editor = t.session('editor')
    await writeFile(join(t.cwd, 'script.md'), 'original\n')
    await t.run(editor, 'fake_write', { path: 'script.md', text: 'rewritten\n' })
    expect((await readdir(t.cwd)).sort()).toEqual(['script.md'])
    const [workspace] = await readdir(t.root)
    const files = join(t.root, workspace!, 'files')
    const [entry] = await readdir(files)
    const copies = (await readdir(join(files, entry!))).filter(name => name.endsWith('.bak'))
    const contents = await Promise.all(copies.map(name => readFile(join(files, entry!, name), 'utf8')))
    expect(contents.sort()).toEqual(['original\n', 'rewritten\n'])
    expect((await readFile(join(files, entry!, 'path'), 'utf8')).trim()).toBe(join(t.cwd, 'script.md'))
  })
})

describe('file history configuration', () => {
  it.each([
    [{ root: 'relative/history' }, /root must be an absolute path/u],
    [{ root: '/history', maxFileBytes: 10, maxStoreBytes: 5 }, /maxFileBytes must not exceed maxStoreBytes/u],
    [{ root: '/history', maxFileBytes: 5, maxStoreBytes: 10, maxTotalBytes: 8 }, /maxStoreBytes must not exceed maxTotalBytes/u],
  ])('rejects %j', async (config, message) => {
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await expect(ctx.plugin(FileHistory, config)).rejects.toThrow(message)
  })
})

describe('file history without a root', () => {
  it('copies nothing and tells nothing', async () => {
    const t = await boot({}, { withoutRoot: true })
    const editor = t.session('editor'), other = t.session('other')
    await t.run(editor, 'fake_write', { path: 'a.md', text: '1' })
    await t.run(other, 'fake_write', { path: 'a.md', text: '2' })
    expect(t.notice(await t.run(editor, 'fake_read', { path: 'a.md' }))).toBeFalsy()
    expect(await readdir(t.root)).toEqual([])
  })
})

describe('file history store', () => {
  async function store(limits: { keepVersions: number; maxStoreBytes: number; maxFileBytes: number }) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-file-history-store-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    return { root, store: new FileHistoryStore(join(root, 'history'), limits) }
  }

  it('keeps the newest copies per file and skips unchanged content', async () => {
    const { root, store: history } = await store({ keepVersions: 3, maxStoreBytes: 1_000_000, maxFileBytes: 1_000 })
    const file = join(root, 'a.md')
    const copies: string[] = []
    for (let version = 1; version <= 5; version++) {
      await writeFile(file, `v${version}`)
      copies.push((await history.capture(file, version))!)
    }
    expect(await history.capture(file, 9)).toBe(copies.at(-1))
    const kept = (await readdir(join(history.root, copies[0]!, '..'))).filter(name => name.endsWith('.bak'))
    expect(await Promise.all(kept.sort().map(name => readFile(join(history.root, copies[0]!, '..', name), 'utf8')))).toEqual(['v3', 'v4', 'v5'])
  })

  it('deletes the oldest copies anywhere once the directory is over its byte ceiling, and skips oversized files', async () => {
    const { root, store: history } = await store({ keepVersions: 10, maxStoreBytes: 25, maxFileBytes: 10 })
    await writeFile(join(root, 'a'), '0123456789')
    await history.capture(join(root, 'a'), 1)
    await writeFile(join(root, 'b'), 'abcdefghij')
    await history.capture(join(root, 'b'), 2)
    await writeFile(join(root, 'c'), 'ABCDEFGHIJ')
    const newest = await history.capture(join(root, 'c'), 3)
    await writeFile(join(root, 'big'), 'x'.repeat(11))
    expect(await history.capture(join(root, 'big'), 4)).toBeUndefined()
    const all = (await readdir(join(history.root, 'files'), { recursive: true })).filter(name => name.endsWith('.bak'))
    expect(all).toHaveLength(2)
    expect(all.some(name => name.endsWith(basename(newest!)))).toBe(true)
    expect(all.some(name => name.includes('000000000000001-'))).toBe(false)
  })

  it('keeps all working directories under one root within their combined limit, oldest copies first', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-file-history-budget-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const limits = { keepVersions: 10, maxStoreBytes: 20, maxFileBytes: 10 }
    // A copy written before this process started counts once the budget first scans the root.
    const earlier = new FileHistoryStore(join(root, 'history', 'one'), limits)
    await writeFile(join(root, 'a'), '0123456789')
    await earlier.capture(join(root, 'a'), 1)
    const budget = new FileHistoryBudget(join(root, 'history'), 25)
    const one = new FileHistoryStore(join(root, 'history', 'one'), limits, budget)
    const two = new FileHistoryStore(join(root, 'history', 'two'), limits, budget)
    await writeFile(join(root, 'b'), 'abcdefghij')
    await two.capture(join(root, 'b'), 2)
    await writeFile(join(root, 'c'), 'ABCDEFGHIJ')
    const newest = await one.capture(join(root, 'c'), 3)
    const all = (await readdir(join(root, 'history'), { recursive: true })).filter(name => name.endsWith('.bak'))
    expect(all).toHaveLength(2)
    expect(all.some(name => name.includes('000000000000001-'))).toBe(false)
    expect(all.some(name => name.endsWith(basename(newest!)))).toBe(true)
  })

  it('finds the journaled writer of a content and trims the journal', async () => {
    const { root, store: history } = await store({ keepVersions: 1, maxStoreBytes: 1_000, maxFileBytes: 100 })
    const path = join(root, 'ledger.md')
    for (let index = 0; index < 6; index++) {
      await history.record({ at: index, path, signature: `s${index}`, writer: { kind: 'tool', session: `w${index}` } })
    }
    expect(await history.find(path, 's5')).toMatchObject({ writer: { kind: 'tool', session: 'w5' } })
    expect(await history.find(path, 's0')).toBeUndefined()
    expect(await history.find(join(root, 'never'), 's0')).toBeUndefined()
  })

  it('lets two stores on one directory copy the same content in the same millisecond and trim one journal at once', async () => {
    const { root, store: first } = await store({ keepVersions: 1, maxStoreBytes: 1_000, maxFileBytes: 100 })
    const second = new FileHistoryStore(first.root, { keepVersions: 1, maxStoreBytes: 1_000, maxFileBytes: 100 })
    const path = join(root, 'script.md')
    await writeFile(path, 'same bytes')
    const copies = await Promise.all([first.capture(path, 7), second.capture(path, 7)])
    expect(copies[0]).toBe(copies[1])
    for (let index = 0; index < 4; index++) {
      const entry = { at: index, path, signature: `s${index}`, writer: { kind: 'unknown' } } as const
      await Promise.all([first.record(entry), second.record(entry)])
    }
    const names = await readdir(join(first.root, copies[0]!, '..'))
    expect(names.filter(name => name.endsWith('.tmp'))).toEqual([])
    expect(await readFile(join(first.root, copies[0]!), 'utf8')).toBe('same bytes')
    expect(await first.find(path, 's3')).toMatchObject({ signature: 's3' })
  })

  it('removes its temporary file when the copy cannot take its name', async () => {
    const { root, store: history } = await store({ keepVersions: 3, maxStoreBytes: 1_000, maxFileBytes: 100 })
    const path = join(root, 'blocked.md')
    await writeFile(path, 'v1')
    const directory = join(history.root, (await history.capture(path, 1))!, '..')
    await writeFile(path, 'v3')
    await history.capture(path, 3)
    await writeFile(path, 'v2')
    // A directory holding the copy's name sorts before the v3 copy, so the newest copy still differs.
    const digest = createHash('sha256').update('v2').digest('hex').slice(0, 16)
    await mkdir(join(directory, `${String(2).padStart(15, '0')}-${digest}.bak`, 'occupied'), { recursive: true })
    await expect(history.capture(path, 2)).rejects.toThrow()
    expect((await readdir(directory)).filter(name => name.endsWith('.tmp'))).toEqual([])
  })
})


describe('the files a command writes', () => {
  it('reads redirection and tee targets, and nothing a command only reads', () => {
    expect(FileHistory.writtenPaths('cat <<EOF >> "frames/第60集.md"', '/w')).toEqual(['/w/frames/第60集.md'])
    expect(FileHistory.writtenPaths('sort in.txt >out.txt 2>> log.txt; ls | tee -a list.txt', '/w'))
      .toEqual(['/w/out.txt', '/w/log.txt', '/w/list.txt'])
    expect(FileHistory.writtenPaths('cat notes.md 2>&1 && echo $X > "$HOME/x"', '/w')).toEqual([])
  })
})

describe('the files a command names', () => {
  it('reads each word that can be a path, once, under the directory the command runs in', () => {
    const base = '/work/ep1'
    expect(FileHistory.mentionedPaths('cat 第3集.md > out.md; sed -i s/a/b/ "my file.md" \'it.md\' 2>err.log', base)).toEqual([
      '/work/ep1/cat', '/work/ep1/第3集.md', '/work/ep1/out.md', '/work/ep1/sed', '/work/ep1/s/a/b', '/work/ep1/my file.md', '/work/ep1/it.md',
      '/work/ep1/err.log',
    ])
    expect(FileHistory.mentionedPaths('cp /abs/a.md ../b.md a.md a.md', base)).toEqual(['/work/ep1/cp', '/abs/a.md', '/work/b.md', '/work/ep1/a.md'])
  })

  it('skips options, variables, globs, URLs, home paths and assignments', () => {
    expect(FileHistory.mentionedPaths('ls -la $HOME ~/x *.md ?.md [a].md `pwd` https://x.test/a.md KEY=v ${y}', '/w')).toEqual(['/w/ls'])
  })

  it('stops after fifty words', () => {
    const command = Array.from({ length: 80 }, (_unused, index) => `f${index}.md`).join(' ')
    expect(FileHistory.mentionedPaths(command, '/w')).toHaveLength(50)
  })
})
