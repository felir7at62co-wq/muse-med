// @vitest-environment jsdom
/** Inline directors keep their authorized sources and work without opening a workspace. */
import { act, fireEvent, waitFor } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ConversationLocationIndex } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { TurnLocation, UserMessageNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionVideoSource } from '@deepseek-ai/dsh-session-video/types'
import { ChatSnapshotBuilder } from '@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts'
import type { GeneratedVideoNode, GenerationProgressNode } from '../src/client/generated-video-node.ts'
import type { VideoViewRequestNode } from '../src/client/video-view-request.ts'
import { authoredShots } from '../src/client/timeline.ts'
import { serializeVideoTargets, videoWorkspaceAddress } from '../src/client/target-selection.ts'
import { fixture, inventory, source } from './video-fixture.tsx'
import { en } from '../src/client/locales.ts'
import { sessionId as otherSessionId } from './selection-fixture.client.ts'

type FileAttachmentId = Extract<UserMessageNode['content'][number], { type: 'file' }>['attachment']['attachmentId']

function turn(start = true, end = true): TurnLocation {
  const index = new ConversationLocationIndex()
  index.rebuild([
    start ? { type: 'event', event: { seq: SessionSeq(1), time: 0, type: 'turn/start', data: { turn: 1 } } }
      : { type: 'event', event: { seq: SessionSeq(1), time: 0, type: 'step/start', data: { turn: 1, step: 1 } } },
    ...end ? [{ type: 'event' as const, event: { seq: SessionSeq(10), time: 0, type: 'turn/end' as const, data: { turn: 1, reason: { kind: 'completed' as const } } } }] : [],
  ])
  const result = index.snapshot().turns.get(1)
  if (!result) throw Error('Fixture did not assemble a Turn')
  return result
}

function historyWithInput(input: UserMessageNode) {
  const location = turn()
  return new ChatSnapshotBuilder().replace({ timeline: { turnOrder: [1], turns: new Map([[1, location]]) }, nodes: [{
    key: 'user:delivery-review', id: 'delivery-review', target: 'chat', kind: 'user', anchorSeq: input.seq, visibility: 'visible',
    location: { kind: 'turn', turn: location }, data: input,
  }] })
}

function generatedNode(sourceSeq = 4): GeneratedVideoNode {
  return { key: 'muse-generated-video:generated-call', id: 'generated-call', target: 'chat', kind: 'muse-generated-video',
    anchorSeq: sourceSeq, visibility: 'visible', location: { kind: 'turn', turn: turn(true, false) },
    data: { callId: 'generated-call', resultSeq: sourceSeq } }
}

function viewRequest(data: VideoViewRequestNode['data']): VideoViewRequestNode {
  return { key: 'muse-video-view-request:test', id: 'test', target: 'chat', kind: 'muse-video-view-request',
    anchorSeq: 6, visibility: 'visible', location: { kind: 'turn', turn: turn() }, data }
}

function progressNode(id: string, anchorSeq: number, data: Partial<GenerationProgressNode['data']> = {}): GenerationProgressNode {
  return { key: `muse-video-generation-progress:${id}`, id, target: 'chat', kind: 'muse-video-generation-progress',
    anchorSeq, visibility: 'visible', location: { kind: 'turn', turn: turn(true, false) },
    data: { callId: id, name: 'jubian_storyboard', requestKey: undefined, taskIds: [], status: 'checking', ...data } }
}

it.each([
  ['submitting', en.generationSubmitting],
  ['generating', en.generationRunning],
  ['finishing', en.generationFinishing],
  ['failed', en.generationFailed],
  ['checking', en.generationChecking],
] as const)('shows the %s submission status in the original card', async (status, label) => {
  const { runtime, reference } = await fixture([])
  const card = runtime.renderSlot('test.video.progress', { node: progressNode('first', 3, { status }) }, { session: reference })
  expect(card.view.getByRole('status').textContent).toBe(label)
  expect(card.container.querySelector('video')).toBeNull()
})

it('retains the first request card while each task reaches playable output', async () => {
  const { runtime, reference, chat, resource } = await fixture([])
  const first = progressNode('first', 3, { requestKey: 'receipt', taskIds: ['1'], status: 'generating' })
  const duplicateRequest = progressNode('duplicate-request', 4, { requestKey: 'receipt', taskIds: ['2'] })
  const duplicateTask = progressNode('duplicate-task', 5, { taskIds: ['1'] })
  const clip = { ...source(), eventSeq: 6, remoteUrl: 'https://media.example/clip.mp4' }
  const result = generatedNode(6)
  const output: GeneratedVideoNode = { ...result, data: { ...result.data,
    receipt: { requestKey: 'receipt', taskIds: ['1', '2'] },
    observations: [{ taskId: '2', status: 'finishing' }],
    media: [{ taskId: '1', url: clip.remoteUrl }],
  } }
  const location = turn(true, false)
  const rows = [first, duplicateRequest, duplicateTask, output]
  act(() => { chat.set(new ChatSnapshotBuilder().replace({ timeline: { turnOrder: [1], turns: new Map([[1, location]]) }, nodes: rows })) })
  const original = runtime.renderSlot('test.video.progress', { node: first }, { session: reference })
  const wrapper = original.container.querySelector('[data-muse-video-generation]')
  expect(original.view.getByRole('status').textContent).toBe(en.generationRunning)
  act(() => { resource.set({ status: 'live', value: inventory([clip, { ...clip, id: source('duplicate').id }]), failure: undefined }) })
  expect(original.container.querySelector('[data-muse-video-generation]')).toBe(wrapper)
  expect(original.view.getByRole('status').textContent).toBe(en.generationFinishing)
  expect(original.container.querySelectorAll('video')).toHaveLength(1)
  const failed = { ...output, data: { ...output.data, observations: [{ taskId: '2', status: 'failed' as const }] } }
  act(() => { chat.set(new ChatSnapshotBuilder().replace({
    timeline: { turnOrder: [1], turns: new Map([[1, location]]) }, nodes: [first, duplicateRequest, duplicateTask, failed],
  })) })
  expect(original.view.getByRole('status').textContent).toBe(en.generationFailed)
  original.update({ node: duplicateRequest })
  expect(original.view.queryByRole('status')).toBeNull()
  original.update({ node: duplicateTask })
  expect(original.view.queryByRole('status')).toBeNull()
  const resultCard = runtime.renderSlot('test.video.generated', { node: output }, { session: reference })
  expect(resultCard.container.querySelector('video')).toBeNull()
})

it('offers prior playable videos when the request does not distinguish them', async () => {
  const first = { ...source('first'), path: null }
  const second = { ...source('second'), eventSeq: 5 }
  const later = { ...source('later'), eventSeq: 7 }
  const { runtime, reference } = await fixture([first, second, later])
  const card = runtime.renderSlot('test.video.view-request', { node: viewRequest({ text: 'Compare the videos.', references: [],
    titles: [], mostRecent: false, generated: false }) }, { session: reference })
  const picker = card.view.getByRole('combobox', { name: 'Video selection' })
  expect(card.view.queryByRole('option', { name: later.label })).toBeNull()
  expect(card.container.querySelector('video')).toBeNull()
  fireEvent.change(picker, { target: { value: first.id } })
  const video = card.container.querySelector('video')
  expect(video?.getAttribute('src')).toBe(first.playbackUrl)
  expect(video?.autoplay).toBe(false)
})

it('uses the attached recording at the request and collapses duplicate media references', async () => {
  const latest = { ...source('attachment'), origin: 'attachment' as const, eventSeq: 6, path: null }
  const duplicate = { ...latest, id: source('repeated-attachment').id, remoteUrl: 'https://media.example/shared.mp4' }
  const { runtime, reference } = await fixture([{ ...latest, remoteUrl: duplicate.remoteUrl }, duplicate, source()])
  const node = viewRequest({ text: 'Review the attached video.', references: [], titles: [], mostRecent: false, generated: false })
  const card = runtime.renderSlot('test.video.view-request', { node }, { session: reference })
  expect(card.container.querySelector('video')?.getAttribute('src')).toBe(latest.playbackUrl)
})

it('honors an exact recording name, and lets the user resolve an unrecognized title', async () => {
  const named = { ...source('found'), label: 'Water Reflection.mp4' }
  const { runtime, reference, resource } = await fixture([named, source()])
  const request = { references: [], mostRecent: true, generated: true }
  const card = runtime.renderSlot('test.video.view-request', {
    node: viewRequest({ ...request, text: 'Open Water Reflection', titles: ['Water Reflection'] }),
  }, { session: reference })
  expect(card.container.querySelector('video')?.getAttribute('src')).toBe(named.playbackUrl)
  const later = { ...source('later'), eventSeq: 5 }
  const recentFile = { ...source('local'), origin: 'attachment' as const, eventSeq: 6, playbackUrl: null }
  act(() => { resource.set({ status: 'live', value: inventory([named, later, recentFile]), failure: undefined }) })
  card.update({ node: viewRequest({ ...request, text: 'Show the latest generated clip.', titles: [] }) })
  expect(card.container.querySelector('video')?.getAttribute('src')).toBe(later.playbackUrl)
  act(() => { resource.set({ status: 'live', value: inventory([later]), failure: undefined }) })
  card.update({ node: viewRequest({ ...request, text: 'Show `Open Water`.', titles: ['Open Water'] }) })
  const picker = card.view.getByRole('combobox', { name: en.picker })
  expect(card.container.querySelector('video')).toBeNull()
  fireEvent.change(picker, { target: { value: later.id } })
  expect(card.container.querySelector('video')?.getAttribute('src')).toBe(later.playbackUrl)
})

it.each(['《Rainfall》', '"Rainfall"', '“Rainfall”'])('finds the provider output by its submitted title %s', async (title) => {
  const item = source()
  const other = { ...source('other'), eventSeq: 1, callId: 'a-different-call' }
  const input: UserMessageNode = { kind: 'user', seq: 2, time: 0, source: { kind: 'user' },
    content: [{ type: 'file', attachment: { attachmentId: brandString<FileAttachmentId>('sha256:cd'), name: 'notes.pdf', bytes: 16 } },
      { type: 'text', text: `Generate a video called ${title}` }] }
  const { runtime, reference, chat } = await fixture([item, other])
  const location = turn()
  const inputRow = historyWithInput(input).nodes.values()[0]
  if (inputRow === undefined) throw new Error('Missing the submitted title')
  const output = generatedNode()
  act(() => { chat.set(new ChatSnapshotBuilder().replace({
    timeline: { turnOrder: [1], turns: new Map([[1, location]]) }, nodes: [inputRow, output],
  })) })
  const card = runtime.renderSlot('test.video.view-request', {
    node: viewRequest({ text: 'Review the clip titled Rainfall.', references: [], titles: ['Rainfall'], mostRecent: false, generated: false }),
  }, { session: reference })
  expect(card.container.querySelector('video')?.getAttribute('src')).toBe(item.playbackUrl)
})

it('uses the originating generation title when the completion publishes a different filename', async () => {
  const activity = progressNode('first-direct', 3, { name: 'video_generate', requestKey: 'direct-request' })
  const recorded = { ...source('provider-output'), callId: activity.data.callId }
  const { runtime, reference, chat } = await fixture([recorded])
  const input: UserMessageNode = { kind: 'user', seq: 2, time: 0, source: { kind: 'user' },
    content: [{ type: 'text', text: 'Make a video called 《Night Light》.' }] }
  const inputRow = historyWithInput(input).nodes.values()[0]
  if (inputRow === undefined) throw new Error('Missing the originating request')
  const result = generatedNode()
  const output: GeneratedVideoNode = { ...result, data: { ...result.data, callId: activity.data.callId } }
  const detached: GeneratedVideoNode = { ...generatedNode(5), key: 'muse-generated-video:detached', id: 'detached',
    location: { kind: 'unresolved' }, data: { callId: 'detached', resultSeq: 5 } }
  const location = turn()
  act(() => { chat.set(new ChatSnapshotBuilder().replace({
    timeline: { turnOrder: [1], turns: new Map([[1, location]]) }, nodes: [inputRow, activity, detached, output],
  })) })
  const card = runtime.renderSlot('test.video.view-request', {
    node: viewRequest({ text: 'Review Night Light.', references: [], titles: ['Night Light'], mostRecent: false, generated: true }),
  }, { session: reference })
  expect(card.container.querySelector('video')?.getAttribute('src')).toBe(recorded.playbackUrl)
  const evidence = runtime.renderSlot('test.video.generated', { node: detached }, { session: reference })
  expect(evidence.container.querySelector('video')).toBeNull()
})

it('seeks a resolved playback reference to the selected source segment', async () => {
  const clip = { ...source('reference'), production: { scriptId: 11, episodeNumber: 1, packageIndex: 1, shotNumbers: [1],
    shotRanges: [{ shotNumber: 1, startSeconds: 2, endSeconds: 4 }] } }
  const [segment] = authoredShots(clip)
  if (segment === undefined) throw new Error('The recording has no authored interval')
  const reviewLink = videoWorkspaceAddress(inventory([]).sessionId, { kind: 'shot', sourceId: clip.id, sourceVersion: 'v1',
    shotId: segment.id, startSeconds: 2, endSeconds: 4 })
  const { runtime, reference } = await fixture([clip])
  const node = viewRequest({ text: 'Play the selected segment.', references: [{ label: clip.label, reviewLink }],
    titles: [], mostRecent: false, generated: false })
  const card = runtime.renderSlot('test.video.view-request', { node }, { session: reference })
  const video = card.container.querySelector('video')
  if (video === null) throw new Error('A valid recording reference should resolve to a director')
  fireEvent.loadedMetadata(video)
  expect(video.currentTime).toBe(2)
})

it('keeps an exact remote video reference playable after its cache version is published', async () => {
  const remoteUrl = 'https://example.test/recorded.mp4'
  const original: SessionVideoSource = { ...source(), status: 'remote-only', remoteUrl, playbackUrl: remoteUrl,
    version: `url:${'a'.repeat(64)}` }
  const ref = videoWorkspaceAddress(inventory([]).sessionId,
    { kind: 'source', sourceId: original.id, sourceVersion: original.version ?? '' })
  const { runtime, reference, resource } = await fixture([original, source('other')])
  const card = runtime.renderSlot('test.video.view-request', { node: viewRequest({ text: 'Play this video.',
    references: [{ label: original.label, reviewLink: ref, remoteUrl }], titles: [], mostRecent: false, generated: false }) },
  { session: reference })
  const video = card.container.querySelector('video')
  expect(video?.getAttribute('src')).toBe(remoteUrl)
  const cached = { ...original, status: 'local' as const, version: 'verified-v2', playbackUrl: '/video/cached' }
  act(() => { resource.set({ status: 'live', value: inventory([cached]), failure: undefined }) })
  expect(card.container.querySelector('video')).toBe(video)
  expect(video?.getAttribute('src')).toBe(cached.playbackUrl)
  act(() => { resource.set({ status: 'live', value: inventory([{ ...cached, remoteUrl: 'https://example.test/different.mp4' }]), failure: undefined }) })
  expect(card.container.querySelector('video')).toBeNull()
})

it('plays the prior project’s confirmed shot on the first click without using the conversation library', async () => {
  const unrelated = source('unrelated')
  const { runtime, reference, projectClip, readResource, detectShots, playMedia } = await fixture([unrelated])
  const card = runtime.renderSlot('test.video.view-request', { node: viewRequest({ text: '看看刚完成的镜头', references: [],
    titles: [], mostRecent: true, generated: false, projectId: 4543 }) }, { session: reference })
  expect(readResource).toHaveBeenCalledWith('dsh-resource://jubian-project-latest/4543/video-shelf/6')
  expect(card.view.getByRole('status').textContent).toBe('Finding the latest completed shot in this project…')
  expect(card.container.querySelector('video')).toBeNull()
  const clip = { projectId: 4543, storyboardId: 1, taskId: 2, subtaskId: 3,
    name: 'Recent project shot', playbackUrl: 'https://example.test/confirmed.mp4' }
  const foreign = { ...clip, projectId: 4544, name: 'Unrelated project shot' }
  const second = { ...clip, storyboardId: 2, taskId: 4, subtaskId: 5, name: 'Previous project shot',
    playbackUrl: 'https://example.test/previous.mp4' }
  act(() => { projectClip.set({ status: 'live', value: [], failure: undefined }) })
  expect(card.view.getByRole('status').textContent).toBe(en.projectShotEmpty)
  act(() => { projectClip.set({ status: 'live', value: undefined, failure: undefined }) })
  expect(card.view.getByRole('status').textContent).toBe(en.projectShotUnavailable)
  act(() => { projectClip.set({ status: 'live', value: [foreign], failure: undefined }) })
  expect(card.container.querySelector('video')).toBeNull()
  act(() => { projectClip.set({ status: 'live', value: [{ ...clip, name: ' ' }], failure: undefined }) })
  expect(card.view.getByText(en.currentVideo)).toBeTruthy()
  act(() => { projectClip.set({ status: 'live', value: [clip, second, foreign], failure: undefined }) })
  expect(card.view.getByRole('heading', { name: 'Video director' })).toBeTruthy()
  expect(card.container.querySelector('video')?.getAttribute('src')).toBe(clip.playbackUrl)
  const picker = card.view.getByRole('combobox', { name: 'Video selection' })
  expect(card.view.queryByRole('option', { name: foreign.name })).toBeNull()
  fireEvent.click(card.view.getByRole('button', { name: 'Play' }))
  expect(playMedia).toHaveBeenCalledOnce()
  fireEvent.change(picker, { target: { value: '4:5' } })
  expect(card.container.querySelector('video')?.getAttribute('src')).toBe(second.playbackUrl)
  expect(playMedia).toHaveBeenCalledOnce()
  expect(detectShots).not.toHaveBeenCalled()
  act(() => { projectClip.set({ status: 'live', value: [clip, { ...second, name: clip.name }], failure: undefined }) })
  expect(card.view.getByRole('option', { name: 'Recent project shot · #5' })).toBeTruthy()
  const secondPlayer = card.container.querySelector('video')
  if (secondPlayer === null) throw new Error('Missing the selected project video')
  Object.defineProperty(secondPlayer, 'duration', { configurable: true, value: 4 })
  fireEvent.loadedMetadata(secondPlayer)
  fireEvent.change(card.view.getByRole('slider', { name: 'Playback position' }), { target: { value: '2' } })
  fireEvent.loadedMetadata(secondPlayer)
  expect(secondPlayer.currentTime).toBe(2)
  fireEvent.click(card.view.getByText(en.chooseSegment, { selector: 'summary' }))
  fireEvent.click(await card.view.findByRole('button', { name: /^Video segment 1/u }))
})

it('keeps the video request in place through loading, retry, and an empty inventory', async () => {
  const { runtime, reference, resource, input, refreshVideos, addVideoAttachment } = await fixture([])
  act(() => { resource.set({ status: 'loading', value: undefined, failure: undefined }) })
  const node = viewRequest({ text: 'Show a video.', references: [], titles: [], mostRecent: false, generated: false })
  const card = runtime.renderSlot('test.video.view-request', { node }, { session: reference })
  expect(card.view.getByRole('status').textContent).toBe(en.loading)
  act(() => { resource.set({ status: 'failed', value: undefined, failure: undefined }) })
  expect(card.view.getByRole('status').textContent).toBe(en.inventoryFailed)
  fireEvent.click(card.view.getByRole('button', { name: en.retry }))
  expect(refreshVideos).toHaveBeenCalledOnce()
  act(() => { resource.set({ status: 'live', value: inventory([]), failure: undefined }) })
  expect(card.view.getByRole('status').textContent).toBe(en.empty)
  const add = card.view.getByRole('button', { name: en.addVideo }) as HTMLButtonElement
  expect(add.disabled).toBe(false)
  fireEvent.click(add)
  expect(addVideoAttachment).toHaveBeenCalledOnce()
  act(() => { input.set({ ...input.getSnapshot(), phase: 'sending' }) })
  expect(add.disabled).toBe(true)
})

it('mounts a delivered video director without autoplay or an open or collapse action', async () => {
  const item = { ...source(), presentedIndex: 0 }
  const { runtime, reference, openWorkspace } = await fixture([item])
  const card = runtime.renderSlot('test.video.delivered', { sourceUrl: '/delivered/original.mp4', label: 'Delivered original',
    path: item.path ?? '', seq: 4, index: 0 }, { session: reference })
  expect(card.view.getByRole('heading', { name: 'Video director' })).toBeTruthy()
  expect(card.view.queryByRole('button', { name: 'Collapse video card' })).toBeNull()
  const video = card.container.querySelector<HTMLVideoElement>('[data-muse-shelf-video]')
  if (video === null) throw Error('The delivered entry has no director player')
  expect(video.preload).toBe('metadata')
  expect(video.autoplay).toBe(false)
  expect(video.getAttribute('src')).toBe(item.playbackUrl)
  expect(openWorkspace).not.toHaveBeenCalled()
  expect(card.view.queryByRole('slider', { name: 'Timeline zoom' })).toBeNull()
  fireEvent.click(card.view.getByText('Select a segment', { selector: 'summary' }))
  await waitFor(() => { expect(card.view.getByRole('button', { name: /^Video segment 1/u })).toBeTruthy() })
})

it('compares a newly delivered edition at its exact observed shot', async () => {
  const production = { scriptId: 9, episodeNumber: 8, packageIndex: 1, shotNumbers: [3],
    shotRanges: [{ shotNumber: 3, startSeconds: 12, endSeconds: 15 }] }
  const original = { ...source(), eventSeq: 2, production }
  const next = { ...source('new-clip'), version: 'verified-v2', presentedIndex: 0, production }
  const { runtime, reference, openWorkspace } = await fixture([original, next])
  const card = runtime.renderSlot('test.video.delivered', { sourceUrl: '/delivered/new.mp4', label: 'Returned video',
    path: next.path ?? '', seq: 4, index: 0 }, { session: reference })
  expect(card.view.getByText('New version received')).toBeTruthy()
  expect(card.view.getByText('Episode 8 · Shot 3 · V2')).toBeTruthy()
  expect(card.container.querySelector('[data-muse-shelf-video]')?.getAttribute('src')).toBe(next.playbackUrl)
  expect(openWorkspace).not.toHaveBeenCalled()
  fireEvent.click(card.view.getByRole('button', { name: 'Compare with original' }))
  const [placement, navigation] = openWorkspace.mock.calls[0] ?? []
  expect(placement).toBe('delivered:4:0')
  expect(navigation).toMatchObject({ compareVersions: true, target: {
    kind: 'shot', sourceId: next.id, sourceVersion: next.version, startSeconds: 12, endSeconds: 15,
  } })
})

it('keeps a duplicate path an ordinary delivery even when the episode metadata matches', async () => {
  const production = { scriptId: 9, episodeNumber: 8, packageIndex: 1, shotNumbers: [3],
    shotRanges: [{ shotNumber: 3, startSeconds: 12, endSeconds: 15 }] }
  const original = { ...source(), eventSeq: 2, production }
  const repeated = { ...source('repeated'), path: original.path, presentedIndex: 0, production }
  const { runtime, reference } = await fixture([original, repeated])
  const card = runtime.renderSlot('test.video.delivered', { sourceUrl: '/delivered/same.mp4', label: 'Repeated video',
    path: repeated.path ?? '', seq: 4, index: 0 }, { session: reference })
  expect(card.view.queryByText('New version received')).toBeNull()
  expect(card.view.getByRole('heading', { name: 'Video director' })).toBeTruthy()
})

it('keeps the first recording and repeated provider URL ordinary and names each returned shot', async () => {
  const production = { scriptId: 9, episodeNumber: 8, packageIndex: 1, shotNumbers: [2, 3], shotRanges: [
    { shotNumber: 2, startSeconds: 0, endSeconds: 4 }, { shotNumber: 3, startSeconds: 4, endSeconds: 8 },
  ] }
  const original = { ...source(), eventSeq: 2, presentedIndex: 0, remoteUrl: 'https://example.test/original.mp4', production }
  const repeat = { ...source('repeat'), presentedIndex: 1, remoteUrl: original.remoteUrl, production }
  const revised = { ...source('revised'), presentedIndex: 2, eventSeq: 5, production }
  const { runtime, reference, resource, openWorkspace } = await fixture([original, repeat, revised])
  const delivery = { sourceUrl: '/delivered/clip.mp4', label: 'Video delivery', path: '' }
  const card = runtime.renderSlot('test.video.delivered', { ...delivery, seq: 2, index: 0 }, { session: reference })
  expect(card.view.queryByText('New version received')).toBeNull()
  card.update({ ...delivery, seq: 4, index: 1 })
  expect(card.view.queryByText('New version received')).toBeNull()
  card.update({ ...delivery, seq: 5, index: 2 })
  expect(card.view.getByRole('button', { name: 'Episode 8 · Shot 2 · V3 · Compare with original' })).toBeTruthy()
  fireEvent.click(card.view.getByRole('button', { name: 'Episode 8 · Shot 3 · V3 · Compare with original' }))
  expect(openWorkspace).toHaveBeenCalledOnce()
  expect(openWorkspace.mock.calls[0]?.[1]).toMatchObject({ target: { startSeconds: 4, endSeconds: 8 } })
  const unavailable = { ...revised, playbackUrl: null }
  act(() => { resource.set({ status: 'live', value: inventory([original, repeat, unavailable]), failure: undefined }) })
  expect(card.view.queryByText('New version received')).toBeNull()
  act(() => { resource.set({ status: 'live', value: inventory([revised]), failure: undefined }) })
  expect(card.view.queryByText('New version received')).toBeNull()
  act(() => { resource.set({ status: 'loading', value: undefined, failure: undefined }) })
  expect(card.view.getByRole('heading', { name: 'Video director' })).toBeTruthy()
})

it('highlights a multi-shot delivery at the exact shot requested earlier in that Turn', async () => {
  const production = { scriptId: 9, episodeNumber: 8, packageIndex: 1, shotNumbers: [1, 2, 3], shotRanges: [
    { shotNumber: 1, startSeconds: 0, endSeconds: 5 },
    { shotNumber: 2, startSeconds: 5, endSeconds: 12 },
    { shotNumber: 3, startSeconds: 12, endSeconds: 15 },
  ] }
  const original = { ...source(), eventSeq: 2, production }
  const next = { ...source('new-clip'), version: 'verified-v2', presentedIndex: 0, production }
  const requested = authoredShots(original).find(shot => shot.index === 3)
  if (requested === undefined) throw Error('Expected the original video to include the requested shot')
  const requestedTarget = { kind: 'shot' as const, sourceId: original.id, sourceVersion: 'v1', shotId: requested.id,
    startSeconds: requested.localStart, endSeconds: requested.localEnd }
  const whole = { kind: 'source' as const, sourceId: original.id, sourceVersion: 'v1' }
  const text = serializeVideoTargets([whole, requestedTarget], [original], inventory([]).sessionId)
  const foreign = serializeVideoTargets([requestedTarget], [original], otherSessionId)
  if (!text.ok || !foreign.ok) throw Error('Expected valid selection evidence for the original shot')
  const input: UserMessageNode = { kind: 'user', seq: 3, time: 0,
    source: { kind: 'user' }, content: [
      { type: 'file', attachment: { attachmentId: brandString<FileAttachmentId>('sha256:cd'), name: 'notes.pdf', bytes: 16 } },
      { type: 'text', text: `Make the subject brighter.\n\n${foreign.text}\n\n${text.text}` },
    ] }
  const { runtime, reference, openWorkspace, chat } = await fixture([original, next])
  chat.set(historyWithInput(input))
  const card = runtime.renderSlot('test.video.delivered', { sourceUrl: '/delivered/new.mp4', label: 'Returned three shots',
    path: next.path ?? '', seq: 4, index: 0 }, { session: reference })
  expect(card.view.getByText('Episode 8 · Shot 3 · V2')).toBeTruthy()
  expect(card.view.queryByText('Episode 8 · Shot 1 · V2')).toBeNull()
  fireEvent.click(card.view.getByRole('button', { name: 'Compare with original' }))
  const [placement, navigation] = openWorkspace.mock.calls[0] ?? []
  expect(placement).toBe('delivered:4:0')
  expect(navigation).toMatchObject({ compareVersions: true, target: {
    sourceId: next.id, sourceVersion: next.version, startSeconds: 12, endSeconds: 15,
  } })
})

it('renders only the playable sources owned by the settled result', async () => {
  const original = source()
  const repeated = { ...source('repeated'), remoteUrl: 'https://example.test/result.mp4', path: null }
  const duplicate = source('duplicate')
  const candidates: SessionVideoSource[] = [original, repeated,
    { ...source('attachment'), origin: 'attachment' },
    { ...source('other-call'), callId: 'other-call' },
    { ...source('delivered'), presentedIndex: 1 },
    { ...source('later'), eventSeq: 12, remoteUrl: repeated.remoteUrl, path: null },
    { ...source('unavailable'), playbackUrl: null }, duplicate,
    { ...source('duplicate-delivered'), path: duplicate.path, presentedIndex: 2 },
  ]
  const { runtime, reference, resource } = await fixture(candidates)
  const cards = runtime.renderSlot('test.video.generated', { node: generatedNode() }, { session: reference })
  expect(cards.container.querySelectorAll('[data-muse-shelf-video]')).toHaveLength(3)
  expect(cards.view.getAllByRole('heading', { name: 'Video director' })).toHaveLength(3)
  cards.update({ node: generatedNode(12) })
  expect(cards.container.querySelectorAll('[data-muse-shelf-video]')).toHaveLength(0)
  cards.update({ node: generatedNode() })
  act(() => { resource.set({ status: 'loading', value: undefined, failure: undefined }) })
  expect(cards.container.querySelectorAll('[data-muse-shelf-video]')).toHaveLength(0)
})

it('keeps a generated director in place when its source is also explicitly delivered', async () => {
  const generated = source()
  const delivered = { ...source('delivered'), path: generated.path, presentedIndex: 0, eventSeq: 5 }
  const { runtime, reference, chat } = await fixture([generated, delivered])
  const node = generatedNode()
  const result = runtime.renderSlot('test.video.generated', { node }, { session: reference })
  const file = runtime.renderSlot('test.video.delivered', { seq: 5, index: 0, path: '',
    sourceUrl: '/delivered/generated.mp4', label: delivered.label }, { session: reference })
  const player = result.container.querySelector('[data-muse-shelf-video]')
  expect(player).not.toBeNull()
  expect(file.container.querySelector('[data-muse-shelf-video]')).not.toBeNull()
  const location = turn()
  act(() => { chat.set(new ChatSnapshotBuilder().replace({
    timeline: { turnOrder: [1], turns: new Map([[1, location]]) }, nodes: [node],
  })) })
  expect(result.container.querySelector('[data-muse-shelf-video]')).toBe(player)
  expect(file.container.querySelector('[data-muse-shelf-video]')).toBeNull()
})

it('opens the video workspace from the native Session header without adding another coordinator', async () => {
  const { panel, openWorkspace } = await fixture()
  fireEvent.click(panel.view.getByRole('button', { name: 'Conversation videos' }))
  expect(openWorkspace).toHaveBeenCalledOnce()
  expect(panel.container.querySelector('[data-muse-video-launcher]')).toBeNull()
})

it('keeps both inline directors mounted when the Session library opens and closes', async () => {
  const first = { ...source(), presentedIndex: 0 }
  const second = source('second')
  const { runtime, reference, panel, input } = await fixture([first, second])
  const owner = { sourceUrl: '/delivered/video.mp4', path: '', seq: 4 }
  const one = runtime.renderSlot('test.video.delivered', { ...owner, label: first.label, index: 0 }, { session: reference })
  const two = runtime.renderSlot('test.video.generated', { node: generatedNode() }, { session: reference })
  const footer = runtime.renderSlot('conversation.chat.footer', {}, { session: reference })
  const firstPlayer = one.container.querySelector('[data-muse-shelf-video]')
  const secondPlayer = two.container.querySelector('[data-muse-shelf-video]')
  expect(firstPlayer?.getAttribute('src')).toBe(first.playbackUrl)
  expect(secondPlayer?.getAttribute('src')).toBe(second.playbackUrl)
  fireEvent.click(panel.view.getByRole('button', { name: 'Conversation videos' }))
  expect(footer.container.querySelector('[data-muse-shelf-video]')).toBeTruthy()
  fireEvent.click(footer.view.getByRole('button', { name: 'Collapse video card' }))
  expect(one.container.querySelector('[data-muse-shelf-video]')).toBe(firstPlayer)
  expect(two.container.querySelector('[data-muse-shelf-video]')).toBe(secondPlayer)
  expect(input.getSnapshot().draft).toBe('Existing draft')
})

it('toggles the footer director from the active chat header without changing the view', async () => {
  const { runtime, reference, openWorkspace } = await fixture()
  const selectView = vi.fn()
  const header = runtime.renderSlot('conversation.session.header.utilities', { activeView: 'chat', selectView }, { session: reference })
  const button = header.view.getByRole('button', { name: en.library })
  expect(button.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(button)
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(selectView).not.toHaveBeenCalled()
  expect(openWorkspace).toHaveBeenCalledOnce()
})

it('keeps the previous focus when the footer is revealed again from the card itself', async () => {
  const { runtime, reference, openWorkspace, scrollIntoView } = await fixture()
  const trigger = document.createElement('button')
  document.body.append(trigger)
  onTestFinished(() => { trigger.remove() })
  const focus = vi.spyOn(trigger, 'focus')
  trigger.focus()
  const footer = runtime.renderSlot('conversation.chat.footer', {}, { session: reference })
  act(() => { openWorkspace('footer') })
  const wrapper = footer.container.querySelector<HTMLElement>('[data-muse-video-footer]')
  if (wrapper === null) throw new Error('The workspace did not become available in the conversation')
  expect(document.activeElement).toBe(wrapper)
  expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'start' })
  act(() => { openWorkspace('footer') })
  fireEvent.click(footer.view.getByRole('button', { name: en.collapseCard }))
  expect(focus).toHaveBeenCalledTimes(2)
  act(() => { openWorkspace('footer') })
  trigger.remove()
  fireEvent.click(footer.view.getByRole('button', { name: en.collapseCard }))
  expect(focus).toHaveBeenCalledTimes(2)
})

it('shows a native player without opening a director when there is no inventory record', async () => {
  const { runtime, reference, detectShots } = await fixture([])
  const url = '/delivered/unindexed.mp4'
  const card = runtime.renderSlot('test.video.delivered', { sourceUrl: url, label: 'Unindexed video',
    path: '/work/unindexed.mp4', seq: 4, index: 0 }, { session: reference })
  expect(card.view.getByRole('heading', { name: 'Video director' })).toBeTruthy()
  expect(card.container.querySelector('video[controls]')?.getAttribute('src')).toBe(url)
  expect(detectShots).not.toHaveBeenCalled()
})

it('leaves a produced video with no observed shot intervals as an ordinary delivery', async () => {
  const item = { ...source('without-ranges'), presentedIndex: 0, production: { scriptId: 11, episodeNumber: 1, packageIndex: 1 } }
  const { runtime, reference } = await fixture([item])
  const card = runtime.renderSlot('test.video.delivered', { sourceUrl: '/delivered/clip.mp4', label: item.label,
    path: item.path ?? '', seq: 4, index: 0 }, { session: reference })
  expect(card.container.querySelector('video')?.getAttribute('src')).toBe(item.playbackUrl)
  expect(card.view.queryByText(en.revisedDelivery)).toBeNull()
})
