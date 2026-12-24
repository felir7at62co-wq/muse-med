/** Resolve existing production folders from trusted local requests and bounded metadata reads. */
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { reviewBatchProject, shortDramaProjectDirectory } from '../src/project-directory.ts'

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))

async function workspace(): Promise<string> {
  const root = await fs.mkdtemp(join(tmpdir(), 'dsh-project-routing-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  return fs.realpath(root)
}

function request(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

async function writeBinding(directory: string, id: number, title?: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(join(directory, 'project_config.json'), JSON.stringify({ jubian_script_id: id,
    ...(title === undefined ? {} : { project_bible: { title } }) }))
}

it('uses a bound workspace title and lets one explicit project ID distinguish child projects', async () => {
  const root = await workspace()
  const child = join(root, 'short-drama', '雪夜拾金')
  await writeBinding(root, 41, '旧项目')
  await writeBinding(child, 42)
  expect(await shortDramaProjectDirectory(root, request('制作《旧项目》第4集'), root)).toBe(root)
  expect(await shortDramaProjectDirectory(root, request('用 HappyWan 无人值守生成剧变项目 ID:42 的第4集'))).toBe(child)
})

it('keeps an unnamed continuation in its already bound folder even with no local child projects', async () => {
  const root = await workspace()
  const previous = join(root, 'existing-project')
  await writeBinding(previous, 42)
  expect(await shortDramaProjectDirectory(root, request('生成第4集'), previous)).toBe(previous)
  expect(await shortDramaProjectDirectory(root, request('生成第4集'), join(root, 'missing'))).toBeUndefined()
})

it.each(['生成剧变项目 ID:41 和剧变项目 ID:42 的第4集', '制作《旧项目》与《雪夜拾金》的第4集'])(
  'asks for one project when a production request names several: %s', async (text) => {
    await expect(shortDramaProjectDirectory(await workspace(), request(text))).rejects.toThrow('请先为本次制作确认一个剧变项目')
  },
)

it('ignores scheduled instructions and non-text blocks, and leaves a missing workspace unbound', async () => {
  const root = await workspace()
  await writeBinding(root, 42)
  const reminder = createUserMessage({ content: [{ type: 'text', text: '无人值守生成第4集' }], source: { kind: 'schedule' } })
  expect(await shortDramaProjectDirectory(root, reminder)).toBeUndefined()
  const message = createUserMessage({ content: [{ type: 'reasoning', text: '无人值守生成第4集' }], source: { kind: 'user' } })
  expect(await shortDramaProjectDirectory(root, message)).toBeUndefined()
  expect(await shortDramaProjectDirectory(join(root, 'absent'), request('生成第4集'))).toBeUndefined()
})

it('skips ordinary files and directories without valid binding metadata', async () => {
  const root = await workspace()
  const folder = join(root, 'short-drama')
  await fs.mkdir(join(folder, 'unbound'), { recursive: true })
  await fs.writeFile(join(folder, 'draft.txt'), 'not a project directory')
  await writeBinding(join(folder, 'invalid'), 0)
  expect(await shortDramaProjectDirectory(root, request('生成第4集'))).toBeUndefined()
})

it('refuses unreadable project JSON and configuration paths that are not files', async () => {
  const root = await workspace()
  const prior = join(root, 'prior')
  await fs.mkdir(prior)
  await fs.writeFile(join(prior, 'project_config.json'), '{')
  await expect(shortDramaProjectDirectory(root, request('生成第4集'), prior)).rejects.toThrow('本地配置无法读取')
  await fs.mkdir(join(root, 'project_config.json'))
  await expect(shortDramaProjectDirectory(root, request('生成第4集'))).rejects.toThrow('本地配置无法安全读取')
})

it('refuses a workshop path that is an ordinary file', async () => {
  const root = await workspace()
  await fs.writeFile(join(root, 'short-drama'), 'not a workshop')
  await expect(shortDramaProjectDirectory(root, request('生成第4集'))).rejects.toThrow('无法安全读取当前工作区的短剧目录')
})

it('caps workshop discovery before probing an unbounded number of entries', async () => {
  const root = await workspace()
  const folder = join(root, 'short-drama')
  await fs.mkdir(folder)
  for (let i = 0; i <= 64; i++) await fs.writeFile(join(folder, `entry-${i}`), '')
  await expect(shortDramaProjectDirectory(root, request('生成第4集'))).rejects.toThrow('当前工作区的短剧目录太多')
})

it.each(['project_config.json', 'short-drama'] as const)('propagates a filesystem error other than missing %s', async (name) => {
  const root = await workspace()
  const original = fs.lstat
  const denied = Object.assign(new Error('access denied'), { code: 'EACCES' })
  const stat = vi.spyOn(fs, 'lstat').mockImplementation((path, options) => path === join(root, name)
    ? Promise.reject(denied) : original(path, options))
  onTestFinished(() => { stat.mockRestore() })
  await expect(shortDramaProjectDirectory(root, request('生成第4集'))).rejects.toBe(denied)
})

it('does not probe a workshop child that resolves to a different directory than the one listed', async () => {
  const root = await workspace()
  const child = join(root, 'short-drama', 'stale')
  await writeBinding(child, 42)
  const original = fs.realpath
  const canonical = vi.spyOn(fs, 'realpath').mockImplementation((path, options) => path === child
    ? original(root, options) : original(path, options))
  onTestFinished(() => { canonical.mockRestore() })
  expect(await shortDramaProjectDirectory(root, request('生成第4集'))).toBeUndefined()
})

it('rejects oversized, invalid and reference-mode requests even with a personal review instruction', async () => {
  const root = await workspace()
  await fs.writeFile(join(root, 'project_config.json'), '{"jubian_script_id":17,"production_mode":"replica"}')
  const message = request('做第1到3集，我自己审')
  expect(await reviewBatchProject(root, message, 1)).toBeUndefined()
  expect(await reviewBatchProject(root, message, 1.2)).toBeUndefined()
  expect(await reviewBatchProject(root, request('做'.repeat(4001)), 1)).toBeUndefined()
  const frame = { type: 'image' as const, attachment: { attachmentId: AttachmentId('frame-1'), mediaType: 'image/png' as const, bytes: 10, width: 4, height: 3 } }
  expect(await reviewBatchProject(root, createUserMessage({ content: [frame], source: { kind: 'user' } }), 1)).toBeUndefined()
})

it.each([
  ['帮我做第71到73集，终审我来，不必每集等确认', 72, true],
  ['按原要求出片。\n第8到16集，最后我逐集看，不必等我确认。', 9, true],
  ['第8至16集。按现有分镜做完，先不用审片，我自己审。', 9, true],
  ['用 ModelX 720p 做第8到16集，统一转高清，交给我人工逐一审片。', 9, true],
  ['第8到16集都做出来，阻塞的先跳过，其他继续，不用每一集都等我回复，成片我来验收。', 9, true],
  ['第8到16集都做成视频，我自己看，跳过9。', 9, false],
  ['做第8到16集，我自己看，取消。', 9, false],
  ['制作第8到16集的分镜清单，片子我来审。', 9, false],
  ['昨天做的第8到16集，我亲自审片。', 9, false],
  ['第8到16集已经做完，我自己看，只做合并。', 9, false],
  ['小组长做第8到16集，我自己审片。', 9, false],
  ['做第8到16集，我自己审片，先报个价再定。', 9, false],
  ['制作《第8到16集》，我自己审片。', 9, false],
  ['按老标准做第71到73集，我自己审片，不需要 AI 复审', 72, true],
  ['第71到73集，直接制作，不用先审片，终审我来', 72, true],
  ['按老标准做第71到73集，不需要我审片', 72, false],
  ['做第71到73集，我自己审片，不需要AI复审，先看样片再继续', 72, false],
  ['做《雪夜》第71到73集，我自己审片', 72, false],
  ['不做原片复刻，第71-73集并行做，我自己审，不需要AI先审', 72, true],
  ['第71-73集制作多少钱，成片我自己审', 72, false],
  ['我自己验收，第71到73集由同事负责做，你只查已有单', 72, false],
  ['做第71到73集，成片我自己审，第72集除外', 72, false],
  ['做第71到73集，成片我自己审，第72集分给其他组', 72, false],
  ['第71到73集并行做，不用等我，成片我自己审', 72, true],
  ['不是复刻，这次只做第11到14集，终审由我负责', 11, true],
  ['先让我看第一集再做第11到14集，终审由我负责', 12, false],
  ['请做第11到14集，成片不要我审', 12, false],
  ['做第11到14集，终审由我负责，先别做第12集', 12, false],
  ['做第11到14集，终审由我负责，暂停制作', 11, false],
  ['做第11到14集，终审由我负责，等待我确认后再做', 13, false],
  ['做第11到14集，终审由我负责', 15, false],
  ['做第11到14集，终审由我负责，改到项目88', 11, false],
] as const)('binds review intent to the requested action: %s', async (text, episode, allowed) => {
  const root = await workspace()
  await writeBinding(root, 17)
  expect(await reviewBatchProject(root, request(text), episode)).toBe(allowed ? 17 : undefined)
})
