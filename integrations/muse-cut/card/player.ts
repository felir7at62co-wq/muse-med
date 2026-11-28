/**
 * The preview of an episode. It plays the segments one after the other from their video files and answers the
 * timeline the way a player does: seek, play, pause, toggle, the current frame, and the events `frameupdate`, `play`,
 * `pause` and `ended`. Muse code; it replaces the Remotion player of the upstream editor.
 *
 * @module
 */
import { FPS } from './episode.ts'
import type { PlayedSegment } from './episode.ts'

type Listener = (event: { detail: { frame: number } }) => void

/** Plays an episode as its list of segments. */
export class SequencePlayer {
  /** The element that holds the picture; the timeline listens on it for media events. */
  readonly node: HTMLDivElement = document.createElement('div')
  readonly #video: HTMLVideoElement = document.createElement('video')
  readonly #listeners = new Map<string, Set<Listener>>()
  #segments: readonly PlayedSegment[] = []
  #index = 0
  #ms = 0
  #playing = false
  #request = 0

  constructor() {
    this.node.style.cssText = 'position:absolute;inset:0'
    this.#video.playsInline = true
    this.#video.preload = 'auto'
    this.#video.style.cssText = 'width:100%;height:100%;object-fit:cover;background:#000'
    this.node.append(this.#video)
  }

  /**
   * Replace the segments to play. The place in the episode stays.
   * @param segments - The segments, with the file and the start of each.
   */
  setSegments(segments: readonly PlayedSegment[]): void {
    this.#segments = segments
    this.#show(this.#segmentAt(this.#ms), this.#ms)
  }

  #segmentAt(ms: number): number {
    let found = 0
    this.#segments.forEach((segment, index) => { if (segment.fromMs <= ms) found = index })
    return found
  }

  #show(index: number, ms: number): void {
    const segment = this.#segments[index]
    if (segment === undefined) return
    this.#index = index
    const at = (segment.srcFromMs + Math.max(0, ms - segment.fromMs)) / 1000
    if (this.#video.dataset.src !== segment.src) {
      this.#video.dataset.src = segment.src
      this.#video.src = segment.src
    }
    if (this.#video.readyState >= 1) this.#video.currentTime = at
    else this.#video.addEventListener('loadedmetadata', () => { this.#video.currentTime = at }, { once: true })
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
    this.#ms = Math.max(0, frame * 1000 / FPS)
    this.#show(this.#segmentAt(this.#ms), this.#ms)
    this.#emit('frameupdate')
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
    void this.#video.play().catch(() => undefined)
    this.#emit('play')
    this.#request = requestAnimationFrame(() => { this.#tick() })
  }

  /** Stop playing and stay where it is. */
  pause(): void {
    if (!this.#playing) return
    this.#playing = false
    cancelAnimationFrame(this.#request)
    this.#video.pause()
    this.#emit('pause')
  }

  /** Play, or pause when it is playing. */
  toggle(): void {
    if (this.#playing) this.pause()
    else this.play()
  }

  #tick(): void {
    if (!this.#playing) return
    const segment = this.#segments[this.#index]
    if (segment !== undefined) {
      const ms = segment.fromMs + this.#video.currentTime * 1000 - segment.srcFromMs
      if (ms >= segment.fromMs + segment.ms - 30) {
        const next = this.#segments[this.#index + 1]
        if (next === undefined) {
          this.#ms = segment.fromMs + segment.ms
          this.#playing = false
          this.#video.pause()
          this.#emit('frameupdate')
          this.#emit('ended')
          return
        }
        this.#ms = next.fromMs
        const goesOn = next.src === segment.src && next.srcFromMs === segment.srcFromMs + segment.ms
        if (goesOn) this.#index += 1
        else {
          this.#show(this.#index + 1, next.fromMs)
          void this.#video.play().catch(() => undefined)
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

  /** Stop and let go of the video. */
  destroy(): void {
    this.pause()
    this.#video.removeAttribute('src')
    this.#video.load()
    this.node.remove()
  }
}
