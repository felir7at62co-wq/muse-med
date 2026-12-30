/** Startup progress as Muse's production stages, then Muse lands on the Main Bot tile while the page shows through. */
const api = window.dshBootScene
const cast = window.museBootCast
const scene = document.getElementById('scene')
const stage = document.getElementById('stage')
const caption = document.getElementById('caption')
const dots = document.getElementById('dots')
const note = document.getElementById('note')
const flyer = document.getElementById('flyer')
// shell-theme.js runs first in the same global scope and already declares `palette`.
const colorScheme = window.matchMedia('(prefers-color-scheme: dark)')
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
// Stage geometry in viewBox units (600 x 300): Bots stand on the floor line, Muse hangs above them.
const stageX = index => 60 + index * 80
const MUSE = { offset: 29, top: 55, size: 58 }
// A step this long without change gets the reassurance line.
const SLOW_MS = 8000
// Hand-off timings: flight 600ms, then Muse fades on the real avatar; the document reports its exit after both.
const FLIGHT_EXIT_MS = 850
const QUICK_EXIT_MS = 200

let view
let bots = []
let labels = []
let cone
let reel
let hang
let active
let slowTimer
let captionTimer
let leaving = false
let disposed = false
let exitTimer
let fadeTimer

const applyInks = () => {
  for (const [ink, [light, dark]] of Object.entries(cast.inks)) {
    document.documentElement.style.setProperty(`--bt-ink-${ink}`, colorScheme.matches ? dark : light)
  }
}
applyInks()
colorScheme.addEventListener('change', applyInks)
window.addEventListener('pagehide', () => { colorScheme.removeEventListener('change', applyInks) }, { once: true })

function buildStage(count) {
  const bot = (markup, index) => `<g class="bot" data-i="${index}"><ellipse class="shadow" cx="0" cy="-2" rx="34" ry="5"/>`
    + `<g class="bob"><svg x="-50" y="-97" width="100" height="100" viewBox="0 0 100 100" overflow="visible">${markup}</svg>`
    + '<circle class="busy" cx="40" cy="-9" r="8"/></g></g>'
  const spokes = [0, 72, 144, 216, 288].map(angle => `<circle cx="${Math.cos(angle * Math.PI / 180) * 8}" cy="${Math.sin(angle * Math.PI / 180) * 8}" r="2.4"/>`).join('')
  stage.innerHTML = '<svg viewBox="0 0 600 300" aria-hidden="true"><defs><clipPath id="stage-clip"><rect width="600" height="300" rx="16"/></clipPath></defs>'
    + '<g clip-path="url(#stage-clip)"><rect class="wall" width="600" height="236"/><rect class="floor" y="236" width="600" height="64"/>'
    + '<g class="cone"><path d="M-12 0 L12 0 L46 234 L-46 234Z"/><ellipse cx="0" cy="233" rx="40" ry="7"/></g>'
    + cast.stages.slice(0, count).map(bot).join('')
    + `<g class="reel"><g class="wheel"><circle class="disc" r="13"/><circle r="4"/>${spokes}</g></g>`
    + `<g class="hang"><g class="swing"><line class="thread" x1="0" y1="-10" x2="0" y2="${MUSE.top + 7}"/>`
    + `<svg class="muse" x="${-MUSE.offset}" y="${MUSE.top}" width="${MUSE.size}" height="${MUSE.size}" viewBox="0 0 100 100" overflow="visible">${cast.muse}</svg></g></g>`
    + `<g class="labels">${Array.from({ length: count }, (_, index) => `<text class="label" x="${stageX(index)}" y="268"></text>`).join('')}</g>`
    + '</g></svg>'
  bots = [...stage.querySelectorAll('.bot')]
  bots.forEach((element, index) => { element.style.setProperty('--i', String(index)) })
  labels = [...stage.querySelectorAll('.label')]
  cone = stage.querySelector('.cone')
  reel = stage.querySelector('.reel')
  hang = stage.querySelector('.hang')
  dots.replaceChildren(...Array.from({ length: count }, () => document.createElement('i')))
}

function setCaption(text) {
  if (caption.dataset.text === text) return
  caption.dataset.text = text
  clearTimeout(captionTimer)
  if (reduced.matches || caption.textContent === '') { caption.textContent = text; caption.classList.remove('swap'); return }
  // Staggered cross-fade: the old line is gone in 70ms, the new one starts at 110ms.
  caption.classList.add('swap')
  captionTimer = setTimeout(() => { caption.textContent = text; caption.classList.remove('swap') }, 110)
}

function render(next) {
  if (disposed || next === null || leaving || (view !== undefined && next.revision <= view.revision)) return
  const first = view === undefined
  view = next
  document.documentElement.lang = next.locale
  document.title = next.label
  scene.setAttribute('aria-label', next.label)
  if (first) { buildStage(next.done.length); scene.classList.add('instant') }
  // The earliest unfinished step works under the spotlight; finished ones stay lit whatever order they finished in.
  const now = next.done.indexOf(false)
  bots.forEach((bot, index) => {
    const working = index === now
    bot.classList.toggle('now', working)
    bot.style.transform = `translate(${stageX(index)}px, ${working ? 228 : 232}px) scale(${working ? 0.8 : 0.72})`
    bot.style.opacity = now < 0 || working || next.done[index] ? '1' : '0.45'
    labels[index].textContent = next.stages[index]
    labels[index].classList.toggle('lit', working || next.done[index])
    dots.children[index].className = next.done[index] ? 'done' : working ? 'now' : ''
  })
  const x = stageX(now < 0 ? bots.length - 1 : now)
  cone.style.transform = `translateX(${x}px)`
  cone.style.opacity = now < 0 ? '0' : '1'
  reel.style.transform = now < 0 ? `translate(${x + 30}px, 196px)` : `translate(${x}px, 136px)`
  hang.style.transform = `translateX(${now < 0 ? 300 : x}px)`
  setCaption(now < 0 ? next.readyCaption : next.captions[now])
  if (now !== active) {
    active = now
    clearTimeout(slowTimer)
    note.classList.remove('shown')
    if (now >= 0) slowTimer = setTimeout(() => { note.textContent = view.slowCaption; note.classList.add('shown') }, SLOW_MS)
  }
  if (first) {
    scene.hidden = false
    requestAnimationFrame(() => { requestAnimationFrame(() => { scene.classList.remove('instant'); scene.classList.add('ready') }) })
  }
  if (next.landing !== undefined) leave(next.landing)
}

function fly(landing) {
  const box = stage.getBoundingClientRect()
  if (box.width === 0 || scene.hidden) return false
  const scale = box.width / 600
  let hangX = 300
  try { hangX = new DOMMatrixReadOnly(getComputedStyle(hang).transform).m41 } catch (error) { console.warn('boot scene: Muse position unreadable', error) }
  const from = { left: box.left + (hangX - MUSE.offset) * scale, top: box.top + MUSE.top * scale, size: MUSE.size * scale }
  const to = { left: landing.x - landing.size / 2, top: landing.y - landing.size / 2, size: landing.size }
  // The stage and the flying copy briefly share a document. Their SVG masks need separate IDs.
  flyer.innerHTML = `<svg viewBox="0 0 100 100" overflow="visible">${cast.muse.replaceAll('boot-muse', 'boot-flyer')}</svg>`
  Object.assign(flyer.style, { left: `${to.left}px`, top: `${to.top}px`, width: `${to.size}px`, height: `${to.size}px`,
    transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.size / to.size})`, opacity: '1' })
  hang.classList.add('gone')
  flyer.getBoundingClientRect()
  requestAnimationFrame(() => { flyer.classList.add('flying'); flyer.style.transform = 'none' })
  fadeTimer = setTimeout(() => { flyer.classList.add('gone') }, 650)
  return true
}

function leave(landing) {
  leaving = true
  clearTimeout(slowTimer)
  const flying = landing !== null && !reduced.matches && fly(landing)
  document.body.classList.add('leaving')
  document.body.classList.toggle('quick', !flying)
  exitTimer = setTimeout(() => { void api.finished() }, flying ? FLIGHT_EXIT_MS : QUICK_EXIT_MS)
}

const unsubscribe = api.subscribe(render)
window.addEventListener('pagehide', () => {
  disposed = true
  clearTimeout(slowTimer)
  clearTimeout(captionTimer)
  clearTimeout(fadeTimer)
  clearTimeout(exitTimer)
  unsubscribe()
}, { once: true })
void api.status().then(render)
