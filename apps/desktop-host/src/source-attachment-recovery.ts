import type { FileBlock, Message } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-compaction'
import { manuscriptDeliveryIntent } from './manuscript-task-intent.ts'

const MAX_RECOVERED_ATTACHMENTS = 8
const windowsWordPath = /(?:^|[\s"'“‘（(])[a-z]:[\\/][^\r\n"'“”‘’<>|]*?\.docx\b/iu

/** Recognize user-provided paths without opening or importing them. */
export function hasExplicitSourcePath(text: string): boolean {
  return /(?:^|[\s，：、,(（])@\S/u.test(text) || windowsWordPath.test(text)
}

function fileKey({ attachment }: FileBlock): string {
  return JSON.stringify([attachment.attachmentId, attachment.name, attachment.bytes])
}

function continuesAttachmentTask(message: Message): boolean {
  const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  return !hasExplicitSourcePath(text) && manuscriptDeliveryIntent(text).continuation
}

/**
 * Recover original file references from the latest user attachment batch hidden
 * by a visible checkpoint. Returned references still pass through ordinary
 * execution-world path mapping when the Host assembles the next request.
 *
 * @param events - Raw event log of the current Session.
 * @param messages - Current surface plus admitted messages for the next step.
 * @returns Missing, bounded file references from that original user message.
 */
export function recoverSourceAttachments(events: readonly SessionEvent[], messages: readonly Message[]): FileBlock[] {
  const visibleIds = new Set(messages.map(message => message.id))
  const visibleFiles = new Set<string>()
  for (const message of messages) {
    for (const part of message.content) {
      if (part.type !== 'file') continue
      // Explicit references already visible to the model take priority.
      if (message.role === 'user' && message.source.kind === 'user') return []
      visibleFiles.add(fileKey(part))
    }
  }

  const original = events.findLast(event => event.type === 'user/message' && event.surfaceOp === 'append'
    && event.data.source.kind === 'user' && event.data.content.some(part => part.type === 'file'))
  if (original?.type !== 'user/message') return []

  const loggedHumanIds = new Set<Message['id']>()
  for (const event of events) {
    if (event.type !== 'user/message' || event.surfaceOp !== 'append' || event.data.source.kind !== 'user') continue
    loggedHumanIds.add(event.data.id)
    if (event.seq > original.seq && !continuesAttachmentTask(event.data)) return []
  }
  if (messages.some(message => message.role === 'user' && message.source.kind === 'user'
    && !loggedHumanIds.has(message.id) && !continuesAttachmentTask(message))) return []

  const checkpoints = new Map<number, readonly number[]>()
  const pending = new Set<number>()
  for (const [index, event] of events.entries()) {
    if (event.type !== 'user/message' || event.data.source.kind !== 'compact-checkpoint'
      || typeof event.surfaceOp !== 'object') continue
    const summary = events[index - 1]
    if (summary?.type !== 'compaction/summary' || summary.seq + 1 !== event.seq
      || summary.data.compactionId !== event.data.source.compactionId
      || summary.data.shadowedRange.start !== event.surfaceOp.startSeq
      || summary.data.shadowedRange.end !== event.surfaceOp.endSeq) continue
    const lineage = new Set<number>(event.sourceEventSeqs)
    if (!lineage.has(summary.seq) || !summary.data.shadowedSeqs.every(seq => seq < summary.seq && lineage.has(seq))) continue
    checkpoints.set(event.seq, summary.data.shadowedSeqs)
    if (visibleIds.has(event.data.id)) pending.add(event.seq)
  }

  for (const seq of pending) {
    if (seq === original.seq) {
      const recovered: FileBlock[] = []
      const retained = new Set<string>()
      for (const part of original.data.content) {
        if (part.type !== 'file') continue
        const key = fileKey(part)
        if (retained.has(key)) continue
        retained.add(key)
        if (!visibleFiles.has(key)) recovered.push(part)
        if (retained.size === MAX_RECOVERED_ATTACHMENTS) break
      }
      return recovered
    }
    for (const replaced of checkpoints.get(seq) ?? []) pending.add(replaced)
  }
  return []
}
