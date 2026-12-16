// The versions of the selected shot: small videos beside the big picture, newest on top.
import { adopt, closeTake, openTake, seek, start } from './stage.ts'
import { chosen, drawFrame, edit, onChange, picked, placed, refresh, state, takeRange, urlOf, version, versionsOf } from './state.ts'
import { onPictures } from './media.ts'
import type { Version } from './state.ts'
import type { Clip } from '../src/cut.ts'
import { $, LIST, POP, arrange, flip, icon, make, noHover, play as animate, seconds, still } from './util.ts'

const shelf = $('shelf')
interface Cell { node: HTMLElement; drawn: string; state: string }
let cells = new Map<string, Cell>()
let shown = ''
let focused = ''

/** Use a version in the cut; the tiles of the strip move to their new places. */
let around: (draw: () => void) => void = draw => { draw() }
export const onAdopt = (how: (draw: () => void) => void): void => { around = how }
/** A version that is the video project's clip is chosen there first; the host says whether it was. */
let choose: ((clipId: string, item: Version) => Promise<boolean>) | undefined
export const onChoose = (how: (clipId: string, item: Version) => Promise<boolean>): void => { choose = how }
const choosing = new Set<string>()
export function take(clipId: string, key: string): void {
  const item = version(key), own = placed(clipId)
  if (item === undefined || own === undefined || own.clip.take === key) return
  if (item.clipId === undefined || choose === undefined) { adopt(clipId, key, change => edit(change, around)); return }
  if (choosing.has(clipId)) return
  choosing.add(clipId)
  void choose(clipId, item).then((done) => { if (done) adopt(clipId, key, change => edit(change, around)) }).finally(() => { choosing.delete(clipId) })
}

// ── a thumbnail plays while the mouse is on it ──
function hover(cell: Cell, clip: Clip, item: Version): void {
  let video: HTMLVideoElement | undefined
  let wait: ReturnType<typeof setTimeout> | undefined
  const leave = (): void => {
    clearTimeout(wait)
    video?.remove()
    video = undefined
  }
  cell.node.onpointerenter = (event) => {
    if (event.pointerType === 'touch' || still() || noHover() || item.state !== 'ready') return
    wait = setTimeout(() => {
      const now = placed(clip.id)?.clip ?? clip
      const [lo, hi] = takeRange(item, now)
      const el = make('video')
      video = el
      el.muted = true
      el.playsInline = true
      el.src = urlOf(item.source)
      el.currentTime = (lo + 1) / 1000
      el.onseeked = () => { el.classList.add('on') }
      cell.node.querySelector('.picture')!.append(el)
      el.play().catch(() => undefined)
      const turn = (): void => {
        if (video !== el) return
        if (el.currentTime * 1000 >= hi - 12 || el.ended) {
          el.currentTime = (lo + 1) / 1000
          el.play().catch(() => undefined)
        }
        requestAnimationFrame(turn)
      }
      requestAnimationFrame(turn)
    }, 90)
  }
  cell.node.onpointerleave = leave
  cell.node.onpointercancel = leave
}

function makeCell(key: string): Cell {
  const node = make('div', 'take')
  node.dataset.key = key
  node.setAttribute('role', 'option')
  node.innerHTML = '<div class="picture"><canvas></canvas></div><span class="n"></span><span class="d"></span>'
    + '<span class="ring"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="17"/><circle class="part" cx="20" cy="20" r="17" pathLength="100"/></svg><b></b></span>'
    + `<span class="why"><b>失败</b><span></span></span><button type="button" class="use" tabindex="-1">${icon('check')}<span>采用</span></button><i class="dot"></i>`
  return { node, drawn: '', state: '' }
}
function drawCell(cell: Cell, clip: Clip, item: Version, number: number): void {
  const { node } = cell
  const adopted = clip.take === item.key
  const viewed = state.view?.key === item.key || (state.view === undefined && adopted)
  if (cell.state !== item.state) {
    if (cell.state === 'running' && item.state === 'ready') {
      // The finished picture comes out of the blur.
      const canvas = node.querySelector('canvas')
      if (canvas !== null) animate(canvas, [{ filter: 'blur(9px)', opacity: 0.55, transform: 'scale(1.08)' }, { filter: 'blur(0)', opacity: 1, transform: 'none' }], { duration: 620, easing: 'cubic-bezier(.3,.8,.3,1)' })
      animate(node, [{ scale: '.94' }, { scale: '1' }], POP)
    }
    cell.state = item.state
    node.dataset.state = item.state
    hover(cell, clip, item)
  }
  node.classList.toggle('adopted', adopted)
  node.classList.toggle('viewed', viewed)
  node.classList.toggle('fresh', item.fresh)
  node.setAttribute('aria-selected', String(viewed))
  node.querySelector('.n')!.textContent = String(number)
  const [lo, hi] = takeRange(item, clip)
  const length = adopted ? clip.outMs - clip.inMs : hi - lo
  node.querySelector('.d')!.textContent = item.state === 'ready' ? `${seconds(length)}s` : ''
  node.querySelector('.why span')!.textContent = item.reason
  const words = item.state === 'failed' ? `失败：${item.reason}` : item.state === 'queued' ? '排队' : item.state === 'running' ? '生成中' : `${seconds(length)} 秒${adopted ? '，采用' : ''}`
  node.setAttribute('aria-label', `第 ${String(number)} 版，${words}`)
  const use = node.querySelector<HTMLButtonElement>('.use')!
  use.setAttribute('aria-label', adopted ? `第 ${String(number)} 版，已采用` : `采用第 ${String(number)} 版`)
  use.disabled = adopted
  drawProgress(cell, item)
  const key = `${item.source}|${String(lo)}|${item.state}`
  if (cell.drawn === key) return
  cell.drawn = key
  const canvas = node.querySelector('canvas')!
  const ratio = Math.min(2, window.devicePixelRatio || 1)
  canvas.width = Math.round(72 * ratio)
  canvas.height = Math.round(128 * ratio)
  const context = canvas.getContext('2d')
  if (context === null) return
  // What is being made, or failed, shows the shot it replaces, out of focus.
  const base = item.state === 'ready' ? item : versionsOf(clip)[0] ?? item
  const [from, to] = takeRange(base, clip)
  drawFrame(context, base.source, from + 120, from, to, 0, 0, canvas.width, canvas.height)
}
// The host reports where a version stands, not how far it is: a running one turns its ring, a queued one waits.
function drawProgress(cell: Cell, item: Version): void {
  if (item.state !== 'queued' && item.state !== 'running') return
  cell.node.querySelector('.ring b')!.textContent = item.state === 'queued' ? '排队' : '生成中'
  cell.node.querySelector<SVGElement>('.part')!.style.strokeDashoffset = item.state === 'queued' ? '100' : '72'
}
/** Progress only; the rest of the list is not touched. */
export function drawShelfJobs(): void {
  for (const [key, cell] of cells) {
    const item = version(key)
    if (item !== undefined) drawProgress(cell, item)
  }
}

const ordered = (clip: Clip): Version[] => versionsOf(clip).toReversed()
onChange(() => {
  const own = chosen()
  if (own === undefined) { shelf.hidden = true; return }
  const { clip } = own
  const list = ordered(clip)
  // The versions show for one shot at a time, and only once it has another version to choose.
  shelf.hidden = picked().length !== 1 || !list.some(item => item.state === 'ready' && item.key !== clip.take)
  if (shelf.hidden) return
  const other = shown !== clip.id
  if (other) {
    shown = clip.id
    cells = new Map()
    focused = ''
    shelf.scrollTop = 0
  }
  const numbers = new Map(versionsOf(clip).map((item, index) => [item.key, index + 1]))
  const added: HTMLElement[] = []
  const draw = (): void => {
    for (const item of list) {
      let cell = cells.get(item.key)
      if (cell === undefined) {
        cell = makeCell(item.key)
        cells.set(item.key, cell)
        added.push(cell.node)
      }
      drawCell(cell, clip, item, numbers.get(item.key) ?? 0)
    }
    for (const key of [...cells.keys()]) if (!list.some(item => item.key === key)) cells.delete(key)
    arrange(shelf, list.map(item => cells.get(item.key)!.node))
    if (!list.some(item => item.key === focused)) focused = state.view?.key ?? clip.take
    for (const [key, cell] of cells) cell.node.tabIndex = key === focused ? 0 : -1
  }
  if (other) draw()
  else {
    flip(() => [...shelf.children] as HTMLElement[], draw, LIST)
    for (const node of added) animate(node, [{ opacity: 0, transform: 'translateY(-14px) scale(.86)' }, { opacity: 1, transform: 'none' }], POP)
    if (added.length > 0) shelf.scrollTo({ top: 0, behavior: still() ? 'auto' : 'smooth' })
  }
})

function open(key: string): void {
  const own = chosen(), item = version(key)
  if (own === undefined || item?.state !== 'ready') return
  if (own.clip.take === key) {
    closeTake()
    seek(own.start)
    void start('single')
  } else void openTake(own.clip.id, key, state.view?.compare === true)
}
shelf.addEventListener('click', (event) => {
  const node = event.target instanceof Element ? event.target.closest<HTMLElement>('.take') : null
  const own = chosen()
  if (node === null || own === undefined || node.dataset.key === undefined) return
  focused = node.dataset.key
  if (event.target instanceof Element && event.target.closest('.use') !== null) take(own.clip.id, node.dataset.key)
  else open(node.dataset.key)
})
shelf.addEventListener('keydown', (event) => {
  const own = chosen()
  if (own === undefined) return
  const keys = ordered(own.clip).map(item => item.key)
  const at = keys.indexOf(focused)
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    const key = keys[Math.max(0, Math.min(keys.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]
    if (key === undefined || key === focused) return
    focused = key
    open(key)
    refresh()
    cells.get(key)?.node.focus()
  } else if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    take(own.clip.id, focused)
    cells.get(focused)?.node.focus()
  }
})
onPictures(() => {
  for (const cell of cells.values()) cell.drawn = ''
  refresh()
})
$('adopt').onclick = () => {
  const view = state.view
  if (view !== undefined) take(view.clip, view.key)
}
