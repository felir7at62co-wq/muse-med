/** The Bot recycle bin: the rules, the clear-out, and a real `bash -c` going through the replacement `rm`. */
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Agents from '@deepseek-ai/dsh-agent'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as ShellEnv from '@deepseek-ai/dsh-shell-env'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as BotTrash from '../src/bot-trash.ts'
import { DEFAULT_POLICY, classify, dayAge, dayName, parseRmArgs, readLogLine, trashPath } from '../src/bot-trash-rule.ts'
import { appendLog, insideRoot, moveToTrash, purge, readLog, restore, sizeUpTo } from '../src/bot-trash-store.ts'
import { parse } from 'yaml'

const cleanups: Array<() => unknown> = []
const originalPath = process.env['PATH']
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
  if (originalPath === undefined) delete process.env['PATH']
  else process.env['PATH'] = originalPath
})

const temp = (prefix: string): string => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanups.push(() => { rmSync(directory, { recursive: true, force: true }) })
  return directory
}

describe('what an rm command line says', () => {
  it.each([
    [['a.md'], { force: false, recursive: false, dir: false, verbose: false, operands: ['a.md'] }],
    [['-rf', 'a', 'b'], { force: true, recursive: true, dir: false, verbose: false, operands: ['a', 'b'] }],
    [['-r', '-f', '-v', '--', '-odd'], { force: true, recursive: true, dir: false, verbose: true, operands: ['-odd'] }],
    [['--recursive', '--force', '--no-preserve-root', 'x'], { force: true, recursive: true, dir: false, verbose: false, operands: ['x'] }],
    [['-R', '-d', 'x'], { force: false, recursive: true, dir: true, verbose: false, operands: ['x'] }],
    [['-'], { force: false, recursive: false, dir: false, verbose: false, operands: ['-'] }],
  ])('reads %j', (argv, expected) => {
    expect(parseRmArgs(argv)).toEqual(expected)
  })

  it.each([
    ['nothing to remove', []],
    ['an empty path', ['']],
    ['a prompt', ['-i', 'a']],
    ['a prompt asked once', ['-I', 'a']],
    ['an option it does not know', ['-x', 'a']],
    ['a long option it does not know', ['--interactive', 'a']],
    ['an option after a path, which a shell may read either way', ['a', '-f']],
    ['help', ['--help']],
  ])('leaves %s to the real rm', (_name, argv) => {
    expect(parseRmArgs(argv)).toBeUndefined()
  })
})

describe('what a path is', () => {
  it.each([
    ['转写生产/夜色微光/frames/f001.jpg', 'intermediate'],
    ['剧本库/x/work/a.md', 'intermediate'],
    ['剧本库/x/final/_tmp-1-60.docx', 'intermediate'],
    ['a/b/c.part', 'intermediate'],
    ['a/b/tmp-12', 'intermediate'],
    ['notes.md~', 'intermediate'],
    ['pkg/__pycache__/x.pyc', 'intermediate'],
    ['转写生产/夜色微光/final/第30集.docx', 'deliverable'],
    ['剧本库/我靠704分/全58集.docx', 'deliverable'],
    ['改编监督/新本/final/_旧版-1207-ab12/合稿.md', 'deliverable'],
    ['改编监督/新本/合稿.md', 'deliverable'],
    ['改编监督/新本/cast.json', 'deliverable'],
    ['改编监督/新本/clip.mp4', 'other'],
    ['改编监督/脚本/make.py', 'other'],
  ])('%s is %s', (path, kind) => {
    expect(classify(path)).toBe(kind)
  })

  it('names days on the machine\'s clock and counts whole days back', () => {
    const now = new Date(2026, 11, 7, 23, 59)
    expect(dayName(now)).toBe('2026-12-07')
    expect(dayAge('2026-12-07', now)).toBe(0)
    expect(dayAge('2026-11-23', now)).toBe(14)
    expect(dayAge('2025-12-07', now)).toBe(365)
    expect(dayAge('回收站', now)).toBeUndefined()
    expect(trashPath('2026-12-07', 'deliverable', 'a/b.docx')).toBe('.回收站/2026-12-07/交付/a/b.docx')
    expect(trashPath('2026-12-07', 'other', 'a/b.mp4')).toBe('.回收站/2026-12-07/其它/a/b.mp4')
  })

  it('reads a log line back only when it is one', () => {
    expect(readLogLine('{"at":"2026-12-07T00:00:00.000Z","session":"s","outcome":"moved","kind":"other","from":"a"}')?.from).toBe('a')
    expect(readLogLine('{"at":1}')).toBeUndefined()
    expect(readLogLine('torn {')).toBeUndefined()
    expect(readLogLine('')).toBeUndefined()
  })
})

describe('the bin on disk', () => {
  const NOW = new Date(2026, 11, 7, 12, 0)

  it('keeps a path inside the root and out of the bin itself', () => {
    expect(insideRoot('/w', '/w/a/b')).toBe('a/b')
    expect(insideRoot('/w', '/w')).toBeUndefined()
    expect(insideRoot('/w', '/x/a')).toBeUndefined()
    expect(insideRoot('/w', '/w/../x')).toBeUndefined()
    expect(insideRoot('/w', '/w/.回收站/2026-12-07/其它/a')).toBeUndefined()
  })

  it('counts bytes up to a limit and gives up past it', () => {
    const root = temp('muse-trash-size-')
    mkdirSync(join(root, 'd/e'), { recursive: true })
    writeFileSync(join(root, 'd/a'), 'x'.repeat(100))
    writeFileSync(join(root, 'd/e/b'), 'x'.repeat(100))
    expect(sizeUpTo(join(root, 'd'), 10_000)).toMatchObject({ over: false })
    expect(sizeUpTo(join(root, 'd'), 10_000).bytes).toBeGreaterThanOrEqual(200)
    expect(sizeUpTo(join(root, 'd'), 150).over).toBe(true)
  })

  it('moves a path by renaming it, and never over one that is already there', () => {
    const root = temp('muse-trash-move-')
    mkdirSync(join(root, 'a'))
    writeFileSync(join(root, 'a/x.docx'), 'one')
    const first = moveToTrash(root, join(root, 'a/x.docx'), 'deliverable', 'a/x.docx', NOW)
    expect(first).toEqual({ moved: true, to: '.回收站/2026-12-07/交付/a/x.docx' })
    expect(existsSync(join(root, 'a/x.docx'))).toBe(false)
    writeFileSync(join(root, 'a/x.docx'), 'two')
    const second = moveToTrash(root, join(root, 'a/x.docx'), 'deliverable', 'a/x.docx', NOW)
    expect(second).toEqual({ moved: true, to: '.回收站/2026-12-07/交付/a/x.docx.1' })
    expect(readFileSync(join(root, '.回收站/2026-12-07/交付/a/x.docx'), 'utf8')).toBe('one')
    expect(readFileSync(join(root, '.回收站/2026-12-07/交付/a/x.docx.1'), 'utf8')).toBe('two')
  })

  it('leaves a path where it was when it cannot be moved', () => {
    const root = temp('muse-trash-stay-')
    writeFileSync(join(root, '.回收站'), 'a file where the bin should be')
    writeFileSync(join(root, 'a.md'), 'x')
    expect(moveToTrash(root, join(root, 'a.md'), 'deliverable', 'a.md', NOW)).toEqual({ moved: false, reason: 'unmoved' })
    expect(existsSync(join(root, 'a.md'))).toBe(true)
  })

  it('puts a kept path back, and not over a file or outside the root', () => {
    const root = temp('muse-trash-restore-')
    writeFileSync(join(root, 'a.md'), 'x')
    const moved = moveToTrash(root, join(root, 'a.md'), 'deliverable', 'a.md', NOW)
    expect(moved.moved).toBe(true)
    const to = moved.moved ? moved.to : ''
    expect(restore(root, to, 'a.md')).toEqual({ restored: 'a.md' })
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('x')
    expect(restore(root, to, 'a.md')).toEqual({ failed: 'missing' })
    moveToTrash(root, join(root, 'a.md'), 'deliverable', 'a.md', NOW)
    writeFileSync(join(root, 'a.md'), 'new')
    expect(restore(root, to, 'a.md')).toEqual({ failed: 'exists' })
    expect(restore(root, to, '../x.md')).toEqual({ failed: 'outside' })
    expect(restore(root, 'a.md', 'b.md')).toEqual({ failed: 'outside' })
  })

  const kept = (root: string, day: string, kind: '交付' | '其它', bytes: number): void => {
    mkdirSync(join(root, '.回收站', day, kind), { recursive: true })
    writeFileSync(join(root, '.回收站', day, kind, 'f'), 'x'.repeat(bytes))
  }

  it('clears out each class after its own days, then the day folder when it is empty', () => {
    const root = temp('muse-trash-age-')
    kept(root, '2026-11-20', '交付', 10)
    kept(root, '2026-11-20', '其它', 10)
    kept(root, '2026-11-29', '其它', 10)
    kept(root, '2026-11-29', '交付', 10)
    kept(root, '2026-12-06', '其它', 10)
    expect(purge(root, DEFAULT_POLICY, NOW)).toBe(true)
    // 17 days: both classes are past their days. 8 days: the other files are, the deliverable is not. 1 day: both stay.
    expect(existsSync(join(root, '.回收站/2026-11-20'))).toBe(false)
    expect(existsSync(join(root, '.回收站/2026-11-29/其它'))).toBe(false)
    expect(existsSync(join(root, '.回收站/2026-11-29/交付/f'))).toBe(true)
    expect(existsSync(join(root, '.回收站/2026-12-06/其它/f'))).toBe(true)
  })

  it('clears out at most once an hour', () => {
    const root = temp('muse-trash-hour-')
    kept(root, '2026-11-20', '其它', 10)
    expect(purge(root, DEFAULT_POLICY, NOW)).toBe(true)
    kept(root, '2026-11-21', '其它', 10)
    expect(purge(root, DEFAULT_POLICY, new Date(NOW.getTime() + 59 * 60_000))).toBe(false)
    expect(existsSync(join(root, '.回收站/2026-11-21'))).toBe(true)
    expect(purge(root, DEFAULT_POLICY, new Date(NOW.getTime() + 61 * 60_000))).toBe(true)
    expect(existsSync(join(root, '.回收站/2026-11-21'))).toBe(false)
  })

  it('does nothing where nothing has been deleted', () => {
    expect(purge(temp('muse-trash-empty-'), DEFAULT_POLICY, NOW)).toBe(false)
  })

  it('clears the oldest other files first, then the oldest deliverables, past the size cap', () => {
    const root = temp('muse-trash-cap-')
    // Big enough that the few hundred bytes of directories and log do not matter.
    kept(root, '2026-12-01', '交付', 100_000)
    kept(root, '2026-12-02', '其它', 100_000)
    kept(root, '2026-12-05', '其它', 100_000)
    kept(root, '2026-12-06', '交付', 100_000)
    purge(root, { ...DEFAULT_POLICY, capBytes: 350_000 }, NOW)
    expect(existsSync(join(root, '.回收站/2026-12-02'))).toBe(false)
    expect(existsSync(join(root, '.回收站/2026-12-05/其它'))).toBe(true)
    expect(existsSync(join(root, '.回收站/2026-12-01/交付'))).toBe(true)
    rmSync(join(root, '.回收站/.清理'))
    purge(root, { ...DEFAULT_POLICY, capBytes: 150_000 }, NOW)
    expect(existsSync(join(root, '.回收站/2026-12-05'))).toBe(false)
    expect(existsSync(join(root, '.回收站/2026-12-01'))).toBe(false)
    expect(existsSync(join(root, '.回收站/2026-12-06/交付/f'))).toBe(true)
  })

  it('writes and reads the log, and a log that cannot be written stops nothing', () => {
    const root = temp('muse-trash-log-')
    appendLog(root, { at: NOW.toISOString(), session: 's', outcome: 'moved', kind: 'other', from: 'a', to: '.回收站/x' })
    appendLog(root, { at: NOW.toISOString(), session: 's', outcome: 'deleted', kind: 'intermediate', from: 'b', count: 3 })
    expect(readLog(root).map(line => line.from)).toEqual(['a', 'b'])
    const blockedRoot = join(root, 'file-instead-of-directory')
    writeFileSync(blockedRoot, '')
    expect(() => { appendLog(blockedRoot, { at: NOW.toISOString(), session: 's', outcome: 'moved', kind: 'other', from: 'a' }) }).not.toThrow()
    expect(readLog(blockedRoot)).toEqual([])
  })
})

/** The plugin, the shell-env registry and a shell tool that runs a real `bash -c` with what the registry gives a call. */
async function boot(config: Partial<BotTrash.Config> = {}) {
  const root = temp('muse-bot-trash-')
  const outside = temp('muse-bot-trash-outside-')
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(ShellEnv)
  const fiber = ctx.plugin(BotTrash, config)
  await fiber.await()
  const cli = join(import.meta.dirname, '..', 'src', 'bot-trash-cli.ts')
  ctx.effect(() => ctx.tools.register(defineContentToolFixture({
    name: 'bash', description: 'Fixture shell',
    parameters: { command: { type: 'string' }, env: { type: 'object', additionalProperties: true } },
    async execute(args: { command: string; env?: Record<string, string> }, exec) {
      const result = spawnSync('bash', ['-c', args.command], {
        cwd: exec.agent?.session.header.cwd, encoding: 'utf8',
        env: { PATH: process.env['PATH'], HOME: root, NODE_NO_WARNINGS: '1', MUSE_BOT_TRASH_CLI: cli, ...ctx.shellEnv.collect(exec), ...args.env },
      })
      return [{ type: 'text', text: JSON.stringify({ status: result.status, out: result.stdout, err: result.stderr }) }]
    },
  })))
  let calls = 0
  const session = (id = 'bot-a', cwd = root): Session => {
    const sessionId = SessionId(id)
    return Session.create(sessionId, [], { id: sessionId, version: SESSION_FORMAT_VERSION, createdAt: 0, cwd, isSeeded: false })
  }
  type Shell = { status: number | null; out: string; err: string }
  const sh = async (command: string, options: { session?: Session; env?: Record<string, string> } = {}): Promise<Shell> => {
    const result = await executeToolFixture(ctx, {
      callId: ToolCallId(`bot-trash-${++calls}`), name: 'bash', arguments: { command, ...options.env === undefined ? {} : { env: options.env } },
      signal: new AbortController().signal, agent: { session: options.session ?? session() } as never,
    })
    const block = result.content.find(item => item.type === 'text')
    return JSON.parse(block?.type === 'text' ? block.text : '{}') as Shell
  }
  const day = dayName(new Date())
  return { ctx, fiber, root, outside, session, sh, day, bin: (...parts: string[]) => join(root, '.回收站', ...parts) }
}

describe.skipIf(process.platform === 'win32')('a Bot POSIX shell call going through the replacement rm', () => {
  it('moves a deliverable into the bin, logs it, and succeeds quietly', async () => {
    const t = await boot()
    mkdirSync(join(t.root, '改编监督/新本/final'), { recursive: true })
    writeFileSync(join(t.root, '改编监督/新本/final/第1集.docx'), 'draft')
    const result = await t.sh('rm -f 改编监督/新本/final/第1集.docx')
    expect(result).toEqual({ status: 0, out: '', err: '' })
    expect(existsSync(join(t.root, '改编监督/新本/final/第1集.docx'))).toBe(false)
    expect(readFileSync(t.bin(t.day, '交付', '改编监督/新本/final/第1集.docx'), 'utf8')).toBe('draft')
    const [line] = readLog(t.root)
    expect(line).toMatchObject({ session: 'bot-a', outcome: 'moved', kind: 'deliverable', from: '改编监督/新本/final/第1集.docx', bytes: 5 })
    expect(line?.to).toBe(`.回收站/${t.day}/交付/改编监督/新本/final/第1集.docx`)
  })

  it('moves a whole directory, and anything else into the other files', async () => {
    const t = await boot()
    mkdirSync(join(t.root, 'clips/a'), { recursive: true })
    writeFileSync(join(t.root, 'clips/a/one.mp4'), 'v')
    writeFileSync(join(t.root, 'make.py'), 'print()')
    expect(await t.sh('rm -rf clips make.py')).toMatchObject({ status: 0 })
    expect(existsSync(join(t.root, 'clips'))).toBe(false)
    expect(readFileSync(t.bin(t.day, '其它', 'clips/a/one.mp4'), 'utf8')).toBe('v')
    expect(readFileSync(t.bin(t.day, '其它', 'make.py'), 'utf8')).toBe('print()')
  })

  it('keeps a folder with a deliverable inside as long as a deliverable', async () => {
    const t = await boot()
    mkdirSync(join(t.root, '转写生产/夜色微光/final'), { recursive: true })
    writeFileSync(join(t.root, '转写生产/夜色微光/final/第1集.docx'), 'd')
    mkdirSync(join(t.root, 'scratch'))
    writeFileSync(join(t.root, 'scratch/clip.mp4'), 'v')
    expect(await t.sh('rm -rf 转写生产 scratch')).toMatchObject({ status: 0 })
    expect(readFileSync(t.bin(t.day, '交付', '转写生产/夜色微光/final/第1集.docx'), 'utf8')).toBe('d')
    expect(existsSync(t.bin(t.day, '其它', 'scratch/clip.mp4'))).toBe(true)
  })

  it('deletes what regenerates for real and only counts it', async () => {
    const t = await boot()
    mkdirSync(join(t.root, '转写生产/夜色微光/frames'), { recursive: true })
    writeFileSync(join(t.root, '转写生产/夜色微光/frames/f1.jpg'), 'j')
    writeFileSync(join(t.root, 'x.part'), 'p')
    expect(await t.sh('rm -rf 转写生产/夜色微光/frames x.part')).toMatchObject({ status: 0 })
    expect(existsSync(join(t.root, '转写生产/夜色微光/frames'))).toBe(false)
    expect(existsSync(join(t.root, 'x.part'))).toBe(false)
    expect(existsSync(t.bin(t.day))).toBe(false)
    expect(readLog(t.root)).toEqual([expect.objectContaining({ outcome: 'deleted', kind: 'intermediate', count: 2, from: '转写生产/夜色微光/frames' })])
  })

  it('deletes for real what is too large, and says so in the log', async () => {
    const t = await boot({ tooBigMegabytes: 1 })
    writeFileSync(join(t.root, 'big.docx'), 'x'.repeat(2 * 1024 * 1024))
    expect(await t.sh('rm big.docx')).toMatchObject({ status: 0 })
    expect(existsSync(join(t.root, 'big.docx'))).toBe(false)
    expect(existsSync(t.bin(t.day))).toBe(false)
    expect(readLog(t.root)).toEqual([expect.objectContaining({ outcome: 'deleted', kind: 'too-big' })])
  })

  it('leaves what is outside the root to the real rm', async () => {
    const t = await boot()
    writeFileSync(join(t.outside, 'o.docx'), 'o')
    expect(await t.sh(`rm "${join(t.outside, 'o.docx')}"`)).toMatchObject({ status: 0 })
    expect(existsSync(join(t.outside, 'o.docx'))).toBe(false)
    expect(existsSync(t.bin())).toBe(false)
  })

  it('answers as rm always did: a missing path, a directory without -r, an option it does not know, . and ..', async () => {
    const t = await boot()
    mkdirSync(join(t.root, 'dir'))
    writeFileSync(join(t.root, 'a.md'), 'a')
    expect(await t.sh('rm -f missing.md')).toEqual({ status: 0, out: '', err: '' })
    const missing = await t.sh('rm missing.md')
    expect(missing.status).toBe(1)
    expect(missing.err).toContain('missing.md')
    const directory = await t.sh('rm dir')
    expect(directory.status).toBe(1)
    expect(existsSync(join(t.root, 'dir'))).toBe(true)
    // BSD and GNU rm give different codes for a bad option; either is a failure.
    expect((await t.sh('rm -Z a.md')).status).not.toBe(0)
    expect(existsSync(join(t.root, 'a.md'))).toBe(true)
    expect((await t.sh('rm -rf .')).status).toBe(1)
    expect((await t.sh('rm -rf ..')).status).toBe(1)
    expect(existsSync(join(t.root, 'dir'))).toBe(true)
    expect(existsSync(t.bin())).toBe(false)
  })

  it('moves what it can in a mixed call and leaves the rest to the real rm, with its status', async () => {
    const t = await boot()
    writeFileSync(join(t.root, 'a.md'), 'a')
    const result = await t.sh('rm a.md nothing.md')
    expect(result.status).toBe(1)
    expect(result.err).toContain('nothing.md')
    expect(existsSync(t.bin(t.day, '交付', 'a.md'))).toBe(true)
  })

  it('never goes over a name already in the bin', async () => {
    const t = await boot()
    writeFileSync(join(t.root, 'a.md'), 'one')
    await t.sh('rm a.md')
    writeFileSync(join(t.root, 'a.md'), 'two')
    await t.sh('rm a.md')
    expect(readFileSync(t.bin(t.day, '交付', 'a.md'), 'utf8')).toBe('one')
    expect(readFileSync(t.bin(t.day, '交付', 'a.md.1'), 'utf8')).toBe('two')
  })

  it('prints what -v prints', async () => {
    const t = await boot()
    mkdirSync(join(t.root, 'd'))
    writeFileSync(join(t.root, 'a.md'), 'a')
    expect((await t.sh('rm -v a.md')).out).toBe("removed 'a.md'\n")
    expect((await t.sh('rm -rv d')).out).toBe("removed directory 'd'\n")
  })

  it('catches rm run by xargs and find, and moves a link, not what it points to', async () => {
    const t = await boot()
    writeFileSync(join(t.root, 'one.md'), '1')
    writeFileSync(join(t.root, 'two.md'), '2')
    writeFileSync(join(t.root, 'three.md'), '3')
    symlinkSync(join(t.outside), join(t.root, 'link'))
    expect(await t.sh('printf "one.md\\0" | xargs -0 rm')).toMatchObject({ status: 0 })
    expect(await t.sh('find . -maxdepth 1 -name "t*.md" -exec rm {} +')).toMatchObject({ status: 0 })
    expect(await t.sh('rm link')).toMatchObject({ status: 0 })
    expect(readdirSync(t.bin(t.day, '交付')).toSorted()).toEqual(['one.md', 'three.md', 'two.md'])
    expect(lstatSync(t.bin(t.day, '其它', 'link')).isSymbolicLink()).toBe(true)
    expect(existsSync(t.outside)).toBe(true)
  })

  it('is the real rm for a call without the variables, and when its commands are missing', async () => {
    const t = await boot()
    writeFileSync(join(t.root, 'a.md'), 'a')
    writeFileSync(join(t.root, 'b.md'), 'b')
    expect(await t.sh('env -u DSH_TRASH_ROOT rm a.md')).toMatchObject({ status: 0 })
    expect(existsSync(join(t.root, 'a.md'))).toBe(false)
    expect(await t.sh('rm b.md', { env: { MUSE_BOT_TRASH_CLI: join(t.root, 'no-such-file.js') } })).toMatchObject({ status: 0 })
    expect(existsSync(join(t.root, 'b.md'))).toBe(false)
    expect(existsSync(t.bin())).toBe(false)
  })

  it('lists what was deleted and puts it back, by either path, and not over a file', async () => {
    const t = await boot()
    writeFileSync(join(t.root, 'a.md'), 'a')
    writeFileSync(join(t.root, 'b.md'), 'b')
    await t.sh('rm a.md b.md')
    const listed = await t.sh('回收站 ls')
    expect(listed.status).toBe(0)
    expect(listed.out).toContain('a.md  →  .回收站/')
    expect(listed.out).toContain('b.md  →  .回收站/')
    expect(await t.sh('回收站 restore a.md')).toMatchObject({ status: 0, out: '已放回：a.md\n' })
    expect(readFileSync(join(t.root, 'a.md'), 'utf8')).toBe('a')
    expect(await t.sh(`trash restore .回收站/${t.day}/交付/b.md`)).toMatchObject({ status: 0, out: '已放回：b.md\n' })
    writeFileSync(join(t.root, 'c.md'), 'c')
    await t.sh('rm c.md')
    writeFileSync(join(t.root, 'c.md'), 'new c')
    const exists = await t.sh('回收站 restore c.md')
    expect(exists.status).toBe(1)
    expect(exists.err).toContain('没有覆盖')
    expect(readFileSync(join(t.root, 'c.md'), 'utf8')).toBe('new c')
    expect((await t.sh('回收站 restore nothing.md')).status).toBe(1)
    expect((await t.sh('回收站')).err).toContain('用法')
  })

  it('works from a Session whose working directory is a folder of the root', async () => {
    const t = await boot()
    mkdirSync(join(t.root, 'bot'), { recursive: true })
    writeFileSync(join(t.root, 'bot/a.md'), 'a')
    expect(await t.sh('rm a.md', { session: t.session('bot-b', join(t.root, 'bot')) })).toMatchObject({ status: 0 })
    // With no configured root, the Session's working directory holds its own bin.
    expect(existsSync(join(t.root, 'bot/.回收站', t.day, '交付', 'a.md'))).toBe(true)
  })
})

describe.skipIf(process.platform === 'win32')('the POSIX shell plugin', () => {
  it('puts its directory first on PATH once, and gives a call the facts the replacement reads', async () => {
    const before = process.env['PATH'] ?? ''
    const t = await boot({ deliverableDays: 30, otherDays: 3, capMegabytes: 100, tooBigMegabytes: 50 })
    const bin = join(import.meta.dirname, '..', 'bot-trash')
    expect(process.env['PATH']?.split(':')[0]).toBe(bin)
    expect(process.env['PATH']?.split(':').filter(directory => directory === bin)).toHaveLength(1)
    expect(before).not.toContain(bin)
    const env = (await t.sh('printf "%s|%s|%s|%s|%s" "$DSH_TRASH_ROOT" "$DSH_TRASH_DELIVERABLE_DAYS" "$DSH_TRASH_OTHER_DAYS" "$DSH_TRASH_CAP_BYTES" "$DSH_TRASH_TOO_BIG_BYTES"')).out
    expect(env).toBe(`${t.root}|30|3|${100 * 1024 ** 2}|${50 * 1024 ** 2}`)
  })

  it('uses the configured root for every Session, and none without a working directory', async () => {
    const root = temp('muse-bot-trash-configured-')
    const t = await boot({ root })
    expect((await t.sh('printf "%s" "$DSH_TRASH_ROOT"', { session: t.session('bot-c', t.outside) })).out).toBe(root)
    expect(t.ctx.shellEnv.list().map(variable => variable.key)).toEqual([
      'DSH_TRASH_CAP_BYTES', 'DSH_TRASH_DELIVERABLE_DAYS', 'DSH_TRASH_OTHER_DAYS', 'DSH_TRASH_ROOT', 'DSH_TRASH_TOO_BIG_BYTES',
    ])
  })

  it('refuses a root that is not absolute and does nothing where its commands are missing', async () => {
    await expect(boot({ root: 'relative/dir' })).rejects.toThrow(/absolute/u)
    const missing = await boot({ binDirectory: temp('muse-bot-trash-empty-bin-') })
    expect(missing.ctx.shellEnv.list()).toEqual([])
  })

  it('is mounted a second time, as a second preset mounts it, as one contributor that lasts until the last mount is gone', async () => {
    const t = await boot()
    const second = t.ctx.plugin(BotTrash, {})
    await second.await()
    const root = async (): Promise<string> => (await t.sh('printf "%s" "$DSH_TRASH_ROOT"')).out

    expect(t.ctx.shellEnv.list().filter(variable => variable.key === 'DSH_TRASH_ROOT')).toHaveLength(1)
    expect(process.env['PATH']?.split(':').filter(directory => directory === join(import.meta.dirname, '..', 'bot-trash'))).toHaveLength(1)
    expect(await root()).toBe(t.root)
    await t.fiber.dispose()
    expect(await root()).toBe(t.root)
    await second.dispose()
    expect(t.ctx.shellEnv.list()).toEqual([])
    expect(await root()).toBe('')
  })

  it('does nothing when the platform is win32', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      expect((await boot()).ctx.shellEnv.list()).toEqual([])
    } finally {
      if (platform !== undefined) Object.defineProperty(process, 'platform', platform)
    }
  })

  it('removes its variables when it is disposed', async () => {
    const t = await boot()
    expect(t.ctx.shellEnv.list()).not.toEqual([])
    await t.fiber.dispose()
    expect(t.ctx.shellEnv.list()).toEqual([])
  })
})

it.runIf(process.platform === 'win32')('leaves Windows PATH and the shell environment unchanged', async () => {
  const path = process.env['PATH']
  const t = await boot()
  expect(process.env['PATH']).toBe(path)
  expect(t.ctx.shellEnv.list()).toEqual([])
})

describe.skipIf(process.platform === 'win32')('two POSIX presets that list the plugin', () => {
  const BOT_TRASH = '@deepseek-ai/dsh-desktop-host/bot-trash'

  /** The `muse-bot-trash` row of one shipped preset, as the registry reads it. */
  async function shippedRow(preset: string): Promise<{ id: string; name: string }> {
    const source = await readFile(new URL(`../presets/${preset}/agent.cordis.yml`, import.meta.url), 'utf8')
    const rows = parse(source, { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => ({ __jsExpr: value }) }] }) as Array<{ id: string; name: string }>
    const row = rows.find(candidate => candidate.id === 'muse-bot-trash')
    expect(row, `${preset} lists the recycle bin`).toBeDefined()
    return { id: 'muse-bot-trash', name: row?.name ?? '' }
  }

  it('mounts in both presets and gives every Agent of either preset the facts the replacement reads', async () => {
    const root = temp('muse-bot-trash-presets-')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(Loader)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(Agents)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(Tools)
    await ctx.plugin(ShellEnv)
    await ctx.plugin(AgentPresets, { default: 'short-drama' })
    ctx.loader.internal = { version: 'v2', loadCache: new Map(),
      register() { throw new Error('Unexpected loader hooks') },
      getOrCreateModuleJob() { throw new Error('Unexpected loader job') },
      resolveSync() { throw new Error('Unexpected loader resolution') },
      load() { throw new Error('Unexpected loader load') }, async import(specifier: string) {
        if (specifier !== BOT_TRASH) throw new Error(`Unexpected module ${specifier}`)
        return BotTrash
      } }
    const [rowOfV1, rowOfV2] = [await shippedRow('short-drama'), await shippedRow('short-drama-v2')]
    expect([rowOfV1.name, rowOfV2.name]).toEqual([BOT_TRASH, BOT_TRASH])

    const unregisterV1 = await ctx.agentPresets.register({ id: 'short-drama', plugins: [rowOfV1] })
    const unregisterV2 = await ctx.agentPresets.register({ id: 'short-drama-v2', plugins: [rowOfV2] })
    expect(await ctx.agentPresets.resolve('short-drama')).not.toHaveProperty('broken')
    expect(await ctx.agentPresets.resolve('short-drama-v2')).not.toHaveProperty('broken')

    const bots = [await ctx.agentPresets.acquireScope('short-drama-v2'), await ctx.agentPresets.acquireScope('short-drama-v2'),
      await ctx.agentPresets.acquireScope('short-drama')]
    const asBot = (id: string): never => ({ agent: { session: { header: { id, cwd: root } } } }) as never
    expect(ctx.shellEnv.list().filter(variable => variable.key === 'DSH_TRASH_ROOT')).toHaveLength(1)
    for (const id of ['bot-a', 'bot-b', 'bot-c']) expect(ctx.shellEnv.collect(asBot(id)).DSH_TRASH_ROOT, id).toBe(root)

    // One preset going away leaves the other mount, and the Agents still holding its revision, with the facts.
    await unregisterV2()
    expect(ctx.shellEnv.collect(asBot('bot-a')).DSH_TRASH_ROOT).toBe(root)
    await unregisterV1()
    for (const bot of bots) await bot[Symbol.asyncDispose]()
    expect(ctx.shellEnv.list()).toEqual([])
    expect(ctx.shellEnv.collect(asBot('bot-a'))).not.toHaveProperty('DSH_TRASH_ROOT')
  })
})

it.runIf(process.platform === 'win32')('leaves Windows PATH and the shell environment unchanged', async () => {
  const path = process.env['PATH']
  const t = await boot()
  expect(process.env['PATH']).toBe(path)
  expect(t.ctx.shellEnv.list()).toEqual([])
})
