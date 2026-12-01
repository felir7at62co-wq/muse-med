/**
 * The music and sound effects of the preview: one audio element per clip on the music and sound-effect tracks, started, stopped and
 * moved to follow the picture's clock. The export mixes the same clips with ffmpeg; this only lets the person hear them.
 *
 * @module
 */

/** A clip of the music or sound-effect track, as the preview plays it. */
export interface MixClip {
  readonly id: string
  /** The address the card plays it from. */
  readonly src: string
  readonly startMs: number
  readonly ms: number
  readonly srcInMs: number
  readonly volume: number
}

/** How far an element may drift from the picture before it is moved back, in milliseconds. */
const DRIFT_MS = 250

/** Plays the clips of the music and sound-effect tracks alongside the picture. */
export class SoundMix {
  readonly #elements = new Map<string, HTMLAudioElement>()
  #clips: readonly MixClip[] = []

  /**
   * Replace the clips; elements of clips that are gone are stopped and dropped.
   * @param clips - Every clip of both tracks.
   */
  setClips(clips: readonly MixClip[]): void {
    this.#clips = clips
    const ids = new Set(clips.map(clip => clip.id))
    for (const [id, element] of this.#elements) {
      if (ids.has(id)) continue
      element.pause()
      element.removeAttribute('src')
      this.#elements.delete(id)
    }
  }

  /**
   * Follow the picture: clips under the playhead play from the right place, the others are paused.
   * @param ms - The time of the picture on the timeline.
   * @param playing - Whether the picture plays.
   */
  follow(ms: number, playing: boolean): void {
    for (const clip of this.#clips) {
      const inside = ms >= clip.startMs && ms < clip.startMs + clip.ms
      const element = this.#elements.get(clip.id)
      if (!inside || !playing) { element?.pause(); continue }
      const audio = element ?? this.#create(clip)
      if (audio.dataset['src'] !== clip.src) { audio.dataset['src'] = clip.src; audio.src = clip.src }
      audio.volume = Math.min(1, Math.max(0, clip.volume))
      const wanted = (clip.srcInMs + ms - clip.startMs) / 1000
      if (Math.abs(audio.currentTime - wanted) * 1000 > DRIFT_MS) audio.currentTime = wanted
      if (audio.paused) void audio.play().catch(() => undefined)
    }
  }

  /** Stop every clip. */
  pause(): void {
    for (const element of this.#elements.values()) element.pause()
  }

  /** Stop and release every element. */
  destroy(): void {
    for (const element of this.#elements.values()) { element.pause(); element.removeAttribute('src'); element.load() }
    this.#elements.clear()
  }

  #create(clip: MixClip): HTMLAudioElement {
    const audio = new Audio()
    audio.preload = 'auto'
    this.#elements.set(clip.id, audio)
    return audio
  }
}
