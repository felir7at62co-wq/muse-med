// The big picture: the cut under the playhead, one version of a shot, or two versions side by side.
import { chosen, cut, onChange, onEdit, placed, placedAt, numberOf, refresh, state, takeRange, total, urlOf, version } from './state.ts'
import type { Placed } from './state.ts'
import type { Clip } from '../src/cut.ts'
import { $, SHAPE, clock, happened, icon, play as animate, say, still as noMotion } from './util.ts'

const pic = $('pic'), old = $('old'), view = $('view'), shelf = $('shelf')

// ── the cut: two video elements, the next shot always decoded in the one behind ──
class Screen {
  readonly el: HTMLVideoElement
  source = ''
  token = 0
  ready = false
  constructor(el: HTMLVideoElement) { this.el = el }

  /** Whether this frame is already on screen, so that playback can start without a seek. */
  shows(clip: Clip, ms: number): boolean {
    return this.source === clip.source && this.el.readyState >= 2 && !this.el.seeking && Math.abs(this.el.currentTime - (ms + 1) / 1000) < 0.003
  }

  level(clip: Clip): void {
    this.el.volume = Math.min(1, clip.volume)
    this.el.muted = clip.volume === 0
  }

  /** Show one frame. Resolves to false when a later call replaced this one. */
  async cue(clip: Clip, ms: number): Promise<boolean> {
    const token = ++this.token
    this.ready = false
    this.level(clip)
    if (this.source !== clip.source) {
      this.source = clip.source
      this.el.src = urlOf(clip.source)
    }
    if (this.el.readyState < 1) await happened(this.el, 'loadedmetadata')
    if (token !== this.token) return false
    const target = Math.max(0, Math.min((ms + 1) / 1000, Math.max(0, this.el.duration - 0.02)))
    if (Math.abs(this.el.currentTime - target) > 0.0005 || this.el.readyState < 2) {
      this.el.currentTime = target
      await happened(this.el, 'seeked')
    }
    if (token !== this.token) return false
    this.ready = true
    return true
  }
}
const screens = [...pic.querySelectorAll<HTMLVideoElement>('video.seq')].map(el => new Screen(el))
let front = 0
const frontScreen = (): Screen => screens[front]!
const backScreen = (): Screen => screens[1 - front]!
function showFront(): void {
  screens.forEach((screen, index) => { screen.el.classList.toggle('front', index === front && state.layout.length > 0) })
}
/** Show one frame of a clip on the cut's picture. */
export function showFrame(clip: Clip | undefined, ms: number): void {
  if (clip === undefined) { showFront(); return }
  void frontScreen().cue(clip, ms).then((shown) => { if (shown) showFront() })
}
export function showPlayhead(): void {
  const at = placedAt(state.playhead)
  if (at === undefined) { showFront(); return }
  showFrame(at.clip, at.clip.inMs + Math.max(0, Math.min(state.playhead - at.start, at.end - at.start - 1)))
}

// ── playing the cut ──
interface Run { mode: 'all' | 'single'; index: number; waiting: boolean }
let run: Run | undefined
const moved: ((follow: boolean) => void)[] = []
export const onPlayhead = (draw: (follow: boolean) => void): void => { moved.push(draw) }
export function drawPlayhead(follow: boolean): void { for (const draw of moved) draw(follow) }
export const playingIndex = (): number => run?.index ?? -1
export const isPlaying = (): boolean => run !== undefined || looking.on

/** The next clip plays on in the same element: nothing to switch, nothing to hear. */
const continues = (left: Placed, right: Placed | undefined): boolean => right !== undefined && left.clip.source === right.clip.source
  && Math.abs(right.clip.inMs - left.clip.outMs) <= 1 && left.clip.volume === right.clip.volume

let unlocked = false
/** Phones allow sound only on elements started inside a tap: start both inside the first one. */
function unlock(): void {
  if (unlocked) return
  unlocked = true
  const other = backScreen().el
  other.muted = true
  other.play().then(() => { if (frontScreen().el !== other) other.pause() }, () => undefined)
  frontScreen().el.play().catch(() => undefined)
}

export async function start(mode: 'all' | 'single'): Promise<void> {
  stop()
  closeTake()
  const own = chosen()
  if (mode === 'single') {
    if (own === undefined) return
    state.playhead = own.start
  } else if (state.playhead >= total() - 1) state.playhead = 0
  const at = mode === 'single' ? own : placedAt(state.playhead)
  if (at === undefined) return
  const mine: Run = { mode, index: at.index, waiting: true }
  run = mine
  const ms = at.clip.inMs + state.playhead - at.start
  const screen = frontScreen()
  const there = screen.shows(at.clip, ms)
  unlock()
  refresh()
  if (there) {
    screen.token += 1
    screen.level(at.clip)
  } else if (!await screen.cue(at.clip, ms) || run !== mine) return
  showFront()
  cueNext()
  try { await screen.el.play() } catch { if (run === mine) stop(); return }
  if (run !== mine) return
  mine.waiting = false
  requestAnimationFrame(() => { tick(mine) })
}
function cueNext(): void {
  if (run === undefined || run.mode === 'single') return
  let index = run.index
  while (continues(state.layout[index]!, state.layout[index + 1])) index += 1
  const next = state.layout[index + 1]
  if (next !== undefined) void backScreen().cue(next.clip, next.clip.inMs)
}
export function stop(): void {
  looking.pause()
  if (run === undefined) return
  run = undefined
  for (const screen of screens) screen.el.pause()
  refresh()
}
function tick(mine: Run): void {
  if (run !== mine) return
  let at = state.layout[mine.index]
  if (at === undefined) { stop(); return }
  const el = frontScreen().el
  if (!mine.waiting) {
    const ms = el.currentTime * 1000
    // Shots of one video that follow each other play on without a switch.
    while (mine.mode === 'all' && ms >= at.clip.outMs && continues(at, state.layout[mine.index + 1])) {
      mine.index += 1
      at = state.layout[mine.index]!
      drawPlaying()
    }
    state.playhead = Math.max(at.start, Math.min(at.end, at.start + ms - at.clip.inMs))
    if ((ms >= at.clip.outMs - 8 && !(mine.mode === 'all' && continues(at, state.layout[mine.index + 1]))) || el.ended) {
      if (mine.mode === 'single' || mine.index + 1 >= state.layout.length) {
        state.playhead = at.end
        stop()
        drawPlayhead(true)
        return
      }
      mine.waiting = true
      if (!backScreen().ready) el.pause()
    }
  }
  if (mine.waiting && backScreen().ready) {
    mine.index += 1
    mine.waiting = false
    front = 1 - front
    state.playhead = state.layout[mine.index]!.start
    frontScreen().el.play().catch(() => { if (run === mine) stop() })
    showFront()
    el.pause()
    cueNext()
    drawPlaying()
  }
  drawPlayhead(true)
  requestAnimationFrame(() => { tick(mine) })
}
const playingDraws: (() => void)[] = []
export const onPlaying = (draw: () => void): void => { playingDraws.push(draw) }
function drawPlaying(): void { for (const draw of playingDraws) draw() }

export function seek(ms: number): void {
  stop()
  closeTake()
  state.playhead = Math.max(0, Math.min(ms, total()))
  drawPlayhead(false)
  showPlayhead()
}

// ── one version, or two ──
class Loop {
  readonly el: HTMLVideoElement
  source = ''
  lo = 0
  hi = 0
  token = 0
  constructor(el: HTMLVideoElement) { this.el = el }
  get at(): number { return Math.max(0, this.el.currentTime * 1000 - this.lo) }
  get length(): number { return this.hi - this.lo }
  get done(): boolean { return this.el.currentTime * 1000 >= this.hi - 12 || this.el.ended }
  async cue(source: string, lo: number, hi: number): Promise<boolean> {
    const token = ++this.token
    this.lo = lo
    this.hi = hi
    if (this.source !== source) {
      this.source = source
      this.el.src = urlOf(source)
    }
    if (this.el.readyState < 1) await happened(this.el, 'loadedmetadata')
    if (token !== this.token) return false
    this.el.currentTime = (lo + 1) / 1000
    await happened(this.el, 'seeked')
    return token === this.token
  }
  rewind(): void { this.el.currentTime = (this.lo + 1) / 1000 }
  drop(): void {
    this.token += 1
    this.el.pause()
  }
}
const look = new Loop(pic.querySelector<HTMLVideoElement>('video.look')!)
const before = new Loop(old.querySelector<HTMLVideoElement>('video')!)
before.el.muted = true

const looking = {
  on: false,
  play(): void {
    if (this.on || state.view === undefined) return
    this.on = true
    if (look.done) look.rewind()
    if (state.view.compare && before.done) before.rewind()
    look.el.play().catch(() => { this.pause() })
    if (state.view.compare) before.el.play().catch(() => undefined)
    requestAnimationFrame(loop)
    refresh()
  },
  pause(): void {
    if (!this.on) return
    this.on = false
    look.el.pause()
    before.el.pause()
    refresh()
  },
}
// A version plays again from its start until it is stopped; of two, the shorter one waits on its last frame.
function loop(): void {
  if (!looking.on || state.view === undefined) return
  const pair = state.view.compare
  if (look.done) look.el.pause()
  if (pair && before.done) before.el.pause()
  if (look.done && (!pair || before.done)) {
    look.rewind()
    look.el.play().catch(() => { looking.pause() })
    if (pair) {
      before.rewind()
      before.el.play().catch(() => undefined)
    }
  }
  drawPlayhead(false)
  requestAnimationFrame(loop)
}

/** Put a version of the selected shot on the big picture and play it. */
export async function openTake(clipId: string, key: string, compare = false): Promise<void> {
  const clip = placed(clipId)?.clip, take = version(key)
  if (clip === undefined || take?.state !== 'ready') return
  stop()
  take.fresh = false
  const [lo, hi] = takeRange(take, clip)
  const mine = { clip: clipId, key, compare: compare && key !== clip.take }
  state.view = mine
  refresh()
  if (!await look.cue(take.source, lo, hi) || state.view !== mine) return
  look.el.muted = clip.volume === 0
  view.classList.add('looking')
  if (mine.compare) {
    if (!await before.cue(clip.source, clip.inMs, clip.outMs) || state.view !== mine) return
    look.rewind()
  }
  looking.play()
}
/** Back to the cut. */
export function closeTake(): void {
  if (state.view === undefined && !view.classList.contains('looking')) return
  looking.pause()
  look.drop()
  before.drop()
  state.view = undefined
  view.classList.remove('looking')
  refresh()
}
export function toggleCompare(): void {
  const mine = state.view
  if (mine === undefined) return
  void openTake(mine.clip, mine.key, !mine.compare)
}
/** Use a version of a shot in the cut. */
export function adopt(clipId: string, key: string, change: (apply: () => boolean) => boolean): void {
  const take = version(key), at = placed(clipId)
  if (take?.state !== 'ready' || at === undefined) return
  take.fresh = false
  state.playhead = at.start
  const number = numberOf(at.clip, key)
  if (change(() => cut.adopt(clipId, take))) say(`镜头 ${String(at.index + 1)} 采用第 ${String(number)} 版`)
  else { closeTake(); refresh() }
}

export function toggle(): void {
  if (state.view !== undefined) {
    if (looking.on) looking.pause()
    else looking.play()
  } else if (run === undefined) void start('all')
  else stop()
}

// ── drawing ──
const playButton = $('play'), single = $('single'), now = $('now'), length = $('total')
let compared = false
onChange(() => {
  const mine = state.view, clip = mine === undefined ? undefined : placed(mine.clip)?.clip
  if (mine === undefined) {
    view.classList.remove('looking')
    look.drop()
    before.drop()
    looking.on = false
  }
  const pair = mine?.compare === true
  if (pair !== compared) {
    compared = pair
    const from = pic.getBoundingClientRect(), side = shelf.getBoundingClientRect()
    old.hidden = !pair
    view.classList.toggle('compare', pair)
    const to = pic.getBoundingClientRect()
    if (!noMotion()) {
      const scale = from.height / Math.max(1, to.height)
      animate(pic, [{ transform: `translate(${String(from.left + from.width / 2 - to.left - to.width / 2)}px,${String(from.top + from.height / 2 - to.top - to.height / 2)}px) scale(${String(scale)})` }, { transform: 'none' }], SHAPE)
      const moved = side.left - shelf.getBoundingClientRect().left
      if (side.width > 0 && Math.abs(moved) > 1) animate(shelf, [{ transform: `translateX(${String(moved)}px)` }, { transform: 'none' }], SHAPE)
      if (pair) animate(old, [{ opacity: 0, transform: 'translateX(24px) scale(.94)' }, { opacity: 1, transform: 'none' }], SHAPE)
    }
  }
  $('lookNo').textContent = clip === undefined || mine === undefined ? '' : String(numberOf(clip, mine.key))
  $('oldNo').innerHTML = clip === undefined ? '' : `${String(numberOf(clip, clip.take))}${icon('check')}`
  const other = mine !== undefined && clip?.take !== mine.key
  single.hidden = other
  $('compare').hidden = !other
  $('adopt').hidden = !other
  $('lookNo').hidden = mine === undefined
  $('out').hidden = mine === undefined
  $('compare').setAttribute('aria-pressed', String(pair))
  const on = isPlaying()
  playButton.innerHTML = icon(on ? 'pause' : 'play')
  const label = on ? '暂停' : mine === undefined ? '播放全片' : '播放这一版'
  playButton.setAttribute('aria-label', label)
  playButton.title = label
  single.setAttribute('aria-pressed', String(run?.mode === 'single'))
  for (const id of ['play', 'single']) $<HTMLButtonElement>(id).disabled = state.layout.length === 0
})
onPlayhead(() => {
  const mine = state.view
  now.textContent = clock(mine === undefined ? state.playhead : Math.min(look.at, look.length))
  length.textContent = clock(mine === undefined ? total() : look.length)
})
onEdit(stop, showPlayhead)

playButton.onclick = toggle
single.onclick = () => { if (run?.mode === 'single') stop(); else void start('single') }
$('compare').onclick = toggleCompare
$('out').onclick = () => { closeTake(); showPlayhead() }

/** Decode the second shot so that the first switch is ready. */
export function warm(): void {
  showPlayhead()
  const next = state.layout[1]
  if (next !== undefined) void backScreen().cue(next.clip, next.clip.inMs)
}
