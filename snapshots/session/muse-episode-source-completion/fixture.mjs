/** Replay an actual delivered Word after its episode source paths are moved. */
import assert from 'node:assert/strict'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { importSnapshotModule, importSnapshotPackage } from '../muse-fixture-import.mjs'

const owner = new URL('../../../apps/desktop-host/package.json', import.meta.url)
const revisions = await importSnapshotModule(new URL('../../../apps/desktop-host/src/manuscript-revisions.ts', import.meta.url),
  new URL('../../../apps/desktop-host/lib/manuscript-revisions.js', import.meta.url))
const present = await importSnapshotPackage('@deepseek-ai/dsh-tool-present', owner)
const { strToU8, zipSync } = await importSnapshotPackage('fflate', owner)

export const name = 'episode-source-completion-fixture'
export const inject = ['tools', 'fs', 'sessionProjections', 'llm']

/** @param {import('@deepseek-ai/cordis').Context} ctx - Shipped headless profile composing real manuscript and goal tools. */
export async function apply(ctx) {
  await ctx.plugin(revisions).await()
  await ctx.plugin(present, { maxFiles: 8 }).await()
  let cwd, presented = false
  ctx.on('agent/created', async ({ agent }) => {
    cwd = agent.session.header.cwd
    assert.ok(cwd)
    const signal = new AbortController().signal
    const script = [1, 2].map(episode => `第${episode}集\n${episode}-1 门口 日 外\n人物：甲\n▲甲把钥匙放在桌上。\n甲：钥匙在这里。`).join('\n')
    const paragraphs = script.split('\n').map(line => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`).join('')
    await mkdir(join(cwd, 'case', 'original'), { recursive: true })
    await mkdir(join(cwd, '.muse', 'video-observations'), { recursive: true })
    await writeFile(join(cwd, 'case', 'final.md'), script)
    await writeFile(join(cwd, 'case', 'final.docx'), zipSync({ 'word/document.xml': strToU8(
      `<w:document xmlns:w="urn:test"><w:body>${paragraphs}</w:body></w:document>`,
    ) }, { mtime: new Date(2000, 0, 1) }))
    const clip = await readFile(new URL('../muse-media-tools/fixture.mp4', import.meta.url))
    for (const episode of [1, 2]) {
      const video = join('case', 'original', `episode-${episode}.mp4`)
      await writeFile(join(cwd, video), clip)
      const target = await ctx.fs.resolve(video, { cwd, signal })
      const info = await ctx.fs.stat(target, signal)
      assert.ok(info?.version)
      await writeFile(join(cwd, '.muse', 'video-observations', `ep-${episode}.json`), JSON.stringify({
        path: target.displayPath, source_version: info.version, scan_complete: true,
        frames: [{ id: 'F00001', observation: { visible: '甲把钥匙放在桌上' } }],
      }))
      await writeFile(join(cwd, 'case', `asr-${episode}.json`), JSON.stringify([{ start: 0, end: 1, text: '钥匙在这里' }]))
    }
  })
  ctx.on('llm/stream', async function* (options, next) {
    const goal = options.messages.find(message => message.role === 'tool' && message.toolCallId === 'call_evidence_goal_complete')
    if (goal !== undefined) {
      assert.equal(goal.isError, false, JSON.stringify(goal.content))
      const text = goal.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
      assert.match(text, /第2集原片目录里找不到这一集/u)
      assert.match(text, /第1集至少一份转写覆盖检查所用的原始 ASR 文件缺失/u)
    }
    const delivery = options.messages.find(message => message.role === 'tool' && message.toolCallId === 'call_evidence_present')
    if (delivery !== undefined && !presented) {
      assert.ok(cwd)
      assert.equal(delivery.isError, false, JSON.stringify(delivery.content))
      await rename(join(cwd, 'case', 'original', 'episode-2.mp4'), join(cwd, 'case', 'original', 'episode-3.mp4'))
      await rename(join(cwd, 'case', 'asr-1.json'), join(cwd, 'case', 'asr-3.json'))
      presented = true
    }
    yield* next()
  })
  ctx.on('agent/turn-stopping', async () => {
    if (!presented || cwd === undefined) return
    await rename(join(cwd, '.muse'), join(process.env.DSH_HOME, 'episode-source-private'))
    await rename(join(cwd, 'case'), join(process.env.DSH_HOME, 'episode-source-evidence'))
    cwd = undefined
  })
}
