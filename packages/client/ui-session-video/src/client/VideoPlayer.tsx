/** Native video playback and controls above the proportional shot timeline. */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  Button, DOCUMENT_ZOOM, IconPauseBarsOutlineRegular,
  IconPlayTriangleOutlineRegular, IconZoomInOutlineRegular, IconZoomOutOutlineRegular, Input, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { SessionVideoAnalysis } from '@deepseek-ai/dsh-session-video'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { VideoTimeline, type VideoTimelineShot } from './VideoTimeline.tsx'
import { videoClock } from './timeline.ts'
import { useVideoFrames } from './video-frames.ts'
import css from './VideoShelf.module.css'

/** Source and shot position for one recording player. */
export interface VideoPlayerProps extends PropsLocale<'sessionVideo'> {
  /** Pause playback and skip thumbnail work while the player is inactive. Defaults to active. */
  readonly active?: boolean
  /** Browser preload policy while the card is offscreen or awaiting provider playback. */
  readonly preload?: 'none' | 'metadata'
  /** Retain browser volume, seeking and fullscreen controls for inline deliveries. */
  readonly nativeControls?: boolean
  /** Report a user-started playback or seek so its owner can retain that media. */
  readonly onUserInteract?: () => void
  /** Report the source-local playhead for aligned version comparison. */
  readonly onTimeChange?: (time: number) => void
  /** Report media failures and successful metadata loading to the owning card. */
  readonly onPlaybackFailureChange?: (failed: boolean) => void
  /** Show play and progress with the filmstrip and zoom behind the segment selector. */
  readonly studio?: boolean
  /** Offer a user-defined start and end within the browser-measured duration. */
  readonly manualSegments?: boolean
  /** Report the current source's selector toggle, including an opening before analysis has found segments. */
  readonly onSegmentsOpenChange?: ((open: boolean) => void) | undefined
  readonly source: {
    readonly id: string
    readonly label: string
    readonly playbackUrl: string | null
    /** Original cloud URL shared by the remote source and its Host copy. */
    readonly remoteUrl?: string | null
  }
  readonly analysis: SessionVideoAnalysis | undefined
  readonly shots: readonly VideoTimelineShot[]
  readonly offset: number
  readonly duration: number
  readonly pixelsPerSecond: number
  /** Timeline-only scale multiplier; playback time remains unchanged. */
  readonly zoom: number
  readonly onZoom: (zoom: number) => void
  readonly selectedShot: string | null
  /** Equal request identities preserve playback across parent renders. */
  readonly seekRequest: { readonly time: number; readonly revision: number | string } | null
  readonly onSeek: (time: number) => void
  readonly onSelectShot: (id: string) => void
  /** Refresh the owning inventory before retrying a possibly replaced source. */
  readonly onRetrySource?: () => void
}

function initialPlayback(sourceId: string) {
  return { sourceId, time: 0, mediaDuration: 0, playing: false, failed: false }
}

const manualSegmentId = 'manual-segment'

/** Render one real media element; effects and controls use its mounted ref.
 * @param props - Selected authorized source, detected cuts and controlled timeline.
 * @returns Player, compact play control and filmstrip.
 */
export function VideoPlayer({ source, analysis, shots, offset, duration, pixelsPerSecond, selectedShot,
  seekRequest, onSeek, onSelectShot, onRetrySource, t, zoom, onZoom, active = true, preload = 'metadata', nativeControls = false, onUserInteract,
  onPlaybackFailureChange, onTimeChange, studio = false, manualSegments = false, onSegmentsOpenChange }: VideoPlayerProps) {
  const player = useRef<HTMLVideoElement>(null)
  const playAttempt = useRef(0)
  const playRequested = useRef(false)
  const segmentEnd = useRef<number | null>(null)
  const releasedSource = useRef<{ id: string; url: string | null; time: number; segmentEnd: number | null } | null>(null)
  const reportFailure = useRef(onPlaybackFailureChange)
  useEffect(() => { reportFailure.current = onPlaybackFailureChange }, [onPlaybackFailureChange])
  const [playback, setPlayback] = useState(() => initialPlayback(source.id))
  const current = playback.sourceId === source.id ? playback : initialPlayback(source.id)
  const { time, playing, failed } = current
  const updatePlayback = (update: Partial<Omit<typeof playback, 'sourceId'>>) => {
    setPlayback(previous => ({ ...(previous.sourceId === source.id ? previous : current), ...update }))
  }
  const play = useCallback((video: HTMLVideoElement, sourceId: string) => {
    const attempt = ++playAttempt.current
    void video.play().catch((_error: unknown) => {
      if (playAttempt.current !== attempt) return
      reportFailure.current?.(true)
      setPlayback(previous => ({ ...(previous.sourceId === sourceId ? previous : initialPlayback(sourceId)), failed: true }))
    })
  }, [])
  const [retry, setRetry] = useState(0)
  const seekTime = seekRequest?.time
  const seekRevision = seekRequest?.revision
  const [segmentSource, setSegmentSource] = useState<string | null>(null)
  const detailedTimelineOpen = segmentSource === source.id
  const [segment, setSegment] = useState<{ readonly sourceId: string; readonly start: string; readonly end: string | null } | null>(null)
  const segmentForSource = segment?.sourceId === source.id ? segment : null
  const startInput = segmentForSource?.start ?? '0'
  const endInput = segmentForSource?.end ?? (current.mediaDuration > 0 ? String(current.mediaDuration) : '')
  const start = startInput.trim() === '' ? NaN : Number(startInput)
  const end = endInput.trim() === '' ? NaN : Number(endInput)
  const segmentReady = current.mediaDuration > 0 && !failed
  const selectedRange = manualSegments && start >= 0 && start < end && end <= current.mediaDuration ? { start, end } : null
  useEffect(() => {
    if (active) return
    segmentEnd.current = null
    playRequested.current = false
    playAttempt.current++
    player.current?.pause()
  }, [active])
  useEffect(() => {
    // This unconditional video is mounted before React commits its effect.
    const video = player.current as HTMLVideoElement
    const previous = releasedSource.current
    // Detection can replace the cloud URL with a Host copy while the first play is still pending.
    const resume = playRequested.current && previous !== null && previous.id === source.id
      && previous.url !== null && previous.url === source.remoteUrl
      && source.playbackUrl !== null && source.playbackUrl !== previous.url
    if (!resume) playRequested.current = false
    video.src = source.playbackUrl ?? ''
    video.load()
    if (resume) {
      segmentEnd.current = previous.segmentEnd
      if (previous.time > 0) video.currentTime = previous.time
      play(video, source.id)
    }
    return () => {
      releasedSource.current = { id: source.id, url: source.playbackUrl, time: video.currentTime, segmentEnd: segmentEnd.current }
      segmentEnd.current = null
      playAttempt.current++
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [source.id, source.playbackUrl, source.remoteUrl, retry, play])
  useEffect(() => {
    const video = player.current
    if (!video || seekTime === undefined) return
    const seek = () => { video.currentTime = seekTime }
    if (video.readyState >= 1) seek()
    else video.addEventListener('loadedmetadata', seek, { once: true })
    return () => { video.removeEventListener('loadedmetadata', seek) }
  }, [source.id, source.playbackUrl, seekTime, seekRevision])
  const frames = useVideoFrames(active && (!studio || detailedTimelineOpen), source.playbackUrl,
    analysis?.state === 'ready' ? analysis.shots : undefined)
  const timelineShots = manualSegments
    ? selectedRange === null ? [] : [{ id: manualSegmentId, index: 1,
      startSeconds: selectedRange.start, endSeconds: selectedRange.end, thumbnail: null }]
    : shots.map(shot => ({ ...shot, thumbnail: frames[shot.id] ?? shot.thumbnail }))
  const seekFromControl = useCallback((nextTime: number) => {
    segmentEnd.current = null
    onSeek(nextTime)
  }, [onSeek])
  const playButton = <Button className={css.play} aria-label={t(playing ? 'pause' : 'play')} onClick={() => {
    onUserInteract?.()
    const video = player.current
    if (video === null) return
    segmentEnd.current = null
    playRequested.current = video.paused
    if (video.paused) play(video, source.id)
    else {
      playAttempt.current++
      video.pause()
    }
  }}>{playing ? <IconPauseBarsOutlineRegular /> : <IconPlayTriangleOutlineRegular />}</Button>
  const zoomControls = <div className={css.zoom} data-muse-video-zoom role="group" aria-label={t('zoomControls')}>
    <Tooltip label={t('zoomOut')} portal>
      <span><Button size="sm" aria-label={t('zoomOut')} disabled={zoom <= DOCUMENT_ZOOM.minimum}
        onClick={() => { onZoom(Math.max(DOCUMENT_ZOOM.minimum, zoom - DOCUMENT_ZOOM.step)) }}><IconZoomOutOutlineRegular /></Button></span>
    </Tooltip>
    <input type="range" aria-label={t('zoomControls')} aria-valuetext={t('zoomValue', { percent: Math.round(zoom * 100) })}
      min={DOCUMENT_ZOOM.minimum} max={DOCUMENT_ZOOM.maximum} step={DOCUMENT_ZOOM.step} value={zoom}
      onChange={(event) => { onZoom(event.currentTarget.valueAsNumber) }} />
    <Tooltip label={t('zoomIn')} portal>
      <span><Button size="sm" aria-label={t('zoomIn')} disabled={zoom >= DOCUMENT_ZOOM.maximum}
        onClick={() => { onZoom(Math.min(DOCUMENT_ZOOM.maximum, zoom + DOCUMENT_ZOOM.step)) }}><IconZoomInOutlineRegular /></Button></span>
    </Tooltip>
  </div>
  const timeline = <VideoTimeline shots={timelineShots}
    currentTime={offset + time} selectedShotId={manualSegments ? manualSegmentId : selectedShot}
    duration={manualSegments ? current.mediaDuration : duration} pixelsPerSecond={pixelsPerSecond * zoom}
    onSeek={seekFromControl} onSelectShot={onSelectShot} labels={{ timeline: t('timeline'), playhead: t('playhead'),
      shot: (index, start, end) => t('shot', { index, start: start.toFixed(2), end: end.toFixed(2) }) }} />
  const mediaDuration = current.mediaDuration || duration
  const playbackProgress = Math.min(time, mediaDuration)
  const progressStyle: CSSProperties & { '--video-playback-progress': string } = {
    '--video-playback-progress': `${mediaDuration > 0 ? playbackProgress / mediaDuration * 100 : 0}%`,
  }
  return <>
    <div className={css.picture}>
      <video key={source.id} ref={player} controls={nativeControls} playsInline preload={preload}
        aria-label={source.label} data-muse-shelf-video
        onPointerDown={() => { onUserInteract?.() }} onKeyDown={() => { onUserInteract?.() }}
        onLoadedMetadata={(event) => {
          const video = event.currentTarget
          onPlaybackFailureChange?.(false)
          updatePlayback({ failed: false, playing: !video.paused, time: video.currentTime,
            mediaDuration: Number.isFinite(video.duration) ? video.duration : 0 })
        }}
        onTimeUpdate={(event) => {
          const video = event.currentTarget
          const stopAt = segmentEnd.current
          if (stopAt !== null && video.currentTime >= stopAt) {
            segmentEnd.current = null
            playRequested.current = false
            playAttempt.current++
            video.pause()
            if (video.currentTime > stopAt) video.currentTime = stopAt
          }
          updatePlayback({ time: video.currentTime }); onTimeChange?.(video.currentTime)
        }}
        onPlay={(event) => {
          if (nativeControls && !event.currentTarget.paused) playRequested.current = true
          onUserInteract?.()
          updatePlayback({ playing: true })
        }}
        onSeeking={() => { onUserInteract?.() }}
        onPause={(event) => {
          const video = event.currentTarget
          if (nativeControls && video.paused && video.readyState >= HTMLMediaElement.HAVE_METADATA) playRequested.current = false
          updatePlayback({ playing: !video.paused })
        }}
        onEnded={() => { playRequested.current = false; segmentEnd.current = null }}
        onError={() => { segmentEnd.current = null; onPlaybackFailureChange?.(true); updatePlayback({ failed: true }) }} />
      {failed && <div className={css.mediaError} role="alert">{t('unavailable')} <Button size="sm" onClick={() => {
        onRetrySource?.(); setRetry(value => value + 1)
      }}>{t('retry')}</Button></div>}
    </div>
    {!studio ? <>
      <div className={css.controls} data-muse-video-controls>{playButton}{zoomControls}</div>
      {shots.length > 0 && timeline}
    </> : <>
      <div className={css.studioControls} data-muse-video-controls>
        {playButton}
        <span className={css.clock} aria-hidden="true">{videoClock(playbackProgress)} / {videoClock(mediaDuration)}</span>
        <input className={css.scrubber} style={progressStyle} type="range" aria-label={t('playhead')}
          aria-valuetext={videoClock(playbackProgress)} min={0} max={mediaDuration} step="any" disabled={mediaDuration <= 0}
          value={playbackProgress} onChange={(event) => {
            onUserInteract?.()
            seekFromControl(event.currentTarget.valueAsNumber)
          }} />
      </div>
      {(manualSegments || shots.length > 0 || onSegmentsOpenChange !== undefined) && <details
        key={source.id} className={css.detailedTimeline} open={detailedTimelineOpen} onToggle={(event) => {
          const open = event.currentTarget.open
          if (open === detailedTimelineOpen) return
          setSegmentSource(open ? source.id : null)
          onSegmentsOpenChange?.(open)
        }}>
        <summary>{t(manualSegments || onSegmentsOpenChange !== undefined ? 'chooseSegment' : 'timeline')}</summary>
        {detailedTimelineOpen && manualSegments && <div className={css.manualSegments}>
          <label>{t('segmentStart')}
            <Input className={css.segmentInput} type="number" min={0} max={current.mediaDuration} step="any" value={startInput}
              disabled={!segmentReady} onChange={(event) => {
                setSegment({ sourceId: source.id, start: event.currentTarget.value, end: segmentForSource?.end ?? null })
              }} />
          </label>
          <label>{t('segmentEnd')}
            <Input className={css.segmentInput} type="number" min={0} max={current.mediaDuration} step="any" value={endInput}
              disabled={!segmentReady} onChange={(event) => {
                setSegment({ sourceId: source.id, start: startInput, end: event.currentTarget.value })
              }} />
          </label>
          <Button size="sm" disabled={!active || !segmentReady || selectedRange === null} onClick={selectedRange === null ? undefined : (() => {
            const video = player.current as HTMLVideoElement
            onUserInteract?.()
            segmentEnd.current = selectedRange.end
            video.currentTime = selectedRange.start
            updatePlayback({ time: selectedRange.start })
            playRequested.current = true
            play(video, source.id)
          })}>{t('playSegment')}</Button>
          {segmentReady && selectedRange === null && <span className={css.segmentError} role="status">{t('segmentInvalid')}</span>}
        </div>}
        {detailedTimelineOpen && (manualSegments ? current.mediaDuration > 0 : shots.length > 0) && <>
          <div className={css.detailControls}>{zoomControls}</div>
          {timeline}
        </>}
      </details>}
    </>}
  </>
}
