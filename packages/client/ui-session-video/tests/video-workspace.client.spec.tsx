// @vitest-environment jsdom
/** Episode browsing and scoped requests share the existing conversation input. */
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { DraftAttachmentId, InputState, Occurrence } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionVideoAnalysis, SessionVideoInventory } from '@deepseek-ai/dsh-session-video/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { VideoWorkspace } from '../src/client/VideoWorkspace.tsx'
import type { VideoWorkspaceProps } from '../src/client/face.ts'
import { createVideoStore, videoView } from '../src/client/store.ts'
import { en } from '../src/client/locales.ts'
import { VIDEO_REFERENCE_SOURCE, VIDEO_REVIEW_REFERENCE_SOURCE, VIDEO_REVIEW_REFERENCE } from '../src/client/references.ts'
import { parseVideoWorkspaceAddress, videoWorkspaceAddress, type VideoWorkspaceNavigation } from '../src/client/target-selection.ts'
import { authoredShots } from '../src/client/timeline.ts'
import { analysis } from './video-fixture.tsx'
import { inventory, sessionId, source, whole } from './selection-fixture.client.ts'

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const unused = (): never => { throw Error('Workspace accessed an unrelated framework seat') }

function setup(items = [source()], initial: Partial<InputState> = {}, overrides: Partial<VideoWorkspaceProps> = {}) {
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  const instance = createVideoStore().create()
  const resource = createSnapshotStore<ResourceSnapshot<SessionVideoInventory>>({ status: 'live', value: inventory(items), failure: undefined })
  const input = createSnapshotStore<InputState>({ draft: 'Keep the draft', draftRev: 1, occurrences: [], attachmentIds: [], phase: 'plain', queue: [], ...initial })
  const inputActions = { insertQuote: unused, captureInsertion: vi.fn(() => ({ start: 0, end: 0, draftRev: 1 })),
    insertText: vi.fn(() => true), setDraft: unused, persistDraft: vi.fn(), addAttachments: unused, removeAttachment: unused,
    pruneAttachments: unused, submit: vi.fn() }
  const detectShots = vi.fn<VideoWorkspaceProps['detectShots']>().mockImplementation(async (_session, id) => {
    const item = items.find(value => value.id === id)
    if (item === undefined) throw Error('Unknown media')
    return analysis(item)
  })
  const addTargetReference = vi.fn(() => true), removeTargetReference = vi.fn(() => true),
    setReviewMode = vi.fn(() => true), refreshVideos = vi.fn(), addVideoAttachment = vi.fn(() => true)
  const subscribeResource = resource.subscribe.bind(resource), readResource = resource.getSnapshot.bind(resource)
  const onClose = vi.fn()
  const props: VideoWorkspaceProps = {
    sessionId, navigation: null, navigationKey: 1, onClose,
    // This isolated resource provider serves the one namespace the workspace requests.
    useResource: (() => useSyncExternalStore(subscribeResource, readResource)) as VideoWorkspaceProps['useResource'],
    useInput: bindSnapshotSelector(input), inputActions, useStore: bindSnapshotSelector(instance.store), actions: instance.actions,
    detectShots, addTargetReference, removeTargetReference, setReviewMode, refreshVideos, addVideoAttachment,
    pixelsPerSecond: 48, t: makeTranslate(en),
    ...overrides,
  }
  const view = render(<VideoWorkspace {...props} />)
  return { view, instance, input, resource, props, inputActions, detectShots, onClose,
    addTargetReference, removeTargetReference, setReviewMode, refreshVideos, addVideoAttachment }
}

function reference(item = source()): Occurrence {
  return { occurrenceId: 1, source: VIDEO_REFERENCE_SOURCE, ref: videoWorkspaceAddress(sessionId, whole(item)),
    label: item.label, clipboardText: item.label, offset: 0, length: 1 }
}

function openSuggestion(h: ReturnType<typeof setup>, address: string, revision = 2) {
  const url = new URL(address)
  url.searchParams.set('suggestion', 'Keep the reaction for another beat.')
  navigateWorkspace(h, parseVideoWorkspaceAddress(url.toString()), revision)
}

function navigateWorkspace(h: ReturnType<typeof setup>, navigation: VideoWorkspaceNavigation | null, navigationKey: number) {
  h.view.rerender(<VideoWorkspace {...h.props} navigation={navigation} navigationKey={navigationKey} />)
}

it('changes a director source without changing the other director or the composer', async () => {
  const first = source(), second = source('second')
  const unavailable = { ...source('missing'), playbackUrl: null }
  const draftReference = reference(first)
  const firstPlacement = 'delivered:10:0', secondPlacement = 'delivered:10:1'
  const h = setup([first, second, unavailable], { occurrences: [draftReference] }, {
    director: { placement: firstPlacement, source: first },
  })
  const other = render(<VideoWorkspace {...h.props} director={{ placement: secondPlacement, source: second }} />)
  const firstCard = within(h.view.container), secondCard = within(other.container)
  expect(firstCard.getByRole('heading', { name: 'Video director' })).toBeDefined()
  expect(firstCard.getByLabelText(first.label)).toBeDefined()
  expect(secondCard.getByLabelText(second.label)).toBeDefined()
  expect(firstCard.queryByRole('button', { name: 'Collapse video card' })).toBeNull()
  expect(firstCard.queryByRole('combobox', { name: 'Choose episode' })).toBeNull()
  expect(firstCard.queryByRole('slider', { name: 'Timeline zoom' })).toBeNull()
  fireEvent.click(firstCard.getByText('Select a segment', { selector: 'summary' }))
  fireEvent.click(secondCard.getByText('Select a segment', { selector: 'summary' }))
  const firstCut = await firstCard.findByRole('button', { name: /^Video segment 1 ·/u })
  const secondCut = await secondCard.findByRole('button', { name: /^Video segment 1 ·/u })
  const initialZoom = videoView(h.instance.getSnapshot(), secondPlacement).zoom
  fireEvent.click(firstCard.getByRole('button', { name: en.zoomIn }))
  expect(videoView(h.instance.getSnapshot(), firstPlacement).zoom).toBeGreaterThan(initialZoom)
  expect(videoView(h.instance.getSnapshot(), secondPlacement).zoom).toBe(initialZoom)
  fireEvent.click(firstCut)
  expect(firstCut.getAttribute('aria-pressed')).toBe('true')
  expect(secondCut.getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(secondCut)
  expect(firstCut.getAttribute('aria-pressed')).toBe('true')
  expect(secondCut.getAttribute('aria-pressed')).toBe('true')
  expect(h.instance.getSnapshot().composerPlacement).toBe(secondPlacement)

  const picker = firstCard.getByRole('combobox', { name: en.picker })
  expect(firstCard.queryByRole('option', { name: unavailable.label })).toBeNull()
  fireEvent.change(picker, { target: { value: second.id } })
  expect(firstCard.queryByLabelText(first.label)).toBeNull()
  expect(firstCard.getByLabelText(second.label)).toBeDefined()
  expect(firstCard.getByRole('button', { name: 'Play' })).toBeDefined()
  expect(firstCard.queryByRole('slider', { name: 'Timeline zoom' })).toBeNull()
  expect(secondCard.getByLabelText(second.label)).toBeDefined()
  expect(secondCut.getAttribute('aria-pressed')).toBe('true')
  expect(videoView(h.instance.getSnapshot(), firstPlacement)).toMatchObject({ selectedShot: null, seek: null })
  expect(h.instance.getSnapshot().composerPlacement).toBe(secondPlacement)
  expect(h.input.getSnapshot()).toMatchObject({ draft: 'Keep the draft', occurrences: [draftReference] })
  expect(h.inputActions.persistDraft).not.toHaveBeenCalled()
})

class DirectorVisibility implements IntersectionObserver {
  static current: DirectorVisibility | undefined
  readonly root = null
  readonly rootMargin = '0px'
  readonly scrollMargin = '0px'
  readonly thresholds = [0]
  observe = vi.fn<IntersectionObserver['observe']>()
  unobserve = vi.fn<IntersectionObserver['unobserve']>()
  disconnect = vi.fn<IntersectionObserver['disconnect']>()
  takeRecords = (): IntersectionObserverEntry[] => []
  constructor(private readonly callback: IntersectionObserverCallback) { DirectorVisibility.current = this }
  change(element: Element, visible: boolean): void {
    const bounds = element.getBoundingClientRect()
    this.callback([{ target: element, boundingClientRect: bounds, intersectionRect: bounds,
      rootBounds: bounds, intersectionRatio: visible ? 1 : 0, isIntersecting: visible, time: 0 }], this)
  }
}

it('shows a just-delivered video while its inventory refreshes and retains the preview on an invalid picker change', async () => {
  const remoteUrl = 'https://media.example.test/delivered.mp4'
  const delivered = { ...source('new'), path: null, remoteUrl, playbackUrl: remoteUrl, status: 'remote-only' as const }
  const earlier = source()
  const h = setup([earlier], {}, { director: { placement: `generated:${delivered.id}`, source: delivered } })
  expect(h.view.getByLabelText(delivered.label)).toBeDefined()
  const picker = h.view.getByRole('combobox', { name: en.picker })
  if (!(picker instanceof HTMLSelectElement)) throw Error('The director did not mount a source picker')
  expect(picker.value).toBe(delivered.id)
  expect(h.view.getByRole('option', { name: delivered.label }).hasAttribute('disabled')).toBe(true)
  fireEvent.change(picker, { target: { value: 'unrecognized' } })
  expect(h.view.getByLabelText(delivered.label)).toBeDefined()
  fireEvent.change(picker, { target: { value: earlier.id } })
  expect(h.view.getByLabelText(earlier.label)).toBeDefined()
  fireEvent.change(picker, { target: { value: earlier.id } })
  expect(h.view.getByLabelText(earlier.label)).toBeDefined()
  await waitFor(() => { expect(h.detectShots).toHaveBeenCalledWith(sessionId, earlier.id, earlier.version, expect.any(AbortSignal)) })
})

it('shows an offscreen director immediately and waits for entry before analyzing local cuts', async () => {
  vi.stubGlobal('IntersectionObserver', DirectorVisibility)
  const item = source()
  const h = setup([item], {}, { director: { placement: 'delivered:10:0', source: item } })
  const region = h.view.getByRole('region', { name: 'Video director' })
  const media = h.view.getByLabelText(item.label)
  expect(h.view.queryByRole('combobox', { name: en.picker })).toBeNull()
  expect(media.getAttribute('preload')).toBe('none')
  expect(h.detectShots).not.toHaveBeenCalled()
  const observer = DirectorVisibility.current
  if (observer === undefined) throw Error('Director did not observe the card')
  expect(observer.observe).toHaveBeenCalledWith(region)
  act(() => { observer.change(region, false) })
  expect(h.detectShots).not.toHaveBeenCalled()
  act(() => { observer.change(region, true) })
  fireEvent.click(h.view.getByText('Select a segment', { selector: 'summary' }))
  await h.view.findByRole('button', { name: /^Video segment 1 ·/u })
  expect(media.getAttribute('preload')).toBe('metadata')
  expect(h.detectShots).toHaveBeenCalledOnce()
  expect(observer.disconnect).toHaveBeenCalled()
})

it('probes a remote video when selecting a segment and hides timeline controls again when closed', async () => {
  const remoteUrl = 'https://media.example.test/lantern.mp4'
  const local = { ...source(), remoteUrl }
  const item = { ...local, path: null, playbackUrl: remoteUrl, status: 'remote-only' as const }
  const h = setup([item], {}, { director: { placement: `generated:${item.id}`, source: item } })
  expect(h.detectShots).not.toHaveBeenCalled()
  const segments = h.view.getByText(en.chooseSegment, { selector: 'summary' })
  fireEvent.click(segments)
  await waitFor(() => { expect(h.refreshVideos).toHaveBeenCalledOnce() })
  act(() => { h.resource.set({ status: 'live', value: inventory([local]), failure: undefined }) })
  await h.view.findByRole('slider', { name: en.zoomControls })
  expect(h.detectShots).toHaveBeenCalledOnce()
  fireEvent.click(segments)
  await waitFor(() => { expect(h.view.container.querySelector('[data-muse-video-zoom]')).toBeNull() })
})

it('probes a remote video when retrying a failure before its first playback', async () => {
  const remoteUrl = 'https://media.example.test/lantern.mp4'
  const item = { ...source(), path: null, remoteUrl, playbackUrl: remoteUrl, status: 'remote-only' as const }
  const h = setup([item], {}, { director: { placement: `generated:${item.id}`, source: item } })
  expect(h.detectShots).not.toHaveBeenCalled()
  const media = h.view.getByLabelText(item.label)
  fireEvent.error(media)
  fireEvent.click(h.view.getByRole('button', { name: en.retry }))
  await waitFor(() => { expect(h.detectShots).toHaveBeenCalledExactlyOnceWith(sessionId, item.id, item.version, expect.any(AbortSignal)) })
  expect(media.getAttribute('preload')).toBe('metadata')
})

it('defers provider video analysis until someone uses its already visible player', async () => {
  const item = { ...source(), status: 'remote-only' as const }
  const h = setup([item], {}, { director: { placement: `generated:${item.id}`, source: item } })
  const media = h.view.getByLabelText(item.label)
  expect(media.getAttribute('preload')).toBe('none')
  expect(h.detectShots).not.toHaveBeenCalled()
  fireEvent.click(h.view.getByRole('button', { name: 'Play' }))
  await waitFor(() => { expect(h.refreshVideos).toHaveBeenCalledOnce() })
  act(() => { h.resource.set({ status: 'live', value: inventory([{ ...item, status: 'local' }]), failure: undefined }) })
  fireEvent.click(h.view.getByText('Select a segment', { selector: 'summary' }))
  await h.view.findByRole('button', { name: /^Video segment 1 ·/u })
  expect(h.detectShots).toHaveBeenCalledOnce()
})

it.each([
  'pending play', 'failed remote play', 'active playback', 'user pause',
] as const)('handles %s while the cloud director moves to the local cache', async (state) => {
  const remoteUrl = 'https://101.aigc.jubianai.net/lantern.mp4'
  const local = { ...source(), remoteUrl }
  const remote = { ...local, path: null, status: 'remote-only' as const, version: 'url:lantern', playbackUrl: remoteUrl }
  const detected = Promise.withResolvers<SessionVideoAnalysis>()
  const detectShots = vi.fn<VideoWorkspaceProps['detectShots']>().mockReturnValue(detected.promise)
  const h = setup([remote], {}, { director: { placement: `generated:${remote.id}`, source: remote }, detectShots })
  const media = h.view.getByLabelText(remote.label)
  if (!(media instanceof HTMLVideoElement)) throw Error('The director did not mount a video')
  const remotePlay = Promise.withResolvers<undefined>()
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play')
  const start = (video: HTMLMediaElement) => {
    Object.defineProperty(video, 'paused', { configurable: true, value: false })
    video.dispatchEvent(new Event('play'))
  }
  play.mockImplementation(function (this: HTMLMediaElement) {
    if (this.getAttribute('src') === remoteUrl) return remotePlay.promise.then(() => { start(this) })
    if (this.getAttribute('src') !== local.playbackUrl) return Promise.reject(Error('Unexpected playback source'))
    return Promise.resolve().then(() => { start(this) })
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (this.paused) return
    Object.defineProperty(this, 'paused', { configurable: true, value: true })
    queueMicrotask(() => this.dispatchEvent(new Event('pause')))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    if (this === media && this.getAttribute('src') !== remoteUrl) {
      this.currentTime = 0
      remotePlay.reject(new DOMException('The play() request was interrupted by a new load request.', 'AbortError'))
    }
  })

  expect(h.view.getByRole('region', { name: 'Video director' })).toBeDefined()
  expect(play).not.toHaveBeenCalled()
  fireEvent.click(h.view.getByRole('button', { name: 'Play' }))
  expect(play).toHaveBeenCalledOnce()
  if (state === 'failed remote play') {
    await act(async () => { remotePlay.reject(new DOMException('Remote video unavailable', 'NotSupportedError')) })
  } else if (state === 'active playback' || state === 'user pause') {
    await act(async () => { remotePlay.resolve(undefined) })
    media.currentTime = 1.25
    if (state === 'user pause') await act(async () => { fireEvent.click(h.view.getByRole('button', { name: 'Pause' })) })
  }
  await act(async () => { detected.resolve(analysis(local)) })
  expect(h.refreshVideos).toHaveBeenCalledOnce()
  await act(async () => { h.resource.set({ status: 'live', value: inventory([local]), failure: undefined }) })
  await act(async () => { fireEvent.loadedMetadata(media) })

  expect(h.view.getByRole('button', { name: state === 'user pause' ? 'Play' : 'Pause' })).toBeDefined()
  expect(play).toHaveBeenCalledTimes(state === 'user pause' ? 1 : 2)
  expect(media.getAttribute('src')).toBe(local.playbackUrl)
  if (state === 'active playback') expect(media.currentTime).toBe(1.25)
  expect(h.view.queryByRole('alert')).toBeNull()
})

it('browses episodes, adds an observed shot to chat, and collapses the card without changing the draft', async () => {
  const item = { ...source(), production: { scriptId: 10, episodeNumber: 2, packageIndex: 3, shotNumbers: [10, 11],
    shotRanges: [{ shotNumber: 10, startSeconds: 0, endSeconds: 2 }] } }
  const h = setup([item, source('unassigned')])
  await waitFor(() => { expect(h.instance.getSnapshot().analyses[item.id]).toBeDefined() })
  const episode = h.view.getByRole('combobox', { name: 'Choose episode' })
  expect(h.view.getByRole('heading', { name: 'Conversation videos' })).toBeDefined()
  fireEvent.click(h.view.getByRole('button', { name: 'Video selection' }))
  fireEvent.change(episode, { target: { value: '2' } })
  fireEvent.keyDown(h.view.getByRole('group', { name: 'Video selection' }), { key: 'a' })
  fireEvent.keyDown(episode, { key: 'Escape' })
  expect(document.activeElement).toBe(h.view.getByRole('button', { name: 'Video selection' }))
  fireEvent.click(h.view.getByRole('button', { name: 'Shot 10' }))
  expect(videoView(h.instance.getSnapshot()).seek?.time).toBe(0)
  expect(h.view.getByRole('button', { name: 'Shot 11' }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(h.view.getByRole('button', { name: 'Add selected segment' }))
  expect(h.addTargetReference).toHaveBeenCalledWith(expect.objectContaining({ startSeconds: 0, endSeconds: 2 }),
    'Episode 2 · Shot 10 · 0.00–2.00 s · Video first', expect.anything())
  fireEvent.click(h.view.getByRole('button', { name: 'Video selection' }))
  fireEvent.change(h.view.getByRole('combobox', { name: 'Choose episode' }), { target: { value: 'unassigned' } })
  fireEvent.click(h.view.getByRole('button', { name: 'Switch video: Video unassigned' }))
  expect(videoView(h.instance.getSnapshot()).selected).toBe('unassigned')
  fireEvent.click(h.view.getByRole('button', { name: en.collapseCard }))
  expect(h.onClose).toHaveBeenCalledOnce()
  expect(h.input.getSnapshot().draft).toBe('Keep the draft')
})

it('captures an authored thumbnail from the observed interval and keeps visual cuts available separately', async () => {
  const created = vi.spyOn(document, 'createElement')
  const drawImage = vi.fn<(image: CanvasImageSource, dx: number, dy: number, ...coordinates: number[]) => void>()
  const context: Pick<CanvasRenderingContext2D, 'drawImage'> = { drawImage }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,shot-frame')
  const item = { ...source(), production: { scriptId: 10, episodeNumber: 2, packageIndex: 3, shotNumbers: [10, 11],
    shotRanges: [{ shotNumber: 10, startSeconds: 1.25, endSeconds: 2.5 }] } }
  const h = setup([item])
  const video = h.view.getByLabelText(item.label)
  Object.defineProperty(video, 'duration', { value: 3.5 })
  fireEvent.loadedMetadata(video)
  expect(h.view.getByRole('slider', { name: 'Playback position' }).getAttribute('max')).toBe('3.5')
  const media: HTMLVideoElement[] = []
  for (const result of created.mock.results) if (result.value instanceof HTMLVideoElement) media.push(result.value)
  const capture = media.find(video => !video.isConnected)
  if (capture === undefined) throw Error('Missing authored thumbnail decoder')
  Object.defineProperties(capture, { videoWidth: { value: 720 }, videoHeight: { value: 1280 } })
  await act(async () => { fireEvent.loadedMetadata(capture) })
  expect(capture.currentTime).toBe(1.875)
  await act(async () => { fireEvent.seeked(capture) })
  expect(drawImage).toHaveBeenCalledWith(capture, 0, 437.5, 720, 405, 0, 0, 240, 135)
  expect(h.view.getByRole('button', { name: 'Shot 10' }).querySelector('img')?.getAttribute('src'))
    .toBe('data:image/jpeg;base64,shot-frame')
  expect(h.view.getByRole('button', { name: 'Shot 11' }).querySelector('img')).toBeNull()
  fireEvent.click(h.view.getByRole('button', { name: 'Shot 10' }))
  expect(h.view.getByText('Episode 2 · Shot 10 · 00:01.25–00:02.50').hasAttribute('data-muse-preview-scope')).toBe(true)
  expect(h.view.queryByRole('button', { name: /^Video segment 1/u })).toBeNull()
  fireEvent.click(h.view.getByText(en.timeline))
  await waitFor(() => { expect(h.view.getByRole('button', { name: /^Video segment 1/u })).toBeDefined() })
  expect(h.view.getByRole('button', { name: en.zoomIn })).toBeDefined()
})

it('submits a current-video review only with an empty draft and no attachments', async () => {
  const h = setup([source()], { draft: '' })
  await waitFor(() => { expect(h.detectShots).toHaveBeenCalledOnce() })
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  expect(h.setReviewMode).toHaveBeenCalledWith(true, expect.anything())
  expect(h.inputActions.insertText).toHaveBeenCalledWith(`\n\n${en.requestReview}`, expect.anything())
  expect(h.inputActions.submit).toHaveBeenCalledOnce()
  h.inputActions.submit.mockClear()
  act(() => { h.input.set({ ...h.input.getSnapshot(), draft: 'unfinished' }) })
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  expect(h.inputActions.submit).not.toHaveBeenCalled()
  h.addTargetReference.mockReturnValueOnce(false)
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  expect(h.view.getByRole('status').textContent).toContain(en.draftRefused)
  h.inputActions.insertText.mockReturnValueOnce(false)
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  expect(h.view.getByRole('status').textContent).toContain(en.draftRefused)
  h.setReviewMode.mockReturnValueOnce(false)
  const inserted = h.inputActions.insertText.mock.calls.length
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  expect(h.inputActions.insertText).toHaveBeenCalledTimes(inserted)
  expect(h.view.getByRole('status').textContent).toContain(en.draftRefused)
})

it('keeps one trailing review request when the action is repeated with retained references', () => {
  const item = source(), draft = `\ufffc Keep the pacing.\n\n${en.requestReview}\n`
  const h = setup([item], { draft, occurrences: [reference(item)] })
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  expect(h.setReviewMode).toHaveBeenCalledTimes(2)
  expect(h.inputActions.insertText).not.toHaveBeenCalled()
  expect(h.inputActions.persistDraft).toHaveBeenCalledTimes(2)
  expect(h.inputActions.submit).not.toHaveBeenCalled()
  expect(h.input.getSnapshot().draft).toBe(draft)
})

it('opens the conversation attachment flow from an empty video workspace', () => {
  const h = setup([])
  fireEvent.click(h.view.getByRole('button', { name: 'Add video' }))
  expect(h.addVideoAttachment).toHaveBeenCalledOnce()
  expect(h.inputActions.submit).not.toHaveBeenCalled()
  expect(h.input.getSnapshot().draft).toBe('Keep the draft')
})

it('retains the empty workspace when its conversation refuses to open the attachment picker', () => {
  const h = setup([])
  h.addVideoAttachment.mockReturnValue(false)
  fireEvent.click(h.view.getByRole('button', { name: 'Add video' }))
  expect(h.view.getByText(en.draftRefused)).toBeDefined()
  expect(h.input.getSnapshot().draft).toBe('Keep the draft')
})

it('keeps reference context while browsing another episode and distinguishes preview from the draft', async () => {
  const first = { ...source(), production: { scriptId: 10, episodeNumber: 1 } }
  const second = { ...source('next'), production: { scriptId: 10, episodeNumber: 2 } }
  const retained = reference(first)
  const h = setup([first, second], { draft: '\ufffc unfinished', occurrences: [retained] })
  await waitFor(() => { expect(h.detectShots).toHaveBeenCalledOnce() })
  fireEvent.click(h.view.getByRole('button', { name: 'Video selection' }))
  expect(h.view.getByText(en.pickerHint)).toBeDefined()
  fireEvent.change(h.view.getByRole('combobox', { name: 'Choose episode' }), { target: { value: '2' } })
  expect(h.view.getByRole('button', { name: 'Switch video: Video next' }).getAttribute('aria-pressed')).toBe('true')
  expect(h.input.getSnapshot().occurrences).toEqual([retained])
  expect(h.removeTargetReference).not.toHaveBeenCalled()
  expect(h.addTargetReference).not.toHaveBeenCalled()
  expect(h.view.getAllByText('1 selected in chat')).toHaveLength(2)
})

it('compares observed same-shot versions at the same relative position and adopts only a local preference', async () => {
  const original = { ...source(), eventSeq: 10, production: { scriptId: 10, episodeNumber: 2, packageIndex: 1,
    shotNumbers: [7], shotRanges: [{ shotNumber: 7, startSeconds: 1, endSeconds: 3 }] } }
  const revised = { ...source('revised'), eventSeq: 20, production: { ...original.production,
    shotRanges: [{ shotNumber: 7, startSeconds: 4, endSeconds: 8 }] } }
  const retained = reference(original)
  const h = setup([original, revised], { draft: '\ufffc unfinished', occurrences: [retained] })
  await waitFor(() => { expect(h.instance.getSnapshot().analyses[original.id]).toBeDefined() })
  fireEvent.click(h.view.getByRole('button', { name: 'Shot 7' }))
  fireEvent.change(h.view.getByRole('slider', { name: 'Playback position' }), { target: { value: '1.5' } })
  expect(videoView(h.instance.getSnapshot()).seek?.time).toBe(1.5)
  fireEvent.timeUpdate(h.view.getByLabelText(original.label), { target: { currentTime: 2 } })
  fireEvent.click(h.view.getByRole('button', { name: 'New V2' }))
  expect(videoView(h.instance.getSnapshot()).seek).toMatchObject({ sourceId: revised.id, time: 6 })
  fireEvent.click(h.view.getByRole('button', { name: 'Original V1' }))
  expect(videoView(h.instance.getSnapshot()).seek).toMatchObject({ sourceId: original.id, time: 2 })
  fireEvent.click(h.view.getByRole('button', { name: 'New V2' }))
  expect(videoView(h.instance.getSnapshot()).seek).toMatchObject({ sourceId: revised.id, time: 6 })
  expect(h.view.getByRole('button', { name: 'New V2' }).getAttribute('aria-pressed')).toBe('true')
  expect(h.input.getSnapshot().occurrences).toEqual([retained])
  expect(h.addTargetReference).not.toHaveBeenCalled()
  fireEvent.click(h.view.getByRole('button', { name: 'Add selected segment' }))
  expect(h.addTargetReference).toHaveBeenCalledWith(expect.objectContaining({ sourceId: revised.id, startSeconds: 4, endSeconds: 8 }),
    'Episode 2 · Shot 7 · 4.00–8.00 s · Video revised · Version 2', expect.anything())
  const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw Error('Storage denied') })
  fireEvent.click(h.view.getByRole('button', { name: 'Adopt new version' }))
  expect(h.view.getByText(en.adoptFailed)).toBeDefined()
  save.mockRestore()
  fireEvent.click(h.view.getByRole('button', { name: 'Adopt new version' }))
  expect(h.view.getByRole('button', { name: 'Adopted' }).hasAttribute('disabled')).toBe(true)
  expect(h.view.getByRole('button', { name: 'Adopted' }).getAttribute('title')).toBe(en.adoptionHint)
  fireEvent.click(h.view.getByRole('button', { name: 'Whole video' }))
  fireEvent.click(h.view.getByRole('button', { name: 'Video selection' }))
  fireEvent.click(h.view.getByRole('button', { name: 'Switch video: Video first' }))
  expect(videoView(h.instance.getSnapshot()).selected).toBe(original.id)
  fireEvent.click(h.view.getByRole('button', { name: 'Shot 7' }))
  expect(videoView(h.instance.getSnapshot()).selected).toBe(revised.id)
  fireEvent.click(h.view.getByRole('button', { name: 'Original V1' }))
  expect(videoView(h.instance.getSnapshot()).seek).toMatchObject({ sourceId: original.id, time: 1 })
  expect(h.inputActions.submit).not.toHaveBeenCalled()
})

it('opens a returned comparison at the last aligned position or at the midpoint without a matching seek', async () => {
  const production = { scriptId: 10, episodeNumber: 2, packageIndex: 1,
    shotRanges: [{ shotNumber: 7, startSeconds: 1, endSeconds: 3 }] }
  const original = { ...source(), eventSeq: 10, production }
  const revised = { ...source('revised'), eventSeq: 20, production: { ...production,
    shotRanges: [{ shotNumber: 7, startSeconds: 4, endSeconds: 8 }] } }
  const from = authoredShots(original)[0], to = authoredShots(revised)[0]
  if (from === undefined || to === undefined) throw Error('Expected bound comparison intervals')
  const unrelated = source('unrelated')
  const h = setup([original, revised, unrelated])
  await waitFor(() => { expect(h.instance.getSnapshot().analyses[original.id]).toBeDefined() })
  const target = { kind: 'shot' as const, sourceId: revised.id, sourceVersion: 'v1', shotId: to.id,
    startSeconds: to.localStart, endSeconds: to.localEnd }
  const compare = { sessionId, target, compareVersions: true as const }
  navigateWorkspace(h, compare, 2)
  expect(videoView(h.instance.getSnapshot()).seek?.time).toBe(6)
  for (const [index, time, expected] of [[3, 1, 6], [4, 3, 6], [5, 1.5, 5]] as const) {
    act(() => { h.instance.actions.selectShot({ sourceId: original.id, shotId: from.id, time }) })
    navigateWorkspace(h, compare, index)
    expect(videoView(h.instance.getSnapshot()).seek?.time).toBe(expected)
  }
  fireEvent.timeUpdate(h.view.getByLabelText(revised.label), { target: { currentTime: 7 } })
  act(() => { h.instance.actions.seekTo({ sourceId: revised.id, time: 5.5 }) })
  fireEvent.click(h.view.getByRole('button', { name: 'Original V1' }))
  expect(videoView(h.instance.getSnapshot()).seek?.time).toBe(1.75)
  act(() => { h.instance.actions.seekTo({ sourceId: unrelated.id, time: 2 }) })
  fireEvent.click(h.view.getByRole('button', { name: 'New V2' }))
  expect(videoView(h.instance.getSnapshot()).seek).toMatchObject({ sourceId: revised.id, time: 4 })
  act(() => { h.instance.actions.selectShot({ sourceId: unrelated.id, shotId: from.id, time: 1.5 }) })
  navigateWorkspace(h, compare, 6)
  expect(videoView(h.instance.getSnapshot()).seek?.time).toBe(6)
})

it('aligns the first comparison in a returned director with the last interacted card', async () => {
  const production = { scriptId: 10, episodeNumber: 2, packageIndex: 1,
    shotRanges: [{ shotNumber: 7, startSeconds: 1, endSeconds: 3 }] }
  const original = { ...source(), eventSeq: 10, production }
  const revised = { ...source('revised'), eventSeq: 20, production: { ...production,
    shotRanges: [{ shotNumber: 7, startSeconds: 4, endSeconds: 8 }] } }
  const [from] = authoredShots(original), [to] = authoredShots(revised)
  if (from === undefined || to === undefined) throw Error('Expected bound comparison intervals')
  const placement = 'delivered:20:0'
  const h = setup([original, revised], {}, { director: { placement, source: revised } })
  act(() => { h.instance.actions.selectShot({ sourceId: original.id, shotId: from.id, time: 1.5 }, 'delivered:10:0') })
  navigateWorkspace(h, { sessionId, compareVersions: true, target: { kind: 'shot', sourceId: revised.id,
    sourceVersion: 'v1', shotId: to.id, startSeconds: to.localStart, endSeconds: to.localEnd } }, 2)
  expect(videoView(h.instance.getSnapshot(), placement).seek).toMatchObject({ sourceId: revised.id, time: 5 })
  expect(videoView(h.instance.getSnapshot(), 'delivered:10:0').seek).toMatchObject({ sourceId: original.id, time: 1.5 })
  expect(h.view.getByRole('button', { name: 'New V2' }).getAttribute('aria-pressed')).toBe('true')
  await waitFor(() => { expect(h.instance.getSnapshot().analyses[revised.id]).toBeDefined() })
})

it('bounds a whole-video advice seek to the observed duration', async () => {
  const item = source(), observed = analysis(item), pending = Promise.withResolvers<SessionVideoAnalysis>()
  const h = setup([item], {}, { detectShots: vi.fn<VideoWorkspaceProps['detectShots']>().mockReturnValue(pending.promise) })
  const target = whole(item)
  navigateWorkspace(h, { sessionId, target, seekSeconds: 3.5 }, 2)
  expect(videoView(h.instance.getSnapshot()).seek).toBeNull()
  await act(async () => { pending.resolve({ ...observed, durationSeconds: null }) })
  expect(h.view.getByText(en.navigationStale)).toBeDefined()
  act(() => { h.instance.actions.analysis(observed) })
  expect(videoView(h.instance.getSnapshot()).seek).toMatchObject({ sourceId: item.id, time: 3.5 })
  navigateWorkspace(h, { sessionId, target, seekSeconds: 4 }, 3)
  expect(h.view.getByText(en.navigationStale)).toBeDefined()
  expect(videoView(h.instance.getSnapshot()).seek?.time).toBe(3.5)
  expect(h.inputActions.submit).not.toHaveBeenCalled()
})

it('dismisses unprocessed annotation navigation when the user selects the whole source', async () => {
  const item = { ...source(), production: { scriptId: 10, episodeNumber: 2,
    shotRanges: [{ shotNumber: 7, startSeconds: 1, endSeconds: 3 }] } }
  const cut = authoredShots(item)[0]
  if (cut === undefined) throw Error('Expected bound annotation interval')
  const h = setup([item])
  await waitFor(() => { expect(h.instance.getSnapshot().analyses[item.id]?.state).toBe('ready') })
  act(() => { h.resource.set({ ...h.resource.getSnapshot(), status: 'loading' }) })
  navigateWorkspace(h, { sessionId, target: { kind: 'shot', sourceId: item.id, sourceVersion: 'v1', shotId: cut.id,
    startSeconds: cut.localStart, endSeconds: cut.localEnd }, seekSeconds: 1.5 }, 2)
  expect(videoView(h.instance.getSnapshot()).selectedShot).toBeNull()
  fireEvent.click(h.view.getByRole('button', { name: 'Whole video' }))
  expect(videoView(h.instance.getSnapshot())).toMatchObject({ selectedEpisode: 2, selected: item.id, selectedShot: null })
  act(() => { h.resource.set({ ...h.resource.getSnapshot(), status: 'live' }) })
  expect(h.view.container.querySelector('[data-muse-preview-scope]')).toBeNull()
})

it('brings a published shot suggestion into the current draft once without sending it', async () => {
  const item = { ...source(), production: { scriptId: 10, episodeNumber: 2,
    shotRanges: [{ shotNumber: 7, startSeconds: 1, endSeconds: 3 }] } }
  const h = setup([item])
  await waitFor(() => { expect(h.instance.getSnapshot().analyses[item.id]).toBeDefined() })
  const observed = authoredShots(item)[0]
  if (observed === undefined) throw Error('Expected an observed fixture shot')
  openSuggestion(h, videoWorkspaceAddress(sessionId, { kind: 'shot', sourceId: item.id,
    sourceVersion: 'v1', shotId: observed.id, startSeconds: 1, endSeconds: 3 }))
  await waitFor(() => { expect(h.addTargetReference).toHaveBeenCalledOnce() })
  expect(h.setReviewMode).toHaveBeenCalledWith(false, expect.anything())
  expect(h.inputActions.insertText).toHaveBeenCalledWith('\nKeep the reaction for another beat.', expect.anything())
  expect(h.inputActions.submit).not.toHaveBeenCalled()
  expect(h.input.getSnapshot().draft).toBe('Keep the draft')
  act(() => { h.input.set({ ...h.input.getSnapshot(), draftRev: 2 }) })
  expect(h.addTargetReference).toHaveBeenCalledOnce()
})

it('brings a whole-video suggestion into the draft without assigning an unknown episode', async () => {
  const item = source('unassigned'), h = setup([source(), item])
  openSuggestion(h, videoWorkspaceAddress(sessionId, whole(item)))
  await waitFor(() => { expect(h.addTargetReference).toHaveBeenCalledOnce() })
  expect(videoView(h.instance.getSnapshot()).selected).toBe(item.id)
  expect(videoView(h.instance.getSnapshot()).selectedEpisode).toBe('unassigned')
  expect(h.view.getByText(en.draftReady)).toBeDefined()
  expect(h.inputActions.submit).not.toHaveBeenCalled()
})

it.each(['stale', 'foreign', 'busy'] as const)('reports a %s suggestion without changing the draft', async (failure) => {
  const item = source(), h = setup([item], failure === 'busy' ? { phase: 'sending' } : {})
  const owner = failure === 'foreign' ? brandString<SessionId>('different-session') : sessionId
  const target = failure === 'stale' ? { ...whole(item), sourceVersion: 'obsolete-bytes' } : whole(item)
  openSuggestion(h, videoWorkspaceAddress(owner, target))
  const expected = failure === 'foreign' ? en.suggestionInvalid : failure === 'stale' ? en.selectionStale : en.draftRefused
  await waitFor(() => { expect(h.view.getByText(expected)).toBeDefined() })
  expect(h.addTargetReference).not.toHaveBeenCalled()
  expect(h.inputActions.insertText).not.toHaveBeenCalled()
  expect(h.input.getSnapshot().draft).toBe('Keep the draft')
})

it.each(['resolve', 'reject'] as const)('waits for detected advice ranges to %s before preparing a suggestion', async (outcome) => {
  const item = source(), observed = analysis(item), shot = observed.shots[0]
  if (shot === undefined) throw Error('Expected a detected fixture interval')
  const pending = Promise.withResolvers<SessionVideoAnalysis>()
  const h = setup([item], {}, { detectShots: vi.fn<VideoWorkspaceProps['detectShots']>().mockReturnValue(pending.promise) })
  openSuggestion(h, videoWorkspaceAddress(sessionId, { kind: 'shot', sourceId: item.id, sourceVersion: 'v1',
    shotId: shot.id, startSeconds: shot.startSeconds, endSeconds: shot.endSeconds }))
  expect(h.addTargetReference).not.toHaveBeenCalled()
  await act(async () => {
    if (outcome === 'resolve') pending.resolve(observed)
    else pending.reject(Error('The source could not be inspected'))
  })
  if (outcome === 'resolve') expect(h.addTargetReference).toHaveBeenCalledOnce()
  else {
    expect(h.view.getByText(en.selectionStale)).toBeDefined()
    expect(h.addTargetReference).not.toHaveBeenCalled()
  }
  expect(h.inputActions.submit).not.toHaveBeenCalled()
})

it('keeps selected references in the composer and reports refused edits or stale media', async () => {
  const h = setup([source()], { draft: '\ufffc', occurrences: [reference()] })
  await waitFor(() => { expect(h.detectShots).toHaveBeenCalledOnce() })
  fireEvent.click(h.view.getByRole('button', { name: 'Prepare edit' }))
  expect(h.setReviewMode).toHaveBeenCalledWith(false, expect.anything())
  expect(h.inputActions.insertText).toHaveBeenCalledWith(expect.stringContaining(en.requestEdit), expect.anything())
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  expect(h.inputActions.submit).toHaveBeenCalledOnce()
  h.removeTargetReference.mockReturnValueOnce(false)
  fireEvent.click(h.view.getByRole('button', { name: 'Target remove: Video first' }))
  expect(h.view.getByRole('status').textContent).toContain(en.draftRefused)
  fireEvent.click(h.view.getByRole('button', { name: 'Target remove: Video first' }))
  h.removeTargetReference.mockReturnValueOnce(false)
  fireEvent.click(h.view.getByRole('button', { name: 'Clear selection' }))
  fireEvent.click(h.view.getByRole('button', { name: 'Clear selection' }))
  act(() => { h.resource.set({ status: 'live', failure: undefined, value: inventory([{ ...source(), version: 'changed' }]) }) })
  fireEvent.click(h.view.getByRole('button', { name: 'Prepare edit' }))
  expect(h.view.getByText(en.selectionStale)).toBeDefined()
})

it('counts only video targets and excludes the removable mode from an otherwise empty review draft', async () => {
  const mode: Occurrence = { occurrenceId: 2, source: VIDEO_REVIEW_REFERENCE_SOURCE, ref: VIDEO_REVIEW_REFERENCE,
    label: en.readOnlyReview, clipboardText: en.readOnlyReview, offset: 1, length: 1 }
  const h = setup([source()], { draft: '\ufffc\ufffc', occurrences: [reference(), mode] })
  expect(h.view.getByText('1 selected in chat')).toBeDefined()
  expect(h.view.queryByText('2 selected in chat')).toBeNull()
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  expect(h.inputActions.insertText).toHaveBeenCalledWith(`\n\n${en.requestReview}`, expect.anything())
  expect(h.inputActions.submit).toHaveBeenCalledOnce()
  fireEvent.click(h.view.getByRole('button', { name: 'Clear selection' }))
  expect(h.removeTargetReference).toHaveBeenCalledExactlyOnceWith(reference())
  h.setReviewMode.mockReturnValueOnce(false)
  fireEvent.click(h.view.getByRole('button', { name: 'Prepare edit' }))
  expect(h.setReviewMode).toHaveBeenLastCalledWith(false, expect.anything())
  expect(h.inputActions.insertText).toHaveBeenCalledOnce()
  expect(h.view.getByText(en.draftRefused)).toBeDefined()
})

it('exposes incomplete, unavailable, loading, empty and failed inventory states', () => {
  const h = setup([{ ...source(), playbackUrl: null, version: null }])
  expect(h.view.getByRole('alert').textContent).toContain(en.unavailable)
  fireEvent.click(h.view.getByRole('button', { name: 'Video selection' }))
  expect(h.view.getByRole('checkbox', { name: 'Select video: Video first' }).hasAttribute('disabled')).toBe(true)
  fireEvent.keyDown(h.view.getByRole('group', { name: 'Video selection' }), { key: 'Escape' })
  act(() => { h.resource.set({ status: 'loading', value: undefined, failure: undefined }) })
  expect(h.view.getByRole('status', { name: en.loading })).toBeDefined()
  act(() => { h.resource.set({ status: 'live', value: inventory([]), failure: undefined }) })
  expect(h.view.getByRole('status').textContent).toBe(en.empty)
  act(() => { h.resource.set({ status: 'live', value: { ...inventory([]), complete: false }, failure: undefined }) })
  expect(h.view.getAllByRole('status').some(node => node.textContent === en.incomplete)).toBe(true)
})

it('retries a failed detector and refreshes the inventory after downloading remote media', async () => {
  const item = { ...source(), status: 'remote-only' as const }
  const pending = Promise.withResolvers<SessionVideoAnalysis>()
  const detect = vi.fn<VideoWorkspaceProps['detectShots']>().mockReturnValueOnce(pending.promise).mockResolvedValue(analysis(item))
  const h = setup([item], {}, { detectShots: detect })
  expect(h.view.getByText(en.detecting)).toBeDefined()
  await act(async () => { pending.reject(Error('Download interrupted')) })
  expect(h.view.getByText(en.detectionFailed)).toBeDefined()
  fireEvent.click(h.view.getByRole('button', { name: 'Retry' }))
  await waitFor(() => { expect(h.refreshVideos).toHaveBeenCalledTimes(2) })
  expect(h.instance.getSnapshot().analyses[item.id]?.state).toBe('ready')
})

it.each(['resolve', 'reject'] as const)('discards detector %s after the card unmounts', async (outcome) => {
  const pending = Promise.withResolvers<SessionVideoAnalysis>()
  const detect = vi.fn<VideoWorkspaceProps['detectShots']>().mockReturnValue(pending.promise)
  const h = setup([source()], {}, { detectShots: detect })
  h.view.unmount()
  expect(detect.mock.calls[0]?.[3].aborted).toBe(true)
  await act(async () => {
    if (outcome === 'resolve') pending.resolve(analysis(source()))
    else pending.reject(Error('Cancelled download'))
  })
  expect(h.instance.getSnapshot().analyses).toEqual({})
  expect(h.refreshVideos).not.toHaveBeenCalled()
})

it('follows an exact advice range, reports stale and foreign links, and dismisses navigation on an explicit choice', async () => {
  const item = { ...source(), production: { scriptId: 10, episodeNumber: 2 } }
  const h = setup([item, source('next')])
  await waitFor(() => { expect(h.instance.getSnapshot().analyses[item.id]).toBeDefined() })
  const shot = analysis(item).shots[0]
  if (shot === undefined) throw Error('Missing detected interval')
  const navigate = (address: string, revision: number) => { navigateWorkspace(h, parseVideoWorkspaceAddress(address), revision) }
  const address = videoWorkspaceAddress(sessionId, { kind: 'shot', sourceId: item.id, sourceVersion: 'v1',
    shotId: shot.id, startSeconds: 0, endSeconds: 4 })
  navigate(address, 2)
  expect(videoView(h.instance.getSnapshot())).toMatchObject({ selected: item.id, selectedShot: shot.id })
  expect(h.view.getByText('Episode 2 · Video segment 1 · 00:00–00:04').hasAttribute('data-muse-preview-scope')).toBe(true)
  act(() => { h.resource.set({ ...h.resource.getSnapshot(), status: 'loading' }) })
  expect(h.view.queryByRole('status', { name: en.loading })).toBeNull()
  act(() => { h.resource.set({ ...h.resource.getSnapshot(), status: 'live' }) })
  fireEvent.click(h.view.getByRole('button', { name: 'Whole video' }))
  expect(videoView(h.instance.getSnapshot()).selectedEpisode).toBe(2)
  act(() => { h.instance.actions.dismissNavigation(1) })
  expect(h.view.container.querySelector('[data-muse-preview-scope]')).toBeNull()
  navigate(videoWorkspaceAddress(sessionId, { kind: 'shot', sourceId: item.id, sourceVersion: 'v1',
    shotId: shot.id, startSeconds: 0, endSeconds: 4.1 }), 3)
  expect(h.view.getByText(en.navigationStale)).toBeDefined()
  navigate(videoWorkspaceAddress(sessionId, { ...whole(item), sourceVersion: 'old' }), 4)
  expect(h.view.getByText(en.navigationStale)).toBeDefined()
  act(() => { h.resource.set({ ...h.resource.getSnapshot(), status: 'loading' }) })
  expect(h.view.getByRole('status', { name: en.loading })).toBeDefined()
  act(() => { h.resource.set({ ...h.resource.getSnapshot(), status: 'live' }) })
  navigate(videoWorkspaceAddress(sessionId, whole(source('next'))), 5)
  expect(videoView(h.instance.getSnapshot())).toMatchObject({ selected: 'next', selectedShot: null })
  expect(h.view.getByRole('combobox', { name: 'Choose episode' })).toHaveProperty('value', 'unassigned')
  expect(h.view.getByRole('button', { name: 'Video selection' }).textContent).toBe('Video next')
  navigate(videoWorkspaceAddress(brandString<SessionId>('foreign-session'), whole(item)), 6)
  expect(h.view.getByText(en.navigationForeign)).toBeDefined()
  navigateWorkspace(h, null, 7)
  expect(h.view.getByLabelText('Video next')).toBeDefined()
})

it('preserves unrelated references and attachments while sorting selected video ranges for a review draft', async () => {
  const first = { ...source(), production: { scriptId: 10, episodeNumber: 3 } }
  const second = { ...source('next'), production: { scriptId: 10, episodeNumber: 1 } }
  const refs = [reference(first), { ...reference(second), occurrenceId: 2, offset: 1 },
    { ...reference(), occurrenceId: 3, source: 'other-reference', offset: 2 },
    { ...reference(), occurrenceId: 4, ref: 'invalid-reference', offset: 3 }]
  const h = setup([first, second], { draft: '\ufffc\ufffc\ufffc\ufffc', occurrences: refs })
  await waitFor(() => { expect(h.instance.getSnapshot().analyses[first.id]).toBeDefined() })
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  expect(h.inputActions.submit).not.toHaveBeenCalled()
  fireEvent.click(h.view.getByRole('button', { name: 'Video selection' }))
  expect(h.view.getAllByRole('option').map(item => item.textContent)).toEqual(['All episodes', 'Episode 1', 'Episode 3', 'Unassigned'])
  act(() => { h.input.set({ ...h.input.getSnapshot(), draft: '', occurrences: [],
    attachmentIds: [brandString<DraftAttachmentId>('attached')] }) })
  fireEvent.keyDown(h.view.getByRole('group', { name: 'Video selection' }), { key: 'Escape' })
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  expect(h.inputActions.submit).not.toHaveBeenCalled()
})

it('routes timeline selections, seeks and playback retries through the retained workspace', async () => {
  const item = source(), ready = analysis(item), first = ready.shots[0]
  if (first === undefined) throw Error('Missing synthetic interval')
  const second = { ...first, id: brandString<typeof first.id>('second-cut'), index: 2, startSeconds: 2, endSeconds: 4 }
  const detect = vi.fn<VideoWorkspaceProps['detectShots']>().mockResolvedValue({ ...ready,
    shots: [{ ...first, endSeconds: 2 }, second] })
  const h = setup([item], {}, { detectShots: detect })
  await waitFor(() => { expect(h.instance.getSnapshot().analyses[item.id]).toBeDefined() })
  const segment = h.view.getByRole('button', { name: 'Video segment 2 · 2.00–4.00' })
  fireEvent.click(segment)
  expect(videoView(h.instance.getSnapshot()).selectedShot).toBe(second.id)
  fireEvent.keyDown(h.view.getByRole('slider', { name: 'Playback position' }), { key: 'ArrowRight' })
  expect(videoView(h.instance.getSnapshot()).seek?.time).toBeGreaterThanOrEqual(0)
  fireEvent.error(h.view.getByLabelText(item.label))
  fireEvent.click(h.view.getByRole('button', { name: 'Retry' }))
  expect(h.refreshVideos).toHaveBeenCalledOnce()
})

it('retries an explicit failed analysis and a failed inventory without removing conversation references', async () => {
  const item = source(), ready = analysis(item)
  const detect = vi.fn<VideoWorkspaceProps['detectShots']>().mockResolvedValueOnce({ ...ready, state: 'failed', shots: [] })
    .mockResolvedValue(ready)
  const h = setup([item], {}, { detectShots: detect })
  await waitFor(() => { expect(h.view.getByText(en.detectionFailed)).toBeDefined() })
  fireEvent.click(h.view.getByRole('button', { name: 'Retry' }))
  await waitFor(() => { expect(h.instance.getSnapshot().analyses[item.id]?.state).toBe('ready') })
  act(() => { h.resource.set({ ...h.resource.getSnapshot(), status: 'failed' }) })
  expect(h.view.getByText(en.inventoryFailed)).toBeDefined()
  fireEvent.click(h.view.getByRole('button', { name: 'Retry' }))
  expect(h.refreshVideos).toHaveBeenCalledTimes(2)
  act(() => { h.resource.set({ status: 'live', value: inventory([]), failure: undefined })
    h.input.set({ ...h.input.getSnapshot(), occurrences: [reference(item)] }) })
  fireEvent.click(h.view.getByRole('button', { name: 'Review selected videos' }))
  expect(h.view.getByText(en.selectionStale)).toBeDefined()
})

it('toggles whole-video references across episode filters and retains refused checkbox edits', async () => {
  const item = source(), h = setup([item], { occurrences: [reference(item)] })
  await waitFor(() => { expect(h.instance.getSnapshot().analyses[item.id]).toBeDefined() })
  expect(h.view.getByRole('button', { name: 'Add current video to chat' }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(h.view.getByRole('button', { name: 'Video selection' }))
  h.removeTargetReference.mockReturnValueOnce(false)
  fireEvent.click(h.view.getByRole('checkbox', { name: 'Select video: Video first' }))
  expect(h.view.getByText(en.draftRefused)).toBeDefined()
  fireEvent.click(h.view.getByRole('checkbox', { name: 'Select video: Video first' }))
  act(() => { h.input.set({ ...h.input.getSnapshot(), occurrences: [] }) })
  fireEvent.click(h.view.getByRole('checkbox', { name: 'Select video: Video first' }))
  expect(h.addTargetReference).toHaveBeenCalledOnce()
  fireEvent.change(h.view.getByRole('combobox', { name: 'Choose episode' }), { target: { value: '99' } })
  expect(h.view.getAllByText(en.emptyEpisode)).toHaveLength(2)
  fireEvent.change(h.view.getByRole('combobox', { name: 'Choose episode' }), { target: { value: 'all' } })
  expect(h.view.getByRole('button', { name: 'Switch video: Video first' })).toBeDefined()
})
