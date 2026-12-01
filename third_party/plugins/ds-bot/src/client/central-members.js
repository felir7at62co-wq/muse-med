import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDownIcon, ChevronRightIcon, DotsIcon } from './icons.js'
import { BotAvatar } from './mark.js'
import { stepMenuFocus, viewBottom } from './motion.js'
import { t } from './i18n.js'

const PAGE = 24
// How many members one search in the top palette lists.
const SEARCH_LIMIT = 30
// How long a member's row stays marked after the top search opened the list on it.
const FOUND_MS = 2000
// A pick the list first meets later than this is dropped: opening on it then would move
// the list unasked.
const PICK_FRESH_MS = 10000

async function central(action, fields, signal) {
  const response = await fetch('api/bot/central-members', {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...fields }), signal,
  })
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error('Central member request failed'), { code: result.code })
  return result
}

function failure(error) {
  const messages = {
    'sign-in': 'Sign in with an administrator Muse account.',
    forbidden: 'Sign in with an administrator Muse account.',
    changed: 'This member changed. Refresh and reopen their details.',
    unconfirmed: 'Could not confirm the change. Refresh the member before trying again.',
    refused: 'The account gateway refused this action.',
  }
  return t(messages[error?.code] ?? 'Central member list unavailable')
}

function MemberMenu({ menu, close, choose }) {
  const ref = useRef(null)
  const [position, setPosition] = useState({ left: menu.x, top: menu.y })
  useLayoutEffect(() => {
    const box = ref.current.getBoundingClientRect()
    setPosition({ left: Math.max(8, Math.min(menu.x, window.innerWidth - box.width - 8)),
      top: Math.max(8, Math.min(menu.y, viewBottom() - box.height - 8)) })
    ref.current.querySelector('button')?.focus()
  }, [menu])
  useEffect(() => {
    const dismiss = event => { if (!ref.current?.contains(event.target)) close(false) }
    const keyboard = event => {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation()
        close(true)
      } else stepMenuFocus(ref.current, event, menu.trigger)
    }
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', keyboard, true)
    window.addEventListener('resize', dismiss)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('keydown', keyboard, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [menu, close])
  return createPortal(h('div', { ref, className: 'bt-menu', role: 'menu', 'aria-label': t('Member actions'), style: position },
    h('button', { type: 'button', role: 'menuitem', onClick: () => choose('details') }, t('Member details')),
    h('button', { type: 'button', role: 'menuitem', onClick: () => choose('groups') }, t('Edit groups')),
    !menu.member.own ? h('button', { type: 'button', role: 'menuitem', className: menu.member.disabled ? undefined : 'bt-danger',
      onClick: () => choose('disabled') }, t(menu.member.disabled ? 'Enable account' : 'Disable account')) : null), document.body)
}

function MemberDialog({ member, mode, close, refresh }) {
  const ref = useRef(null)
  const [groups, setGroups] = useState(member.groups)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { ref.current.showModal() }, [])
  const changeGroup = (index, key, value) => setGroups(rows => rows.map((row, i) => i === index ? { ...row, [key]: value } : row))
  const submit = async event => {
    event.preventDefault()
    if (busy || mode === 'details') return
    setBusy(true)
    setError('')
    try {
      await central(mode, { id: member.id, revision: member.revision, groups, disabled: !member.disabled })
      refresh()
      close()
    } catch (cause) {
      setBusy(false)
      setError(failure(cause))
      refresh()
    }
  }
  return createPortal(h('dialog', { ref, className: 'bt-central-dialog', 'aria-label': member.name, onCancel: event => { event.preventDefault(); if (!busy) close() } },
    h('form', { onSubmit: submit },
      h('h2', null, member.name),
      mode === 'details' ? h('div', null,
        h('p', null, t(member.disabled ? 'Account disabled' : 'Waiting for desktop 2.0')),
        member.admin ? h('p', null, t('Admin')) : null,
        member.groups.map(group => h('p', { key: group.name }, group.description ? group.name + ' · ' + group.description : group.name))) : null,
      mode === 'disabled' ? h('p', null, t(member.disabled ? 'Enable {name}?' : 'Disable {name}? Their signed-in sessions will be revoked.', { name: member.name })) : null,
      mode === 'groups' ? h('div', null,
        groups.map((group, index) => h('div', { className: 'bt-central-group', key: index },
          h('input', { 'aria-label': t('Group name'), placeholder: t('Group name'), value: group.name, required: true, maxLength: 100, disabled: busy,
            onChange: event => changeGroup(index, 'name', event.currentTarget.value) }),
          h('input', { 'aria-label': t('Group description'), placeholder: t('Group description'), value: group.description, maxLength: 400, disabled: busy,
            onChange: event => changeGroup(index, 'description', event.currentTarget.value) }),
          h('button', { type: 'button', className: 'bt-central-plain', disabled: busy, onClick: () => setGroups(rows => rows.filter((_, i) => i !== index)) }, t('Remove group')))),
        h('button', { type: 'button', className: 'bt-central-plain', disabled: groups.length >= 50 || busy,
          onClick: () => setGroups(rows => [...rows, { name: '', description: '' }]) }, t('Add group'))) : null,
      error ? h('p', { role: 'alert' }, error) : null,
      h('div', { className: 'bt-central-buttons' },
        h('button', { type: 'button', className: 'bt-central-plain', disabled: busy, onClick: close }, t(mode === 'details' ? 'Close' : 'Cancel')),
        mode !== 'details' ? h('button', { type: 'submit', className: 'bt-central-plain bt-central-save', disabled: busy || Boolean(error) },
          t(mode === 'groups' ? 'Save' : member.disabled ? 'Enable account' : 'Disable account')) : null))), document.body)
}

// The members a search for `wanted` (trimmed, lower case) lists: their name or one of their
// groups' names holds it. Nothing typed lists nobody, so the palette opens as it always did.
export function matchMembers(members, wanted) {
  if (wanted === '') return []
  return members.filter(member => [member.name, ...member.groups.map(group => group.name)].some(value => value.toLocaleLowerCase().includes(wanted))).slice(0, SEARCH_LIMIT)
}

// The roster for the top search: read once, the first time something is typed, and kept
// while the palette stays open. A failed read leaves the search without members.
export function useMemberSearch(on, wanted) {
  const [members, setMembers] = useState([])
  const [reading, setReading] = useState(false)
  if (on && wanted !== '' && !reading) setReading(true)
  useEffect(() => {
    if (!reading) return undefined
    const controller = new AbortController()
    void central('list', {}, controller.signal).then((value) => { if (!controller.signal.aborted) setMembers(value.members) }).catch(() => {})
    return () => controller.abort()
  }, [reading])
  return matchMembers(members, wanted)
}

export function CentralMembers({ useUi, actions }) {
  const [expanded, setExpanded] = useState(false)
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  const [visible, setVisible] = useState(PAGE)
  const [menu, setMenu] = useState(null)
  const [dialog, setDialog] = useState(null)
  // A member picked in the top search (`revealMember`): the list opens, pages down to
  // them, brings their row into view and marks it for a moment.
  const sought = useUi(value => value.memberFocus ?? null)
  const taken = useRef(null)
  const [found, setFound] = useState(null)
  const rootRef = useRef(null)
  const reload = () => refresh(value => value + 1)
  useEffect(() => {
    if (!expanded) return
    const controller = new AbortController()
    void central('list', {}, controller.signal).then(value => {
      if (!controller.signal.aborted) { setState(value); setError('') }
    }).catch(cause => {
      if (!controller.signal.aborted) setError(failure(cause))
    })
    return () => controller.abort()
  }, [expanded, revision])
  const pick = (member, trigger, x, y) => setMenu({ member, trigger, x, y })
  const closeMenu = restore => { if (restore) menu?.trigger.focus(); setMenu(null) }
  const chosen = mode => { setDialog({ member: menu.member, mode, trigger: menu.trigger }); setMenu(null) }
  const closeDialog = () => { dialog?.trigger.focus(); setDialog(null) }
  const members = state?.members ?? []
  useEffect(() => {
    if (sought === null) return
    if (taken.current !== sought.token) {
      // The pick waited while this list was not on screen (a panel had folded the column).
      if (Date.now() - sought.token > PICK_FRESH_MS) { actions.clearMemberFocus(sought.token); return }
      taken.current = sought.token
      setExpanded(true)
    }
    if (state === null) return
    const at = members.findIndex(member => member.id === sought.id)
    if (at >= 0) {
      setVisible(value => Math.max(value, (Math.floor(at / PAGE) + 1) * PAGE))
      setFound(sought.id)
    }
    actions.clearMemberFocus(sought.token)
  }, [sought?.token, state])
  useEffect(() => {
    if (found === null) return undefined
    const row = rootRef.current?.querySelector('[data-found]')
    row?.scrollIntoView({ block: 'center' })
    // The row takes the focus the closing palette gives up, never one the user has since put elsewhere.
    const active = document.activeElement
    if (!active || active === document.body || active.closest('.bt-palette-layer')) row?.querySelector('.bt-row')?.focus({ preventScroll: true })
    const timer = setTimeout(() => setFound(null), FOUND_MS)
    return () => clearTimeout(timer)
  }, [found])
  return h('section', { ref: rootRef, className: 'bt-central', 'aria-label': t('Company members') },
    h('button', { type: 'button', className: 'bt-central-plain bt-central-expand', 'aria-expanded': expanded,
      onClick: () => setExpanded(open => !open) }, t('Company members'), h(expanded ? ChevronDownIcon : ChevronRightIcon)),
    expanded ? h('div', { className: 'bt-central' },
      error ? h('div', { className: 'bt-hint', role: 'alert' }, error, h('button', { type: 'button', className: 'bt-central-plain', onClick: reload }, t('Refresh'))) : null,
      state === null && !error ? h('p', { className: 'bt-hint', role: 'status' }, t('Loading members…')) : null,
      members.slice(0, visible).map(member => h('div', { key: member.id, className: 'bt-central-row', 'data-found': member.id === found || undefined },
        h('button', { type: 'button', className: 'bt-row', onClick: event => setDialog({ member, mode: 'details', trigger: event.currentTarget }),
          onContextMenu: event => { event.preventDefault(); pick(member, event.currentTarget, event.clientX, event.clientY) } },
          h(BotAvatar, { bot: { id: member.id, name: member.name }, size: 30 }),
          h('span', { className: 'bt-row-body' },
            h('span', { className: 'bt-row-name' }, h('span', { className: 'bt-row-title' }, member.name)),
            h('span', { className: 'bt-row-preview' }, t(member.disabled ? 'Account disabled' : 'Waiting for desktop 2.0')))),
        h('button', { type: 'button', className: 'bt-round', 'aria-label': t('Member actions'),
          onClick: event => { const box = event.currentTarget.getBoundingClientRect(); pick(member, event.currentTarget, box.left, box.bottom) } }, h(DotsIcon)))),
      visible < members.length ? h('button', { type: 'button', className: 'bt-central-plain', onClick: () => setVisible(value => value + PAGE) }, t('Show more members')) : null) : null,
    menu ? h(MemberMenu, { menu, close: closeMenu, choose: chosen }) : null,
    dialog ? h(MemberDialog, { ...dialog, close: closeDialog, refresh: reload }) : null)
}
