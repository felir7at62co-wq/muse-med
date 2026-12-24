/** Render main-process milestones, then let the greeting take over the particle mark. */
const api = window.dshBootScene
const scene = document.getElementById('scene')
const mark = document.getElementById('mark')
const brand = document.getElementById('brand')
const caption = document.getElementById('caption')
const steps = document.getElementById('steps')
const note = document.getElementById('note')
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
const SLOW_MS = 8000

let view
let active
let slowTimer
let leaving = false
let disposed = false

function render(next) {
  if (disposed || leaving || next === null || (view && next.revision <= view.revision)) return
  view = next
  document.documentElement.lang = next.locale
  document.title = next.label
  scene.setAttribute('aria-label', next.label)
  brand.textContent = next.brand
  if (steps.children.length !== next.done.length) {
    steps.replaceChildren(...next.done.map(() => document.createElement('i')))
  }
  const now = next.done.indexOf(false)
  next.done.forEach((done, i) => {
    steps.children[i].className = done ? 'done' : i === now ? 'now' : ''
  })
  caption.textContent = now < 0 ? next.readyCaption : next.captions[now]
  if (active !== now) {
    active = now
    clearTimeout(slowTimer)
    note.textContent = ''
    if (now >= 0) slowTimer = setTimeout(() => { note.textContent = view.slowCaption }, SLOW_MS)
  }
  scene.hidden = false
  if (next.landing !== undefined) void leave(next.landing)
}

async function leave(landing) {
  leaving = true
  clearTimeout(slowTimer)
  if (!reduced.matches && typeof document.body.animate === 'function') {
    const box = mark.getBoundingClientRect()
    const travel = landing !== null && box.width > 0 && mark.naturalWidth > 0
    const timing = { duration: travel ? 480 : 260, easing: 'cubic-bezier(.24,.72,.25,1)', fill: 'forwards' }
    const animations = []
    if (travel) {
      const dx = landing.x - (box.left + box.width / 2)
      const dy = landing.y - (box.top + box.height / 2)
      const transform = 'translate(' + dx + 'px,' + dy + 'px) scale(' + landing.size / box.width + ')'
      animations.push(mark.animate([{ transform: 'none' }, { transform }], timing))
    }
    // Keep the backdrop opaque until the mark is moving, then reveal the real workspace.
    animations.push(document.body.animate([{ opacity: 1, offset: travel ? 0.25 : 0 }, { opacity: 0 }], timing))
    await Promise.allSettled(animations.map(animation => animation.finished))
  }
  if (!disposed) await api.finished()
}

const unsubscribe = api.subscribe(render)
window.addEventListener('pagehide', () => {
  disposed = true
  clearTimeout(slowTimer)
  unsubscribe()
}, { once: true })
void api.status().then(render)
