/** Conversation projection for an explicit request to check a Jubian project's output. */

import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinitionInput, UserMessageNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/surface'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** Exact Jubian project named by a human production-progress request. */
    'jubian-project-progress': number
  }
}

const projectNumber = /(?:项目(?:\s*(?:id|编号))?|\bproject(?:\s+id)?\b)\s*[#＃:：]?\s*(\d+)(?![\d.])/giu
const progressTopic = /出片进度|出片情况|(?:分镜|镜头|视频|成片|生成).{0,12}(?:进度|状态|完成|失败)|已完成.{0,6}(?:镜头|分镜)/u
const englishProgress = /\b(?:production|video|shot|render|generation)\b.{0,28}\b(?:progress|status)\b/iu
const excluded = /(?:不用|不想|不要|先别|暂不|无需).{0,8}(?:查|看)|(?:开发|实现|设计|修复|修改|测试).{0,12}进度卡|\b(?:don't|do not)\s+(?:check|show|view)\b/iu

/**
 * Select the project named in an affirmative production-progress request.
 * @param content - Committed human message blocks.
 * @returns A positive project number when the request names one unambiguous project.
 */
export function requestedProjectProgress(content: UserMessageNode['content']): number | undefined {
  const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    .replace(/```[\s\S]*?```|^\s*>[^\n]*|`[^`\n]*`|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gmu, ' ')
  const matches = text.split(/[。；;！？!?\n，,]+/u).filter(clause => !excluded.test(clause)
    && (progressTopic.test(clause) || englishProgress.test(clause)))
  const numbers = new Set(matches.flatMap(clause => [...clause.matchAll(projectNumber)].map(match => Number(match[1]))))
  const [projectId] = numbers
  return numbers.size === 1 && projectId !== undefined && Number.isSafeInteger(projectId) && projectId > 0 ? projectId : undefined
}

/** Anchor a project read to the input and retain its identity for later shot-review requests in the same conversation. */
export const projectProgressDefinition = {
  kind: 'jubian-project-progress',
  target: 'chat',
  match: {
    'user/message': event => event.type === 'user/message' && event.data.source.kind === 'user' && isAppendSurfaceEvent(event)
      && requestedProjectProgress(event.data.content) !== undefined ? { id: String(event.data.id), role: 'start' } : null,
  },
  start: (_context, { event }) => {
    const projectId = event.type === 'user/message' ? requestedProjectProgress(event.data.content) : undefined
    if (projectId === undefined) throw new Error('Expected a committed Jubian production-progress request')
    return projectId
  },
  update: ({ state }) => state,
  buildViewNode: ({ key, id, start, state }) => start === undefined || state === undefined ? null : ({
    key, id, target: 'chat', kind: 'jubian-project-progress', anchorSeq: start.event.seq, groupTree: 'turn',
    visibility: 'visible', location: start.location, data: state,
  } satisfies ChatNode<'jubian-project-progress'>),
} satisfies ConversationNodeDefinitionInput<number>
