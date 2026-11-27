import { t } from './i18n.js'

const childMessages = {
  running: '{name} is still working',
  returned: '{name} returned a result',
  ended: '{name} ended without handing back',
  unknown: '{name} has no confirmed run status',
}

/** List pending answers and child handbacks with their last confirmed state. */
export function botWaitRows(wait, userWaits = []) {
  const rows = userWaits.map(card => ({
    key: `user:${card.sessionId}:${card.id}`,
    label: t(card.overdue ? 'Still waiting for your answer' : 'Waiting for your answer'),
    since: card.askedAt,
  }))
  for (const child of wait?.childRuns ?? []) {
    const message = childMessages[child.state] ?? childMessages.unknown
    rows.push({ key: `child:${child.id}`, label: t(message, { name: child.name }), since: child.since })
  }
  return rows
}

/** Keep the sidebar preview short when one Bot has several open waits. */
export function botWaitPreview(rows) {
  if (rows.length === 0) return ''
  const first = rows[0].label
  return rows.length === 1 ? first : t('{first} · +{count}', { first, count: rows.length - 1 })
}
