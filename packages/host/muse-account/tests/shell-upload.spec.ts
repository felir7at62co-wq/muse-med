import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseConnectorError, type MuseConnectorClient } from '../src/connectors.ts'
import { classifyShellFile, mountMuseShellUploadTool } from '../src/shell-upload.ts'

const contexts: Context[] = []
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

const MIB = 1024 * 1024
const md5 = (text: string | Buffer) => createHash('md5').update(text).digest('hex')
const file = (id: number, name: string, extra: object = {}) => ({ id, name, resource_type: 'final', episode: null, bytes: null, md5: null, status: 'ready', ...extra })

async function fixture(options: { noSpend?: boolean } = {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'muse-shell-upload-'))); dirs.push(cwd)
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const spend = { ask: vi.fn().mockResolvedValue({ go: true }) }
  if (options.noSpend !== true) ctx.provide('museSpend', spend)
  const client = {
    shellMe: vi.fn<MuseConnectorClient['shellMe']>().mockResolvedValue({ name: 'alice', group: '王龙组' }),
    shellCreate: vi.fn<MuseConnectorClient['shellCreate']>().mockResolvedValue({ id: 88, title: '雨夜', episodes: 2, can_manage: true, group: '王龙组', status: null }),
    shellDrama: vi.fn<MuseConnectorClient['shellDrama']>().mockResolvedValue({ id: 88, title: '雨夜', episodes: 2, can_manage: true, group: '王龙组', status: null }),
    shellFiles: vi.fn<MuseConnectorClient['shellFiles']>().mockResolvedValue([]),
    shellPresign: vi.fn<MuseConnectorClient['shellPresign']>().mockImplementation(async (_drama, body) =>
      ({ upload_url: `https://tos.test/put/${encodeURIComponent(body.file_name)}`, headers: { 'Content-Type': body.content_type }, object_key: `k/${body.file_name}`, demo: false })),
    shellRegister: vi.fn<MuseConnectorClient['shellRegister']>().mockImplementation(async (_drama, body) => file(1, body.file_name)),
    shellInstant: vi.fn<MuseConnectorClient['shellInstant']>().mockResolvedValue({ hit: false, file: null }),
    shellMultipartInit: vi.fn<MuseConnectorClient['shellMultipartInit']>().mockImplementation(async (_drama, body) =>
      ({ object_key: `k/${body.file_name}`, upload_id: 'u1', part_urls: Array.from({ length: body.part_count }, (_, index) => `https://tos.test/part/${index + 1}`) })),
    shellMultipartComplete: vi.fn<MuseConnectorClient['shellMultipartComplete']>().mockImplementation(async (_drama, body) => file(2, body.file_name)),
    shellMultipartAbort: vi.fn<MuseConnectorClient['shellMultipartAbort']>().mockResolvedValue(undefined),
  }
  const puts: Array<{ url: string; bytes: number; headers: unknown }> = []
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    puts.push({ url, bytes: (init?.body as Buffer).length, headers: init?.headers })
    return new Response(null, { status: 200, headers: { etag: `"${url.split('/').at(-1) ?? ''}"` } })
  })
  const sleep = vi.fn(async () => {})
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    mountMuseShellUploadTool(scope, client, { partConcurrency: 3, putTimeoutMs: 10_000, fetcher, sleep })
  } })
  await fiber.await()
  const agent = await (await mountAgentLoopTestHarness(ctx)).create(SessionId(`shell-upload-${randomUUID()}`), {}, { cwd })
  let next = 0
  const call = async (args: object) => JSON.parse(JSON.stringify((await executeToolFixture(ctx, {
    name: 'drama_shell_upload', arguments: args, callId: ToolCallId(`u-${++next}`), signal: new AbortController().signal, agent })).value)) as Record<string, unknown>
  return { ctx, fiber, cwd, client, spend, fetcher, puts, sleep, call }
}

async function drama(cwd: string) {
  const folder = join(cwd, '成片', '雨夜')
  await mkdir(join(folder, '海报'), { recursive: true })
  await writeFile(join(folder, '第1集.mp4'), 'video-1')
  await writeFile(join(folder, '02.mp4'), Buffer.alloc(5 * MIB + 10, 1))
  await writeFile(join(folder, '雨夜剧本.docx'), 'script')
  await writeFile(join(folder, '海报', '主角-林夏.png'), 'lead')
  await writeFile(join(folder, '笔记.psd'), 'not sent')
  return folder
}

it('names a file\'s kind and episode from its name', () => {
  expect(classifyShellFile('第12集.mp4')).toEqual({ kind: 'final', episode: 12 })
  expect(classifyShellFile('雨夜-03.MOV')).toEqual({ kind: 'final', episode: 3 })
  expect(classifyShellFile('高光-第2集.mp4')).toEqual({ kind: 'highlight_moment', episode: 2 })
  expect(classifyShellFile('全集剧本.docx')).toEqual({ kind: 'script', episode: null })
  expect(classifyShellFile('第5集.srt')).toEqual({ kind: 'subtitle', episode: 5 })
  expect(classifyShellFile('主角.jpg')).toEqual({ kind: 'lead', episode: null })
  expect(classifyShellFile('封面1.webp')).toEqual({ kind: 'poster', episode: null })
  expect(classifyShellFile('设计稿.psd')).toBeNull()
})

it('registers one deferred tool that asks under every policy, and removes both on unload', async () => {
  const f = await fixture()
  expect(f.ctx.tools.schemas().map(schema => [schema.name, schema.deferLoading])).toEqual([['drama_shell_upload', true]])
  expect(f.ctx.tools.schemas()[0]?.description).toContain('不能删除')
  await f.fiber.dispose()
  expect(f.ctx.tools.schemas()).toEqual([])
})

it('lists the plan without asking, then on one yes creates the drama once and sends each file the right way', async () => {
  const f = await fixture()
  await drama(f.cwd)
  const plan = await f.call({ folder: '成片/雨夜', dry_run: true })
  expect(plan).toMatchObject({ state: 'plan', title: '雨夜', episodes: 2, group: '王龙组', drama: '新建', files: { 成片: 2, 剧本: 1, 主角: 1 }, alreadyDone: 0,
    notUploaded: ['笔记.psd'] })
  expect(f.spend.ask).not.toHaveBeenCalled()
  expect(f.client.shellCreate).not.toHaveBeenCalled()
  f.client.shellInstant.mockImplementation(async (_drama, body) => body.file_name === '雨夜剧本.docx' ? { hit: true, file: file(9, body.file_name) } : { hit: false, file: null })
  const done = await f.call({ folder: '成片/雨夜' })
  const reason = (f.spend.ask.mock.calls[0]?.[0] as { reason: string; tool: string })
  expect(reason.tool).toBe('drama_shell_upload')
  expect(reason.reason).toContain('《雨夜》，2 集，新建一部剧，组：王龙组')
  expect(reason.reason).toContain('成片 2 个、剧本 1 个、主角 1 个')
  expect(f.client.shellCreate).toHaveBeenCalledExactlyOnceWith({ title: '雨夜', episode_count: 2, drama_type: 'live_comic', market: 'domestic' })
  expect(done).toMatchObject({ state: 'ok', drama: { id: '88', title: '雨夜', group: '王龙组' }, failed: [] })
  expect(done.uploaded).toEqual([
    { name: '第1集.mp4', kind: '成片', episode: 1, bytes: 7 },
    { name: '02.mp4', kind: '成片', episode: 2, bytes: 5 * MIB + 10 },
    { name: '雨夜剧本.docx', kind: '剧本', bytes: 6, instant: true },
    { name: join('海报', '主角-林夏.png'), kind: '主角', bytes: 4 },
  ])
  // A small file is one PUT with the signed headers, registered with its md5; a large one goes in 5 MiB parts and is completed in order.
  expect(f.client.shellRegister).toHaveBeenCalledWith('88', { file_name: '第1集.mp4', resource_type: 'final', size: 7, file_md5: md5('video-1'), episode_no: 1, object_key: 'k/第1集.mp4' })
  expect(f.client.shellMultipartInit).toHaveBeenCalledWith('88', { file_name: '02.mp4', resource_type: 'final', content_type: 'video/mp4', part_count: 2, episode_no: 2 })
  expect(f.client.shellMultipartComplete.mock.calls[0]?.[1]).toMatchObject({ upload_id: 'u1', parts: [{ part_number: 1, etag: '"1"' }, { part_number: 2, etag: '"2"' }] })
  expect(f.puts.filter(put => put.url.includes('/part/')).map(put => put.bytes).sort((a, b) => a - b)).toEqual([10, 5 * MIB])
  expect(f.puts.find(put => put.url.includes('%E7%AC%AC1'))?.headers).toEqual({ 'Content-Type': 'video/mp4' })
  const record = JSON.parse(await readFile(join(f.cwd, '成片', '雨夜', '.剧壳上传.json'), 'utf8')) as { dramaId: string; files: Record<string, unknown> }
  expect(record.dramaId).toBe('88')
  expect(Object.keys(record.files)).toHaveLength(4)
  // Calling again neither asks nor creates nor sends.
  expect(await f.call({ folder: '成片/雨夜' })).toMatchObject({ state: 'ok', uploaded: [], notes: ['这个文件夹的文件都已经传过了。'] })
  expect(f.spend.ask).toHaveBeenCalledTimes(1)
  expect(f.client.shellCreate).toHaveBeenCalledTimes(1)
})

it('sends nothing without a yes, and falls back to ordinary approval without DS Bot', async () => {
  const f = await fixture()
  await drama(f.cwd)
  f.spend.ask.mockResolvedValueOnce({ go: false, reason: '没有得到确认，没有上传。' })
  expect(await f.call({ folder: '成片/雨夜' })).toEqual({ state: 'not-confirmed', reason: '没有得到确认，没有上传。' })
  expect(f.client.shellCreate).not.toHaveBeenCalled()
  expect(f.fetcher).not.toHaveBeenCalled()
  const bare = await fixture({ noSpend: true })
  await drama(bare.cwd)
  expect(await bare.call({ folder: '成片/雨夜' })).toMatchObject({ state: 'not-confirmed' })
  expect(bare.client.shellCreate).not.toHaveBeenCalled()
})

it('stops at an expired connection and resumes later into the same drama, skipping what 剧壳 already holds', async () => {
  const f = await fixture()
  await drama(f.cwd)
  f.client.shellInstant.mockResolvedValueOnce({ hit: false, file: null }).mockRejectedValueOnce(new MuseConnectorError('expired'))
  const stopped = await f.call({ folder: '成片/雨夜' })
  expect(stopped).toMatchObject({ state: 'error', code: 'expired', drama: { id: '88' }, uploaded: [{ name: '第1集.mp4' }] })
  expect(stopped.guidance).toContain('重新连接')
  f.client.shellFiles.mockResolvedValue([file(5, '雨夜剧本.docx', { md5: md5('script') })])
  const resumed = await f.call({ folder: '成片/雨夜' })
  expect(f.client.shellCreate).toHaveBeenCalledTimes(1)
  expect(f.client.shellDrama).toHaveBeenCalledWith('88')
  expect((f.spend.ask.mock.calls[1]?.[0] as { reason: string }).reason).toContain('加到第 88 号剧')
  expect(resumed).toMatchObject({ state: 'ok', drama: { id: '88' }, alreadyInShell: 1 })
  expect((resumed.uploaded as Array<{ name: string }>).map(item => item.name)).toEqual(['02.mp4', join('海报', '主角-林夏.png')])
})

it('waits out the rate limit, aborts a failed multipart upload, and refuses another group\'s drama or a folder outside the workspace', async () => {
  const f = await fixture()
  await drama(f.cwd)
  f.client.shellMe.mockRejectedValueOnce(new MuseConnectorError('rate-limited'))
  f.fetcher.mockImplementation(async input => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).includes('/part/2')
    ? new Response(null, { status: 403 }) : new Response(null, { status: 200, headers: { etag: '"e"' } }))
  const partial = await f.call({ folder: '成片/雨夜' })
  expect(f.sleep).toHaveBeenCalledWith(60_000, expect.anything())
  expect(partial).toMatchObject({ state: 'partial', failed: [{ name: '02.mp4' }] })
  expect(f.client.shellMultipartAbort).toHaveBeenCalledWith('88', { object_key: 'k/02.mp4', upload_id: 'u1' })
  f.client.shellDrama.mockResolvedValueOnce({ id: 7, title: '别人的剧', episodes: 1, can_manage: false, group: '别组', status: null })
  await mkdir(join(f.cwd, '另一部'))
  await writeFile(join(f.cwd, '另一部', '第1集.mp4'), 'x')
  expect(await f.call({ folder: '另一部', drama_id: '7' })).toMatchObject({ state: 'error', code: 'forbidden' })
  for (const folder of ['..', '.', '/etc', '不存在']) expect(await f.call({ folder }), folder).toMatchObject({ state: 'error', code: 'invalid-input' })
})
