/** Real Bot sidebar and CSS with local roster and row operations. */
import { createElement as h, useState, useSyncExternalStore } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { TeamSidebar, SIDEBAR_CSS } from '../../../../../../third_party/plugins/ds-bot/src/client/sidebar.js'
import { SHELL_CSS } from '../../../../../../third_party/plugins/ds-bot/src/client/styles.js'
import { FALLBACK_SIDEBAR_WIDTH, toggledPref } from '../../../../../../third_party/plugins/ds-bot/src/client/frame-layout.js'
import { installFrameWatch } from '../../../../../../third_party/plugins/ds-bot/src/client/frame-watch.js'
import { snapshotStore } from '../../../../../../third_party/plugins/ds-bot/src/client/settings-shell.js'

export const inject = ['slots', 'layout', 'locale']

/** Mount the real navigation components inside the shipped SidebarRoot. */
export function apply(ctx) {
  const labels = { leave: 'Leave fixture Bot mode', restore: 'Restore fixture Bot mode' }
  ctx.effect(() => ctx.locale.register('fixtureBotRail', { en: labels, zh: labels }))
  const bots = Array.from({ length: 24 }, (_, index) => ({ id: index === 0 ? 'chief' : `writer-${index}`,
    name: index === 0 ? 'Muse coordinator' : `Writer ${index}`, createdAt: index + 1 }))
  const roster = { bots, rooms: [], agents: [], byId: Object.fromEntries(bots.map(bot => [bot.id, bot])),
    roomsById: {}, agentOf: {}, mainBotId: 'chief', mainBotIds: ['chief'], ready: true, exchangeTurns: {} }
  const sessions = { ids: [], byId: {} }
  const noStatus = new Map()
  const frame = snapshotStore({ viewport: innerWidth, sidebarWidth: FALLBACK_SIDEBAR_WIDTH, collapsedWidth: 0 })
  const ui = snapshotStore({ unread: {}, leftDrawer: false })
  const pref = snapshotStore('open')
  let shown = 'open'
  const note = (id) => { document.documentElement.dataset.fixtureBotSelected = id }
  const setSidebarPref = (value) => {
    if (value !== 'hidden') shown = value
    pref.set(value)
  }
  const setLeftDrawer = (leftDrawer) => ui.set(state => ({ ...state, leftDrawer }))
  const actions = {
    toggleSidebar: () => ctx.layout.toggleSidebar(),
    toggleLeftHidden: () => { setLeftDrawer(false); setSidebarPref(toggledPref(pref.getSnapshot(), shown)) },
    setSidebarPref,
    setSidebarWidth: (sidebarWidth) => frame.set(state => ({ ...state, sidebarWidth })),
    setLeftDrawer,
    openSession: note,
    openPalette: () => note('search'), openSettings: () => note('settings'), openNewChat: () => note('new'),
    clearUnread() {}, landOn() {}, openMenu() {},
  }
  const hook = store => selector => selector(useSyncExternalStore(store.subscribe, store.getSnapshot))
  const useFrame = hook(frame)
  const useUi = hook(ui)
  const useSidebarPref = hook(pref)
  function Sidebar(props) {
    return h(TeamSidebar, { ...props, actions, useFrame, useUi, useSidebarPref,
      useRoster: select => select(roster), useRegistry: select => select({}), useSessions: select => select(sessions),
      useSessionStatus: select => select(noStatus), useSessionRetainInfo: (_id, select) => select(undefined),
      useActivity: select => select({}), useWork: select => select({ approvals: [], rooms: {}, waiting: {} }),
      useUpdate: select => select({}),
    })
  }
  let releaseShell
  const activate = () => {
    const style = document.createElement('style')
    style.dataset.plugin = '@fixture/bot-sidebar-rail'
    style.textContent = SHELL_CSS + SIDEBAR_CSS
    document.head.append(style)
    const releaseRail = ctx.layout.hideSidebarRail()
    const releaseFrame = installFrameWatch(frame)
    const releaseSlot = ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register({
      name: 'sidebar.workspaces', priority: -100,
    }, Sidebar))
    releaseShell = () => {
      releaseSlot(); releaseFrame(); releaseRail(); style.remove()
    }
  }
  function Controls({ t }) {
    const [active, setActive] = useState(true)
    return h(Button, { 'data-fixture-bot-mode': active ? 'bot' : 'classic',
      style: { position: 'fixed', right: 12, bottom: 12, pointerEvents: 'auto' },
      onClick: () => {
        if (active) { releaseShell?.(); releaseShell = undefined }
        else activate()
        setActive(!active)
      },
    }, t(active ? 'leave' : 'restore'))
  }
  ctx.effect(() => { activate(); return () => { releaseShell?.(); releaseShell = undefined } })
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'fixture-bot-rail-control', locale: 'fixtureBotRail',
  }, Controls))
}
