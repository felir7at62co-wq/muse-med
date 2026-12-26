/** Content-sized model collapse for the composer's two control groups. */

/**
 * Fit model text beside an inline workspace, then collapse it to an icon when needed.
 * The model seat consumes the row's inherited display variables; wrapping remains
 * available when even the icon cannot fit. Each notification is measured synchronously.
 * @param row - Composer control row with its leading and trailing groups.
 * @returns Disconnect the layout observers and font listener.
 */
export function observeControlRow(row: HTMLElement): () => void {
  const measure = (): void => {
    // Always measure expanded demand, including text changed while collapsed.
    row.removeAttribute('data-model-compact')
    row.style.removeProperty('--dsh-composer-model-max-width')
    const style = getComputedStyle(row)
    const available = row.getBoundingClientRect().width
      - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const widths = Array.from(row.children, child => child.getBoundingClientRect().width)
      .filter(width => width > 0)
    const needed = widths.reduce((sum, width) => sum + width, 0)
      + Math.max(0, widths.length - 1) * parseFloat(style.columnGap)
    if (needed <= available) return
    // In Muse the workspace shares this line. Fit the model into the remaining
    // width before falling back to its icon, keeping room for the effort value.
    const model = row.querySelector('[data-composer-model]')
    if (model !== null && row.querySelector('[data-composer-workspace]') !== null) {
      const preferred = model.getBoundingClientRect().width
      const remaining = Math.floor(preferred + available - needed)
      // Leave a readable majority of the trigger and at least 108px for a
      // short name with effort. A shorter model can fit at the very same width.
      if (remaining >= Math.max(108, preferred * 0.55)) {
        row.style.setProperty('--dsh-composer-model-max-width', `${remaining}px`)
        return
      }
    }
    row.toggleAttribute('data-model-compact', true)
  }
  const resize = new ResizeObserver(measure)
  resize.observe(row)
  for (const child of row.children) resize.observe(child)
  const mutation = new MutationObserver(measure)
  mutation.observe(row, {
    subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ['hidden'],
  })
  const fonts = document.fonts
  fonts.addEventListener('loadingdone', measure)
  measure()
  return () => {
    resize.disconnect()
    mutation.disconnect()
    fonts.removeEventListener('loadingdone', measure)
  }
}
