/** Resolve existing production folders from trusted local requests and bounded metadata reads. */
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { shortDramaProjectDirectory } from '../src/project-directory.ts'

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
