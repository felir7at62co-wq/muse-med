/**
 * Names of the Muse gateway's session cookie that the console browser partition may hold: the release gateway's and the
 * development site's. Their `__Host-` prefix requires Secure, Path=/ and no Domain.
 */
export const MUSE_CONSOLE_COOKIE_NAMES: ReadonlySet<string> = new Set(['__Host-muse', '__Host-muse-dev'])
