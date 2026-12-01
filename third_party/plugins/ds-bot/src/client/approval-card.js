import { createElement as h, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CellEmpty } from './cell-empty.js'
import { SettledQuestion, noteJustAnswered } from './questions.js'
import { language, t } from './i18n.js'
import { approvalDetail } from '../shared/approval-detail.js'

// -------------------------------------------------------------------------
// Muse: an approval a Bot's own chat waits for sits in the transcript, at the call that asks, and looks
// like an `ask_user` card; the message box stays. The decision is DSH's own pending approval: this only
// moves where it is shown. A call the transcript does not draw keeps DSH's card above the message box.

// Answered approvals a window remembers per Session, so a card folds in place instead of vanishing.
const SETTLED_MAX = 50
const NONE = {}

const own = (state, sessionId) => state[sessionId] ?? NONE
export function withPending(state, pending) {
  return { ...state, [pending.sessionId]: { ...own(state, pending.sessionId), pending } }
}
export function withoutPending(state, pending) {
  const current = own(state, pending.sessionId)
  if (current.pending !== pending) return state
  const { pending: _gone, ...rest } = current
  return { ...state, [pending.sessionId]: rest }
}
/** Keep how an approval ended: `allowed`, `rejected` or `closed` for one withdrawn unanswered. */
export function withSettled(state, sessionId, callId, entry) {
  const current = own(state, sessionId)
  const { [callId]: _old, ...others } = current.settled ?? NONE
  const kept = Object.entries(others).slice(-(SETTLED_MAX - 1))
  return { ...state, [sessionId]: { ...current, settled: Object.fromEntries([...kept, [callId, entry]]) } }
}

/** What the card asks, in the interface language where the asker localized it: a first line and what follows it. */
export function approvalText(pending) {
  const texts = pending.displayReason
  const text = (texts ? texts[language()] ?? texts[language().split('-')[0]] ?? texts.en : pending.reason)?.trim()
  if (!text) return { title: t('{tool} needs your approval', { tool: pending.toolName }), lines: '' }
  const [title, ...lines] = text.split('\n')
  return { title: title.trim(), lines: lines.join('\n').trim() }
}

/** What a folded card keeps of an approval. */
export function endedText(pending) {
  const { title, lines } = approvalText(pending)
  return { title, detail: lines }
}

// Requests of one turn are asked one after the other at the same place: a press meant for the first must not
// answer the next one unread.
export const ARM_MS = 1000
function useArmed(...identity) {
  const since = useMemo(() => performance.now(), identity)
  return () => performance.now() - since >= ARM_MS
}

// A press that ends off the button leaves no focus behind, where the next Space would answer.
function Choice({ label, busy, onClick }) {
  return h('button', { type: 'button', className: 'bt-q-opt', disabled: busy, onMouseDown: event => event.preventDefault(), onClick },
    h('span', { className: 'bt-q-body' }, h('span', { className: 'bt-q-label' }, label)))
}

// No letter keys and no Enter: a choice is made by pressing its own button.
function PendingCard({ pending, detail, actions }) {
  const [busy, setBusy] = useState(false)
  const box = useRef(null)
  const armed = useArmed(pending.key)
  const { title, lines } = approvalText(pending)
  const answer = (outcome) => {
    if (busy || !pending.answerable || !armed()) return
    setBusy(true)
    noteJustAnswered('question', pending.key, box.current?.offsetHeight)
    actions.noteApprovalAnswer?.(pending, { key: pending.key, title, detail: [lines, detail].filter(Boolean).join('\n'), outcome: outcome === 'allowed-once' ? 'allowed' : 'rejected' })
    void pending.answer(outcome).catch((error) => {
      setBusy(false)
      actions.noteApprovalAnswer?.(pending, undefined)
      actions.reportError?.(error, 'approval')
    })
  }
  return h('div', { ref: box, className: 'bt-q bt-approval', role: 'group', 'aria-label': t('Waiting for your approval'), 'aria-busy': busy || undefined },
    h('div', { className: 'bt-approval-strip' }, h('span', { className: 'bt-approval-dot', 'aria-hidden': true }), t('Waiting for your approval')),
    h('div', { className: 'bt-q-head' }, h('div', { className: 'bt-q-text' },
      h('p', { className: 'bt-q-title' }, title),
      lines ? h('div', { className: 'bt-q-detail bt-approval-lines' }, lines) : null,
      detail ? h('pre', { className: 'bt-approval-detail', tabIndex: 0 }, detail) : null)),
    h('div', { className: 'bt-q-list', role: 'group' },
      h(Choice, { label: t('Allow once'), busy, onClick: () => answer('allowed-once') }),
      h(Choice, { label: t('Reject'), busy, onClick: () => answer('rejected') })))
}

function SettledCard({ entry }) {
  const options = [{ label: t('Allow once') }, { label: t('Reject') }]
  const question = { id: entry.key, question: entry.title, detail: entry.detail, options }
  // A card that ended without this window's answer may have been allowed or rejected somewhere else, so it
  // does not claim to have been dismissed.
  return h(SettledQuestion, entry.outcome === 'closed'
    ? { question, closed: 'elsewhere' }
    : { question, answer: { selected: [options[entry.outcome === 'allowed' ? 0 : 1].label] } })
}

/**
 * The approval at its call in the transcript: waiting, or how it ended. A waiting approval is drawn only at a call
 * that still runs: a provider may use a call id again in a later turn, and the earlier call is over.
 */
export function ApprovalCell({ callId, arg, approvals, actions, running = true }) {
  const pending = running && approvals?.pending?.callId === callId ? approvals.pending : undefined
  const settled = approvals?.settled?.[callId]
  // A provider may use a call id again: a new request is asked, not shown as the one already answered.
  if (settled !== undefined && (pending === undefined || settled.key === pending.key)) return h('div', { className: 'bt-q-inline bt-approval-done' }, h(SettledCard, { entry: settled }))
  if (pending === undefined) return h(CellEmpty)
  return h('div', { className: 'bt-q-inline' }, h(PendingCard, { key: pending.key, pending, detail: approvalDetail(pending.toolName, arg), actions }))
}

/** Whether the transcript draws an approval at this call; `running` is false for a call that already has its result. */
export const drawsApproval = (approvals, callId, running = true) => Boolean(callId) && ((running && approvals?.pending?.callId === callId) || approvals?.settled?.[callId] !== undefined)

// DSH's seat for a pending approval, where its card would replace the message box. It tells the transcript
// about the approval and then shows nothing (its mark brings the message box back, see APPROVAL_CSS), or
// draws DSH's own card while no call in the transcript carries it.
export function ApprovalSeat({ matched, renderFactorySlot, useCards, actions }) {
  const drawn = useCards?.(state => state[matched.sessionId]?.[matched.callId] > 0) === true
  const armed = useArmed(matched.key, drawn)
  useLayoutEffect(() => actions.notePendingApproval?.(matched), [matched])
  if (drawn) return h('span', { className: 'bt-approval-seat', hidden: true })
  return renderFactorySlot('conversation.approval.card', {
    requestKey: matched.key, title: Object.values(approvalText(matched)).filter(Boolean).join(' '), ...(matched.callId === undefined ? {} : { callId: matched.callId }),
    canAnswer: () => matched.answerable && armed(), onAllow: () => matched.answer('allowed-once'), onReject: () => matched.answer('rejected'),
  })
}

export const APPROVAL_CSS = `
[data-chain-overlay-fallback="conversation.composer"]:has(~ .bt-approval-seat),[data-chain-overlay-fallback="conversation.composer"]:has(~ * .bt-approval-seat){display:contents!important}
/* The colors of DSH's own approval card, while the card waits. */
.bt-q.bt-approval{overflow:hidden;padding-top:0;border:1px solid var(--dsw-alias-state-warn-secondary);box-shadow:none}
.bt-approval-strip{display:flex;align-items:center;gap:8px;margin:0 -16px;padding:10px 16px;background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-state-warn-primary);font-size:13px;line-height:18px}
.bt-approval-dot{flex:none;width:6px;height:6px;border-radius:50%;background:currentColor}
.bt-approval-lines{margin-top:2px;max-height:min(40vh,320px);overflow:auto;white-space:pre-line;overflow-wrap:anywhere}
.bt-approval-done .bt-key{display:none}
.bt-approval .bt-q-opt{padding-left:12px;animation:bt-approval-arm ${ARM_MS}ms ease-in}
@keyframes bt-approval-arm{from{opacity:.4}}
.bt-approval .bt-q-opt+.bt-q-opt::before{left:12px}
.bt-approval-detail{margin:8px 0 0;padding:8px 12px;max-height:240px;overflow:auto;border-radius:12px;background:var(--bt-hover);color:var(--bt-ink);font:12px/18px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
`
