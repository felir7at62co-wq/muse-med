import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { CompactionId } from '@deepseek-ai/dsh-compaction'
import { createUserMessage, type FileBlock } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, type SessionSeq } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { recoverSourceAttachments } from '../src/source-attachment-recovery.ts'

function file(index: number): FileBlock {
  return { type: 'file', attachment: {
    attachmentId: AttachmentId(`sha256:${index.toString(16).padStart(64, '0')}`), name: `source-${index}.docx`, bytes: 50,
  } }
}

function user(...files: FileBlock[]) {
  return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }, ...files] })
}

function compact(session: Session, seq: SessionSeq) {
  const id = CompactionId(`compact-${session.seq}`)
  const start = session.append('compaction/start', { compactionId: id, turn: null })
  const summary = session.append('compaction/summary', { compactionId: id, summary: [{ type: 'text', text: '摘要' }],
    shadowedRange: { start: seq, end: seq }, shadowedSeqs: [seq], shadowedTokenCount: 100,
    provider: 'mock', model: 'mock' })
  const checkpoint = session.append('user/message', createUserMessage({ source: { kind: 'compact-checkpoint', compactionId: id },
    content: [{ type: 'text', text: '摘要' }] }), { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
    sourceEventSeqs: [start.seq, summary.seq, seq] })
  session.append('compaction/end', { compactionId: id, turn: null })
  return checkpoint
}

describe('original word attachment recovery', () => {
  it('recovers through nested visible summaries after rehydrating the Session', () => {
    const session = Session.create(SessionId('attachments'))
    const original = file(1)
    const { seq } = session.append('user/message', user(original), { surfaceOp: 'append' })
    compact(session, compact(session, seq).seq)
    session.append('user/message', user(), { surfaceOp: 'append' })
    const reopened = Session.create(session.id, session.snapshotEvents())
    expect(recoverSourceAttachments(reopened.snapshotEvents(), reopened.deriveMessages())).toEqual([original])
  })

  it('gives a visible original or fresh upload priority over recovered attachments', () => {
    const session = Session.create(SessionId('attachments'))
    const { seq } = session.append('user/message', user(file(1)), { surfaceOp: 'append' })
    expect(recoverSourceAttachments(session.snapshotEvents(), session.deriveMessages())).toEqual([])
    compact(session, seq)
    expect(recoverSourceAttachments(session.snapshotEvents(), [...session.deriveMessages(), user(file(2))])).toEqual([])
  })

  it('keeps attachment recovery on explicit continuations and denies a new task before or after admission', () => {
    const session = Session.create(SessionId('attachments'))
    const original = file(1)
    const { seq } = session.append('user/message', user(original), { surfaceOp: 'append' })
    compact(session, seq)
    const continuation = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续第3集' }, {
      type: 'image', attachment: { attachmentId: AttachmentId('fixture-image'), mediaType: 'image/png', bytes: 80, width: 1, height: 1 },
    }] })
    const otherSource = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续，@another.docx' }] })
    const unrelated = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '帮我写另一份剧本' }] })
    expect(recoverSourceAttachments(session.snapshotEvents(), [...session.deriveMessages(), continuation])).toEqual([original])
    expect(recoverSourceAttachments(session.snapshotEvents(), [...session.deriveMessages(), otherSource])).toEqual([])
    expect(recoverSourceAttachments(session.snapshotEvents(), [...session.deriveMessages(), unrelated])).toEqual([])
    session.append('user/message', unrelated, { surfaceOp: 'append' })
    expect(recoverSourceAttachments(session.snapshotEvents(), [...session.deriveMessages(), continuation])).toEqual([])
  })

  it.each([String.raw`继续，读 C:\QA\另一稿.docx`, '继续，照 @新稿.docx'])(
    'gives an explicit replacement source priority over a compacted upload: %s', (text) => {
      const session = Session.create(SessionId('attachments'))
      const original = file(1)
      const { seq } = session.append('user/message', user(original), { surfaceOp: 'append' })
      compact(session, seq)
      expect(recoverSourceAttachments(session.snapshotEvents(), [...session.deriveMessages(), user()])).toEqual([original])
      const replacement = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
      expect(recoverSourceAttachments(session.snapshotEvents(), [...session.deriveMessages(), replacement])).toEqual([])
      session.append('user/message', replacement, { surfaceOp: 'append' })
      expect(recoverSourceAttachments(session.snapshotEvents(), [...session.deriveMessages(), user()])).toEqual([])
    },
  )

  it('does not follow a plain user event omitted from the visible attachment lineage', () => {
    const session = Session.create(SessionId('attachments'))
    const original = file(1)
    const source = session.append('user/message', user(original), { surfaceOp: 'append' })
    const continuation = session.append('user/message', user(), { surfaceOp: 'append' })
    const allButSource = compact(session, continuation.seq)
    compact(session, source.seq)
    expect(recoverSourceAttachments(session.snapshotEvents(), session.deriveMessages())).toEqual([original])
    expect(recoverSourceAttachments(session.snapshotEvents(), [allButSource.data])).toEqual([])
  })

  it('deduplicates a bounded original batch and stops re-injecting its visible references', () => {
    const session = Session.create(SessionId('attachments'))
    const files = Array.from({ length: 11 }, (_unused, idx) => file(idx + 1))
    const { seq } = session.append('user/message', user(file(1), ...files), { surfaceOp: 'append' })
    compact(session, seq)
    const recovered = recoverSourceAttachments(session.snapshotEvents(), session.deriveMessages())
    expect(recovered).toEqual(files.slice(0, 8))
    session.append('user/message', createUserMessage({ source: { kind: 'muse-manuscript', form: 'notice', summary: '已恢复文件' },
      content: recovered }), { surfaceOp: 'append' })
    expect(recoverSourceAttachments(session.snapshotEvents(), session.deriveMessages())).toEqual([])
  })

  it('ignores detached summaries, mismatched ancestry, and non-human file content', () => {
    const session = Session.create(SessionId('attachments'))
    expect(recoverSourceAttachments(session.snapshotEvents(), [])).toEqual([])
    const { seq } = session.append('user/message', user(file(1)), { surfaceOp: 'append' })
    const checkpoint = compact(session, seq)
    expect(recoverSourceAttachments(session.snapshotEvents(), [user()])).toEqual([])
    const events = session.snapshotEvents().map(event => event.type === 'user/message' && event.seq === checkpoint.seq
      ? { ...event, sourceEventSeqs: [] }
      : event)
    expect(recoverSourceAttachments(events, session.deriveMessages())).toEqual([])
    const mismatched = session.snapshotEvents().map(event => event.type === 'compaction/summary'
      ? { ...event, data: { ...event.data, compactionId: CompactionId('unrelated') } }
      : event)
    expect(recoverSourceAttachments(mismatched, session.deriveMessages())).toEqual([])
    session.append('user/message', createUserMessage({ source: { kind: 'muse-manuscript', form: 'notice', summary: '其他附件' },
      content: [file(2)] }), { surfaceOp: 'append' })
    expect(recoverSourceAttachments(session.snapshotEvents(), session.deriveMessages())).toEqual([file(1)])
  })
})
