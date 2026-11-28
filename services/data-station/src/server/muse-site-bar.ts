/** Server-rendered copy of the Muse website header so the data station shows it on first paint, with the same links, order and brand. */
import type { UserIdentity } from '../shared/types.ts';

// The formal Muse spider the gateway serves without sign-in (services/muse-accounts/site-shell.mjs shows the same image).
const MARK = '<img class="muse-site-mark" src="/assets/muse-logo.png" alt="" width="22" height="22">';

function escape(value: string): string {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

/**
 * Renders the Muse header with the same links as the gateway's `siteNavigation`: the console, the computers to operate
 * remotely, the data station, and account management for administrators.
 * @param muse Signed-in Muse account; its admin flag shows the account management link only.
 * @returns Escaped header HTML.
 */
export function renderMuseSiteBar(muse: NonNullable<UserIdentity['muse']>): string {
  const links: Array<[string, string]> = [['/console/', '管理台'], ['/computers', '我的电脑'], ['/data/', '数据站'],
    ...(muse.admin ? [['/admin', '用户管理']] as Array<[string, string]> : [])];
  return `<header class="muse-site-bar" data-testid="muse-site-bar"><div class="muse-site-bar-inner"><a class="muse-site-brand" href="/console/" aria-label="Muse 首页">${MARK}<span>Muse</span></a>`
    + `<nav class="muse-site-navigation" aria-label="Muse 导航">${links.map(([href, label]) => `<a href="${href}"${href === '/data/' ? ' aria-current="page"' : ''}>${label}</a>`).join('')}`
    + `<a class="muse-site-identity" href="/account">${escape(muse.username)}</a></nav></div></header>`;
}

/**
 * Inserts the header right after the opening body tag of the built page.
 * @param html Built index page.
 * @param user Confirmed account, or null.
 * @returns The page with the header for Muse sign-in accounts, otherwise unchanged.
 */
export function withMuseSiteBar(html: string, user: UserIdentity | null): string {
  if (!user?.muse) return html;
  return html.replace(/<body([^>]*)>/i, (_tag, attributes: string) => `<body${attributes} class="has-muse-bar">${renderMuseSiteBar(user.muse!)}`);
}
