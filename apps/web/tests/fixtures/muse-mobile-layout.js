/** Mounts the Bot sidebar and pending question against a minimal browser document. */
import { SHELL_CSS, CONVERSATION_CSS } from '../../../../third_party/plugins/ds-bot/src/client/styles.js'
import { createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PendingQuestion } from '../../../../third_party/plugins/ds-bot/src/client/questions.js'
import { SIDEBAR_CSS, TeamSidebar } from '../../../../third_party/plugins/ds-bot/src/client/sidebar.js'
const style = document.createElement('style')
style.textContent = SHELL_CSS + SIDEBAR_CSS + CONVERSATION_CSS
document.head.append(style)
const navigation = document.getElementById('navigation-fixture')
if (navigation) {
  const bot = { id: 'writer', name: 'Open conversation', createdAt: 1 }
  const roster = { bots: [bot], rooms: [], byId: { writer: bot }, roomsById: {}, exchangeTurns: {}, ready: true }
  function NavigationFixture() {
    const [leftDrawer, setLeftDrawer] = useState(false)
    return createElement(TeamSidebar, {
      wide: !leftDrawer && window.innerWidth > 640,
      actions: {
        openSession(id) { navigation.dataset.opened = id; },
        setLeftDrawer,
        toggleLeftHidden() { setLeftDrawer(open => !open); },
      },
      useRoster: pick => pick(roster),
      useUi: pick => pick({ leftDrawer, unread: {} }),
      useSessions: pick => pick({ ids: [], byId: {} }),
      useRegistry: pick => pick({}),
      useUpdate: () => ({}),
      useSessionStatus: pick => pick(new Map()),
      useSessionRetainInfo: (_id, pick) => pick(undefined),
      useActivity: pick => pick({}),
    })
  }
  createRoot(navigation).render(createElement(NavigationFixture))
}
const confirmation = document.getElementById('confirmation-fixture')
if (confirmation) {
  const question = {
    id: 'candidates',
    question: 'Confirm the selected candidates',
    options: Array.from({ length: 18 }, (_, index) => 'Candidate ' + (index + 1) + ': review this source before continuing'),
    multiSelect: true,
    allowCustom: true,
  }
  const actions = {
    answerQuestion(_sessionId, _questionId, answer) { confirmation.dataset.confirmed = answer.selected.join(','); },
  }
  createRoot(confirmation).render(createElement(PendingQuestion, { sessionId: 'fixture', question, actions }))
}
