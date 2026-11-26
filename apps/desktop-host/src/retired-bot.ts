/** The Desktop Host reserves the legacy muse-bot specifier for its retired plugin guard. */
export const name = 'muse-retired-bot'

/**
 * Reject an explicit attempt to reactivate archived Bot composition through the shared plugin manager.
 * @returns Never; the Desktop workspace uses the bundled ds-bot package.
 */
export function apply(): never { throw new Error('Muse: archived Bot packages cannot be activated. Configure the built-in ds-bot bundle.') }
