/** Find the episodes whose actual human assignment calls for a paired video and editable draft. */
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { manuscriptEpisodeNumber } from './manuscript-video-evidence.ts'

const draft = /剪映(?:同版|可编辑)?草稿|(?:同版|可编辑)草稿|(?:和|及|、|与)\s*(?:对应)?草稿|\b(?:jianying|capcut)\s+draft\b/iu
const video = /成片|正片|视频文件|\bmp4\b/iu
const deliver = /交付|输出|保存|导出|提交|给我|发我|生成|制作|提供|附上|\b(?:deliver|export|save|produce|send|attach)\b/iu
const reviewOnly = /(?:只|仅)(?:需要|需|要|请|做)?(?:审片|预览|给我报告|输出报告)|\b(?:preview|review|report)\s+only\b/iu
const skipDraft = /(?:不用|不必|不需要|无需|不要)(?:交付|输出|保存|导出|生成|提交|提供)?\s*(?:对应|同版|可编辑|剪映)*草稿/u
const previewOnly = (text: string): boolean => reviewOnly.test(text) || skipDraft.test(text)
const ignoredEpisode = /(?:不(?:要|开始|修|改|动|做|处理|生成|包含)|跳过|略过|排除|暂缓|参考|对照|借鉴|已有|现有)\s*$/u
const unchangedEpisode = /^\s*(?:先)?(?:不用动|无需改|不做|不处理|不修改|不重做|保留原样|(?:已经|已)交付|(?:已经|已)完成|(?:已经|已)归档)/u

function episodeScope(text: string): number[] {
  const label = '([0-9一二三四五六七八九十百零〇]{1,4})'
  const episodes = new RegExp(`第\\s*${label}(?:\\s*集)?(?:\\s*([-–—~～到至、,，])\\s*(?:第\\s*)?${label})?\\s*集`, 'gu')
  const selected = new Set<number>()
  for (const match of text.matchAll(episodes)) {
    const index = match.index, end = index + match[0].length
    if (ignoredEpisode.test(text.slice(Math.max(0, index - 12), index)) || unchangedEpisode.test(text.slice(end))) continue
    const first = Number(manuscriptEpisodeNumber(match[1] ?? '')), last = Number(manuscriptEpisodeNumber(match[3] ?? ''))
    if (first > 0 && first < 1000) selected.add(first)
    if (!(last > 0 && last < 1000)) continue
    if (match[2] === '、' || match[2] === ',' || match[2] === '，') selected.add(last)
    else for (let episode = first + 1; episode <= last; episode++) selected.add(episode)
  }
  for (const match of text.matchAll(/\bEP[ _-]?(\d{1,3})\b/giu)) {
    const index = match.index, episode = Number(match[1])
    if (episode > 0 && !ignoredEpisode.test(text.slice(Math.max(0, index - 12), index))) selected.add(episode)
  }
  return [...selected].sort((a, b) => a - b)
}

/** An explicit pair request survives ordinary progress input, but a later review-only instruction supersedes it.
 * @param messages - Verbatim source messages bound by the coordinator, never model-authored routing notes.
 * @returns The requested episodes. An unspecified whole-series scope needs a verified range before completion.
 */
export function shortDramaDraftRequirement(messages: readonly UserMessage[]): { episodes: readonly number[]; series: boolean } | undefined {
  let requirement: { episodes: readonly number[]; series: boolean } | undefined
  for (const message of messages) {
    const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').normalize('NFKC')
    const requested = text.split(/[。！？!?；;\n]/u).filter((line) => {
      const action = deliver.exec(line)
      if (action === null || previewOnly(line)) return false
      const output = line.slice(action.index + action[0].length)
      return draft.test(output) && video.test(output)
    })
    if (requested.length > 0) {
      const scoped = episodeScope(requested.join('\n'))
      requirement = { episodes: scoped.length > 0 ? scoped : episodeScope(text),
        series: /每\s*集|各\s*集|整部剧|全集|\ball episodes\b/iu.test(text) }
    } else if (previewOnly(text)) requirement = undefined
  }
  return requirement
}
