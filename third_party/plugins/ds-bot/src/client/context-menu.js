import { createElement as h, Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isMuted, toggleMuted } from './notifications.js'
import { inkFill } from './inks.js'
import { isMainOf } from './sources.js'
import { currentPart } from './text.js'
import { GearIcon, PinIcon, UnreadIcon, PencilIcon, StarLineIcon, CopyIcon, HideIcon, TrashIcon, FolderIcon, PlusIcon, CheckIcon, PeopleIcon, SignOutIcon } from './icons.js'
import { BotMark, RoomAvatar } from './mark.js'
import { useEscape } from './overlay-hooks.js'
import { stepMenuFocus, useViewport, viewBottom } from './motion.js'
import { t } from './i18n.js'

const SECTION_COLORS = ['blue', 'orange', 'green', 'violet', 'rose']

function sectionMoveItems(entry, roster, actions) {
  const sections = roster.sections ?? []
  return [
    ...sections.map(sec => [
      sec.name,
      FolderIcon,
      () => actions.setFlags(entry.id, { sectionId: entry.sectionId === sec.id ? null : sec.id }),
      false,
      entry.sectionId === sec.id,
    ]),
    entry.sectionId ? [t('Remove from section'), FolderIcon, () => actions.setFlags(entry.id, { sectionId: null })] : null,
    [t('Move to new section…'), PlusIcon, async () => {
      const sec = await actions.saveSection({ items: [entry.id] })
      if (sec?.id) actions.beginSectionRename(sec.id)
    }],
  ].filter(Boolean)
}

// Muse: the question Delete turns into takes no click this soon after it appears, nor the
// second click of a double-click: a double-click on Delete would otherwise answer it.
export const CONFIRM_DELAY_MS = 350
/**
 * Whether a click answers the Delete question.
 * @param {number} askedAt - when the question appeared (ms)
 * @param {number} now - when the click came (ms)
 * @param {number} clicks - the click's count in a row (`event.detail`)
 * @returns {boolean}
 */
export const answersQuestion = (askedAt, now, clicks = 1) => clicks < 2 && now - askedAt >= CONFIRM_DELAY_MS

export function ContextMenu({ menu, roster, actions, useWork, leaving = false }) {
  useEscape(() => actions.closeMenu())
  const ref = useRef(null)
  const trigger = useRef(typeof document === 'undefined' ? null : document.activeElement)
  useEffect(() => {
    const onDown = (event) => { if (!(event.target instanceof Element) || !event.target.closest('.bt-menu')) actions.closeMenu() }
    const onKey = (event) => { stepMenuFocus(ref.current, event, trigger.current) }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true) }
  }, [])
  const [place, setPlace] = useState({ left: menu.x, top: menu.y })
  // Muse: Delete on a Bot asks once: the first press turns the item into the question.
  const [confirmation, setConfirmation] = useState(null)
  const confirming = confirmation === menu && !leaving
  const askedAt = useRef(0)
  const tick = useViewport()
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect()
    if (!box) return
    setPlace({ left: Math.max(8, Math.min(menu.x, window.innerWidth - box.width - 8)), top: Math.max(8, Math.min(menu.y, viewBottom() - box.height - 8)) })
  }, [menu.x, menu.y, tick, confirming])
  if (menu.kind === 'section' || menu.kind === 'section-add') return h(SectionMenu, { menu, roster, actions, leaving })
  const bot = roster.byId[menu.id]
  const room = roster.roomsById[menu.id]
  const entry = bot ?? room
  // Only a Bot that is waiting on a hand-off offers to give one up.
  const waitsRaw = useWork && bot ? useWork(work => JSON.stringify(work.waiting?.[bot.id] ?? null)) : 'null'
  const waits = useMemo(() => JSON.parse(waitsRaw), [waitsRaw])
  if (entry === undefined) return null
  const isMainBot = isMainOf(roster, menu.id)
  // Muse: every Main Bot is a sidebar tile, which is neither pinned nor filed in a section.
  const isTile = isMainBot
  const mainCount = (roster.mainBotIds ?? []).length
  // Muse: a Bot has no settings page; its menu sets it as Main Bot and deletes it. A Bot is
  // not pinned, copied or hidden from here; a group chat keeps those.
  const groups = [
    [
      isTile || bot ? null : [entry.pinned ? t('Unpin') : t('Pin'), PinIcon, () => actions.setFlags(menu.id, { pinned: !entry.pinned })],
      [t('Mark as Unread'), UnreadIcon, () => actions.markUnread(menu.id)],
      [isMuted(entry.id) ? t('Unmute notifications') : t('Mute notifications'), UnreadIcon, () => toggleMuted(entry.id)],
    ],
    isTile ? [] : sectionMoveItems(entry, roster, actions),
    [
      bot ? [t('Rename Bot'), PencilIcon, () => actions.renameBot(bot.id)] : null,
      room ? [t('Group settings'), GearIcon, () => actions.openSettings('groups', room.id)] : null,
      room ? [t('Rename group'), PencilIcon, () => actions.renameBot(room.id)] : null,
      bot && !isMainBot && bot.private !== true ? [t('Make Main Bot'), StarLineIcon, () => actions.setMain(bot.id, true)] : null,
      bot && isMainBot && mainCount > 1 ? [t('Remove Main Bot role'), StarLineIcon, () => actions.setMain(bot.id, false)] : null,
    ],
    [[t('Copy conversation ID'), CopyIcon, () => navigator.clipboard?.writeText(bot ? currentPart(bot) : menu.id)]],
    bot ? (waits?.waits ?? []).map(item => [t('Give up waiting for {name}', { name: item.name ?? t('a Bot') }), SignOutIcon, () => actions.abandonWork(item.id)]) : [],
    [
      room ? [t('Hide from sidebar'), HideIcon, () => actions.setFlags(menu.id, { hidden: true })] : null,
      room ? [t('Delete group'), TrashIcon, () => actions.deleteRoom(menu.id), true] : null,
      bot && !isMainBot
        ? [confirming ? t('Delete {name}?', { name: bot.name }) : t('Delete'), TrashIcon,
            confirming
              ? (event) => {
                  if (!answersQuestion(askedAt.current, Date.now(), event?.detail)) return undefined
                  actions.closeMenu()
                  return actions.deleteBot(bot.id)
                }
              : () => { askedAt.current = Date.now(); setConfirmation(menu) },
            true, false, true, 'delete-bot']
        : null,
    ],
  ].map(group => group.filter(Boolean)).filter(group => group.length > 0)
  return h('div', { ref, className: 'bt-menu', role: 'menu', 'aria-label': t('{name} actions', { name: bot?.name ?? room.name }), style: place, 'data-leaving': leaving || undefined },
    groups.map((group, index) => h(Fragment, { key: index },
      index > 0 ? h('div', { className: 'bt-menu-sep', role: 'separator' }) : null,
      // `stay` keeps the menu open: the item asks its question in place.
      group.map(([label, Icon, run, danger, checked, stay, itemKey]) => h('button', {
        key: itemKey ?? label, type: 'button', role: 'menuitem', disabled: leaving, className: danger ? 'bt-danger' : undefined,
        onKeyDown: itemKey === 'delete-bot' ? (event) => { if (event.key === 'Enter' && event.repeat) event.preventDefault() } : undefined,
        onClick: (event) => { if (!stay) actions.closeMenu(); void Promise.resolve(run(event)).catch(error => actions.reportError(error, 'menu')) },
      }, h(Icon), h('span', { className: 'bt-menu-label' }, label), checked ? h('span', { className: 'bt-menu-check' }, h(CheckIcon)) : null)))))
}

function SectionMenu({ menu, roster, actions, leaving }) {
  const ref = useRef(null)
  const trigger = useRef(typeof document === 'undefined' ? null : document.activeElement)
  useEffect(() => {
    const onKey = (event) => { stepMenuFocus(ref.current, event, trigger.current) }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  const [place, setPlace] = useState({ left: menu.x, top: menu.y })
  const tick = useViewport()
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect()
    if (!box) return
    setPlace({ left: Math.max(8, Math.min(menu.x, window.innerWidth - box.width - 8)), top: Math.max(8, Math.min(menu.y, viewBottom() - box.height - 8)) })
  }, [menu.x, menu.y, tick])
  const sections = roster.sections ?? []
  const index = sections.findIndex(sec => sec.id === menu.id)
  const sec = sections[index]
  if (sec === undefined) return null
  if (menu.kind === 'section-add') {
    const candidates = [
      ...roster.bots.filter(bot => !isMainOf(roster, bot.id) && !bot.hidden).map(bot => ({ kind: 'bot', item: bot })),
      ...roster.rooms.filter(room => !room.hidden).map(room => ({ kind: 'room', item: room })),
    ]
    return h('div', { ref, className: 'bt-menu bt-sec-add-menu', role: 'menu', 'aria-label': t('Add to {name}', { name: sec.name }), style: place, 'data-leaving': leaving || undefined },
      h('button', {
        type: 'button', role: 'menuitem',
        onClick: () => { actions.closeMenu(); actions.openNewChat('create', sec.id) },
      }, h(PlusIcon), h('span', { className: 'bt-menu-label' }, t('Create new Bot'))),
      h('button', {
        type: 'button', role: 'menuitem',
        onClick: () => { actions.closeMenu(); actions.openNewChat('group', sec.id) },
      }, h(PeopleIcon), h('span', { className: 'bt-menu-label' }, t('Create group chat'))),
      candidates.length > 0 ? h(Fragment, null,
        h('div', { className: 'bt-menu-sep', role: 'separator' }),
        h('div', { className: 'bt-menu-sub-head' }, t('Add existing')),
        h('div', { className: 'bt-sec-add-list' },
          candidates.map(({ kind, item }) => {
            const inside = item.sectionId === sec.id
            const otherSec = item.sectionId && !inside ? sections.find(s => s.id === item.sectionId)?.name : undefined
            return h('button', {
              key: item.id, type: 'button', role: 'menuitem',
              onClick: () => {
                actions.closeMenu()
                void Promise.resolve(actions.setFlags(item.id, { sectionId: inside ? null : sec.id })).catch(error => actions.reportError(error, 'menu'))
              },
            },
            kind === 'room' ? h(RoomAvatar, { room: item, roster, size: 18 }) : h(BotMark, { bot: item, size: 18 }),
            h('span', { className: 'bt-menu-label' }, item.name),
            inside ? h('span', { className: 'bt-menu-check' }, h(CheckIcon)) : otherSec ? h('span', { className: 'bt-menu-hint' }, otherSec) : null)
          }))) : null)
  }
  const move = (delta) => {
    const next = sections.map(entry => entry.id)
    const target = index + delta
    if (target < 0 || target >= next.length) return
    const [picked] = next.splice(index, 1)
    next.splice(target, 0, picked)
    void Promise.resolve(actions.reorderSections(next)).catch(error => actions.reportError(error, 'menu'))
  }
  return h('div', { ref, className: 'bt-menu', role: 'menu', 'aria-label': t('{name} actions', { name: sec.name }), style: place, 'data-leaving': leaving || undefined },
    h('button', {
      type: 'button', role: 'menuitem',
      onClick: () => { actions.closeMenu(); actions.beginSectionRename(sec.id) },
    }, h(PencilIcon), h('span', { className: 'bt-menu-label' }, t('Rename section'))),
    h('button', {
      type: 'button', role: 'menuitem',
      onClick: () => { actions.closeMenu(); actions.openNewChat('create', sec.id) },
    }, h(PlusIcon), h('span', { className: 'bt-menu-label' }, t('Create new Bot'))),
    h('div', { className: 'bt-menu-sep', role: 'separator' }),
    h('div', { className: 'bt-menu-sub-head' }, t('Section color')),
    h('div', { className: 'bt-menu-colors' },
      h('button', {
        type: 'button', className: 'bt-menu-color-dot', 'aria-label': t('None'), title: t('None'), 'aria-pressed': !sec.color,
        style: { background: 'var(--bt-hover)' },
        onClick: () => { actions.closeMenu(); void Promise.resolve(actions.saveSection({ id: sec.id, color: null })).catch(error => actions.reportError(error, 'menu')) },
      }),
      SECTION_COLORS.map(color => h('button', {
        key: color, type: 'button', className: 'bt-menu-color-dot', 'aria-label': t(color[0].toUpperCase() + color.slice(1)), title: t(color[0].toUpperCase() + color.slice(1)), 'aria-pressed': sec.color === color,
        style: { background: inkFill(color) },
        onClick: () => { actions.closeMenu(); void Promise.resolve(actions.saveSection({ id: sec.id, color })).catch(error => actions.reportError(error, 'menu')) },
      }))),
    index > 0 ? h('button', { type: 'button', role: 'menuitem', onClick: () => { actions.closeMenu(); move(-1) } }, h(FolderIcon), h('span', { className: 'bt-menu-label' }, t('Move section up'))) : null,
    index < sections.length - 1 ? h('button', { type: 'button', role: 'menuitem', onClick: () => { actions.closeMenu(); move(1) } }, h(FolderIcon), h('span', { className: 'bt-menu-label' }, t('Move section down'))) : null,
    h('div', { className: 'bt-menu-sep', role: 'separator' }),
    h('button', {
      type: 'button', role: 'menuitem', className: 'bt-danger',
      onClick: () => { actions.closeMenu(); void Promise.resolve(actions.deleteSection(sec.id)).catch(error => actions.reportError(error, 'menu')) },
    }, h(TrashIcon), h('span', { className: 'bt-menu-label' }, t('Ungroup section'))))
}
