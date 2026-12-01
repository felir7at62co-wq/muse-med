/** Recorded tool receipts and user requests project video cards at their original conversation positions. */
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  ConversationEventRegistry, ConversationNodeAssembler, type ConversationViewNode,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session/types'
import { projectProgressDefinition } from '@deepseek-ai/dsh-tool-jubian/src/client/project-progress-request.ts'
import { generatedVideoDefinition, generationProgressDefinition } from '../src/client/generated-video-node.ts'
import { VIDEO_REVIEW_REQUEST, VIDEO_SELECTION_CLOSE, VIDEO_SELECTION_OPEN, videoWorkspaceAddress } from '../src/client/target-selection.ts'
import { viewingTargets, viewRequestDefinition, type VideoViewRequestNode } from '../src/client/video-view-request.ts'

type ToolResult = SessionEvent<'tool/result'>['data']
type Dispatch = SessionEvent<'tool/ptc-dispatch'>['data']
type Content = ToolResult['message']['content']
type FileContent = Extract<Content[number], { type: 'file' }>

const PROGRESS = 'muse-video-generation-progress'
const RESULT = 'muse-generated-video'
const REQUEST = 'muse-video-view-request'
const MP4 = 'https://video.example.invalid/recorded.mp4'

function textContent(text: string): Content {
  return [{ type: 'text', text }]
}

function jsonContent(value: unknown): Content {
  return textContent(JSON.stringify(value))
}

function attachment(name: string): FileContent {
  return { type: 'file', attachment: {
    attachmentId: brandString<FileContent['attachment']['attachmentId']>(name), name, bytes: 10,
  } }
}

function call(seq: number, id: string, name: string, args = '{}'): SessionEvent<'tool/call'> {
  return {
    type: 'tool/call', seq: SessionSeq(seq), time: seq,
    data: { turn: 1, step: 1, callId: brandString<Dispatch['subCallId']>(id), name, arguments: args },
  }
}

function result(seq: number, id: string, content: Content, options: { isError?: boolean; meta?: ToolResult['meta'] } = {}):
SessionEvent<'tool/result'> {
  const toolCallId = brandString<Dispatch['subCallId']>(id)
  return {
    type: 'tool/result', seq: SessionSeq(seq), time: seq, surfaceOp: 'append',
    data: {
      turn: 1, step: 1, message: { id: brandString<ToolResult['message']['id']>('result-' + id), role: 'tool',
        source: { kind: 'tool', callId: toolCallId }, toolCallId, content, ...(options.isError === true ? { isError: true } : {}) },
      ...(options.meta === undefined ? {} : { meta: options.meta }),
    },
  }
}

function dispatch(seq: number, id: string, name: string, args: Dispatch['arguments'], content: Content,
  options: { isError?: boolean; meta?: Dispatch['meta'] } = {}): SessionEvent<'tool/ptc-dispatch'> {
  const parent = brandString<Dispatch['rootCallId']>('run-code')
  return {
    type: 'tool/ptc-dispatch', seq: SessionSeq(seq), time: seq,
    data: { rootCallId: parent, parentCallId: parent, subCallId: brandString<Dispatch['subCallId']>(id),
      name, arguments: args, content: [...content], isError: options.isError ?? false,
      ...(options.meta === undefined ? {} : { meta: options.meta }) },
  }
}

function message(seq: number, body: string | Content, source: SessionEvent<'user/message'>['data']['source'] = { kind: 'user' },
  surfaceOp: SessionEvent<'user/message'>['surfaceOp'] = 'append'): SessionEvent<'user/message'> {
  return {
    type: 'user/message', seq: SessionSeq(seq), time: seq, surfaceOp,
    data: { role: 'user', id: brandString<SessionEvent<'user/message'>['data']['id']>('message-' + String(seq)),
      content: typeof body === 'string' ? textContent(body) : body, source },
  }
}

function conversation() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const events = new ConversationEventRegistry(ctx)
  for (const definition of [generationProgressDefinition, generatedVideoDefinition, projectProgressDefinition, viewRequestDefinition]) {
    events.register(definition)
  }
  let visibleRows = new Map<string, ConversationViewNode>()
  const assembler = new ConversationNodeAssembler(events, { entries: () => [{
    target: 'chat',
    create: () => ({
      empty: visibleRows,
      replace: ({ nodes }) => {
        visibleRows = new Map(nodes.map(node => [node.key, node]))
        return visibleRows
      },
      apply: ({ upserts }) => {
        for (const node of upserts) visibleRows.set(node.key, node)
        return visibleRows
      },
    }),
  }] })
  assembler.activateTarget('chat')
  assembler.replaceWindow([], false)
  return {
    append(...items: readonly SessionEvent[]) {
      for (const event of items) assembler.append({ type: 'event', event })
      assembler.flush()
    },
    rows: (kind: string) => [...visibleRows.values()].filter(node => node.kind === kind),
  }
}

describe('video generation projection', () => {
  it('keeps the native submission position while publishing playable evidence at its result', () => {
    const chat = conversation()
    chat.append(call(1, 'local', 'video_generate', '{bad'))
    const [starting] = chat.rows(PROGRESS)
    expect(starting).toMatchObject({ anchorSeq: 1, visibility: 'visible', data: { status: 'submitting', taskIds: [] } })
    expect(chat.rows(RESULT)).toEqual([])
    chat.append(result(2, 'local', textContent('saved'), { meta: { fileName: 'night.mp4' } }))
    expect(chat.rows(PROGRESS)).toMatchObject([{
      key: starting?.key, anchorSeq: 1, data: { status: 'finishing' },
    }])
    expect(chat.rows(RESULT)).toMatchObject([{
      anchorSeq: 2, visibility: 'visible', data: { callId: 'local', hasOutput: true },
    }])
  })

  it('requires presentation metadata for the local result and never publishes an error', () => {
    const chat = conversation()
    chat.append(
      call(1, 'local-no-output', 'video_generate'),
      result(2, 'local-no-output', textContent('not delivered'), { isError: true, meta: [] }),
      dispatch(3, 'ptc-failed', 'video_generate', '{}', textContent('failed'), { isError: true, meta: { fileName: 'failed.mp4' } }),
      dispatch(4, 'ptc-complete', 'video_generate', null, textContent('saved'), { meta: { fileName: 'ok.mp4' } }),
    )
    expect(chat.rows(PROGRESS).map(row => row.data)).toEqual([
      expect.objectContaining({ callId: 'local-no-output', status: 'failed' }),
      expect.objectContaining({ callId: 'ptc-failed', status: 'failed' }),
      expect.objectContaining({ callId: 'ptc-complete', status: 'finishing' }),
    ])
    expect(chat.rows(RESULT).map(row => row.id)).toEqual(['ptc-complete'])
  })

  it('tracks a batch with only valid, unique provider task ids', () => {
    const chat = conversation()
    chat.append(call(1, 'cloud-batch', 'jubian_storyboard', JSON.stringify({ method: 'submit_video_batch', idempotency_key: 'night-cut' })))
    chat.append(result(2, 'cloud-batch', jsonContent({ results: [
      { task_id: 65 }, { task_id: '65' }, { task_id: '71' }, { task_id: '01' }, { task_id: 0 },
      { task_id: -3 }, { task_id: 2.2 }, { task_id: '9007199254740993' }, null,
    ] })))
    expect(chat.rows(PROGRESS)).toEqual([expect.objectContaining({ anchorSeq: 1, data: {
      callId: 'cloud-batch', name: 'jubian_storyboard', requestKey: 'night-cut', status: 'generating', taskIds: ['65', '71'],
    } })])
    expect(chat.rows(RESULT)).toEqual([])
  })

  it.each([
    ['submit_video', null, { task_id: 18, status: 'subject_identity_lost' }, false, 'failed', ['18']],
    ['submit_video', null, { task_id: 21, task_status: ' REJECTED ' }, false, 'failed', ['21']],
    ['submit_video', null, { task_id: 22 }, true, 'checking', []],
    ['submit_video', null, [null], false, 'checking', []],
    ['generate', '/work/preview.mp4', {}, false, 'checking', []],
    ['generate', '/work/preview.mp4', { task_id: 25, status: 'pending' }, false, 'generating', ['25']],
  ] as const)('projects an immediate nested %s receipt using the same status rules', (method, previewPath, output, isError, status, ids) => {
    const chat = conversation()
    chat.append(dispatch(1, 'provider-receipt', 'jubian_storyboard', { method, preview_path: previewPath }, jsonContent(output), { isError }))
    expect(chat.rows(PROGRESS)).toMatchObject([{
      anchorSeq: 1, visibility: 'visible', data: { status, taskIds: ids },
    }])
    expect(chat.rows(RESULT)).toEqual([])
  })

  it('ignores ordinary tools and storyboard generation without a preview path', () => {
    const chat = conversation()
    chat.append(call(1, 'unrelated', 'read', '[]'),
      call(2, 'story-no-preview', 'jubian_storyboard', JSON.stringify({ method: 'generate', preview_path: '' })),
      result(3, 'unrelated', jsonContent({ task_id: 1 })),
      dispatch(4, 'not-video', 'jubian_storyboard', { method: 'generate', preview_path: 22 }, jsonContent({ task_id: 2 })))
    expect(chat.rows(PROGRESS)).toEqual([])
    expect(chat.rows(RESULT)).toEqual([])
  })

  it('keeps the earliest submission position if the provider emits the same tool call identity again', () => {
    const chat = conversation()
    chat.append(call(1, 'retained-call', 'video_generate'))
    chat.append(call(2, 'retained-call', 'video_generate'),
      result(3, 'retained-call', textContent('saved'), { meta: { fileName: 'night.mp4' } }),
      result(4, 'unmatched', jsonContent({ task_id: 8 })))
    expect(chat.rows(PROGRESS)).toEqual([expect.objectContaining({ id: 'retained-call', anchorSeq: 1 })])
    expect(chat.rows(RESULT)).toEqual([expect.objectContaining({ id: 'retained-call', anchorSeq: 3 })])
  })

  it('joins completed subtask URLs to the requested task and keeps failure/status evidence hidden', () => {
    const chat = conversation()
    chat.append(call(1, 'query', 'jubian_video', JSON.stringify({ task_id: '75' })))
    chat.append(result(2, 'query', jsonContent({
      subtasks: { complete: true, rows: [
        null, { parent_task_id: 75, status: ' Success ', video_url: MP4 },
        { parent_task_id: 76, status: 'completed', video_url: 'https://video.example.invalid/other.mp4' },
        { parent_task_id: 75, status: 'processing' },
      ] }, task: { task_id: 75, status: 'submitted' },
    })))
    chat.append(dispatch(3, 'error-query', 'jubian_video', { task_id: 82 }, jsonContent({
      subtasks: { complete: true, rows: [
        { parent_task_id: 82, status: 'failed' }, { parent_task_id: '82', status: 'cancelled' },
      ] }, task: { task_id: 82, status: 'completed' },
    })))
    expect(chat.rows(RESULT)).toMatchObject([
      { anchorSeq: 2, visibility: 'visible', data: {
        media: [{ taskId: '75', url: MP4 }], observations: [{ taskId: '75', status: 'generating' }],
      } },
      { anchorSeq: 3, visibility: 'hidden', data: {
        observations: [{ taskId: '82', status: 'failed' }, { taskId: '82', status: 'finishing' }],
      } },
    ])
  })

  it('keeps partial failed queries unpublished and includes source rows with valid task ids', () => {
    const chat = conversation()
    chat.append(
      dispatch(1, 'partial', 'jubian_video', { task_id: 51 }, jsonContent({
        subtasks: { complete: false, rows: [{ parent_task_id: 51, status: 'failed' }] },
        task: { task_id: 52, status: 'running' },
      })),
      dispatch(2, 'unknown-status', 'jubian_video', { task_id: 52 }, jsonContent({
        task: { task_id: 52, status: 'unknown' },
      })),
      dispatch(3, 'sources', 'jubian_video', {}, jsonContent({
        sources: { sources: [
          { task_id: 61, status: 'succeeded', video_url: MP4 },
          { status: 'succeeded', video_url: 'https://video.example.invalid/bare.mp4' },
          { task_id: 62, status: null, video_url: MP4 },
          { task_id: 63, status: 'succeeded', video_url: null },
        ] },
      })),
    )
    expect(chat.rows(RESULT)).toMatchObject([{ id: 'sources', visibility: 'visible',
      data: { media: [{ taskId: '61', url: MP4 }], observations: [] } }])
  })

  it('publishes video file results, recovered receipts and completed job evidence at their recorded positions', () => {
    const chat = conversation()
    chat.append(
      dispatch(1, 'media', 'jubian_media', [], [attachment('unrelated.bin'), ...textContent('not structured'),
        ...jsonContent({ path: '/work/cut.MOV' })]),
      dispatch(2, 'metadata', 'jubian_media', {}, jsonContent({ path: '/work/cut.json' })),
      dispatch(3, 'reconcile', 'jubian_storyboard', { method: 'reconcile_video', idempotency_key: 'night' },
        jsonContent({ results: [{ task_id: 31 }] })),
      dispatch(4, 'no-key', 'jubian_storyboard', { method: 'reconcile_video' }, jsonContent({ task_id: 31 })),
      dispatch(5, 'no-ids', 'jubian_storyboard', { method: 'reconcile_video', idempotency_key: 'night' }, jsonContent({})),
      dispatch(6, 'completed', 'job_output', {}, textContent('{"stage":"generate","status":"completed","task_id":"31"}\n[status: done]')),
      dispatch(7, 'missing-task', 'job_output', {}, jsonContent({ stage: 'generate', status: 'completed' })),
      dispatch(8, 'still-running', 'job_output', {}, jsonContent({ stage: 'generate', status: 'running', task_id: 31 })),
      dispatch(9, 'download-job', 'job_output', {}, jsonContent({ stage: 'download', status: 'completed', task_id: 31 })),
    )
    expect(chat.rows(RESULT)).toMatchObject([
      { id: 'media', anchorSeq: 1, visibility: 'visible' },
      { id: 'reconcile', anchorSeq: 3, visibility: 'hidden', data: {
        receipt: { requestKey: 'night', taskIds: ['31'] },
      } },
      { id: 'completed', anchorSeq: 6, visibility: 'hidden', data: {
        observations: [{ taskId: '31', status: 'finishing' }],
      } },
    ])
  })
})

const session = brandString<SessionId>('review-conversation')
const elsewhere = brandString<SessionId>('other-conversation')
type VideoTarget = NonNullable<Parameters<typeof videoWorkspaceAddress>[1]>
const target = { kind: 'source', sourceId: brandString<VideoTarget['sourceId']>('video'), sourceVersion: 'v1' } satisfies VideoTarget

function sourceReference(owner: SessionId, remoteUrl: string | null) {
  return VIDEO_SELECTION_OPEN + JSON.stringify([{ source_id: target.sourceId, source_version: target.sourceVersion, label: 'Night',
    path: remoteUrl === null ? '/work/night.mp4' : null, remote_url: remoteUrl, review_link: videoWorkspaceAddress(owner, target),
    event_seq: 1, presented_index: null, call_id: 'render' }]) + VIDEO_SELECTION_CLOSE
}

describe('video viewing projection', () => {
  it.each([
    ['看看刚才生成的视频', [], true, true],
    ['播放《夜灯》或 “Night”', ['夜灯', 'Night'], false, false],
    ['Review the last clip', [], true, false],
    ['口型自然吗', [], false, false],
  ] as const)('anchors a direct viewing request %s', (body, titles, mostRecent, generated) => {
    const chat = conversation()
    chat.append(message(1, body))
    expect(chat.rows(REQUEST)).toEqual([expect.objectContaining({ anchorSeq: 1, visibility: 'visible', data: {
      text: body, references: [], titles, mostRecent, generated,
    } })])
  })

  it.each([
    '不用看这个视频', 'Do not watch the previous shot', '请问如何在网页查看视频', 'Where is the video?',
    '做一段新的短片然后预览', 'Generate a new video; Check the footage.', '查看视频生成设置',
    '检查刚才的提示词', '只是记一下这个视频', '> 播放视频\n## Notes', '```\n播放视频\n```',
  ])('leaves unrelated or declined text alone: %s', (body) => {
    const chat = conversation()
    chat.append(message(1, body))
    expect(chat.rows(REQUEST)).toEqual([])
  })

  it('ignores synthetic and replaced user messages', () => {
    const chat = conversation()
    const previous = message(1, '普通说明')
    const replacement = message(2, '播放视频', { kind: 'user' }, { op: 'replace', startSeq: previous.seq, endSeq: previous.seq })
    chat.append(previous, { ...replacement, sourceEventSeqs: [previous.seq] }, message(3, '播放视频', { kind: 'ptc-mode' }))
    expect(chat.rows(REQUEST)).toEqual([])
  })

  it('keeps only the first playback request when the same message identity reappears', () => {
    const chat = conversation()
    const original = message(1, 'Play the latest clip')
    const replay = message(2, 'Review the following video')
    chat.append(original, { ...replay, data: { ...replay.data, id: original.data.id } })
    expect(chat.rows(REQUEST)).toMatchObject([{
      anchorSeq: 1, data: { text: 'Play the latest clip' },
    }])
  })

  it('identifies review of existing footage requested alongside generation', () => {
    const chat = conversation()
    const prompt = 'Generate a new video. Review the previous clip.'
    chat.append(message(1, prompt))
    expect(chat.rows(REQUEST)).toMatchObject([{ data: { text: prompt } }])
  })

  it('preserves structured targets and filters references from another conversation', () => {
    const chat = conversation()
    const local = sourceReference(session, null)
    const remote = sourceReference(elsewhere, MP4)
    chat.append(message(1, local), message(2, `Play the selected take.\n${remote}\n${local}`))
    const [localOnly, both] = chat.rows(REQUEST)
    function request(row: ConversationViewNode | undefined): VideoViewRequestNode['data'] {
      if (row === undefined || row.kind !== REQUEST) throw new Error('Expected a viewing request')
      return row.data as VideoViewRequestNode['data']
    }
    expect(request(localOnly)).toMatchObject({ text: '', titles: [] })
    expect(viewingTargets(request(localOnly), session)).toEqual([{ target, remoteUrl: null }])
    expect(viewingTargets(request(both), session)).toEqual([{ target, remoteUrl: null }])
    expect(viewingTargets(request(both), elsewhere)).toEqual([{ target, remoteUrl: MP4 }])
  })

  it('uses explicit review intent and excludes incomplete selection wrappers', () => {
    const chat = conversation()
    chat.append(message(1, `请结合上下文审查。\n${VIDEO_REVIEW_REQUEST}`),
      message(2, VIDEO_SELECTION_OPEN + '{"unfinished":'), message(3, '播放《远山》与' + VIDEO_SELECTION_OPEN))
    expect(chat.rows(REQUEST).map(row => row.data)).toEqual([
      expect.objectContaining({ text: '请结合上下文审查。', references: [] }),
      expect.objectContaining({ text: '播放《远山》与', titles: ['远山'] }),
    ])
  })

  it('inherits recent project coordinates only for appropriate shot review', () => {
    const chat = conversation()
    chat.append(message(1, '看看刚完成的镜头'), message(2, '查询项目 4543 出片进度'),
      message(3, '看看刚完成的镜头'), message(4, '看看项目 4544 刚完成的镜头'),
      message(5, [...textContent('看看刚完成的镜头'), attachment('attached.mp4')]),
      message(6, '看看刚完成的镜头《远山》'), message(7, '看看刚完成的镜头 saved.webm'),
      message(8, '看看刚完成的镜头 ' + sourceReference(session, null)),
      message(9, '不要看刚完成的镜头，播放旧片段'),
      message(10, '查询项目 4544 出片进度'), message(11, 'Review the recently completed shots in project 4544'))
    expect(chat.rows(REQUEST).map(node => [node.id, (node.data as VideoViewRequestNode['data']).projectId])).toEqual([
      ['message-1', undefined], ['message-3', 4543], ['message-4', undefined], ['message-5', undefined], ['message-6', undefined],
      ['message-7', undefined], ['message-8', undefined], ['message-9', undefined], ['message-11', 4544],
    ])
  })
})
