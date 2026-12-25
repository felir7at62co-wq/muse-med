/** Shared source selection for community archives and development profiles. */

/** Additional source directories in Cloud Bot bundle order. */
export const CLOUD_BOT_SOURCES = Object.freeze(['deep-view', 'dsh-visualize', 'ds-bot'])

/**
 * Select one explicit source or the ordered sources for a profile.
 * @param {Readonly<Record<string, { readonly desktop?: boolean }>>} pins Retained source inventory.
 * @param {string} [only] Source directory to build alone, including a source excluded from Desktop.
 * @param {'desktop' | 'cloud-bot'} [target] Profile to prepare, defaulting to Desktop.
 * @returns {string[]} Selected directories in profile order, or a single named directory.
 * @throws {Error} Unknown or conflicting selections and missing Cloud Bot sources reject before staging.
 */
export function selectCommunitySources(pins, only, target) {
  if (only !== undefined) {
    if (target !== undefined) throw new Error('community plugins: --only and --target cannot be combined')
    if (!Object.hasOwn(pins, only)) throw new Error(`community plugins: unknown source ${only}`)
    return [only]
  }
  if (target !== undefined && target !== 'desktop' && target !== 'cloud-bot') {
    throw new Error(`community plugins: unknown target ${target}, expected desktop or cloud-bot`)
  }
  const desktop = Object.keys(pins).filter(name => pins[name].desktop !== false)
  if (target !== 'cloud-bot') return desktop
  for (const name of CLOUD_BOT_SOURCES) {
    if (!Object.hasOwn(pins, name)) throw new Error(`community plugins: cloud-bot requires source ${name}`)
  }
  return [...desktop.filter(name => !CLOUD_BOT_SOURCES.includes(name)), ...CLOUD_BOT_SOURCES]
}
