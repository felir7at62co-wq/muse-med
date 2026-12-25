/** Community sources shared by the archive builder and the development profile preparer. */

/** Additional source directories in Cloud Bot bundle order. */
export const CLOUD_BOT_SOURCES: readonly ['deep-view', 'dsh-visualize', 'ds-bot']

/**
 * Select one explicit source or the ordered sources for a profile.
 * @param pins Retained source inventory.
 * @param only Source directory to build alone, including a source excluded from Desktop.
 * @param target Profile to prepare, defaulting to Desktop.
 * @returns Selected source directories with the Cloud Bot additions last.
 * @throws Unknown or conflicting selections and missing Cloud Bot sources reject before staging.
 */
export function selectCommunitySources(
  pins: Readonly<Record<string, { readonly desktop?: boolean }>>,
  only?: string,
  target?: 'desktop' | 'cloud-bot',
): string[]
