// The editing trial page: wires the parts together. Muse code; only ../src/cut.ts holds the cut list.
import { citeKey } from './chat.ts'
import { comeIn, running } from './jobs.ts'
import { onAdopt } from './shelf.ts'
import { closeTake, drawPlayhead, seek, showPlayhead, toggle, toggleCompare, warm } from './stage.ts'
import { addVersion, chosen, cut, onChange, state, total } from './state.ts'
import { joinSelected, layout, redo, removeSelected, shiftSelected, splitAtPlayhead, tile, toggleMute, trimToPlayhead, undo } from './strip.ts'
import { $, flip, typing } from './util.ts'

// ── what the page opens with ──
// Shot 2 has a version that failed and one that is being made; shot 3 already has a second version.
const two = cut.clip('A2')!, three = cut.clip('A3')!
addVersion({ video: 'A', from: two.from, to: two.to, source: 'a0', lo: two.lo, hi: two.hi }, { state: 'failed', progress: 0, reason: '参考图 2 被判违规' })
addVersion({ video: 'A', from: three.from, to: three.to, source: 'a1', lo: three.lo, hi: three.hi })
state.selected = 'A2'
state.playhead = two.inMs
layout()
running('A2', 0.18, 15000)
comeIn()
onAdopt((draw) => { flip(() => state.layout.map(item => tile(item.clip.id)).filter(node => node !== undefined), draw) })
layout()
warm()

// ── buttons ──
$('undo').onclick = undo
$('redo').onclick = redo
$('split').onclick = splitAtPlayhead
$('join').onclick = joinSelected
$('remove').onclick = removeSelected
$('mute').onclick = toggleMute
$('restart').onclick = () => { location.reload() }

// ── the list, for whoever builds this ──
const list = $('json'), dev = $('dev')
onChange(() => {
  const rows = cut.clips().map(clip => `  ${JSON.stringify(clip).replaceAll('":', '": ').replaceAll(',"', ', "')}`)
  list.textContent = rows.length === 0 ? '[]\n' : `[\n${rows.join(',\n')}\n]\n`
})
$('showList').onclick = () => {
  dev.hidden = !dev.hidden
  $('showList').setAttribute('aria-expanded', String(!dev.hidden))
  if (!dev.hidden) dev.scrollIntoView({ block: 'nearest' })
}
layout()

// ── keys ──
addEventListener('keydown', (event) => {
  if (state.busy || typing(event.target) || event.defaultPrevented) return
  const command = event.metaKey || event.ctrlKey
  if (command && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (event.shiftKey) redo()
    else undo()
    return
  }
  if (command) return
  const onButton = event.target instanceof HTMLElement && event.target.closest('button') !== null
  if (event.altKey) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      shiftSelected(event.key === 'ArrowLeft' ? -1 : 1)
    }
    return
  }
  if (event.key === ' ') {
    if (onButton) return
    event.preventDefault()
    toggle()
  } else if (event.key === 'Escape') {
    if (state.view !== undefined) {
      closeTake()
      showPlayhead()
    }
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault()
    // In the list of versions the key would seem to mean the version.
    if (!(event.target instanceof HTMLElement && event.target.closest('#shelf') !== null)) removeSelected()
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    const step = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1000 : 100)
    seek(Math.max(0, Math.min(total(), state.playhead + step)))
    drawPlayhead(true)
  } else if (event.key === '@') {
    event.preventDefault()
    citeKey()
  } else if (event.key === '[') trimToPlayhead('l')
  else if (event.key === ']') trimToPlayhead('r')
  else if (event.key.toLowerCase() === 's') splitAtPlayhead()
  else if (event.key.toLowerCase() === 'j') joinSelected()
  else if (event.key.toLowerCase() === 'm') toggleMute()
  else if (event.key.toLowerCase() === 'c' && state.view !== undefined && chosen() !== undefined) toggleCompare()
})
