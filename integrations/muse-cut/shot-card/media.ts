// The pictures the card draws: a strip of frames of each file, made by the host (/api/muse-cut/filmstrip), else one frame taken
// from the video itself. A source is the address the card plays.

interface Strip { readonly image: HTMLImageElement; readonly count: number; readonly intervalMs: number; readonly tileW: number; readonly tileH: number }
interface PreviewHost { previewable(src: string): boolean; filmstrip(src: string): string }

const strips = new Map<string, Strip | 'loading' | 'failed'>()
const stills = new Map<string, HTMLCanvasElement | 'loading' | 'failed'>()
const lengths = new Map<string, number>()
const draws: (() => void)[] = []
let queued = false

/** Draw again whenever more pictures can be drawn. */
export const onPictures = (draw: () => void): void => { draws.push(draw) }
function arrived(): void {
  if (queued) return
  queued = true
  requestAnimationFrame(() => { queued = false; for (const draw of draws) draw() })
}

const previewHost = (): PreviewHost | undefined => (window as { museClipPreview?: PreviewHost }).museClipPreview

export const urlOf = (source: string): string => source
/** The length of a file, when the episode names it. */
export const mediaLength = (source: string): number => lengths.get(source) ?? 0
export function setLength(source: string, ms: number): void { if (source !== '' && ms > 0) lengths.set(source, ms) }

// The host's strips (muse-cut-preview.ts `stripPlan`): frames 64 pixels high, about as far apart as a frame is wide at its zoom.
const TILE_HEIGHT = 64, DISPLAY_HEIGHT = 31, USUAL_PIXELS_PER_SECOND = 40, MIN_INTERVAL_MS = 300, MAX_INTERVAL_MS = 1500, MAX_TILES = 1500, MAX_STRIP_WIDTH = 60_000
function intervalOf(durationMs: number, aspect: number): number {
  const wanted = Math.round(DISPLAY_HEIGHT * aspect / USUAL_PIXELS_PER_SECOND * 1000)
  const most = Math.max(1, Math.min(MAX_TILES, Math.floor(MAX_STRIP_WIDTH / Math.max(1, TILE_HEIGHT * aspect))))
  return Math.max(Math.min(Math.max(wanted, MIN_INTERVAL_MS), MAX_INTERVAL_MS), Math.ceil(durationMs / most))
}

/** Start fetching the pictures of a file. */
export function want(source: string): void {
  if (source === '' || strips.has(source) || stills.has(source)) return
  const host = previewHost()
  if (host?.previewable(source) !== true) { still(source); return }
  strips.set(source, 'loading')
  const image = new Image()
  image.decoding = 'async'
  image.onload = () => {
    const tileH = image.naturalHeight
    const width = (aspect: number): number => 2 * Math.round(tileH * aspect / 2)
    const aspect = [9 / 16, 3 / 4, 1, 4 / 3, 16 / 9].find(candidate => width(candidate) > 0 && image.naturalWidth % width(candidate) === 0) ?? 9 / 16
    const tileW = width(aspect)
    strips.set(source, { image, count: Math.max(1, Math.round(image.naturalWidth / tileW)), intervalMs: intervalOf(mediaLength(source), aspect), tileW, tileH })
    arrived()
  }
  image.onerror = () => { strips.set(source, 'failed'); still(source) }
  image.src = host.filmstrip(source)
}

/** One frame of a file the host makes no strip for, taken from the video. */
function still(source: string): void {
  if (stills.has(source)) return
  stills.set(source, 'loading')
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.crossOrigin = 'use-credentials'
  const fail = (): void => { stills.set(source, 'failed'); video.removeAttribute('src'); video.load() }
  video.onerror = fail
  video.onloadedmetadata = () => { video.currentTime = Math.min(0.12, Math.max(0, video.duration - 0.05)) }
  video.onseeked = () => {
    const canvas = document.createElement('canvas')
    canvas.width = 144
    canvas.height = 256
    const context = canvas.getContext('2d')
    if (context === null) { fail(); return }
    const scale = Math.max(canvas.width / Math.max(1, video.videoWidth), canvas.height / Math.max(1, video.videoHeight))
    const sw = canvas.width / scale, sh = canvas.height / scale
    try {
      context.drawImage(video, (video.videoWidth - sw) / 2, (video.videoHeight - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height)
    } catch { fail(); return }
    stills.set(source, canvas)
    video.removeAttribute('src')
    video.load()
    arrived()
  }
  video.src = source
}

/** Draw the frame of a source near `ms`, inside `lo`-`hi`, cropped to fill the box. */
export function drawFrame(context: CanvasRenderingContext2D, source: string, ms: number, lo: number, hi: number, x: number, y: number, width: number, height: number): void {
  want(source)
  const strip = strips.get(source)
  if (strip !== undefined && typeof strip !== 'string') {
    const step = strip.intervalMs
    const last = strip.count - 1
    const first = Math.ceil((lo + 1) / step), end = Math.floor((hi - 20) / step)
    const near = Math.round(ms / step)
    const index = Math.max(0, Math.min(last, first <= end ? Math.max(first, Math.min(end, near)) : near))
    const scale = Math.max(width / strip.tileW, height / strip.tileH)
    const sw = width / scale, sh = height / scale
    context.drawImage(strip.image, index * strip.tileW + (strip.tileW - sw) / 2, (strip.tileH - sh) / 2, sw, sh, x, y, width, height)
    return
  }
  const frame = stills.get(source)
  if (frame === undefined || typeof frame === 'string') return
  const scale = Math.max(width / frame.width, height / frame.height)
  const sw = width / scale, sh = height / scale
  context.drawImage(frame, (frame.width - sw) / 2, (frame.height - sh) / 2, sw, sh, x, y, width, height)
}

/** One frame on its own canvas: posters, chips, the picture that flies to the message box. */
export function poster(source: string, lo: number, hi: number, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  const ratio = Math.min(2, window.devicePixelRatio || 1)
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  const context = canvas.getContext('2d')
  if (context !== null) drawFrame(context, source, lo + 120, lo, hi, 0, 0, canvas.width, canvas.height)
  return canvas
}
