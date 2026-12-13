/** Plain screenplay display suggestions carry no delivery or review authority. */
import { readFile } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { installManuscriptReading, plainManuscriptReading } from '../src/manuscript-reading.ts'

const script = await readFile(new URL('./fixtures/manuscript-reading/plain.md', import.meta.url), 'utf8')

it('suggests source lines for a complete plain two-scene screenplay without delivery evidence', () => {
  expect(plainManuscriptReading(script)).toBe(true)
  expect(plainManuscriptReading(script.replace('阿禾：这张是你的。', '阿禾（轻声）：这张是你的。'))).toBe(true)
})

it.each([
  '', '第1集', '▲ 阿禾推门。',
  '# 札记\n\n- 一项\n- 另一项',
  '下面是一个剧本示例：\n' + script,
  '```text\n' + script + '\n```',
  script + '\n说明：这份文件仅作例子。',
  script + '\n普通文字说明。',
  script.replace('阿禾：这张是你的。', '**阿禾**：这张是你的。'),
  script.replace('阿禾：这张是你的。', '阿禾：点开[说明](https://example.invalid)。'),
  script.replace('阿禾：这张是你的。', '阿禾：地址是 https://example.invalid。'),
  script.replace('阿禾：这张是你的。', '阿禾：公式是 $x+y$。'),
  script.replace('人物：阿禾、阿舟', '人物：阿禾'),
  script.replace('人物：阿禾、阿舟\n', ''),
  script + '\n第2集',
])('keeps the existing viewer for unknown, mixed, formatted or incomplete content %j', (text) => {
  expect(plainManuscriptReading(text)).toBe(false)
})

it('delegates and scopes its suggestion to the supplied text without changing labels or metadata', async () => {
  const ctx = new Context()
  installManuscriptReading(ctx)
  const page = { absolutePath: '/sample/notes.txt', version: 'v1', text: script, lines: 14, offset: 1, eof: true }
  const before = structuredClone(page)
  let delegated = 0
  const suggestion = await ctx.waterfall('workspace-files/presentation',
    { sessionId: SessionId('synthetic'), workspaceRoot: '/sample' }, page, new AbortController().signal,
    async () => { delegated++; return undefined })
  expect(suggestion).toBe('source-lines')
  expect(delegated).toBe(1)
  expect(page).toEqual(before)
})
