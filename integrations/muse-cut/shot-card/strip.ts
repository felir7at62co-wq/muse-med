// The strip: shots as tiles on one clock. Select, trim, split, join, move, mute, remove; a video that arrives lands here.
import { cut, drawFrame, edit, freshOf, jobsOf, onChange, picked, placed, placedAt, points, refresh, state, total, chosen, version, versionsOf } from './state.ts'
import type { Placed } from './state.ts'
import type { Clip } from '../src/cut.ts'
import { MIN_CLIP_MS } from '../src/cut.ts'
import { onPictures } from './media.ts'
import { drawPlayhead, onPlayhead, onPlaying, playingIndex, seek, showFrame, showPlayhead, stop } from './stage.ts'
import { $, GLIDE, LIST, POP, SHAPE, arrange, clamp, flip, icon, make, play as animate, seconds, still } from './util.ts'

const PAD = 16
const CLIP_H = 76
const strip = $('strip'), lane = $('lane'), ruler = $('ruler'), track = $('track'), marks = $('marks'), head = $('head')

// ── shots that arrive ──
/** Shots whose video arrives play their arrival; meanwhile no marks and no trims. */
let landing = false
/** What the strip says when it has no shot. */
let emptyWords = '没有镜头'
export function setEmptyWords(words: string): void { emptyWords = words }

let pixels = 0.024
const scale = (): number => pixels
/** Fit the whole cut into the strip, within limits that keep a shot readable. Edits do not change it. */
export function fit(): void {
  pixels = clamp((strip.clientWidth - PAD * 2) / Math.max(1, total()), 0.02, 0.044)
}

// ── tiles ──
const nodes = new Map<string, HTMLElement>()
const drawn = new Map<string, string>()
export const tile = (id: string): HTMLElement | undefined => nodes.get(id)
const tiles = (): HTMLElement[] => state.layout.map(item => nodes.get(item.clip.id)!).filter(Boolean)

function drawStrip(canvas: HTMLCanvasElement, clip: Clip, width: number): void {
  const ratio = Math.min(2, window.devicePixelRatio || 1)
  canvas.width = Math.max(1, Math.round(width * ratio))
  canvas.height = Math.round(CLIP_H * ratio)
  canvas.style.width = `${String(width)}px`
  const context = canvas.getContext('2d')
  if (context === null) return
  const step = CLIP_H * 9 / 16
  for (let x = 0; x < width; x += step) {
    const ms = clip.inMs + Math.min(x + step / 2, width - 1) / scale()
    drawFrame(context, clip.source, ms, clip.inMs, clip.outMs, x * ratio, 0, step * ratio, CLIP_H * ratio)
  }
}
function makeTile(id: string): HTMLElement {
  const node = make('div', 'clip')
  node.dataset.id = id
  node.tabIndex = 0
  node.setAttribute('role', 'option')
  node.innerHTML = `<div class="box"><canvas></canvas><span class="tag"></span><span class="len"></span><span class="off">${icon('mute')}</span>`
    + '<span class="job"><b></b></span><i class="bar"><i></i></i><i class="dot"></i></div><i class="grip l" data-edge="l"></i><i class="grip r" data-edge="r"></i>'
  nodes.set(id, node)
  return node
}
/**
 * Where the versions being made stand, as the host says: queued or being made (the host knows no share of it, so the bar runs
 * instead of filling), and a shot whose video has not come yet says where its package is.
 */
export function drawJobs(): void {
  for (const { clip } of state.layout) {
    const node = nodes.get(clip.id)
    if (node === undefined) continue
    const own = version(clip.take)
    const waiting = own?.waiting
    const job = waiting === undefined ? jobsOf(clip).at(-1) : undefined
    node.classList.toggle('pending', waiting !== undefined)
    node.classList.toggle('stopped', waiting !== undefined && own?.state === 'failed')
    node.classList.toggle('making', job !== undefined)
    node.classList.toggle('running', job?.state === 'running' || (waiting !== undefined && own?.state === 'running'))
    node.classList.toggle('fresh', job === undefined && waiting === undefined && freshOf(clip))
    node.querySelector('.job b')!.textContent = waiting ?? (job === undefined ? '' : job.state === 'queued' ? '排队' : '生成中')
  }
}

let cited = new Set<string>()
/** Shots that stand in the message box carry its mark. */
export function drawCited(ids: Iterable<string>): void {
  cited = new Set(ids)
  for (const [id, node] of nodes) node.classList.toggle('cited', cited.has(id))
}

onChange(() => {
  const live = new Set(state.layout.map(item => item.clip.id))
  for (const id of [...nodes.keys()]) {
    if (live.has(id)) continue
    nodes.get(id)!.remove()
    nodes.delete(id)
    drawn.delete(id)
  }
  const many = picked().length > 1
  const selectionCount = $('selectionCount')
  selectionCount.hidden = !many
  selectionCount.textContent = many ? `已选 ${String(picked().length)} 镜` : ''
  // The reason a selected shot's newest version failed, under the tools.
  const failed = picked().flatMap(({ clip, index }) => {
    const own = version(clip.take)
    const item = own?.waiting !== undefined ? own : versionsOf(clip).at(-1)
    return item?.state === 'failed' ? [{ item, index }] : []
  }).at(-1)
  const issue = $('generationIssue')
  issue.hidden = failed === undefined
  issue.textContent = failed === undefined ? '' : `镜头 ${String(failed.index + 1)}：${failed.item.reason === '' ? '生成失败' : failed.item.reason}`
  state.layout.forEach(({ clip, index }) => {
    const node = nodes.get(clip.id) ?? makeTile(clip.id)
    if (track.children[index] !== node) track.insertBefore(node, track.children[index] ?? null)
    const width = (clip.outMs - clip.inMs) * scale()
    node.style.width = `${String(width)}px`
    const selected = clip.id === state.selected
    node.classList.toggle('selected', selected)
    node.classList.toggle('also', state.also.has(clip.id))
    node.classList.toggle('narrow', width < 46)
    node.classList.toggle('tiny', width < 26)
    node.classList.toggle('cited', cited.has(clip.id))
    const before = state.layout[index - 1]?.clip, next = state.layout[index + 1]?.clip
    node.classList.toggle('starts', before !== undefined && before.video !== clip.video)
    node.classList.toggle('ends', next !== undefined && next.video !== clip.video)
    node.setAttribute('aria-selected', String(selected || state.also.has(clip.id)))
    node.querySelector('.tag')!.textContent = String(index + 1)
    node.querySelector('.len')!.textContent = `${seconds(clip.outMs - clip.inMs)}s`
    node.classList.toggle('muted', clip.volume === 0)
    node.setAttribute('aria-label', `镜头 ${String(index + 1)}，${seconds(clip.outMs - clip.inMs)} 秒${clip.volume === 0 ? '，静音' : ''}`)
    const key = `${clip.source}|${String(clip.inMs)}|${String(clip.outMs)}|${String(scale())}`
    const had = drawn.get(clip.id)
    if (had !== key) {
      const canvas = node.querySelector('canvas')!
      if (had !== undefined && had.split('|')[0] !== clip.source && !still()) fadeOld(canvas)
      drawStrip(canvas, clip, Math.max(1, width))
      drawn.set(clip.id, key)
    }
  })
  let empty = track.querySelector('.empty')
  if (state.layout.length === 0) {
    if (empty === null) {
      empty = make('div', 'empty')
      track.append(empty)
    }
    empty.textContent = emptyWords
  } else empty?.remove()
  drawRuler()
  drawMarks()
  drawJobs()
  for (const id of ['split', 'remove', 'mute', 'cite', 'again']) $<HTMLButtonElement>(id).disabled = chosen() === undefined
  $<HTMLButtonElement>('join').disabled = state.selected === undefined || cut.continuation(state.selected) === undefined
  const muted = picked().length > 0 && picked().every(item => item.clip.volume === 0)
  $('mute').setAttribute('aria-pressed', String(muted))
  $('mute').title = muted ? '取消静音' : '静音'
  $('mute').setAttribute('aria-label', muted ? '取消静音' : '静音')
  $<HTMLButtonElement>('undo').disabled = !cut.canUndo
  $<HTMLButtonElement>('redo').disabled = !cut.canRedo
  track.classList.toggle('many', many)
  drawPlaying()
  drawPlayhead(false)
})
/** The frames of the version used before stay on top and fade. */
function fadeOld(canvas: HTMLCanvasElement): void {
  const copy = make('canvas', 'was')
  copy.width = canvas.width
  copy.height = canvas.height
  copy.style.width = canvas.style.width
  copy.getContext('2d')?.drawImage(canvas, 0, 0)
  canvas.after(copy)
  const gone = copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320, easing: 'ease-out', fill: 'forwards' })
  gone.onfinish = () => { copy.remove() }
}
function drawPlaying(): void {
  const index = playingIndex()
  state.layout.forEach((item, at) => { nodes.get(item.clip.id)?.classList.toggle('playing', at === index) })
}
onPlaying(drawPlaying)
function drawRuler(): void {
  const end = total()
  const step = scale() < 0.03 ? 5000 : 2000
  const want = Math.floor(end / step) + 1
  const key = `${String(want)}|${String(scale())}`
  if (ruler.dataset.key === key) return
  ruler.dataset.key = key
  ruler.replaceChildren(...Array.from({ length: want }, (_value, index) => {
    const label = make('span', '', `${String((index * step) / 1000)}s`)
    label.style.left = `${String(PAD + index * step * scale())}px`
    return label
  }))
}
onPlayhead((follow) => {
  const x = PAD + state.playhead * scale()
  head.style.transform = `translateX(${String(x)}px)`
  head.hidden = state.layout.length === 0
  if (follow && (x < strip.scrollLeft + 16 || x > strip.scrollLeft + strip.clientWidth - 40)) strip.scrollLeft = Math.max(0, x - strip.clientWidth / 3)
})

// ── seams that can be joined, places that may be a cut ──
const markNodes = new Map<string, HTMLButtonElement>()
function drawMarks(): void {
  const wanted: HTMLElement[] = []
  const put = (key: string, kind: 'seam' | 'peak', at: number, label: string, act: () => void): void => {
    let node = markNodes.get(key)
    if (node === undefined) {
      node = make('button', `mark ${kind}`)
      node.type = 'button'
      node.innerHTML = `<i></i><span>${icon(kind === 'seam' ? 'join' : 'split')}</span>`
      node.title = label
      node.setAttribute('aria-label', label)
      markNodes.set(key, node)
    }
    node.onclick = act
    node.style.left = `${String(at * scale())}px`
    wanted.push(node)
  }
  if (!landing) {
    for (const { clip, start, end } of state.layout) {
      if (cut.continuation(clip.id) !== undefined) put(`s|${clip.id}`, 'seam', end, '合成一个镜头', () => { join(clip.id) })
      const known = points[clip.video]
      // The places belong to the video the shot was cut from; a new version of it has its own pictures.
      if (known === undefined || clip.take !== `${clip.video}0`) continue
      for (const ms of [...known.cuts, ...known.maybe]) {
        if (ms - clip.inMs < MIN_CLIP_MS || clip.outMs - ms < MIN_CLIP_MS) continue
        put(`p|${clip.video}|${String(ms)}`, 'peak', start + ms - clip.inMs, '在这里分开', () => { splitHere(clip.id, ms) })
      }
    }
  }
  for (const [key, node] of markNodes) if (!wanted.includes(node)) markNodes.delete(key)
  arrange(marks, wanted)
}

// ── edits ──
export function splitHere(id: string, ms: number): void {
  const at = placed(id)
  if (at === undefined) return
  state.playhead = at.start + ms - at.clip.inMs
  let made: string | undefined
  if (edit(() => {
    made = cut.splitClip(id, ms)
    if (made !== undefined) { state.selected = made; state.also.clear() }
    return made !== undefined
  })) apart(id, made!)
}
export function splitAtPlayhead(): void {
  let made: string | undefined
  const left = placedAt(state.playhead)?.clip.id
  if (edit(() => {
    made = cut.splitAt(state.playhead)
    if (made !== undefined) { state.selected = made; state.also.clear() }
    return made !== undefined
  })) apart(left!, made!)
}
/** The two halves part a little and settle. */
function apart(left: string, right: string): void {
  const a = nodes.get(left)?.querySelector('.box'), b = nodes.get(right)?.querySelector('.box')
  if (a instanceof Element) animate(a, [{ clipPath: 'inset(0 0 0 0)', transform: 'translateX(-5px)' }, { transform: 'none' }], POP)
  if (b instanceof Element) animate(b, [{ transform: 'translateX(5px)' }, { transform: 'none' }], POP)
}
export function join(id: string): void {
  const seam = placed(id)?.end
  if (edit(() => {
    const done = cut.join(id)
    if (done) {
      state.selected = id
      state.also.clear()
    }
    return done
  })) {
    if (seam !== undefined) state.playhead = Math.min(seam, total())
    drawPlayhead(false)
    showPlayhead()
    const box = nodes.get(id)?.querySelector('.box')
    if (box instanceof Element) animate(box, [{ transform: 'scaleX(.985)' }, { transform: 'none' }], POP)
  }
}
export function joinSelected(): void {
  if (state.selected !== undefined) join(state.selected)
}
export function removeSelected(): void {
  const gone = picked()
  const first = gone[0]
  if (first === undefined) return
  edit(() => {
    const changed = cut.group(() => { for (const { clip } of gone) cut.remove(clip.id) })
    const rest = cut.clips()
    state.also.clear()
    const at = Math.min(first.index, rest.length - 1)
    state.selected = rest[at]?.id
    state.playhead = rest.slice(0, Math.max(0, at)).reduce((sum, clip) => sum + clip.outMs - clip.inMs, 0)
    return changed
  }, (draw) => { flip(tiles, draw) })
}
export function toggleMute(): void {
  const all = picked()
  const muted = all.every(item => item.clip.volume === 0)
  edit(() => cut.group(() => { for (const { clip } of all) cut.mute(clip.id, !muted) }))
}
export function undo(): void { edit(() => cut.undo(), (draw) => { flip(tiles, draw) }) }
export function redo(): void { edit(() => cut.redo(), (draw) => { flip(tiles, draw) }) }
/** Trim the clip under the playhead to the playhead. */
export function trimToPlayhead(edge: 'l' | 'r'): void {
  const at = placedAt(state.playhead)
  if (at === undefined) return
  const ms = at.clip.inMs + state.playhead - at.start
  edit(() => {
    const changed = edge === 'l' ? cut.trimLeft(at.clip.id, ms) : cut.trimRight(at.clip.id, ms)
    if (changed) {
      state.selected = at.clip.id
      if (edge === 'l') state.playhead = at.start
    }
    return changed
  }, (draw) => { flip(tiles, draw) })
}
/** Move the selected clip one place. */
export function shiftSelected(step: -1 | 1): void {
  const own = chosen()
  if (own === undefined) return
  edit(() => {
    const changed = cut.move(own.clip.id, own.index + step)
    if (changed) state.playhead = cut.clips().slice(0, own.index + step).reduce((sum, clip) => sum + clip.outMs - clip.inMs, 0)
    return changed
  }, (draw) => { flip(tiles, draw) })
  reveal(own.clip.id)
}
/** 多选 is on: a click adds a shot to the selection or takes it out, and a drag over the strip draws a box. */
let selectingMany = false
export function setSelectingMany(on: boolean): void { selectingMany = on }
export const isSelectingMany = (): boolean => selectingMany
export function select(id: string, how: 'only' | 'toggle' | 'range' = 'only'): void {
  if (how === 'range' && chosen() === undefined) how = 'only'
  if (how === 'only') {
    state.selectionCleared = false
    state.selected = id
    state.also.clear()
  } else if (how === 'toggle') {
    if (id === state.selected) {
      const other = [...state.also].at(-1)
      if (other !== undefined) { state.also.delete(other); state.selected = other }
      else { state.selected = undefined; state.selectionCleared = true }
    } else if (state.also.has(id)) state.also.delete(id)
    else {
      state.selectionCleared = false
      if (state.selected !== undefined) state.also.add(state.selected)
      state.selected = id
      state.also.delete(id)
    }
  } else {
    const from = chosen()?.index ?? 0, to = placed(id)?.index ?? 0
    state.also = new Set(state.layout.slice(Math.min(from, to), Math.max(from, to) + 1).map(item => item.clip.id).filter(other => other !== state.selected))
  }
  refresh()
}
/** Scroll the strip so that a shot can be seen. */
export function reveal(id: string): void {
  const at = placed(id)
  if (at === undefined) return
  const left = PAD + at.start * scale(), right = PAD + at.end * scale()
  if (left >= strip.scrollLeft + 8 && right <= strip.scrollLeft + strip.clientWidth - 8) return
  strip.scrollTo({ left: Math.max(0, (left + right - strip.clientWidth) / 2), behavior: still() ? 'auto' : 'smooth' })
}

// ── pointer: playhead ──
const laneMs = (clientX: number): number => (clientX - track.getBoundingClientRect().left) / scale()
ruler.addEventListener('keydown', (event) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  const step = (event.shiftKey ? 1000 : 100) * (event.key === 'ArrowLeft' ? -1 : 1)
  const position = event.key === 'Home' ? 0 : event.key === 'End' ? total() : state.playhead + step
  seek(position)
  drawPlayhead(true)
})
ruler.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || state.busy) return
  state.touched = true
  // Moving the playhead keeps a selection of several shots: they are picked for a request, not for the picture.
  const preserveSelection = selectingMany || picked().length > 1
  ruler.setPointerCapture(event.pointerId)
  const to = (next: PointerEvent): void => {
    if (next.pointerId !== event.pointerId) return
    let ms = laneMs(next.clientX)
    // Near a place that may be a cut, the playhead takes it exactly.
    for (const { clip, start } of state.layout) {
      if (clip.take !== `${clip.video}0`) continue
      for (const point of points[clip.video]?.maybe ?? []) {
        const at = start + point - clip.inMs
        if (point > clip.inMs && point < clip.outMs && Math.abs(at - ms) * scale() < 4) ms = at
      }
    }
    seek(ms)
    const own = placedAt(state.playhead)
    if (!preserveSelection && own !== undefined && own.clip.id !== state.selected) select(own.clip.id)
  }
  to(event)
  const end = (next: PointerEvent): void => {
    if (next.pointerId !== event.pointerId) return
    ruler.removeEventListener('pointermove', to)
    ruler.removeEventListener('pointerup', end)
    ruler.removeEventListener('pointercancel', end)
  }
  ruler.addEventListener('pointermove', to)
  ruler.addEventListener('pointerup', end)
  ruler.addEventListener('pointercancel', end)
})

// ── pointer: trim ──
function trim(event: PointerEvent, node: HTMLElement, edge: 'l' | 'r'): void {
  const id = node.dataset.id!
  const grip = event.target as HTMLElement
  stop()
  state.view = undefined
  select(id)
  const from = chosen()
  if (from === undefined) return
  const origin = event.clientX
  const scrollFrom = strip.scrollLeft
  let moved = false
  state.busy = true
  // Keep the lane as wide as it is: a lane that shrinks under the pointer would scroll and trim further by itself.
  lane.style.minWidth = `${String(lane.offsetWidth)}px`
  cut.beginGesture()
  grip.setPointerCapture(event.pointerId)
  document.documentElement.classList.add('trimming')
  const move = (next: PointerEvent): void => {
    if (next.pointerId !== event.pointerId) return
    const delta = (next.clientX - origin + strip.scrollLeft - scrollFrom) / scale()
    if (Math.abs(next.clientX - origin) > 1) moved = true
    if (!moved) return
    const changed = edge === 'l' ? cut.trimLeft(id, from.clip.inMs + delta) : cut.trimRight(id, from.clip.outMs + delta)
    if (!changed) return
    refresh()
    const now = chosen()!
    // The clip keeps its place while its left edge is trimmed; shift the lane so the edge stays under the pointer.
    if (edge === 'l') lane.style.transform = `translateX(${String((now.clip.inMs - from.clip.inMs) * scale())}px)`
    state.playhead = edge === 'l' ? now.start : now.end
    drawPlayhead(false)
    showFrame(now.clip, edge === 'l' ? now.clip.inMs : now.clip.outMs - 1)
  }
  const end = (next: PointerEvent): void => {
    if (next.pointerId !== event.pointerId) return
    grip.removeEventListener('pointermove', move)
    grip.removeEventListener('pointerup', end)
    grip.removeEventListener('pointercancel', end)
    document.documentElement.classList.remove('trimming')
    cut.endGesture()
    state.busy = false
    lane.style.minWidth = ''
    const shifted = lane.style.transform
    lane.style.transform = ''
    if (shifted !== '') animate(lane, [{ transform: shifted }, { transform: 'none' }], GLIDE)
    const now = chosen()
    if (moved && now !== undefined) state.playhead = edge === 'l' ? now.start : Math.max(now.start, now.end - 1)
    refresh()
    showPlayhead()
  }
  grip.addEventListener('pointermove', move)
  grip.addEventListener('pointerup', end)
  grip.addEventListener('pointercancel', end)
}

// ── pointer: move a shot, or carry it to the message box ──
interface Carry { over(x: number, y: number): boolean; hint(on: boolean): void; drop(id: string, ghost: DOMRect): void }
let carry: Carry | undefined
/** Where a shot can be dropped besides the strip. */
export function onCarry(target: Carry): void { carry = target }

function drag(event: PointerEvent, node: HTMLElement): void {
  const id = node.dataset.id!
  const touch = event.pointerType === 'touch'
  const originX = event.clientX, originY = event.clientY
  let lifted = false
  let target = -1
  let pointerX = originX, pointerY = originY
  let ghost: HTMLElement | undefined
  let grab = { x: 0, y: 0 }
  let outside = false
  let order: Placed[] = []
  const lift = (): void => {
    const own = placed(id)
    if (own === undefined) return
    lifted = true
    state.busy = true
    stop()
    if (id !== state.selected && !state.also.has(id)) select(id)
    order = state.layout.filter(item => item.clip.id !== id)
    target = own.index
    const box = node.getBoundingClientRect()
    const width = Math.min(box.width, 132)
    ghost = make('div', 'ghost')
    ghost.style.width = `${String(width)}px`
    ghost.style.height = `${String(CLIP_H)}px`
    const canvas = make('canvas')
    drawStrip(canvas, own.clip, width)
    ghost.append(canvas)
    document.body.append(ghost)
    grab = { x: (originX - box.left) * width / box.width, y: originY - box.top }
    node.classList.add('lifted')
    document.documentElement.classList.add('dragging')
    for (const other of tiles()) other.style.transition = still() ? 'none' : `transform ${String(LIST.duration)}ms ${LIST.easing}`
    animate(ghost, [{ scale: '1' }, { scale: '1.06' }], POP)
    place()
    requestAnimationFrame(creep)
  }
  // Keep scrolling while the pointer rests near an end of the strip.
  const creep = (): void => {
    if (!lifted) return
    const box = strip.getBoundingClientRect()
    if (!outside) {
      const speed = pointerX < box.left + 36 ? -8 : pointerX > box.right - 36 ? 8 : 0
      if (speed !== 0) { strip.scrollLeft += speed; place() }
    }
    requestAnimationFrame(creep)
  }
  const place = (): void => {
    if (ghost === undefined) return
    const x = pointerX - grab.x, y = pointerY - grab.y - (touch ? 34 : 0)
    ghost.style.transform = `translate(${String(x)}px,${String(y)}px)`
    const over = carry?.over(pointerX, pointerY) === true
    if (over !== outside) {
      outside = over
      carry?.hint(over)
      ghost.classList.toggle('citing', over)
    }
    const own = placed(id)!
    const width = own.end - own.start
    const middle = laneMs(pointerX - grab.x + ghost.offsetWidth / 2)
    let at = 0, best = 0, nearest = Number.POSITIVE_INFINITY
    for (let index = 0; index <= order.length; index += 1) {
      const far = Math.abs(at + width / 2 - middle)
      if (far < nearest) { nearest = far; best = index }
      const other = order[index]
      if (other !== undefined) at += other.end - other.start
    }
    target = outside ? own.index : best
    // The others make room where it would land.
    let x2 = 0
    order.forEach((other, index) => {
      if (index === target) x2 += width
      nodes.get(other.clip.id)!.style.transform = `translateX(${String((x2 - other.start) * scale())}px)`
      x2 += other.end - other.start
    })
    const slot = order.slice(0, target).reduce((sum, other) => sum + other.end - other.start, 0)
    node.style.transform = `translateX(${String((slot - own.start) * scale())}px)`
    // While it is over the message box nothing moves here.
    marks.classList.add('hide')
  }
  const settle = (): void => {
    for (const other of tiles()) { other.style.transition = ''; other.style.transform = '' }
    marks.classList.remove('hide')
  }
  const listen = (on: boolean): void => {
    const call = on ? addEventListener : removeEventListener
    call('pointermove', move as EventListener)
    call('pointerup', up as EventListener)
    call('pointercancel', cancel as EventListener)
    call('keydown', escape as EventListener, true)
  }
  /** Let go: the ghost flies to where the shot now is. */
  const release = (): void => {
    if (hold !== undefined) clearTimeout(hold)
    listen(false)
    document.documentElement.classList.remove('dragging')
    carry?.hint(false)
    if (!lifted) return
    lifted = false
    state.busy = false
    const flying = ghost
    ghost = undefined
    if (flying === undefined) return
    const from = flying.getBoundingClientRect(), to = (nodes.get(id) ?? node).getBoundingClientRect()
    const done = (): void => {
      flying.remove()
      node.classList.remove('lifted')
    }
    if (still()) { done(); return }
    flying.style.transform = `translate(${String(to.left)}px,${String(to.top)}px)`
    const flight = flying.animate([
      { transform: `translate(${String(from.left)}px,${String(from.top)}px)`, width: `${String(from.width)}px` },
      { transform: `translate(${String(to.left)}px,${String(to.top)}px)`, width: `${String(to.width)}px` },
    ], { duration: SHAPE.duration, easing: SHAPE.easing })
    flight.onfinish = done
    flight.oncancel = done
  }
  const hold = touch ? setTimeout(() => { lift(); navigator.vibrate?.(8) }, 260) : undefined
  const move = (next: PointerEvent): void => {
    if (next.pointerId !== event.pointerId) return
    pointerX = next.clientX
    pointerY = next.clientY
    if (!lifted) {
      const far = Math.hypot(pointerX - originX, pointerY - originY)
      if (touch) { if (far > 8) release() }
      else if (far > 5) lift()
      return
    }
    place()
  }
  const up = (next: PointerEvent): void => {
    if (next.pointerId !== event.pointerId) return
    if (!lifted) {
      release()
      const how = event.shiftKey ? 'range' : event.metaKey || event.ctrlKey || selectingMany ? 'toggle' : 'only'
      select(id, how)
      if (how === 'only') seek(laneMs(next.clientX))
      return
    }
    if (outside && ghost !== undefined) {
      const box = ghost.getBoundingClientRect()
      settle()
      release()
      carry?.drop(id, box)
      return
    }
    const index = target
    settle()
    edit(() => {
      const changed = cut.move(id, index)
      if (changed) state.playhead = cut.clips().slice(0, index).reduce((sum, clip) => sum + clip.outMs - clip.inMs, 0)
      return changed
    })
    release()
  }
  const cancel = (next: PointerEvent): void => {
    if (next.pointerId !== event.pointerId) return
    if (lifted) settle()
    release()
  }
  const escape = (next: KeyboardEvent): void => {
    if (next.key !== 'Escape' || !lifted) return
    next.stopPropagation()
    settle()
    release()
  }
  listen(true)
}

// ── pointer: a box drawn over the strip picks every shot it touches ──
function boxSelect(event: PointerEvent, node: HTMLElement | null): void {
  const originX = event.clientX, originY = event.clientY
  const prior = picked().map(({ clip }) => clip.id)
  let box: HTMLElement | undefined
  let moved = false
  const cleanup = (): void => {
    removeEventListener('pointermove', move)
    removeEventListener('pointerup', up)
    removeEventListener('pointercancel', cancel)
    removeEventListener('keydown', escape, true)
    box?.remove()
  }
  const restore = (): void => {
    state.selected = prior[0]
    state.also = new Set(prior.slice(1))
    state.selectionCleared = prior.length === 0
    refresh()
  }
  const move = (next: PointerEvent): void => {
    if (next.pointerId !== event.pointerId) return
    if (!moved && Math.hypot(next.clientX - originX, next.clientY - originY) < 5) return
    if (box === undefined) {
      moved = true
      state.touched = true
      box = make('div', 'selection-box')
      document.body.append(box)
    }
    const left = Math.min(originX, next.clientX), right = Math.max(originX, next.clientX)
    const top = Math.min(originY, next.clientY), bottom = Math.max(originY, next.clientY)
    Object.assign(box.style, { left: `${String(left)}px`, top: `${String(top)}px`, width: `${String(right - left)}px`, height: `${String(bottom - top)}px` })
    const hits = tiles().filter((item) => {
      const rect = item.getBoundingClientRect()
      return rect.left < right && rect.right > left && rect.top < bottom && rect.bottom > top
    }).map(item => item.dataset.id).filter((id): id is string => id !== undefined)
    const ids = event.metaKey || event.ctrlKey ? [...new Set([...prior, ...hits])] : hits
    state.selected = ids[0]
    state.also = new Set(ids.slice(1))
    state.selectionCleared = ids.length === 0
    refresh()
  }
  const up = (next: PointerEvent): void => {
    if (next.pointerId !== event.pointerId) return
    cleanup()
    if (!moved && node?.dataset.id !== undefined) select(node.dataset.id, event.shiftKey ? 'range' : 'toggle')
  }
  const cancel = (next: PointerEvent): void => { if (next.pointerId === event.pointerId) { cleanup(); restore() } }
  const escape = (next: KeyboardEvent): void => { if (next.key === 'Escape') { next.stopPropagation(); cleanup(); restore() } }
  addEventListener('pointermove', move)
  addEventListener('pointerup', up)
  addEventListener('pointercancel', cancel)
  addEventListener('keydown', escape, true)
}

track.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || state.busy || !(event.target instanceof Element)) return
  const node = event.target.closest<HTMLElement>('.clip')
  const edge = (event.target as HTMLElement).dataset.edge
  const many = event.pointerType === 'mouse' && (selectingMany || event.shiftKey)
  if (landing) {
    // While shots arrive they can be picked, not trimmed or moved.
    if (edge === 'l' || edge === 'r') return
    if (many) { event.preventDefault(); boxSelect(event, node) }
    else if (node !== null && node.dataset.id !== undefined) {
      state.touched = true
      const how = event.metaKey || event.ctrlKey || selectingMany ? 'toggle' : 'only'
      select(node.dataset.id, how)
      if (how === 'only') seek(laneMs(event.clientX))
    }
    return
  }
  if (node !== null && (edge === 'l' || edge === 'r')) {
    state.touched = true
    event.preventDefault()
    trim(event, node, edge)
  } else if (many) {
    event.preventDefault()
    boxSelect(event, node)
  } else if (node !== null && node.dataset.id !== undefined) {
    state.touched = true
    drag(event, node)
  }
})
strip.addEventListener('wheel', () => { state.touched = true }, { passive: true })
strip.addEventListener('touchstart', () => { state.touched = true }, { passive: true })
track.addEventListener('touchmove', (event) => { if (state.busy && event.cancelable) event.preventDefault() }, { passive: false })
track.addEventListener('contextmenu', (event) => { event.preventDefault() })
track.addEventListener('dragstart', (event) => { event.preventDefault() })
track.addEventListener('keydown', (event) => {
  const id = event.target instanceof HTMLElement ? event.target.dataset.id : undefined
  if (id === undefined || (event.key !== 'Enter' && event.key !== ' ')) return
  event.preventDefault()
  select(id, event.shiftKey ? 'range' : event.metaKey || event.ctrlKey || selectingMany ? 'toggle' : 'only')
  const at = placed(id)
  if (at !== undefined && !(event.metaKey || event.ctrlKey)) seek(at.start)
})

// ── a video lands ──
/**
 * The video of some shots is there: its picture runs over them as one strip, the cut lines come down one after another, and the
 * shots part. Shots that lie apart in the cut land as runs of their own. Resolves when the shots can be used.
 * @param ids - The clips whose video arrived.
 */
export async function land(ids: readonly string[]): Promise<void> {
  const runs: HTMLElement[][] = []
  let last = -2
  for (const item of state.layout) {
    const node = nodes.get(item.clip.id)
    if (!ids.includes(item.clip.id) || node === undefined) continue
    if (item.index !== last + 1 || runs.length === 0) runs.push([])
    runs.at(-1)!.push(node)
    last = item.index
  }
  if (still() || runs.length === 0) return
  landing = true
  drawMarks()
  await Promise.all(runs.map(mine => landRun(mine)))
  landing = false
  refresh()
}
async function landRun(mine: readonly HTMLElement[]): Promise<void> {
  const widths = mine.map(node => node.getBoundingClientRect().width)
  const whole = Math.max(1, widths.reduce((sum, width) => sum + width, 0))
  const RUN = 720, PAUSE = 260, LINE = 130
  let x = 0
  const parts = mine.map((node, index) => {
    const box = node.querySelector<HTMLElement>('.box')!
    const from = x / whole, to = (x + widths[index]!) / whole
    x += widths[index]!
    const cutAt = RUN + PAUSE + index * LINE
    const last = mine.length - 1
    const joined = `${index === 0 ? '10px' : '0'} ${index === last ? '10px' : '0'} ${index === last ? '10px' : '0'} ${index === 0 ? '10px' : '0'}`
    box.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: Math.max(60, RUN * (to - from)), delay: RUN * from, easing: 'linear', fill: 'backwards' })
    for (const name of ['.tag', '.len']) {
      node.querySelector(name)?.animate([{ opacity: 0, transform: 'scale(.5)' }, { opacity: 1, transform: 'none' }], { duration: POP.duration, easing: POP.easing, delay: RUN + PAUSE + mine.length * LINE + 120 + index * 50, fill: 'backwards' })
    }
    if (index > 0) {
      const line = make('i', 'cutline')
      node.append(line)
      line.animate([{ transform: 'scaleY(0)', opacity: 1 }, { transform: 'scaleY(1)', opacity: 1 }], { duration: 200, delay: cutAt, easing: 'cubic-bezier(.3,.7,.2,1)', fill: 'backwards' })
      line.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, delay: RUN + PAUSE + mine.length * LINE + 140, fill: 'both' }).onfinish = () => { line.remove() }
    }
    const spread = (index - last / 2) * 5
    return { box, joined, spread }
  })
  const partAt = RUN + PAUSE + mine.length * LINE + 120
  await Promise.all(parts.map(async ({ box, joined, spread }) => {
    box.style.borderRadius = joined
    box.style.left = '0'
    box.style.right = '0'
    const part = box.animate([
      { borderRadius: joined, left: '0px', right: '0px', transform: 'none' },
      { borderRadius: '10px', left: '1px', right: '1px', transform: `translateX(${String(spread)}px)`, offset: 0.42 },
      { borderRadius: '10px', left: '1px', right: '1px', transform: 'none' },
    ], { duration: 720, delay: partAt, easing: 'cubic-bezier(.3,.9,.3,1)', fill: 'backwards' })
    await Promise.race([part.finished.catch(() => undefined), new Promise((resolve) => { setTimeout(resolve, partAt + 1200) })])
    box.style.borderRadius = ''
    box.style.left = ''
    box.style.right = ''
  }))
}

// ── size ──
let width = 0
/** Fit the cut again and draw every tile anew. */
export function layout(): void {
  fit()
  drawn.clear()
  ruler.dataset.key = ''
  refresh()
}
new ResizeObserver(() => {
  if (state.busy || landing || Math.abs(strip.clientWidth - width) < 1) return
  width = strip.clientWidth
  layout()
}).observe(strip)
onPictures(() => {
  drawn.clear()
  refresh()
})
