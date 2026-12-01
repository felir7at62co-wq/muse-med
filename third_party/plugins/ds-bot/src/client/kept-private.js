import { createElement as h, useEffect, useRef, useState } from 'react'
import { answersQuestion, heldKeys } from './confirm-guard.js'
import { t } from './i18n.js'

// A deleted private Bot's folder, memory and chats stay closed to the other Bots. Each
// one stays closed until the user lets it go here; the files themselves are not touched.
export function KeptPrivateSection({ roster, actions, run, Section, Row }) {
  const kept = roster.privateArchives ?? []
  const [confirming, setConfirming] = useState(null)
  const askedAt = useRef(0)
  // One section of buttons has one focused button, so one key mark serves them all.
  const keys = useRef(null)
  keys.current ??= heldKeys()
  useEffect(() => {
    if (confirming === null) return undefined
    const timer = setTimeout(() => setConfirming(null), 4000)
    return () => clearTimeout(timer)
  }, [confirming])
  if (kept.length === 0) return null
  const release = (entry, event) => {
    if (confirming !== entry.id) {
      askedAt.current = Date.now()
      setConfirming(entry.id)
      return
    }
    if (!answersQuestion(askedAt.current, Date.now(), event?.detail, keys.current.held())) return
    setConfirming(null)
    void run(actions.releasePrivate(entry.id))
  }
  return h(Section, { title: t('Closed after deletion · {count}', { count: kept.length }) },
    kept.map(entry => h(Row, {
      key: entry.id,
      label: entry.name,
      hint: confirming === entry.id ? t('Click again to remove. Other Bots can then read its folder, memory and chats.') : entry.workDir,
    }, h('button', {
      type: 'button', className: `bt-soft bt-soft-sm${confirming === entry.id ? ' bt-danger' : ''}`,
      onKeyDown: keys.current.onKeyDown, onKeyUp: keys.current.onKeyUp, onClick: event => release(entry, event),
    }, t('Remove protection')))))
}
