// Muse: where the gateway's sign-in page opens. The Feishu app comes first, so the person confirms
// with the Feishu account already signed in there instead of a browser's first-run pages; a phone
// without Feishu opens the page in its browser.

/** Where the sign-in page opened; `none` when nothing on the phone could open it. */
export type SignInPageOpener = 'feishu' | 'browser' | 'none'

/**
 * The Feishu AppLink that opens `page` in Feishu's own web view. Its `feishu://` form opens the
 * Feishu app directly and fails when Feishu is not installed (Feishu 5.10 and later), where the
 * https form would first show Feishu's download page in the browser.
 * @param page - The gateway's sign-in page.
 * @returns The Feishu link.
 */
export function feishuLinkOf(page: string): string {
  return `feishu://applink/client/web_url/open?mode=window&url=${encodeURIComponent(page)}`
}

/**
 * Opens the sign-in page in the Feishu app, or in the phone's browser when Feishu cannot open it.
 * @param page - The gateway's sign-in page.
 * @param open - Opens a link and rejects when nothing on the phone handles it (React Native's `Linking.openURL`).
 * @returns Where the page opened.
 */
export async function openSignInPage(page: string, open: (url: string) => Promise<unknown>): Promise<SignInPageOpener> {
  if (await open(feishuLinkOf(page)).then(() => true, () => false)) return 'feishu'
  return open(page).then(() => 'browser' as const, () => 'none' as const)
}
