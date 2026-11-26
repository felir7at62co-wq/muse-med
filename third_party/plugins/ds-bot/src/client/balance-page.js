import { createElement as h, useEffect, useState } from 'react'
import { t } from './i18n.js'
import { SPEND_LIMIT_MAX_YUAN, spendLimits } from '../shared/spend-limit.js'

// From this cost up, spending asks for the owner's own yes on a card, in every permission mode; below it it goes ahead.
function SpendLimit({ label, value, save }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => {
    const number = Number(text)
    if (text.trim() !== '' && Number.isFinite(number) && number >= 0 && number <= SPEND_LIMIT_MAX_YUAN) {
      if (number !== value) save(number)
    } else setText(String(value))
  }
  return h('input', { className: 'bt-input bt-set-number', type: 'number', min: 0, max: SPEND_LIMIT_MAX_YUAN, step: 100, 'aria-label': label, value: text, onChange: event => setText(event.target.value), onBlur: commit, onKeyDown: event => { if (event.key === 'Enter') event.target.blur() } })
}

/** The owner's spending rule, the Jubian balance and the way to the model usage. */
export function BalancePage({ roster, actions, run, Section, Row }) {
  return h('div', { className: 'bt-settings-form' },
    h(Section, { title: t('Spending') },
      h(Row, { label: t('Ask me before spending more than (CNY)') },
        h(SpendLimit, { label: t('Ask me before spending more than (CNY)'), value: spendLimits(roster?.prefs).limitYuan, save: limitYuan => run(actions.setPrefs({ spendLimit: { limitYuan } })) }))),
    h(Section, { title: t('Jubian') }, h(Row, { label: t('Jubian balance is not connected yet') })),
    h(Section, { title: t('Muse model usage') },
      h('button', { type: 'button', className: 'bt-set-row', onClick: () => actions.openSettings('usage') }, t('View model usage'))))
}
