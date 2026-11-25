// The message box under the card: shots are cited into it, a wish is sent, and the approval card asks before anything is paid.
import { generate } from './jobs.ts'
import { chosen, onChange, picked, placed, poster, state } from './state.ts'
import type { Clip } from '../src/cut.ts'
import { drawCited, onCarry, reveal, select, tile } from './strip.ts'
import { seek } from './stage.ts'
import { $, POP, SHAPE, arrange, clock, icon, make, noHover, play as animate, say, seconds, still } from './util.ts'

const composer = $<HTMLFormElement>('composer'), rail = $('rail'), wish = $<HTMLTextAreaElement>('wish'), send = $<HTMLButtonElement>('send'), talk = $('talk')

/** Jingliu's own estimate for Seedance 2.0 at 720p (charge.py, pricing.py): whole seconds, at least 4, 46 yuan per million tokens. */
function quote(shots: readonly Shot[]): { fen: number; note: string } {
  const length = shots.reduce((sum, shot) => sum + Math.max(4, Math.round(shot.length / 1000)), 0)
  return { fen: Math.ceil(length * 1280 * 720 * 24 / 1024 * 4600 / 1e6), note: `Seedance 按 token 计：${String(shots.length)} 镜 / ${String(length)}s / 720p` }
}

// ── chips ──
const cited: string[] = []
const chips = new Map<string, HTMLElement>()
function makeChip(id: string): HTMLElement {
  const chip = make('span', 'chip')
  chip.dataset.id = id
  chip.innerHTML = `<button type="button" class="go"><span class="thumb"></span><span class="what"><b></b><small></small></span></button><button type="button" class="off" aria-label="移除">${icon('close')}</button>`
  chip.querySelector<HTMLButtonElement>('.go')!.onclick = () => {
    const at = placed(id)
    if (at === undefined) return
    select(id)
    seek(at.start)
    reveal(id)
  }
  chip.querySelector<HTMLButtonElement>('.off')!.onclick = () => { drop(id) }
  chips.set(id, chip)
  return chip
}
function fill(chip: HTMLElement, clip: Clip, index: number, start: number): void {
  const key = `${clip.source}|${String(clip.inMs)}`
  if (chip.dataset.drawn !== key) {
    chip.dataset.drawn = key
    chip.querySelector('.thumb')!.replaceChildren(poster(clip.source, clip.inMs, clip.outMs, 24, 42))
  }
  chip.querySelector('b')!.textContent = `镜头 ${String(index + 1)}`
  chip.querySelector('small')!.textContent = `${clock(start)}–${clock(start + clip.outMs - clip.inMs)}`
  chip.querySelector('.off')!.setAttribute('aria-label', `移除镜头 ${String(index + 1)}`)
}
/** A message box that grows pushes the chat up instead of covering it, when the reader is at its end. */
function keepEnd(change: () => void): void {
  const page = document.documentElement
  const end = scrollY + innerHeight >= page.scrollHeight - 6
  const before = composer.offsetHeight
  change()
  if (end && composer.offsetHeight !== before) scrollTo({ top: page.scrollHeight, behavior: still() ? 'auto' : 'smooth' })
}
function drawChips(): void {
  keepEnd(putChips)
}
function putChips(): void {
  for (const id of [...cited]) {
    if (placed(id) !== undefined) continue
    cited.splice(cited.indexOf(id), 1)
    chips.delete(id)
  }
  arrange(rail, cited.map((id) => {
    const at = placed(id)!
    const chip = chips.get(id) ?? makeChip(id)
    fill(chip, at.clip, at.index, at.start)
    return chip
  }))
  rail.hidden = cited.length === 0
  composer.classList.toggle('tall', cited.length > 0)
  drawCited(cited)
  ready()
}
function drop(id: string): void {
  const at = cited.indexOf(id)
  if (at < 0) return
  cited.splice(at, 1)
  chips.delete(id)
  drawChips()
  wish.focus()
}
/** Bring shots into the message box. */
export function cite(ids: readonly string[], from?: (id: string) => DOMRect | undefined): void {
  const fresh = ids.filter(id => !cited.includes(id) && placed(id) !== undefined)
  const starts = new Map(fresh.map(id => [id, from?.(id) ?? tile(id)?.querySelector('.box')?.getBoundingClientRect()]))
  cited.push(...fresh)
  drawChips()
  if (fresh.length > 0) say(`引用了 ${String(cited.length)} 个镜头`)
  wish.focus({ preventScroll: noHover() })
  if (still()) return
  fresh.forEach((id, index) => {
    const chip = chips.get(id), start = starts.get(id), clip = placed(id)?.clip
    const thumb = chip?.querySelector('.thumb')
    if (chip === undefined || start === undefined || clip === undefined || !(thumb instanceof HTMLElement)) return
    const end = thumb.getBoundingClientRect()
    const flying = make('div', 'flying')
    const height = Math.min(76, start.height), width = height * 9 / 16
    flying.append(poster(clip.source, clip.inMs, clip.outMs, width, height))
    flying.style.width = `${String(width)}px`
    flying.style.height = `${String(height)}px`
    document.body.append(flying)
    const x = start.left + Math.min(start.width, 90) / 2 - width / 2, y = start.top
    const scale = end.width / width
    const flight = flying.animate([
      { transform: `translate(${String(x)}px,${String(y)}px) scale(1)`, opacity: 1 },
      { transform: `translate(${String((x * 0.35 + end.left * 0.65))}px,${String(Math.min(y, end.top) - 18)}px) scale(${String((1 + scale) / 2)})`, opacity: 1, offset: 0.5 },
      { transform: `translate(${String(end.left)}px,${String(end.top)}px) scale(${String(scale)})`, opacity: 1 },
    ], { duration: 420, delay: index * 60, easing: 'cubic-bezier(.35,.1,.25,1)', fill: 'both' })
    thumb.style.opacity = '0'
    const done = (): void => {
      flying.remove()
      thumb.style.opacity = ''
      animate(chip, [{ scale: '.94' }, { scale: '1' }], POP)
    }
    flight.onfinish = done
    flight.oncancel = done
    animate(chip, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], SHAPE, { delay: index * 60 })
  })
}
export function citePicked(): void {
  cite(picked().map(item => item.clip.id))
}
onChange(drawChips)

// ── a shot can be carried here by hand ──
onCarry({
  over: (x, y) => {
    const box = composer.getBoundingClientRect()
    return x >= box.left - 12 && x <= box.right + 12 && y >= box.top - 28 && y <= innerHeight
  },
  hint: (on) => { composer.classList.toggle('catch', on) },
  drop: (id, ghost) => { cite([id], () => ghost) },
})

// ── writing ──
function ready(): void {
  send.disabled = wish.value.trim() === ''
}
function grow(): void {
  keepEnd(() => {
    wish.style.height = 'auto'
    wish.style.height = `${String(Math.min(120, wish.scrollHeight))}px`
  })
  ready()
}
wish.addEventListener('input', grow)
wish.addEventListener('keydown', (event) => {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    if (wish.value.trim() !== '') submit(wish.value.trim())
  } else if (event.key === 'Backspace' && wish.value === '' && cited.length > 0) {
    event.preventDefault()
    drop(cited.at(-1)!)
  } else if (event.key === 'Escape') wish.blur()
})
composer.addEventListener('submit', (event) => {
  event.preventDefault()
  if (wish.value.trim() !== '') submit(wish.value.trim())
})

/** Ask for another version of the selected shots as they are. */
export function again(): void {
  const ids = picked().map(item => item.clip.id)
  if (ids.length === 0) return
  for (const id of [...cited]) if (!ids.includes(id)) { cited.splice(cited.indexOf(id), 1); chips.delete(id) }
  for (const id of ids) if (!cited.includes(id)) cited.push(id)
  drawChips()
  submit('再出一版')
}

function down(): void {
  requestAnimationFrame(() => { scrollTo({ top: document.documentElement.scrollHeight, behavior: still() ? 'auto' : 'smooth' }) })
}
interface Shot { id: string; number: number; clip: Clip; length: number }
function submit(message: string): void {
  const shots: Shot[] = cited.map((id) => {
    const at = placed(id)!
    return { id, number: at.index + 1, clip: at.clip, length: at.clip.outMs - at.clip.inMs }
  }).sort((left, right) => left.number - right.number)
  const row = make('div', 'row me')
  const bubble = make('div', 'bubble')
  if (shots.length > 0) {
    const list = make('span', 'cites')
    for (const shot of shots) {
      const item = make('span', 'cited')
      item.append(poster(shot.clip.source, shot.clip.inMs, shot.clip.outMs, 18, 32), make('span', '', `镜头 ${String(shot.number)}`))
      list.append(item)
    }
    bubble.append(list)
  }
  bubble.append(make('span', 'text', message))
  row.append(bubble)
  talk.append(row)
  animate(row, [{ opacity: 0, transform: 'translateY(12px) scale(.97)' }, { opacity: 1, transform: 'none' }], SHAPE)
  cited.length = 0
  chips.clear()
  wish.value = ''
  grow()
  drawChips()
  down()
  const dots = make('div', 'row')
  dots.innerHTML = '<div class="bubble dots" aria-label="Muse 在想"><i></i><i></i><i></i></div>'
  setTimeout(() => { talk.append(dots); down() }, 260)
  setTimeout(() => {
    dots.remove()
    if (shots.length === 0) {
      reply('先选一个镜头，按「引用」，再说想怎么改。')
      return
    }
    ask(shots, message)
  }, 1100)
}
function reply(words: string): void {
  const row = make('div', 'row')
  row.append(make('div', 'bubble', words))
  talk.append(row)
  animate(row, [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }], SHAPE)
  down()
}

// ── the fixed approval card, drawn like DS Bot draws it in the chat ──
function ask(shots: readonly Shot[], message: string): void {
  const row = make('div', 'row wide')
  const card = make('div', 'ask')
  card.setAttribute('role', 'group')
  card.setAttribute('aria-label', '等你批准')
  const title = shots.length === 1 ? `重新生成镜头 ${String(shots[0]!.number)}` : `重新生成 ${String(shots.length)} 个镜头`
  const { fen: cost, note } = quote(shots)
  const head = make('div', 'ask-strip')
  head.append(make('i'), '等你批准')
  const body = make('div', 'ask-body')
  const list = make('div', 'ask-list')
  for (const shot of shots) {
    const item = make('span')
    item.append(poster(shot.clip.source, shot.clip.inMs, shot.clip.outMs, 18, 32), make('b', '', `镜头 ${String(shot.number)}`), make('small', '', `${seconds(shot.length)} 秒`))
    list.append(item)
  }
  const price = make('p', 'ask-price', `预计 ¥${(cost / 100).toFixed(2)} · ${note}`)
  body.append(make('p', 'ask-title', title), list, price, make('pre', '', message))
  const options = make('div', 'ask-options')
  const allow = make('button', '', '允许一次'), reject = make('button', '', '拒绝')
  allow.type = 'button'
  reject.type = 'button'
  options.append(allow, reject)
  card.append(head, body, options)
  row.append(card)
  talk.append(row)
  say(`${title}，预计 ${(cost / 100).toFixed(2)} 元，等你批准`)
  animate(card, [{ opacity: 0, transform: 'translateY(10px) scale(.97)' }, { opacity: 1, transform: 'none' }], SHAPE)
  down()
  const settle = (answer: string): void => {
    const from = card.getBoundingClientRect().height
    card.className = 'ask done'
    card.removeAttribute('aria-label')
    card.replaceChildren(make('p', 'ask-title', title), make('p', 'ask-answer', answer))
    const to = card.getBoundingClientRect().height
    animate(card, [{ height: `${String(from)}px`, overflow: 'hidden' }, { height: `${String(to)}px`, overflow: 'hidden' }], SHAPE)
    say(answer)
  }
  allow.onclick = () => {
    settle('允许一次')
    shots.forEach((shot, index) => { generate(shot.clip, index * 500) })
    const first = shots.find(shot => placed(shot.id) !== undefined)
    if (first !== undefined) {
      if (!shots.some(shot => shot.id === state.selected)) select(first.id)
      reveal(first.id)
    }
    $('strip').scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' })
  }
  reject.onclick = () => { settle('拒绝') }
}

$('cite').onclick = citePicked
$('again').onclick = again
/** Cite the selected shot and start writing. */
export function citeKey(): void {
  if (chosen() !== undefined) citePicked()
}
