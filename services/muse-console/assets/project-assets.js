// The divider keeps its browser preference when the live asset region updates.
(() => {
  const workbench = document.querySelector('[data-asset-workbench]')
  const divider = workbench?.querySelector('.pa-divider input')
  if (!divider) return

  const key = 'muse-console.project-assets.gallery-width'
  let preferred = null
  try {
    const value = Number(localStorage.getItem(key))
    if (Number.isSafeInteger(value) && value > 0) preferred = value
  } catch (error) {
    // Storage can be unavailable inside an embedded browser.
  }

  let layout = null
  let drag = null

  function resize() {
    const available = workbench.clientWidth
    if (available < 560) {
      layout = null
      return
    }
    const min = 176
    const max = Math.min(Math.floor(available * .55), available - 280)
    const width = Math.min(max, Math.max(min, preferred ?? Math.round(available * .29)))
    if (layout?.available === available && layout.width === width) return
    layout = { available, min, max, width }
    workbench.style.setProperty('--pa-gallery-width', width + 'px')
    divider.min = String(available - max)
    divider.max = String(available - min)
    divider.value = String(available - width)
    divider.setAttribute('aria-valuetext', width + ' 像素')
  }

  function change(desired) {
    if (!layout) return false
    const width = Math.round(Math.min(layout.max, Math.max(layout.min, desired)))
    if (width === layout.width) return false
    preferred = width
    resize()
    return true
  }

  function store() {
    try {
      localStorage.setItem(key, String(preferred))
    } catch (error) {
      // The current page still keeps the last chosen width.
    }
  }

  divider.addEventListener('pointerdown', (event) => {
    if (!layout || !event.isPrimary || event.button !== 0) return
    event.preventDefault()
    drag = { pointer: event.pointerId, x: event.clientX, width: layout.width, preferred }
    divider.focus({ preventScroll: true })
    divider.setPointerCapture(event.pointerId)
    workbench.setAttribute('data-resizing', '')
  })

  divider.addEventListener('pointermove', (event) => {
    if (drag?.pointer === event.pointerId) change(drag.width + drag.x - event.clientX)
  })

  function stop(event) {
    if (drag?.pointer !== event.pointerId) return
    const previous = drag.preferred
    drag = null
    workbench.removeAttribute('data-resizing')
    if (event.type !== 'pointerup') {
      preferred = previous
      resize()
    } else if (preferred !== previous) store()
  }

  divider.addEventListener('pointerup', stop)
  divider.addEventListener('pointercancel', stop)
  divider.addEventListener('lostpointercapture', stop)
  divider.addEventListener('input', () => {
    if (layout && !drag && change(layout.available - divider.valueAsNumber)) store()
  })
  divider.addEventListener('keydown', (event) => {
    if (!layout || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    const offset = (event.key === 'ArrowLeft' ? 1 : -1) * 12
    if (change(layout.width + offset)) store()
  })

  resize()
  new ResizeObserver(resize).observe(workbench)
})()
