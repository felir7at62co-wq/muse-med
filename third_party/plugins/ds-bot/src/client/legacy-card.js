/** Existing chat records can outlive the host that served their interactive cards. */
import { createElement as h } from 'react'
import { t } from './i18n.js'

/**
 * @param {string | undefined} session - A legacy route needs a conversation to authorize the project.
 * @returns {boolean} Older hosts without a capability declaration can still serve a live card.
 */
export function canReadLegacyCard(session) {
  return typeof session === 'string' && session !== '' && globalThis.window?.dshDesktop?.legacyCards !== false
}

/**
 * @param {number} status - HTTP status from a legacy host.
 * @returns {boolean} Whether the requested card route or session is unavailable.
 */
export function missingCardRoute(status) {
  return [404, 405, 410, 501].includes(status)
}

/**
 * @param {{ title: string, project: string, episode?: number }} props - Only the metadata stored with the tool result.
 * @returns {object} A read-only summary without the full local path, media requests or editing actions.
 */
export function LegacyCardSummary({ title, project, episode }) {
  const folder = project.split(/[\\/]/u).filter(Boolean).at(-1)
  const detail = Number.isSafeInteger(episode) && episode > 0 ? t('Episode {n}', { n: episode }) : undefined
  return h('div', { className: 'bt-ac bt-ac-empty', role: 'status' },
    h('div', null, [title, folder, detail].filter(Boolean).join(' · ')),
    h('div', null, t('This card is read-only here. Check the project folder for files.')))
}
