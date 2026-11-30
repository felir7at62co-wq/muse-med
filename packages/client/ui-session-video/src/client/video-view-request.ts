/** Project a human request to view recorded footage into the Chat flow. */
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinitionInput, UserMessageNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/surface'
import { parseVideoReference } from './references.ts'
import { VIDEO_REVIEW_REQUEST, VIDEO_SELECTION_CLOSE, VIDEO_SELECTION_OPEN, type VideoTarget } from './target-selection.ts'
import { videoSelectionRule, type VideoSelectionData } from './user-text-rules.ts'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** Human input that can be served by a video recorded in the conversation. */
    'muse-video-view-request': VideoViewRequest
  }
}

interface VideoViewRequest {
  readonly text: string
  readonly references: readonly VideoSelectionData['items'][number][]
  readonly titles: readonly string[]
  readonly mostRecent: boolean
  readonly generated: boolean
  readonly projectId?: number
}

/** A playback affordance anchored to the human input that requested it. */
export type VideoViewRequestNode = ChatNode<'muse-video-view-request'>

const viewing = [
  /看(?:一?看|一?下|这|那|上|视频|成片)|(?:想|要|让我|给我)看|查看|回看|重看|复看|播放|预览|审片|验收|质检|对比|检查|核对|复核|评估|调出/u,
  /\b(?:show|watch|play|replay|review|inspect|preview|check|compare|see)\b/iu,
]
const footage = /视频|成片|短片|片段|镜头|画面|画质|分辨率|对嘴|口型|运镜|穿帮|\b(?:video|footage|clip|shot|render|cut|lip sync)\b/iu
const implicitReview = /审片|(?:口型|对嘴|穿帮|运镜|画面衔接).{0,16}(?:是否|有没有|对不对|自然吗|正常吗|怎么样|如何)|(?:是否|有没有).{0,12}(?:穿帮|对嘴|口型)/u
const declined = [
  /(?:不想|不用|不必|不需要|无需|不要|先别|暂不|别).{0,7}(?:看|播|审片|预览|检查|调出|对比)/u,
  /\b(?:do not|don't|no need to|skip)\s+(?:show|watch|play|review|preview|check|compare|see)\b/iu,
]
const howTo = [
  /^(?:请问)?(?:如何|怎样|怎么)(?:在.{0,10})?(?:看|播|查看|预览|审片)/u,
  /\b(?:how (?:to|do I|can I)|where (?:is|are))\s+(?:play|watch|find|preview|open|the video)/iu,
]
const workflowTopic = /视频(?:生成)?(?:模型|设置|功能|教程|脚本|参数)|\bvideo (?:generation )?(?:model|settings|workflow|feature|tutorial|script)\b/iu
const nonVideoTopic = /脚本|方案|代码|文档|文本|提示词|价格|预算|规格|配置|\b(?:script|proposal|code|document|prompt|price|budget)\b/iu
const newGeneration = [
  /(?:生成|制作|做|渲染|导出|准备)(?:一[条个段版部支]|新的)|(?:重新|再|重)生成/u,
  /^(?:请|帮我|给我)?(?:生成|制作|渲染|导出)(?![了的后完好过]).{0,12}(?:视频|短片)/u,
  /\b(?:generate|make|create|render|export)\b.{0,35}\b(?:a|another|new|video|clip)\b/iu,
]
const existing = [
  /刚(?:才|刚)?(?:生成|做|完成)|刚才|上一(?:条|段|版|个)|上(?:一个|一支)|之前|上面|先前|已经生成|原版|原片|这(?:段|条|个|支)(?:视频|短片|成片|镜头)/u,
  /\b(?:last|latest|previous|earlier|existing|original|already generated|just generated|above)\b/iu,
]
const latest = /刚(?:才|刚)?(?:生成|做|完成)|刚才|刚刚|上一(?:条|段|个)|上(?:一个|一支)|最新|\b(?:last|latest|most recent|just generated)\b/iu
const recentProjectShots = [
  /(?:刚(?:才|刚)?(?:完成|出片|生成完|做完)|(?:最新|最近)(?:完成|出片|生成完))的?(?:几(?:个|条)|这(?:几|一)(?:个|条))?(?:镜头|分镜)/u,
  /\b(?:just|recently|newly) (?:finished|completed|rendered) shots?\b/iu,
]
const attachedVideo = /\.(?:mp4|m4v|mov|webm)$/iu
const namedProject = /(?:项目|\bproject)\s*#?\s*([1-9][0-9]*)/iu

function matchesAny(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some(pattern => pattern.test(text))
}

function referenceText(block: string): string {
  return block.split(VIDEO_SELECTION_OPEN).map((part, index) => {
    if (index === 0) return part
    const end = part.indexOf(VIDEO_SELECTION_CLOSE)
    return end === -1 ? '' : part.slice(end + VIDEO_SELECTION_CLOSE.length)
  }).join(' ')
}

function requestFromContent(content: UserMessageNode['content']): VideoViewRequest | undefined {
  const blocks = content.flatMap(block => block.type === 'text' ? [block.text] : [])
  const references = blocks.flatMap((block) => {
    const links: VideoSelectionData['items'][number][] = []
    for (let match = videoSelectionRule.match(block, 0); match !== undefined;
      match = videoSelectionRule.match(block, match.end)) {
      links.push(...match.data.items)
    }
    return links
  })
  const text = blocks.map(referenceText).join('\n').replaceAll(VIDEO_REVIEW_REQUEST, ' ')
    .replace(/```[\s\S]*?```|^\s*>[^\n]*/gmu, ' ').trim()
  const titled = [...text.matchAll(/《([^《》\r\n]+)》|["“]([^"”\r\n]+)["”]/gu)]
    .flatMap(match => [match[1] ?? match[2] ?? '']).filter(title => title.length > 0)
  const clauses = text.split(/[。；;！？!?\n，,]+/u)
  const review = blocks.some(block => block.includes(VIDEO_REVIEW_REQUEST))
  const needsVideo = review || clauses.some((clause) => {
    const hasContext = matchesAny(existing, clause)
    if (matchesAny(declined, clause) || matchesAny(howTo, clause) || matchesAny(newGeneration, clause) && !hasContext) return false
    const explicit = footage.test(clause) && !workflowTopic.test(clause)
    const contextual = !nonVideoTopic.test(clause) && (hasContext || titled.some(title => clause.includes(title)))
    return implicitReview.test(clause) || matchesAny(viewing, clause) && (explicit || contextual || references.length > 0)
  })
  if (!needsVideo && (text !== '' || references.length === 0)) return undefined
  if (!review && matchesAny(newGeneration, text) && !matchesAny(existing, text)) return undefined
  return { text, references, titles: titled, mostRecent: latest.test(text), generated: /生成(?:完|好)?的|刚(?:才)?生成|\bgenerated\b/iu.test(text) }
}

function projectShotRequest(request: VideoViewRequest, content: UserMessageNode['content'], projectId: number): boolean {
  if (request.references.length > 0 || request.titles.length > 0
    || content.some(block => block.type === 'file' && attachedVideo.test(block.attachment.name))
    || /\.(?:mp4|m4v|mov|webm)\b/iu.test(request.text)) return false
  const project = namedProject.exec(request.text)?.[1]
  if (project !== undefined && Number(project) !== projectId) return false
  return request.text.split(/[。；;！？!?\n，,]+/u).some(clause =>
    matchesAny(recentProjectShots, clause) && matchesAny(viewing, clause) && !matchesAny(declined, clause) && !matchesAny(howTo, clause))
}

/** Resolve structured input references only in the conversation that owns them.
 * @param request - The logged viewing request.
 * @param sessionId - Current conversation identity.
 * @returns Exact source or segment coordinates carried by that input.
 */
export function viewingTargets(request: VideoViewRequest, sessionId: SessionId): readonly {
  readonly target: VideoTarget
  readonly remoteUrl: string | null
}[] {
  return request.references.flatMap(({ reviewLink, remoteUrl }) => {
    const reference = parseVideoReference(reviewLink)
    return reference?.sessionId === sessionId ? [{ target: reference.target, remoteUrl: remoteUrl ?? null }] : []
  })
}

/** Build one visible card position from each committed human viewing request. */
export const viewRequestDefinition: ConversationNodeDefinitionInput<VideoViewRequest> = {
  kind: 'muse-video-view-request',
  target: 'chat',
  match: {
    'user/message': event => event.type === 'user/message' && event.data.source.kind === 'user' && isAppendSurfaceEvent(event)
      && requestFromContent(event.data.content) !== undefined ? { id: String(event.data.id), role: 'start' } : null,
  },
  start: (_context, { event }, reader) => {
    if (event.type !== 'user/message') throw new Error('Expected a committed video viewing request')
    const request = requestFromContent(event.data.content)
    if (request === undefined) throw new Error('Expected a committed video viewing request')
    const projectId = reader.previous<number>('jubian-project-progress')?.state
    if (projectId !== undefined && Number.isSafeInteger(projectId) && projectId > 0
      && projectShotRequest(request, event.data.content, projectId)) return { ...request, projectId }
    return request
  },
  update: ({ state }) => state,
  buildViewNode: ({ key, id, start, state }) => start === undefined || state === undefined ? null : ({
    key, id, target: 'chat', kind: 'muse-video-view-request', anchorSeq: start.event.seq, groupTree: 'turn',
    visibility: 'visible', location: start.location, data: state,
  } satisfies VideoViewRequestNode),
}
