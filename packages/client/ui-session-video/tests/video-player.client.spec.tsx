// @vitest-environment jsdom
/** Real media lifecycle, deferred seeking, and playback failures remain local. */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Suspense } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionVideoAnalysis, SessionVideoShotId, SessionVideoSourceId } from '@deepseek-ai/dsh-session-video'
import { VideoPlayer, type VideoPlayerProps } from '../src/client/VideoPlayer.tsx'
import { en } from '../src/client/locales.ts'

const playVideo = vi.fn<() => Promise<void>>()
const pauseVideo = vi.fn<() => void>()
const loadVideo = vi.fn<() => void>()
beforeEach(() => {
  playVideo.mockReset().mockResolvedValue()
  pauseVideo.mockReset()
  loadVideo.mockReset()
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(loadVideo)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pauseVideo)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(playVideo)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })
function props(): VideoPlayerProps & { source: VideoPlayerProps['source'] & { version: string } } {
  return { source: { id: brandString<SessionVideoSourceId>('first'), label: 'Actual source', playbackUrl: '/api/session-video?id=first', version: 'v1' },
    analysis: undefined, shots: [], offset: 0, duration: 0, pixelsPerSecond: 48, zoom: 1, onZoom: vi.fn(),
    selectedShot: null, seekRequest: null,
    onSeek: vi.fn(), onSelectShot: vi.fn(), t: makeTranslate(en) }
}

function thumbnailProps(count = 2): VideoPlayerProps & { analysis: SessionVideoAnalysis } {
  const input = props()
  const shots = Array.from({ length: count }, (_, index) => ({
    id: brandString<SessionVideoShotId>(`shot-${index + 1}`), index: index + 1,
    startSeconds: index * 2, endSeconds: (index + 1) * 2, thumbnail: null,
  }))
  return { ...input, shots, duration: count * 2, analysis: {
    sourceId: brandString<SessionVideoSourceId>(input.source.id), sourceVersion: input.source.version, state: 'ready', durationSeconds: count * 2,
    width: 1920, height: 1080, shots, method: 'ffmpeg-scene', threshold: 0.3, issue: null,
  } }
}

function thumbnailHarness(input: VideoPlayerProps = thumbnailProps()) {
  const created = vi.spyOn(document, 'createElement')
  const drawImage = vi.fn<(image: CanvasImageSource, dx: number, dy: number, ...coordinates: number[]) => void>()
  const context: Pick<CanvasRenderingContext2D, 'drawImage'> = { drawImage }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as CanvasRenderingContext2D)
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL')
    .mockReturnValueOnce('data:image/jpeg;base64,first').mockReturnValue('data:image/jpeg;base64,next')
  const view = render(<VideoPlayer {...input} />)
  const elements: HTMLElement[] = []
  for (const result of created.mock.results) {
    if (result.value instanceof HTMLElement) elements.push(result.value)
  }
  const capture = elements
    .find((element): element is HTMLVideoElement => element instanceof HTMLVideoElement && !element.isConnected)
  const canvas = elements
    .find((element): element is HTMLCanvasElement => element instanceof HTMLCanvasElement)
  if (!capture || !canvas) throw new Error('Missing thumbnail media elements')
  return { view, capture, canvas, drawImage, encode }
}

async function mediaEvent(video: HTMLVideoElement, type: string) {
  await act(async () => { video.dispatchEvent(new Event(type)) })
}
it('places compact playback controls after the real media, and releases its resource on unmount', () => {
  const view = render(<VideoPlayer {...props()} />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  const play = view.getByRole('button', { name: 'Play' })
  expect(video.compareDocumentPosition(play) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.click(play)
  expect(playVideo).toHaveBeenCalledOnce()
  Object.defineProperty(video, 'paused', { configurable: true, value: false })
  fireEvent.play(video)
  fireEvent.click(view.getByRole('button', { name: 'Pause' }))
  expect(pauseVideo).toHaveBeenCalled()
  Object.defineProperty(video, 'paused', { configurable: true, value: true })
  fireEvent.pause(video)
  expect(view.getByRole('button', { name: 'Play' })).toBeTruthy()
  view.unmount()
  expect(video.hasAttribute('src')).toBe(false)
})

it('opens segment selection and timeline zoom independently of playback', async () => {
  const input = { ...props(), studio: true, duration: 4, onSegmentsOpenChange: vi.fn(),
    shots: [{ id: 'shot', index: 1, startSeconds: 0, endSeconds: 4, thumbnail: null }] }
  const view = render(<VideoPlayer {...input} shots={[]} />)
  const video = view.getByLabelText('Actual source')
  const progress = view.getByRole('slider', { name: 'Playback position' })
  expect(progress.getAttribute('max')).toBe('4')
  expect(view.queryByRole('slider', { name: 'Timeline zoom' })).toBeNull()
  expect(view.queryByRole('group', { name: 'Visual segment timeline' })).toBeNull()
  fireEvent.change(progress, { target: { value: '2' } })
  expect(input.onSeek).toHaveBeenCalledWith(2)
  fireEvent.click(view.getByRole('button', { name: 'Play' }))

  loadVideo.mockClear()
  const selector = view.getByText('Select a segment', { selector: 'summary' })
  fireEvent.click(selector)
  await waitFor(() => { expect(input.onSegmentsOpenChange).toHaveBeenLastCalledWith(true) })
  expect(view.queryByRole('slider', { name: 'Timeline zoom' })).toBeNull()
  view.rerender(<VideoPlayer {...input} />)
  const zoom = await view.findByRole('slider', { name: 'Timeline zoom' })
  expect(view.getByRole('group', { name: 'Visual segment timeline' })).toBeTruthy()
  fireEvent.change(zoom, { target: { value: '2' } })
  expect(input.onZoom).toHaveBeenCalledWith(2)
  fireEvent.click(view.getByRole('button', { name: /^Video segment 1/u }))
  expect(input.onSelectShot).toHaveBeenCalledWith('shot')
  fireEvent.click(selector)
  await waitFor(() => { expect(input.onSegmentsOpenChange).toHaveBeenLastCalledWith(false) })
  expect(view.queryByRole('slider', { name: 'Timeline zoom' })).toBeNull()

  expect(view.getByRole('slider', { name: 'Playback position' })).toBe(progress)
  expect(view.getByLabelText('Actual source')).toBe(video)
  expect(playVideo).toHaveBeenCalledOnce()
  expect(loadVideo).not.toHaveBeenCalled()
})

it('previews a user-defined segment on the same media and returns to whole-video playback', async () => {
  const input = props()
  const view = render(<VideoPlayer {...input} studio manualSegments />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  expect(view.queryByRole('spinbutton')).toBeNull()
  expect(view.queryByRole('slider', { name: 'Timeline zoom' })).toBeNull()
  fireEvent.click(view.getByText('Select a segment', { selector: 'summary' }))
  const start = await view.findByRole('spinbutton', { name: 'Segment start (seconds)' }) as HTMLInputElement
  const end = view.getByRole('spinbutton', { name: 'Segment end (seconds)' }) as HTMLInputElement
  const playSegment = view.getByRole('button', { name: 'Play selected segment' }) as HTMLButtonElement
  expect(playSegment.disabled).toBe(true)

  Object.defineProperty(video, 'duration', { configurable: true, value: 6.064 })
  fireEvent.loadedMetadata(video)
  expect([start.value, end.value]).toEqual(['0', '6.064'])
  fireEvent.change(start, { target: { value: '1.25' } })
  fireEvent.change(end, { target: { value: '2.5' } })
  expect(view.getByRole('button', { name: /Video segment 1.*1\.25.*2\.50/u }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.change(view.getByRole('slider', { name: 'Timeline zoom' }), { target: { value: '2' } })
  expect(input.onZoom).toHaveBeenCalledWith(2)

  fireEvent.click(playSegment)
  expect(playVideo).toHaveBeenCalledOnce()
  expect(video.currentTime).toBe(1.25)
  video.currentTime = 2
  fireEvent.timeUpdate(video)
  expect(pauseVideo).not.toHaveBeenCalled()
  video.currentTime = 2.51
  fireEvent.timeUpdate(video)
  expect(video.currentTime).toBe(2.5)
  expect(pauseVideo).toHaveBeenCalledOnce()

  fireEvent.click(view.getByRole('button', { name: 'Play' }))
  expect(playVideo).toHaveBeenCalledTimes(2)
  video.currentTime = 3.1
  fireEvent.timeUpdate(video)
  expect(video.currentTime).toBe(3.1)
  expect(pauseVideo).toHaveBeenCalledOnce()

  fireEvent.change(end, { target: { value: '1' } })
  expect(playSegment.disabled).toBe(true)
  expect(view.getByRole('status').textContent).toBe(en.segmentInvalid)
  fireEvent.change(start, { target: { value: '' } })
  fireEvent.change(end, { target: { value: '' } })
  expect(playSegment.disabled).toBe(true)
  expect(view.getByLabelText('Actual source')).toBe(video)
})

it('ignores an unchanged details notification and keeps timeline-only selection available', async () => {
  const input = thumbnailProps()
  const view = render(<VideoPlayer {...input} studio />)
  const summary = view.getByText(en.timeline, { selector: 'summary' })
  const details = summary.closest('details')
  if (details === null) throw new Error('Timeline is missing its selector')
  fireEvent(details, new Event('toggle'))
  expect(view.queryByRole('slider', { name: en.zoomControls })).toBeNull()
  fireEvent.click(summary)
  expect(await view.findByRole('slider', { name: en.zoomControls })).toBeTruthy()
})

it('reports a rejected play request from a newly selected video before it has metadata', async () => {
  const input = props()
  const report = vi.fn()
  const view = render(<VideoPlayer {...input} onPlaybackFailureChange={report} />)
  const next = { ...input.source, id: 'next', label: 'Next clip' }
  view.rerender(<VideoPlayer {...input} source={next} onPlaybackFailureChange={report} />)
  playVideo.mockRejectedValueOnce(new Error('Playback rejected'))
  fireEvent.click(view.getByRole('button', { name: en.play }))
  expect(await view.findByRole('alert')).toBeTruthy()
  expect(report).toHaveBeenCalledExactlyOnceWith(true)
})

it('stops at the selected endpoint after the current cloud video switches to its cached copy', async () => {
  const input = props()
  const remoteUrl = 'https://media.example/cloud-clip.mp4'
  const source = { ...input.source, remoteUrl }
  const view = render(<VideoPlayer {...input} studio manualSegments source={{ ...source, playbackUrl: remoteUrl }} />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  Object.defineProperty(video, 'duration', { configurable: true, value: 6 })
  fireEvent.loadedMetadata(video)
  fireEvent.click(view.getByText('Select a segment', { selector: 'summary' }))
  const start = await view.findByRole('spinbutton', { name: 'Segment start (seconds)' })
  const end = view.getByRole('spinbutton', { name: 'Segment end (seconds)' })
  fireEvent.change(start, { target: { value: '1' } })
  fireEvent.change(end, { target: { value: '2' } })
  fireEvent.click(view.getByRole('button', { name: 'Play selected segment' }))
  video.currentTime = 1.5

  view.rerender(<VideoPlayer {...input} studio manualSegments source={source} />)
  expect(video.currentTime).toBe(1.5)
  expect(playVideo).toHaveBeenCalledTimes(2)

  pauseVideo.mockClear()
  video.currentTime = 2
  fireEvent.timeUpdate(video)
  expect(video.currentTime).toBe(2)
  expect(pauseVideo).toHaveBeenCalledOnce()
})

it('preserves native playback across the cache handoff until the viewer pauses', () => {
  const input = props()
  const onUserInteract = vi.fn()
  const remoteUrl = 'https://media.example/native.mp4'
  const remote = { ...input.source, remoteUrl, playbackUrl: remoteUrl }
  const local = { ...input.source, remoteUrl }
  const view = render(<VideoPlayer {...input} source={remote} nativeControls onUserInteract={onUserInteract} />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  fireEvent.pointerDown(video)
  fireEvent.keyDown(video, { key: ' ' })
  fireEvent.seeking(video)
  expect(onUserInteract).toHaveBeenCalledTimes(3)
  Object.defineProperty(video, 'paused', { configurable: true, value: false })
  fireEvent.play(video)
  view.rerender(<VideoPlayer {...input} source={local} nativeControls onUserInteract={onUserInteract} />)
  expect(playVideo).toHaveBeenCalledOnce()
  expect(video.currentTime).toBe(0)

  Object.defineProperty(video, 'readyState', { configurable: true, value: HTMLMediaElement.HAVE_METADATA })
  Object.defineProperty(video, 'paused', { configurable: true, value: true })
  fireEvent.pause(video)
  view.rerender(<VideoPlayer {...input} source={remote} nativeControls />)
  fireEvent.ended(video)
  fireEvent.seeking(video)
  view.rerender(<VideoPlayer {...input} source={local} nativeControls />)
  expect(playVideo).toHaveBeenCalledOnce()
})

it('waits for metadata before seeking the original source-local shot time', () => {
  const view = render(<VideoPlayer {...props()} seekRequest={{ time: 2.125, revision: 1 }} />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  expect(video.currentTime).toBe(0)
  fireEvent.loadedMetadata(video)
  expect(video.currentTime).toBe(2.125)
})
it('removes the old deferred seek when a different shot is selected', () => {
  const input = props()
  const view = render(<VideoPlayer {...input} seekRequest={{ time: 1, revision: 1 }} />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  view.rerender(<VideoPlayer {...input} seekRequest={{ time: 2.5, revision: 2 }} />)
  fireEvent.loadedMetadata(video)
  expect(video.currentTime).toBe(2.5)
})
it('keeps media errors in place and retries the same authorized URL', () => {
  const view = render(<VideoPlayer {...props()} />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  fireEvent.error(video)
  expect(view.getByRole('alert').textContent).toContain(en.unavailable)
  fireEvent.click(view.getByRole('button', { name: 'Retry' }))
  expect(video.getAttribute('src')).toBe('/api/session-video?id=first')
  fireEvent.loadedMetadata(video)
  expect(view.queryByRole('alert')).toBeNull()
})

it('pauses inactive closing media without clearing its source, position or DOM, and does not autoplay on reopening', () => {
  const input = props()
  const view = render(<VideoPlayer {...input} />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  video.currentTime = 2.25
  pauseVideo.mockClear(); loadVideo.mockClear(); playVideo.mockClear()
  view.rerender(<VideoPlayer {...input} active={false} />)
  expect(pauseVideo).toHaveBeenCalledOnce()
  expect(loadVideo).not.toHaveBeenCalled()
  expect(video.getAttribute('src')).toBe('/api/session-video?id=first')
  expect(video.currentTime).toBe(2.25)
  expect(view.getByLabelText('Actual source')).toBe(video)
  view.rerender(<VideoPlayer {...input} active />)
  expect(playVideo).not.toHaveBeenCalled()
  expect(loadVideo).not.toHaveBeenCalled()
  expect(video.currentTime).toBe(2.25)
  view.unmount()
  expect(video.hasAttribute('src')).toBe(false)
})

it('changes only timeline scale while retaining the same media, playback time and selected shot', () => {
  const input = { ...props(), duration: 3, shots: [{ id: 'shot', index: 1, startSeconds: 0, endSeconds: 3, thumbnail: null }] }
  const view = render(<VideoPlayer {...input} />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  video.currentTime = 1.25
  loadVideo.mockClear()
  const range = view.getByRole('slider', { name: 'Timeline zoom' })
  fireEvent.change(range, { target: { value: '2' } })
  expect(input.onZoom).toHaveBeenLastCalledWith(2)
  view.rerender(<VideoPlayer {...input} zoom={2} />)
  expect(view.getByRole('button', { name: /^Video segment 1/u }).style.getPropertyValue('--video-shot-width')).toBe('288px')
  expect(view.getByLabelText('Actual source')).toBe(video)
  expect(video.currentTime).toBe(1.25)
  expect(input.onSeek).not.toHaveBeenCalled()
  expect(loadVideo).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: 'Zoom out timeline' }))
  expect(input.onZoom).toHaveBeenLastCalledWith(1.75)
  view.rerender(<VideoPlayer {...input} zoom={0.25} />)
  expect((view.getByRole('button', { name: 'Zoom out timeline' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(view.getByRole('button', { name: 'Zoom in timeline' }))
  expect(input.onZoom).toHaveBeenLastCalledWith(0.5)
  view.rerender(<VideoPlayer {...input} zoom={4} />)
  expect((view.getByRole('button', { name: 'Zoom in timeline' }) as HTMLButtonElement).disabled).toBe(true)
})

it('ignores a rejected play attempt after closing and reopening instead of reporting a stale media error', async () => {
  let rejectPlay: ((reason: Error) => void) | undefined
  playVideo.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectPlay = reject }))
  const input = props()
  const view = render(<VideoPlayer {...input} />)
  fireEvent.click(view.getByRole('button', { name: 'Play' }))
  view.rerender(<VideoPlayer {...input} active={false} />)
  view.rerender(<VideoPlayer {...input} active />)
  await act(async () => { rejectPlay?.(new Error('Playback paused during close')) })
  expect(view.queryByRole('alert')).toBeNull()
  playVideo.mockRejectedValueOnce(new Error('Decoder unavailable'))
  fireEvent.click(view.getByRole('button', { name: 'Play' }))
  await act(async () => { await Promise.resolve() })
  expect(view.getByRole('alert').textContent).toContain(en.unavailable)
})

it('replaces source media while retaining the active timeline and discarding the previous source clock and error', () => {
  const input = { ...props(), duration: 6, shots: [{ id: 'shot', index: 1, startSeconds: 0, endSeconds: 6, thumbnail: null }] }
  const view = render(<VideoPlayer {...input} />)
  const original = view.getByLabelText('Actual source') as HTMLVideoElement
  const playhead = view.getByRole('slider', { name: 'Playback position' })
  original.currentTime = 1.5
  fireEvent.timeUpdate(original)
  fireEvent.error(original)
  expect(playhead.getAttribute('aria-valuenow')).toBe('1.5')
  expect(view.getByRole('alert')).toBeTruthy()
  const next = { ...input, offset: 3, source: { ...input.source, id: brandString<SessionVideoSourceId>('second'),
    label: 'Second source', playbackUrl: '/api/session-video?id=second' } }
  view.rerender(<VideoPlayer {...next} />)
  const second = view.getByLabelText('Second source') as HTMLVideoElement
  expect(original.isConnected).toBe(false)
  expect(original.hasAttribute('src')).toBe(false)
  expect(second.getAttribute('src')).toBe(next.source.playbackUrl)
  expect(view.getByRole('slider', { name: 'Playback position' })).toBe(playhead)
  expect(playhead.getAttribute('aria-valuenow')).toBe('3')
  expect(view.queryByRole('alert')).toBeNull()
  second.currentTime = 1.25
  fireEvent.timeUpdate(second)
  expect(playhead.getAttribute('aria-valuenow')).toBe('4.25')
})

it('seeks immediately after metadata is available and stops an abandoned metadata seek', () => {
  const input = props()
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(1)
  const view = render(<VideoPlayer {...input} seekRequest={{ time: 1.75, revision: 1 }} />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  expect(video.currentTime).toBe(1.75)
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(0)
  view.rerender(<VideoPlayer {...input} seekRequest={{ time: 3, revision: 2 }} />)
  view.rerender(<VideoPlayer {...input} seekRequest={null} />)
  fireEvent.loadedMetadata(video)
  expect(video.currentTime).toBe(1.75)
})

it('does not create thumbnail media without an authorized playback URL', () => {
  const input = thumbnailProps()
  const created = vi.spyOn(document, 'createElement')
  const view = render(<VideoPlayer {...input} source={{ ...input.source, playbackUrl: null }} />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  expect(video.getAttribute('src')).toBe('')
  expect(created.mock.results.filter(result => result.value instanceof HTMLVideoElement)).toHaveLength(1)
  expect(view.getByRole('button', { name: /^Video segment 1/u }).style.getPropertyValue('--video-shot-thumbnail')).toBe('none')
})

it('publishes each decoded thumbnail at the shot midpoint without moving the visible player', async () => {
  vi.useFakeTimers()
  const input = thumbnailProps()
  const { view, capture, canvas, drawImage, encode } = thumbnailHarness(input)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  video.currentTime = 0.5
  expect(capture.muted).toBe(true)
  expect(capture.preload).toBe('auto')
  expect(capture.crossOrigin).toBe('anonymous')
  expect(capture.getAttribute('src')).toBe(input.source.playbackUrl)
  expect([canvas.width, canvas.height]).toEqual([120, 68])
  expect(vi.getTimerCount()).toBe(1)
  await mediaEvent(capture, 'loadedmetadata')
  expect(capture.currentTime).toBe(1)
  expect(drawImage).not.toHaveBeenCalled()
  await mediaEvent(capture, 'seeked')
  expect(drawImage).toHaveBeenLastCalledWith(capture, 0, 0, 120, 68)
  expect(encode).toHaveBeenCalledWith('image/jpeg', 0.65)
  expect(view.getByRole('button', { name: /^Video segment 1/u }).style.getPropertyValue('--video-shot-thumbnail'))
    .toContain('data:image/jpeg;base64,first')
  expect(view.getByRole('button', { name: /^Video segment 2/u }).style.getPropertyValue('--video-shot-thumbnail')).toBe('none')
  expect(capture.currentTime).toBe(3)
  await mediaEvent(capture, 'seeked')
  expect(drawImage).toHaveBeenCalledTimes(2)
  expect(view.getByRole('button', { name: /^Video segment 2/u }).style.getPropertyValue('--video-shot-thumbnail'))
    .toContain('data:image/jpeg;base64,next')
  expect(vi.getTimerCount()).toBe(0)
  expect(video.currentTime).toBe(0.5)
  fireEvent.click(view.getByRole('button', { name: /^Video segment 2/u }))
  expect(input.onSelectShot).toHaveBeenCalledWith('shot-2')
  expect(input.onSeek).toHaveBeenCalledWith(2)
  view.unmount()
  expect(capture.hasAttribute('src')).toBe(false)
  expect(pauseVideo.mock.instances).toContain(capture)
  expect(loadVideo.mock.instances).toContain(capture)
})

it('limits capture to the first 48 shots while retaining the remaining timeline shots', async () => {
  vi.useFakeTimers()
  const { view, capture, drawImage } = thumbnailHarness(thumbnailProps(49))
  await mediaEvent(capture, 'loadedmetadata')
  for (let index = 0; index < 48; index++) {
    expect(capture.currentTime).toBe(index * 2 + 1)
    await mediaEvent(capture, 'seeked')
  }
  expect(drawImage).toHaveBeenCalledTimes(48)
  expect(view.getByRole('button', { name: /^Video segment 48 /u }).style.getPropertyValue('--video-shot-thumbnail')).toContain('data:image/jpeg')
  expect(view.getByRole('button', { name: /^Video segment 49 /u }).style.getPropertyValue('--video-shot-thumbnail')).toBe('none')
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['error', 'timeout'] as const)('keeps playback usable when thumbnail metadata ends in %s', async (failure) => {
  vi.useFakeTimers()
  const { view, capture, drawImage } = thumbnailHarness()
  if (failure === 'error') await mediaEvent(capture, 'error')
  else await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  await mediaEvent(capture, 'loadedmetadata')
  expect(drawImage).not.toHaveBeenCalled()
  expect(view.queryByRole('alert')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  fireEvent.click(view.getByRole('button', { name: 'Play' }))
  expect(playVideo).toHaveBeenCalledOnce()
})

it('retains earlier thumbnails when decoding a later shot fails', async () => {
  vi.useFakeTimers()
  const { view, capture, drawImage } = thumbnailHarness()
  await mediaEvent(capture, 'loadedmetadata')
  await mediaEvent(capture, 'seeked')
  await mediaEvent(capture, 'error')
  await mediaEvent(capture, 'seeked')
  expect(drawImage).toHaveBeenCalledOnce()
  expect(view.getByRole('button', { name: /^Video segment 1/u }).style.getPropertyValue('--video-shot-thumbnail')).toContain('data:image/jpeg;base64,first')
  expect(view.getByRole('button', { name: /^Video segment 2/u }).style.getPropertyValue('--video-shot-thumbnail')).toBe('none')
  expect(view.queryByRole('alert')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['context', 'encoding'] as const)('keeps the timeline usable when canvas %s is unavailable', async (failure) => {
  vi.useFakeTimers()
  const { view, capture, drawImage, encode } = thumbnailHarness()
  if (failure === 'context') vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  else encode.mockReset().mockImplementation(() => { throw new DOMException('Canvas is tainted', 'SecurityError') })
  await mediaEvent(capture, 'loadedmetadata')
  await mediaEvent(capture, 'seeked')
  expect(drawImage).toHaveBeenCalledTimes(failure === 'context' ? 0 : 1)
  expect(view.getByRole('button', { name: /^Video segment 1/u }).style.getPropertyValue('--video-shot-thumbnail')).toBe('none')
  expect(view.queryByRole('alert')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['loadedmetadata', 'seeked'] as const)('cancels the pending thumbnail %s listener on unmount', async (pending) => {
  vi.useFakeTimers()
  const { view, capture, drawImage } = thumbnailHarness()
  if (pending === 'seeked') await mediaEvent(capture, 'loadedmetadata')
  expect(vi.getTimerCount()).toBe(1)
  view.unmount()
  await mediaEvent(capture, pending)
  expect(drawImage).not.toHaveBeenCalled()
  expect(capture.hasAttribute('src')).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('stops before seeking when unmount follows metadata before its continuation runs', async () => {
  vi.useFakeTimers()
  const { view, capture, drawImage } = thumbnailHarness()
  act(() => { capture.dispatchEvent(new Event('loadedmetadata')); view.unmount() })
  await act(async () => { await Promise.resolve() })
  expect(capture.currentTime).toBe(0)
  expect(drawImage).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('discards old source thumbnails and releases the capture resource when the source changes', async () => {
  vi.useFakeTimers()
  const input = thumbnailProps(1)
  const { view, capture } = thumbnailHarness(input)
  await mediaEvent(capture, 'loadedmetadata')
  await mediaEvent(capture, 'seeked')
  expect(view.getByRole('button', { name: /^Video segment 1/u }).style.getPropertyValue('--video-shot-thumbnail')).toContain('data:image/jpeg')
  view.rerender(<VideoPlayer {...input} source={{ ...input.source, playbackUrl: '/api/next' }}
    analysis={{ ...input.analysis, state: 'failed', issue: 'Analysis unavailable' }} />)
  expect(capture.hasAttribute('src')).toBe(false)
  expect(view.getByRole('button', { name: /^Video segment 1/u }).style.getPropertyValue('--video-shot-thumbnail')).toBe('none')
  expect(view.getByLabelText('Actual source').getAttribute('src')).toBe('/api/next')
})

it('does not restart a player hidden by a suspended parent', () => {
  const pending = new Promise<void>(() => {})
  function Wait({ blocked }: { blocked: boolean }) {
    if (blocked) throw pending
    return null
  }
  const input = props()
  const view = render(<Suspense fallback={<span>Loading</span>}><VideoPlayer {...input} /><Wait blocked={false} /></Suspense>)
  const play = view.getByRole('button', { name: 'Play' })
  fireEvent.error(view.getByLabelText('Actual source'))
  const retry = view.getByRole('button', { name: 'Retry' })
  view.rerender(<Suspense fallback={<span>Loading</span>}><VideoPlayer {...input} /><Wait blocked /></Suspense>)
  expect(view.getByText('Loading')).toBeTruthy()
  loadVideo.mockClear()
  fireEvent.click(retry)
  expect(loadVideo).not.toHaveBeenCalled()
  fireEvent.click(play)
  expect(playVideo).not.toHaveBeenCalled()
})

it('reports a user interaction when the viewer presses the picture or uses the keyboard on it', () => {
  const onUserInteract = vi.fn()
  const view = render(<VideoPlayer {...props()} onUserInteract={onUserInteract} />)
  const video = view.getByLabelText('Actual source')
  fireEvent.pointerDown(video)
  expect(onUserInteract).toHaveBeenCalledTimes(1)
  fireEvent.keyDown(video, { key: ' ' })
  expect(onUserInteract).toHaveBeenCalledTimes(2)
  fireEvent.seeking(video)
  expect(onUserInteract).toHaveBeenCalledTimes(3)
})

it('refreshes source evidence before retry and retains position for an unchanged seek identity', () => {
  const input = props(), onRetrySource = vi.fn()
  const view = render(<VideoPlayer {...input} onRetrySource={onRetrySource} seekRequest={{ time: 1, revision: 'advice/1' }} />)
  const video = view.getByLabelText('Actual source') as HTMLVideoElement
  Object.defineProperty(video, 'readyState', { configurable: true, value: 1 })
  fireEvent.loadedMetadata(video)
  expect(video.currentTime).toBe(1)
  video.currentTime = 1.5
  view.rerender(<VideoPlayer {...input} onRetrySource={onRetrySource} seekRequest={{ time: 1, revision: 'advice/1' }} />)
  expect(video.currentTime).toBe(1.5)
  fireEvent.error(video)
  fireEvent.click(view.getByRole('button', { name: 'Retry' }))
  expect(onRetrySource).toHaveBeenCalledOnce()
})
