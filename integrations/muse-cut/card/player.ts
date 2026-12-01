/**
 * The preview of an episode. It plays the segments one after the other from their video files, shows a transition
 * between two segments as an approximation made with CSS, and answers the timeline the way a player does: seek, play,
 * pause, toggle, the current frame, and the events `frameupdate`, `play`, `pause` and `ended`. Muse code; it replaces
 * the Remotion player of the upstream editor.
 *
 * A transition is centred on the seam between two segments: for half its length before the seam the next segment is
 * already playing on top of the one that ends, and for half after it the one that ended is still under. The preview
 * shows the effect while playing; while paused or after a seek it shows the picture of the segment under the playhead.
 *
 * @module
 */
import { FPS } from './episode.ts'
import type { PlayedSegment } from './episode.ts'
import { FREEZE_MS } from './effects.ts'
import { lookAt } from './transitions.ts'

type Listener = (event: { detail: { frame: number; width?: number; height?: number } }) => void

function makeVideo(): HTMLVideoElement {
  const video = document.createElement('video')
  video.playsInline = true
  video.preload = 'auto'
  video.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:#000'
  return video
}

/** Plays an episode as its list of segments. */
export class SequencePlayer {
  /** The element that holds the picture; the timeline listens on it for media events. */
  readonly node: HTMLDivElement = document.createElement('div')
  #main = makeVideo()
  #next = makeVideo()
  readonly #listeners = new Map<string, Set<Listener>>()
  #segments: readonly PlayedSegment[] = []
  #index = 0
  #ms = 0
  #playing = false
  #request = 0
  /** The seam being played over, when a transition is on. */
  #over: { readonly to: number; readonly start: number; readonly ms: number; readonly xfade: string } | undefined
  /** A freeze holding its frame: the timeline time and the wall clock when the hold began. */
  #hold: { readonly ms: number; readonly wall: number } | undefined

  constructor() {
    for (const video of [this.#main, this.#next]) {
      video.addEventListener('loadedmetadata', () => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          for (const listener of [...(this.#listeners.get('resize') ?? [])]) listener({ detail: { frame: this.getCurrentFrame(), width: video.videoWidth, height: video.videoHeight } })
        }
      })
    }
    this.node.style.cssText = 'position:absolute;inset:0;overflow:hidden;background:#000'
    this.#next.style.display = 'none'
    this.node.append(this.#main, this.#next)
  }

  /**
   * Replace the segments to play. The place in the episode stays.
   * @param segments - The segments, with the file, the start of each and the transition into it.
   */
  setSegments(segments: readonly PlayedSegment[]): void {
    this.#segments = segments
    this.#endOver()
    this.#show(this.#segmentAt(this.#ms), this.#ms)
  }

  #segmentAt(ms: number): number {
    let found = 0
    this.#segments.forEach((segment, index) => { if (segment.fromMs <= ms) found = index })
    return found
  }

  #load(video: HTMLVideoElement, src: string, at: number): void {
    // A placeholder has no file: the picture is empty and the time runs on the wall clock (see #show).
    if (src === '') { delete video.dataset['src']; video.removeAttribute('src'); video.load(); return }
    if (video.dataset['src'] !== src) {
      video.dataset['src'] = src
      video.src = src
    }
    if (video.readyState >= 1) video.currentTime = at
    else video.addEventListener('loadedmetadata', () => { video.currentTime = at }, { once: true })
  }

  #show(index: number, ms: number): void {
    const segment = this.#segments[index]
    if (segment === undefined) return
    this.#index = index
    this.#hold = undefined
    const rate = segment.rate ?? 1
    this.#main.playbackRate = rate
    this.#load(this.#main, segment.src, (segment.srcFromMs + Math.max(0, Math.min(ms, freezeAt(segment)) - segment.fromMs) * rate) / 1000)
    // A placeholder segment plays as a held frame, on the wall clock, so the episode goes on through it.
    if (segment.src === '') this.#hold = { ms, wall: performance.now() }
  }

  #emit(type: string): void {
    const event = { detail: { frame: this.getCurrentFrame() } }
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener(event)
  }

  /**
   * Go to a frame of the episode.
   * @param frame - The frame, at 30 per second.
   */
  seekTo(frame: number): void {
    this.#endOver()
    this.#hold = undefined
    this.#ms = Math.max(0, frame * 1000 / FPS)
    this.#show(this.#segmentAt(this.#ms), this.#ms)
    this.#emit('frameupdate')
  }

  /**
   * Show a frame without moving the place in the episode, for the preview line that follows the pointer over the timeline; while the
   * preview plays it shows nothing else.
   * @param frame - The frame to show, at 30 per second; null shows the place in the episode again.
   */
  peek(frame: number | null): void {
    if (this.#playing) return
    this.#endOver()
    const ms = frame === null ? this.#ms : Math.max(0, frame * 1000 / FPS)
    this.#show(this.#segmentAt(ms), ms)
  }

  /** The frame the preview shows. */
  getCurrentFrame(): number {
    return Math.round(this.#ms * FPS / 1000)
  }

  /** Whether the preview is playing. */
  isPlaying(): boolean {
    return this.#playing
  }

  /** The element the timeline listens on. */
  getContainerNode(): EventTarget {
    return this.node
  }

  /** Start playing, from the start when the end was reached. */
  play(): void {
    const last = this.#segments.at(-1)
    if (last !== undefined && this.#ms >= last.fromMs + last.ms - 50) this.seekTo(0)
    this.#playing = true
    if (this.#hold === undefined) void this.#main.play().catch(() => undefined)
    else this.#hold = { ms: this.#ms, wall: performance.now() }
    this.#emit('play')
    this.#request = requestAnimationFrame(() => { this.#tick() })
  }

  /** Stop playing and stay where it is. */
  pause(): void {
    if (!this.#playing) return
    this.#playing = false
    cancelAnimationFrame(this.#request)
    this.#main.pause()
    this.#next.pause()
    this.#emit('pause')
  }

  /** Play, or pause when it is playing. */
  toggle(): void {
    if (this.#playing) this.pause()
    else this.play()
  }

  #endOver(): void {
    this.#over = undefined
    this.#next.pause()
    this.#next.style.display = 'none'
    for (const video of [this.#main, this.#next]) { video.style.cssText = video.style.cssText.replace(/(?:opacity|clip-path|transform):[^;]*;?/gu, ''); video.volume = 1 }
    this.node.style.background = '#000'
  }

  #startOver(toIndex: number, start: number, ms: number, xfade: string): void {
    const incoming = this.#segments[toIndex]
    if (incoming === undefined) return
    this.#over = { to: toIndex, start, ms, xfade }
    // The incoming segment starts half a transition early, as far as its file reaches back.
    const back = Math.max(0, incoming.srcFromMs - ms / 2)
    this.#load(this.#next, incoming.src, back / 1000)
    this.#next.style.display = ''
    // A file that does not reach back far enough waits, so that it is not ahead of the timeline.
    const lead = ms / 2 - incoming.srcFromMs
    if (lead > 0) setTimeout(() => { if (this.#over?.to === toIndex) void this.#next.play().catch(() => undefined) }, lead)
    else void this.#next.play().catch(() => undefined)
  }

  #applyOver(over: { readonly start: number; readonly ms: number; readonly xfade: string }, ms: number): void {
    const progress = (ms - over.start) / over.ms
    const look = lookAt(over.xfade, progress)
    const apply = (video: HTMLVideoElement, style: Readonly<Record<string, string>>): void => {
      video.style.opacity = style['opacity'] ?? '1'
      video.style.clipPath = style['clipPath'] ?? ''
      video.style.transform = style['transform'] ?? ''
    }
    apply(this.#main, look.outgoing)
    apply(this.#next, look.incoming)
    this.#main.volume = Math.min(1, Math.max(0, 1 - progress))
    this.#next.volume = Math.min(1, Math.max(0, progress))
    if (look.backdrop !== undefined) this.node.style.background = look.backdrop
  }

  #finishOver(): void {
    const over = this.#over
    if (over === undefined) return
    const spare = this.#main
    this.#main = this.#next
    this.#next = spare
    this.#index = over.to
    this.#endOver()
  }

  #tick(): void {
    if (!this.#playing) return
    const segment = this.#segments[this.#index]
    if (segment !== undefined && this.#hold === undefined && this.#over === undefined && segment.effects?.includes('freeze') === true) {
      const at = segment.fromMs + (this.#main.currentTime * 1000 - segment.srcFromMs) / (segment.rate ?? 1)
      if (at >= freezeAt(segment)) {
        this.#main.pause()
        this.#hold = { ms: at, wall: performance.now() }
      }
    }
    if (segment !== undefined) {
      const ms = this.#hold === undefined
        ? segment.fromMs + (this.#main.currentTime * 1000 - segment.srcFromMs) / (segment.rate ?? 1)
        : this.#hold.ms + performance.now() - this.#hold.wall
      const next = this.#segments[this.#index + 1]
      const wanted = next?.transition
      if (this.#over !== undefined) {
        this.#ms = Math.max(0, ms)
        this.#applyOver(this.#over, this.#ms)
        if (this.#ms >= this.#over.start + this.#over.ms) this.#finishOver()
      } else if (next !== undefined && wanted !== undefined && ms >= next.fromMs - wanted.ms / 2) {
        this.#startOver(this.#index + 1, next.fromMs - wanted.ms / 2, wanted.ms, wanted.xfade)
        this.#ms = Math.max(0, ms)
      } else if (ms >= segment.fromMs + segment.ms - 30) {
        if (next === undefined) {
          this.#ms = segment.fromMs + segment.ms
          this.#playing = false
          this.#main.pause()
          this.#emit('frameupdate')
          this.#emit('ended')
          return
        }
        this.#ms = next.fromMs
        const goesOn = this.#hold === undefined && next.src === segment.src && (next.rate ?? 1) === (segment.rate ?? 1) && next.effects === undefined
          && Math.abs(next.srcFromMs - (segment.srcFromMs + segment.ms * (segment.rate ?? 1))) < 1
        if (goesOn) this.#index += 1
        else {
          this.#show(this.#index + 1, next.fromMs)
          void this.#main.play().catch(() => undefined)
        }
      } else this.#ms = Math.max(0, ms)
    }
    this.#emit('frameupdate')
    this.#request = requestAnimationFrame(() => { this.#tick() })
  }

  /**
   * Listen to the player's events.
   * @param type - `frameupdate`, `play`, `pause` or `ended`.
   * @param listener - Called with the current frame in `detail.frame`.
   */
  addEventListener(type: string, listener: Listener): void {
    const set = this.#listeners.get(type) ?? new Set()
    set.add(listener)
    this.#listeners.set(type, set)
  }

  /**
   * Stop listening.
   * @param type - The event type.
   * @param listener - The listener that was added.
   */
  removeEventListener(type: string, listener: Listener): void {
    this.#listeners.get(type)?.delete(listener)
  }

  /** Stop and let go of the videos. */
  destroy(): void {
    this.pause()
    for (const video of [this.#main, this.#next]) { video.removeAttribute('src'); video.load() }
    this.node.remove()
  }
}

/** Where a segment's freeze begins on the timeline; its end when it has none. */
function freezeAt(segment: PlayedSegment): number {
  return segment.effects?.includes('freeze') === true ? segment.fromMs + Math.max(0, segment.ms - FREEZE_MS) : segment.fromMs + segment.ms
}
