import { call } from './api.js'
import { isHex, inkText, paintCss } from './inks.js'
import { DEFAULT_MASK, SHAPES, markupCache, maskOf } from './characters.js'
import { clearLoginPayments, createSource, EMPTY_ROSTER, indexRoster } from './sources.js'
import { teamActions } from './team-actions.js'
import { themeCss, shellTokens, registry, registerShape, registerTheme, allThemes, layoutOf, effectsOf, widthOf, flatWidthOf, selectedThemeId } from './themes.js'
import { readSkinSurfaceVars, writeSkinSurfaceVars } from './skin.js'
import { MENTION_ORIGIN, currentPart } from './text.js'
import { SHELL_CSS, CONVERSATION_CSS, botOwnCss, installStyles, installCompiledStyles } from './styles.js'
import { PROVIDERS_CSS } from './providers-page.js'
import { AGENT_PRESET_CSS } from './agent-preset-menu.js'
import { APPEARANCE_PAGE_CSS } from './appearance-page.js'
import { SHORTCUTS_PAGE_CSS } from './shortcuts-page.js'
import { INBOX_CSS } from './inbox.js'
import { lookOf } from './mark.js'
import { MUSE_BRAND_CSS } from './muse-brand.js'
import { ACCOUNT_CSS } from './account-page.js'
import { DRAWER_SLOTS } from './details-drawer.js'
import { TeamSidebar, YouAvatar, AccountLauncher, FooterAccount, BrandMark, BrandName, SIDEBAR_CSS, holdShellShortcuts } from './sidebar.js'
import { installSettingsShell, SETTINGS_SHELL_CSS } from './settings-shell.js'
import { frameLayout, readSidebar, writeSidebar, switchColumn } from './frame-layout.js'
import { installFrameWatch } from './frame-watch.js'
import { HeaderPill } from './header.js'
import { ComposerPlus, ComposerVoice, menuIcons } from './composer.js'
import { CHATS_SOURCE, atSources } from './at-menu.js'
import { BtwDock, BtwTurnTail } from './btw.js'
import { SIDE_CSS, sideSource } from './side-chat.js'
import { VOICE_BUNDLE, closingReplyText, requestPreparation } from './speech.js'
import { sameVersion } from './dsh-offer.js'
import { QuestionCard, QuestionDock } from './questions.js'
import { APPROVAL_CSS, ApprovalSeat, endedText, withPending, withSettled, withoutPending } from './approval-card.js'
import { AnsweredReply, WidgetDock, WIDGET_CSS } from './widget-cell.js'
import { CHANGES_CSS } from './changes-card.js'
import { HandoffDock, HANDOFF_CSS } from './handoff-card.js'
import { AppAccessDock, ComputerHandoffDock, ComputerIndicator, COMPUTER_CSS } from './computer.js'
import { installHeaderNavigation } from './header-navigation.js'
import { AssistantCell, TriggerCell, TurnProcessCell, Nothing, CellEmpty, TurnTailCell, ToolCell } from './cells.js'
import { CARD_CSS, CARD_SLOT, EMPTY_CARDS, cardActions } from './bubble-cards.js'
import { quoteToComposer } from './card-quote.js'
import { CUT_TOOL, CutCard } from './cut-card.js'
import { ASSET_CARD_CSS, ASSET_TOOL, AssetCard } from './asset-card.js'
import { CONSOLE_CARD_CSS, CONSOLE_TOOL, ConsoleCard } from './console-card.js'
import { createLiveSeats } from './console-card-model.js'
import { CONSOLE_FIGURES_CSS } from './console-figures.js'

// Cards drawn as their own block across the conversation, with a full-screen button, instead of inside a bubble.
const BLOCK_CARD_TOOLS = new Set([CUT_TOOL, ASSET_TOOL, CONSOLE_TOOL])
// Muse: how often the account usage bar reads the person's money again.
const CREDIT_READ_MS = 60_000
import { SaveFileAction } from './file-save.js'
import { fileMentionSource } from './mention-source.js'
import { FailureCell, TURN_ERROR_CSS } from './turn-error.js'
import { watchCredit } from './account-credit.js'
import { Overlays } from './overlays.js'
import { createBotBrowsers, serveBrowserReads } from './bot-browsers.js'
import { BROWSER_CSS } from './browser-pane.js'
import { SECRET_CSS, SecretDock } from './secret-card.js'
import { ConnectorDock, MailDock, CONNECTOR_CSS } from './connectors.js'
import { CONNECTORS_PAGE_CSS } from './connectors-page.js'
import { LearningDock, LearningTurnTail, LEARNING_CSS } from './learning-card.js'
import { MODEL_CSS, ModelChoiceDock, DeepSeekSignIn } from './model-menu.js'
import { ReadOnlyDock, READ_ONLY_CSS } from './read-only-dock.js'
import { BOT_SETTINGS_CSS } from './bot-settings.js'
import { AGENT_CARDS_CSS } from './agent-cards.js'
import { AVATAR_LIBRARY_CSS } from './avatar-library.js'
import { GROUP_SETTINGS_CSS } from './group-settings.js'
import { FOLDER_CSS } from './folder-menu.js'
import { USAGE_CSS } from './usage-page.js'
import { SCHEDULE_CSS } from './schedules.js'
import { STORAGE, migrateStorage } from './storage.js'
import { noteLeft, setUnread, sharedMap, toggleReaction } from './shared-map.js'
import { freePriority, groupsFor, surfaceGroups } from './surface.js'
import { installLocale, language, t } from './i18n.js'
import { forgetLocalStartReport, noteClientError, quietly, startFailures, startReportStorage } from './diagnostics.js'
import { steerQueued } from './enter-steer.js'
import { installCommandActions } from './command-actions.js'
import { RIGHTBAR_ATTRIBUTES, columnOpened, createSwitchWindow, drawerOpened, rightColumnOpen } from './right-panel.js'
import { ErrorToast, FEEDBACK_CSS, signInExpiry } from './feedback.js'
import { ABOUT_CSS } from './about.js'
import { MEMBER_CSS, MemberDock } from './member-status.js'
import { FILES_TREE_CSS } from './files-tree.js'
import { FILE_VIEW_CSS, openFullPreview } from './file-view.js'
import { TERMINAL_CSS } from './terminal-cards.js'
import { BACKGROUND_CSS } from './background-panel.js'
import { TASK_CSS } from './task-board.js'
import { IM_CSS } from './im-page.js'
import { GOAL_CSS } from './goal.js'
import { BotMention, USER_MESSAGE_CSS, UserMessageCell, canDrawUserMessages, installUserBubble } from './user-message.js'
import { BOT_MENTION_ID, installBotMentionRule } from './user-text-rule.js'
import { QueueDock, QUEUE_CSS } from './queue-dock.js'
import { PASTE_CSS, PasteDock, PasteGuard } from './paste-card.js'
import { OPENING_CSS, bindOpeningWait } from './opening.js'
import { noticeApprovals } from './approval-notices.js'
import { listedOpener } from './open-listed.js'
import { needsIdleSample, pollDelay } from './polling.js'
import { installMotionRest } from './motion-rest.js'
import { TextSelectionAction, ANNOTATION_CSS } from './text-annotation.js'

export const inject = ['sessions', 'uiWorkspace', 'uiConversation', 'slots', 'theme', 'layout']

export function apply(ctx) {
  ctx.effect(() => installLocale(ctx.get('locale')), 'ds-bot: interface copy')
  migrateStorage()
  // The window's cached prefs stand in until the first pull answers: a saved
  // `enterToSend: false` then already holds, instead of Enter sending meanwhile.
  const PREFS_KEY = STORAGE.prefs
  let savedPrefs = {}
  try { savedPrefs = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') ?? {} } catch { savedPrefs = {} }
  const roster = createSource({ ...EMPTY_ROSTER, prefs: savedPrefs })
  const unreadStore = sharedMap(STORAGE.unread)
  const reactionStore = sharedMap(STORAGE.reactions)
  // When each conversation was last left; a visit compares new turns against it.
  const seenStore = sharedMap(STORAGE.seen)
  let seenAt = seenStore.read()
  // `details` is the panel's subject (a Session id); `view` picks details or the
  // subject Bot's browser inside it.
  const ui = createSource({ details: null, view: 'details', readOnlyPart: null, renaming: false, tab: null, side: null, newChat: null, exchange: null, menu: null, voice: null, palette: null, quote: null, paste: {}, pendingOpen: null, settings: null, memory: null, toast: null, signIn: null, unread: unreadStore.read(), reactions: reactionStore.read(), visits: {}, panelYield: false, leftDrawer: false, bootFailed: false, goalCompose: null, goalOpen: null, inbox: false })
  // The left column's kept preference, and the frame geometry the layout rules
  // in frame-layout.js read: the window and the shell's collapsed track come from
  // installFrameWatch, the open column's width is the user's own.
  let sidebarSaved = readSidebar()
  const sidebarPref = createSource(sidebarSaved.pref)
  const frame = createSource({ viewport: typeof window === 'undefined' ? 0 : window.innerWidth, sidebarWidth: sidebarSaved.width, collapsedWidth: 0, collapsed: false })
  // The team surface is the only one: the shell's own interface never comes back.
  const surface = createSource({ mode: 'bot' })
  // Whether DS Bot holds the settings seat; Overlays draws the Settings dialog while it does not.
  const settingsShellHeld = createSource(false)
  let settingsShell = null
  // A Bot's chat spans several parts, so when it was last left is kept per Bot.
  const seenKey = id => roster.getSnapshot().byId?.[id]?.id ?? roster.getSnapshot().roomsById?.[id]?.id ?? id
  const leaveVisits = (ids) => {
    seenAt = seenStore.update(seen => noteLeft(seen, ids.map(seenKey), Date.now()), seenAt)
  }
  ctx.effect(() => {
    const onPageHide = () => leaveVisits(Object.keys(ui.getSnapshot().visits ?? {}))
    window.addEventListener('pagehide', onPageHide)
    return () => window.removeEventListener('pagehide', onPageHide)
  }, 'ds-bot: remember visits on page hide')
  // Unread marks, reactions and visits are shared by every window; one saved elsewhere
  // shows here at once. A `null` key is a cleared storage.
  ctx.effect(() => {
    const onStorage = (event) => {
      if (event.storageArea !== localStorage) return
      if (event.key === null || event.key === unreadStore.key) ui.set(state => ({ ...state, unread: unreadStore.read(state.unread) }))
      if (event.key === null || event.key === reactionStore.key) ui.set(state => ({ ...state, reactions: reactionStore.read(state.reactions) }))
      if (event.key === null || event.key === seenStore.key) seenAt = seenStore.read(seenAt)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, 'ds-bot: follow other windows')
  const activity = createSource({})
  // Per Bot, the turn it runs and its tool; and the approvals waiting for the user.
  const work = createSource({ bots: {}, approvals: [] })
  let workKey = ''
  // The version of the live fields this window last got; while it still names the
  // host's answer, the poll leaves those fields out.
  let liveKey
  // Per Session, what its transcript has in flight (running tools, a streaming reply).
  const live = createSource({})
  // Computer use: leases, per-Bot control, pending app cards and holds.
  const computer = createSource({})
  let computerKey = '{}'
  // Per Session, the ask_user and request_secret calls its transcript draws; the
  // docks carry the cards of the other calls.
  const cards = createSource({})
  // Edited dock cards keep their component when history arrives. This source
  // holds only request identities and counts, never drafts or secret values.
  const heldCards = createSource({})
  // Muse: per Session, the approval it waits for and the ones this window answered.
  const approvalCards = createSource({})
  // Per Session, the first visible time and the end time of each turn the transcript
  // has rendered; time separators compare one turn's end with the next turn's start.
  const turnClock = createSource({})
  const bubbleCards = createSource(EMPTY_CARDS)
  let activityKey = '{}'
  // Per Bot, its latest memory change, and `seen`: when this window first saw it, or 0
  // for a change made before the window opened, which is no news.
  const memoryNews = createSource({})
  let memoryNewsKey
  const noteMemoryNews = (next) => {
    const key = JSON.stringify(next)
    if (key === memoryNewsKey) return
    const opening = memoryNewsKey === undefined
    memoryNewsKey = key
    memoryNews.set(state => Object.fromEntries(Object.entries(next).map(([id, entry]) => [id,
      state[id]?.at === entry.at ? state[id] : { ...entry, seen: opening ? 0 : Date.now() }])))
  }
  const writeUnread = (id, value) => {
    const unread = unreadStore.update(marks => setUnread(marks, id, value), ui.getSnapshot().unread)
    ui.set(state => (JSON.stringify(state.unread) === JSON.stringify(unread) ? state : { ...state, unread }))
  }
  const refreshed = new Set()
  // Pulls can overlap (the poll and a navigation); an older answer never wins.
  let pulls = 0
  let applied = 0
  const pull = async () => {
    const order = ++pulls
    const known = roster.getSnapshot()
    const value = await call('state', { since: known.revision, models: known.modelsKey ?? '', live: liveKey, locale: language() })
    if (order < applied) return
    applied = order
    const prevLiveKey = liveKey
    if (value.liveKey !== undefined) liveKey = value.liveKey
    if (value.activity !== undefined) {
      const nextActivity = JSON.stringify(value.activity)
      if (nextActivity !== activityKey) { activityKey = nextActivity; activity.set(value.activity) }
    }
    if (value.work !== undefined) {
      const nextWork = JSON.stringify(value.work)
      if (nextWork !== workKey) { workKey = nextWork; work.set(value.work) }
    }
    if (value.computerLive !== undefined) {
      const nextComputer = JSON.stringify(value.computerLive)
      if (nextComputer !== computerKey) { computerKey = nextComputer; computer.set(value.computerLive) }
    }
    if (value.memoryNews !== undefined) noteMemoryNews(value.memoryNews)
    const current = roster.getSnapshot()
    // Connector, capability and phone states change without a new revision.
    const live = {}
    if (value.partsRunning !== undefined && JSON.stringify(value.partsRunning) !== JSON.stringify(current.partsRunning ?? {})) live.partsRunning = value.partsRunning
    if (value.secretStore !== undefined && JSON.stringify(value.secretStore) !== JSON.stringify(current.secretStore ?? {})) live.secretStore = value.secretStore
    if (value.secrets !== undefined && JSON.stringify(value.secrets) !== JSON.stringify(current.secrets ?? [])) live.secrets = value.secrets
    if (value.connectors !== undefined && JSON.stringify(value.connectors) !== JSON.stringify(current.connectors ?? [])) live.connectors = value.connectors
    if (value.inbox !== undefined && JSON.stringify(value.inbox) !== JSON.stringify(current.inbox ?? null)) live.inbox = value.inbox
    if (value.capabilityStatuses !== undefined && JSON.stringify(value.capabilityStatuses) !== JSON.stringify(current.capabilityStatuses ?? {})) live.capabilityStatuses = value.capabilityStatuses
    if (value.phone !== undefined && JSON.stringify(value.phone) !== JSON.stringify(current.phone ?? null)) live.phone = value.phone
    if (value.learning !== undefined && JSON.stringify(value.learning) !== JSON.stringify(current.learning ?? {})) live.learning = value.learning
    if (value.learningSettled !== undefined && JSON.stringify(value.learningSettled) !== JSON.stringify(current.learningSettled ?? {})) live.learningSettled = value.learningSettled
    if (value.btwCards !== undefined && JSON.stringify(value.btwCards) !== JSON.stringify(current.btwCards ?? {})) live.btwCards = value.btwCards
    if (value.sideChats !== undefined && JSON.stringify(value.sideChats) !== JSON.stringify(current.sideChats ?? {})) live.sideChats = value.sideChats
    if (value.imStatus !== undefined && JSON.stringify(value.imStatus) !== JSON.stringify(current.imStatus ?? {})) live.imStatus = value.imStatus
    if (value.imAvailable !== undefined && JSON.stringify(value.imAvailable) !== JSON.stringify(current.imAvailable ?? [])) live.imAvailable = value.imAvailable
    if (value.imVia !== undefined && JSON.stringify(value.imVia) !== JSON.stringify(current.imVia ?? {})) live.imVia = value.imVia
    // The read-only notice goes once this host takes the team over from a dsh that
    // closed, without a reload: the window holds the answer's live fields until then.
    if (value.readOnly !== undefined && (value.readOnly ?? null) !== (current.readOnly ?? null)) live.readOnly = value.readOnly
    if (Object.keys(live).length > 0 && current.ready) roster.set({ ...current, ...live })
    if (value.unchanged || (value.revision === current.revision && value.modelsKey === current.modelsKey)) {
      return value.liveKey !== undefined && value.liveKey !== prevLiveKey
    }
    // On a browser with no visit record yet, everything already there counts as seen.
    if (Object.keys(seenAt).length === 0) leaveVisits([...value.bots, ...value.rooms].map(entry => entry.id))
    roster.set(indexRoster(value))
    for (const id of [...value.bots.map(currentPart), ...value.rooms.map(room => room.sessionId ?? room.id)]) {
      if (refreshed.has(id)) continue
      refreshed.add(id)
      void Promise.resolve(ctx.sessions.refreshProjections?.(id)).catch(quietly('refresh projections'))
    }
    return true
  }

  // Set by the roster poll while it runs; the failure hint's Retry calls it.
  let retryPoll = () => {}
  ctx.effect(() => {
    forgetLocalStartReport()
    let stopped = false
    let running = false
    let timer
    let misses = 0
    // A start that works ends the report of the failure before it.
    const start = startFailures(startReportStorage())
    // While the host keeps answering that nothing changed, asking every 1.5 s only makes
    // the renderer serialise requests and compare answers (#1462). The wait stretches to
    // POLL_MAX_MS and snaps back on the first change, a wake, or any action's own pull.
    let unchanged = 0
    const loop = async () => {
      clearTimeout(timer)
      if (running || stopped) return
      running = true
      try {
        unchanged = await pull() ? 0 : unchanged + 1
        misses = 0
        // A late-arriving API clears the failure the misses reported.
        ui.set(state => (state.bootFailed ? { ...state, bootFailed: false } : state))
        start.answered()
      } catch (error) {
        if (!stopped) {
          console.warn('[ds-bot] state', error)
          // Only a missing Bot API counts toward a failed start: while the
          // host plugin stays unmounted the route answers 404. A network miss
          // is the host reconnecting, not a start-up failure (#516).
          if (error?.code === 'HTTP_404') {
            misses += 1
            if (misses >= 10 && !roster.getSnapshot().ready) {
              start.failed()
              ui.set(state => (state.bootFailed ? state : { ...state, bootFailed: true }))
            }
          }
        }
      } finally { running = false }
      if (!stopped) timer = setTimeout(loop, pollDelay(document.hidden ? 10000 : 1500, unchanged))
    }
    const wake = () => { if (!document.hidden) { unchanged = 0; void loop() } }
    // The failure hint's Retry: the misses count again from none, and the team is asked at once.
    retryPoll = () => {
      misses = 0
      unchanged = 0
      ui.set(state => (state.bootFailed ? { ...state, bootFailed: false } : state))
      void loop()
    }
    document.addEventListener('visibilitychange', wake)
    void loop()
    return () => { stopped = true; retryPoll = () => {}; clearTimeout(timer); document.removeEventListener('visibilitychange', wake) }
  }, 'ds-bot: roster poll')

  // Plugin updates: every window that opens asks the host once (the host keeps its
  // answer for a while), again each hour, and every two seconds while installing.
  const update = createSource({ available: false, phase: 'idle' })
  let wakeUpdate = () => {}
  ctx.effect(() => {
    let stopped = false
    let timer
    const loop = async () => {
      clearTimeout(timer)
      if (stopped) return
      const value = await call('update-check', { fresh: false }).catch(() => null)
      if (stopped) return
      if (value) update.set(previous => ({ ...value, app: previous.app, ownApp: previous.ownApp }))
      timer = setTimeout(loop, value?.phase === 'installing' || value?.dsh?.phase === 'installing' ? 2000 : 60 * 60_000)
    }
    wakeUpdate = loop
    void loop()
    return () => { stopped = true; clearTimeout(timer); wakeUpdate = () => {} }
  }, 'ds-bot: update check')

  // A packaged DSH updates through its own updater; what that updater found is
  // kept beside the host's answer so the card can match it to the verified DSH.
  const appUpdates = window.dshDesktop?.protocolVersion === 1 ? window.dshDesktop.updates ?? null : null
  if (appUpdates?.status && appUpdates.subscribe) {
    ctx.effect(() => {
      let stopped = false
      const take = (app) => { if (!stopped && app) update.set(previous => ({ ...previous, app })) }
      void appUpdates.status().then(take, () => {})
      const unsubscribe = appUpdates.subscribe(take)
      return () => { stopped = true; unsubscribe?.() }
    }, 'ds-bot: app update status')
  }

  // The DS Bot app's own updater; its state goes beside the host's answer as ownApp,
  // which the About row turns into the app's update state and buttons.
  const ownAppUpdates = globalThis.dsBotApp?.updates ?? null
  if (ownAppUpdates?.state && ownAppUpdates.subscribe) {
    ctx.effect(() => {
      let stopped = false
      const take = (ownApp) => { if (!stopped && ownApp) update.set(previous => ({ ...previous, ownApp })) }
      void ownAppUpdates.state().then(take, () => {})
      const unsubscribe = ownAppUpdates.subscribe(take)
      return () => { stopped = true; unsubscribe?.() }
    }, 'ds-bot: own app update state')
  }

  // Bot browsers need a webview bridge: DSH Desktop's, or the desktop app's of the
  // same shape. The host serves read_browser only in those two (`browser` in the state).
  const bridge = (window.dshDesktop?.protocolVersion === 1 ? window.dshDesktop.browser : globalThis.dsBotApp?.browser) ?? null
  const browsers = bridge ? createBotBrowsers({ bridge, createSource }) : null
  if (browsers) {
    ctx.effect(() => {
      let stopReads = null
      const sync = () => {
        const snapshot = roster.getSnapshot()
        if (!snapshot.ready) return
        const on = snapshot.browser === true
        if (on && !stopReads) stopReads = serveBrowserReads({ browsers, post: call })
        if (!on && stopReads) { stopReads(); stopReads = null }
        // A Bot deleted here or in another window takes its guests and saved tabs along.
        void browsers.retain(snapshot.bots.map(bot => bot.id))
        // A panel open on the browser view without a browsable subject falls back
        // to the details view.
        ui.set(state => (state.details && state.view === 'browser' && (!on || !snapshot.byId[state.details]) ? { ...state, view: 'details' } : state))
      }
      sync()
      const offRoster = roster.subscribe(sync)
      return () => { offRoster(); stopReads?.(); browsers.dispose() }
    }, 'ds-bot: Bot browsers')
  }

  ctx.effect(() => () => { markupCache.clear() }, 'ds-bot: character markup')
  ctx.effect(() => installMotionRest(), 'ds-bot: motion rest')

  // Mentions wear each Bot's color and character silhouette (or its photo). User text
  // DSH draws (a message waiting to be sent or to join a running turn, and since DSH
  // 0.2.1-alpha.3 the contents of DS Bot's own user bubble, .bt-uhost) shows "@Name" as
  // a file reference; one whose label is a whole Bot name wears the Bot's mark there too
  // (a name with a space is cut by DSH, so it stays as DSH draws it).
  const installMentions = () => {
    const style = installStyles('', 'mentions')
    let last = ''
    const render = () => {
      const next = roster.getSnapshot().bots.map((bot) => {
        const anchor = `.bt-bubble a[href="${MENTION_ORIGIN}${bot.id}"]`
        const chip = /\s/.test(bot.name) ? '' : `:is([class*="_userRow"],.bt-uhost) [data-ref-chip="file"][title="@${bot.name.replace(/["\\]/g, '\\$&')}" i]`
        const look = lookOf(bot)
        const marks = chip ? `${anchor}::before,${chip}::before` : `${anchor}::before`
        const mark = look.image
          ? `${marks}{background:center/cover url("${look.image}");-webkit-mask:none;mask:none;border-radius:50%}`
          : `${marks}{background:${paintCss(look.color)};-webkit-mask-image:${maskOf(look.shape)};mask-image:${maskOf(look.shape)}}`
        const chipBase = chip ? `${chip}{color:inherit;font-weight:600}${chip}>svg{display:none}${chip}::before{content:"";display:inline-block;flex:none;width:16px;height:16px;margin-right:3px;vertical-align:-3px;-webkit-mask:${DEFAULT_MASK} center/contain no-repeat;mask:${DEFAULT_MASK} center/contain no-repeat}` : ''
        return `${anchor}{color:${inkText(look.color)}}${chipBase}${mark}`
      }).join('\n')
      if (next !== last) style.textContent = last = next
    }
    render()
    const offRoster = roster.subscribe(render)
    const offRegistry = registry.subscribe(render)
    return () => { offRoster(); offRegistry(); style.remove() }
  }

  // The chosen theme lives in the team state so every device shares it; the local
  // copy only avoids a flash of the default theme before the first state pull.
  const installTheme = () => {
    const style = installStyles('', 'theme')
    let key = ''
    let releaseTokens = null
    let activeTheme = null
    // A third-party skin's glass sliders change DSH's background tokens; the surfaces
    // follow them through --bt-skin-*, and nothing is set while the tokens are opaque.
    const skin = writeSkinSurfaceVars(document, () => (activeTheme === null ? {} : readSkinSurfaceVars(document, activeTheme)))
    const offTheme = ctx.on('theme/change', () => skin.apply())
    // A skin may write the tokens itself (some set them straight on the document); the
    // composed value is what counts, so re-read whenever the tokens may have moved.
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(() => skin.apply()) : null
    if (observer !== null) {
      observer.observe(document.body, { attributes: true, attributeFilter: ['style', 'data-ds-dark-theme'] })
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] })
      observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    }
    const render = () => {
      const snapshot = roster.getSnapshot()
      const prefs = snapshot.ready ? snapshot.prefs ?? {} : savedPrefs
      const themes = allThemes()
      const id = selectedThemeId(themes, prefs.theme)
      const accent = isHex(prefs.accent) ? prefs.accent : undefined
      const motion = prefs.motion === 'quiet' || prefs.motion === 'lively' ? prefs.motion : 'normal'
      const layout = layoutOf(prefs)
      const effects = effectsOf(prefs)
      const width = widthOf(prefs)
      const flatWidth = flatWidthOf(prefs)
      document.body.dataset.btMotion = motion
      document.body.dataset.btLayout = layout
      document.body.dataset.btEffects = effects
      document.body.style.setProperty('--bt-msg-w', String(width / 100))
      document.body.style.setProperty('--bt-flat-w', String(flatWidth / 100))
      const next = `${id}|${accent ?? ''}|${motion}|${layout}|${effects}|${width}|${flatWidth}|${registry.getSnapshot()}`
      if (next === key) return
      key = next
      style.textContent = themeCss(themes[id], accent)
      activeTheme = themes[id]
      skin.apply()
      const release = releaseTokens
      releaseTokens = ctx.theme.overrideTokens('ds-bot', shellTokens(themes[id]))
      if (typeof release === 'function') release()
      if (snapshot.ready) {
        try { localStorage.setItem(PREFS_KEY, JSON.stringify({ theme: prefs.theme, accent: prefs.accent, motion: prefs.motion, layout: prefs.layout, effects: prefs.effects, width: prefs.width, flatWidth: prefs.flatWidth, thinking: prefs.thinking, defaultBotModel: prefs.defaultBotModel, enterToSend: prefs.enterToSend })) } catch { /* storage unavailable */ }
      }
    }
    render()
    const offRoster = roster.subscribe(render)
    const offRegistry = registry.subscribe(render)
    return () => {
      offRoster()
      offRegistry()
      offTheme()
      observer?.disconnect()
      skin.clear()
      try {
        if (typeof releaseTokens === 'function') releaseTokens()
      } finally {
        delete document.body.dataset.btMotion
        delete document.body.dataset.btLayout
        delete document.body.dataset.btEffects
        document.body.style.removeProperty('--bt-msg-w')
        document.body.style.removeProperty('--bt-flat-w')
        style.remove()
      }
    }
  }

  ctx.effect(() => {
    const hub = { registerShape, registerTheme, themes: () => Object.keys(allThemes()), shapes: () => Object.keys(SHAPES) }
    const queued = Array.isArray(window.dshBotQueue) ? window.dshBotQueue : []
    window.dshBot = hub
    window.dshBotQueue = { push: (task) => { try { task(hub) } catch (error) { console.warn('[ds-bot] registration', error); noteClientError('registration', error) } } }
    for (const task of queued) window.dshBotQueue.push(task)
    return () => {
      if (window.dshBot === hub) delete window.dshBot
      delete window.dshBotQueue
    }
  }, 'ds-bot: registry')

  ctx.inject(['shortcuts'], scope => { scope.effect(() => holdShellShortcuts(scope.shortcuts), 'ds-bot: settings shortcut') })

  // DSH's own changes-review tab opens by resource address in the right column. A window
  // without that column never provides the service; the change row then says it cannot
  // open the review instead of doing nothing.
  let openReview
  ctx.inject(['sidebarRight'], (scope) => {
    openReview = changes => scope.sidebarRight.openResource(`dsh-resource://changes-review/session/${encodeURIComponent(changes.sessionId)}/${changes.seq}/${changes.turn}`)
    scope.effect(() => () => { openReview = undefined }, 'ds-bot: change review opener')
  })
  // The one jump into the review: DSH's tab belongs to the Session the shell shows, so the
  // member's Session opens first, and the tab is asked for once its column is mounted.
  // Keeping it here means a future review that can stay in the group replaces one function.
  const openChangesReview = (changes, tries = 60) => {
    actions.openSession(changes.sessionId)
    let left = tries
    const timer = setInterval(() => {
      if (mainView() === changes.sessionId) {
        try {
          openReview(changes)
          clearInterval(timer)
          return
        } catch { /* the Session's column is still mounting */ }
      }
      if ((left -= 1) <= 0) {
        clearInterval(timer)
        actions.notice(t('This window cannot open the change review'))
      }
    }, 100)
  }

  const after = promise => promise.then(async (value) => { await pull().catch(() => {}); return value })
  // A Bot id or a group chat id, or any part of either's chat, opens the current part.
  const partFor = (id) => {
    const snapshot = roster.getSnapshot()
    const bot = snapshot.byId[id]
    if (bot !== undefined) return currentPart(bot)
    const room = snapshot.roomsById[id]
    return room === undefined ? id : (room.sessionId ?? room.id)
  }
  const mainView = () => Object.values(ctx.sessions.list.getSnapshot().byId ?? {}).find(session => (session?.retainedBy?.mainView ?? 0) > 0)?.id
  // A Session the Host made a moment ago is not in the shell's list yet, so the main view
  // would keep showing the chat that was there before — for a Bot the user just opened,
  // that reads as "the new Bot loaded someone else's conversation" (#1196). The asked-for
  // Bot stays over that chat until its Session is the one on screen, or the user opens
  // something else. A long wait changes the note and asks for the list again; it does
  // not uncover the previous conversation.
  const ownerOfSession = (sessionId) => {
    const snapshot = roster.getSnapshot()
    if (snapshot.byId[sessionId] !== undefined) return snapshot.byId[sessionId]
    if (snapshot.roomsById[sessionId] !== undefined) return snapshot.roomsById[sessionId]
    return Object.values(snapshot.byId).find(bot => currentPart(bot) === sessionId)
      ?? Object.values(snapshot.roomsById).find(room => (room.sessionId ?? room.id) === sessionId)
  }
  const openingWait = bindOpeningWait(ui, {
    onSlow: () => { void Promise.resolve(ctx.sessions.refresh?.()).catch(quietly('refresh sessions')) },
  })
  const beginOpening = (target) => {
    const owner = ownerOfSession(target)
    openingWait.begin({ target, id: owner?.id ?? target, name: owner?.name ?? '' })
  }
  const endOpening = () => { openingWait.end() }
  const show = listedOpener({ list: ctx.sessions.list, refresh: () => Promise.resolve(ctx.sessions.refresh?.()).catch(quietly('refresh sessions')), open: (target) => { ctx.uiWorkspace.openSession(target) }, current: mainView, begin: beginOpening, done: endOpening })
  // Whether the open Bot panel is folded away for lack of room: its opener then
  // means "show it" (the column yields), not "close it". A panel shown because
  // the column already yielded is not folded, so its opener closes it.
  const panelFolded = (view) => {
    const state = ui.getSnapshot()
    if (state.details === null) return false
    const f = frame.getSnapshot()
    return frameLayout({ viewport: f.viewport, sidebarWidth: f.sidebarWidth, pref: sidebarPref.getSnapshot(), drawer: state.leftDrawer, panel: { view: view ?? state.view, yielded: state.panelYield === true } }).panel === 'folded'
  }
  const yieldBrowser = state => state.panelYield === true || panelFolded('browser')
  // The view must hold a team conversation; an outside Session wears the Bot skin
  // without one. Runs on a cold start, once the team has answered.
  const homeToMainBot = () => {
    const snapshot = roster.getSnapshot()
    if (!snapshot.ready || !snapshot.mainBotId) return
    const main = mainView()
    if (main !== undefined && snapshot.byId[main] === undefined && snapshot.roomsById[main] === undefined) {
      actions.openSession(snapshot.mainBotId)
    }
  }
  const ensureBotHome = () => {
    if (roster.getSnapshot().ready) homeToMainBot()
    else {
      const off = roster.subscribe(() => {
        if (!roster.getSnapshot().ready) return
        off()
        homeToMainBot()
      })
    }
  }
  const actions = {
    ...teamActions({ call, after, partFor, roster, ui, live, cards, heldCards, turnClock, panelFolded }),
    ...cardActions(bubbleCards),
    // The files a group row names open DSH's own review tab for that turn. The tab reads
    // the changes of the Session the shell shows, so that Session is opened first; the same
    // call then retries until its right column is mounted. This jump is the one place a
    // different place for the review (in the group, or a review that carries its Session)
    // would replace. A summary the Host no longer serves, or a window without the column,
    // says so instead of doing nothing.
    openChanges: async (changes) => {
      if (changes === null || typeof changes !== 'object' || typeof changes.sessionId !== 'string'
        || !Number.isInteger(changes.seq) || !Number.isInteger(changes.turn)) return
      let available = false
      try { available = (await call('changes-check', { sessionId: changes.sessionId, seq: changes.seq })) === true } catch { available = false }
      if (!available) { actions.notice(t('These changes are no longer available')); return }
      if (openReview === undefined) { actions.notice(t('This window cannot open the change review')); return }
      openChangesReview(changes)
    },
    learningAnswer: (id, approve) => after(call('learning-answer', { id, approve })),
    // The full-pane overlays sit above the conversation, so opening one must dismiss them
    // or the click appears to do nothing.
    openSession: (id, { exact = false } = {}) => {
      // The Inbox closes on a pick from it, and remembers the pick so the page reopens on it (inbox.js).
      const fromInbox = ui.getSnapshot().inbox === true
      ui.set(state => (state.newChat || state.exchange || state.menu || state.palette || state.groupSearch || state.inbox || state.inboxTarget
        ? { ...state, newChat: null, exchange: null, menu: null, palette: null, groupSearch: null, inbox: false, inboxTarget: fromInbox ? id : null }
        : state))
      const target = exact ? id : partFor(id)
      show(target)
    },
    // `last` is the Bot conversation the view held before it cleared: when that part
    // was archived for a fresh one, the view goes on in the fresh one.
    landOn: async (id, last) => {
      if (last) await pull().catch(() => {})
      const bot = last ? roster.getSnapshot().byId[last.botId] : undefined
      const target = bot && currentPart(bot) !== last.sessionId ? currentPart(bot) : partFor(id)
      show(target)
    },
    selectPanel: (id) => { ctx.layout.selectPanel(id) },
    toggleSidebar: () => { ctx.layout.toggleSidebar() },
    // The left column's own preference: 'open' or 'rail' (a 'hidden' one only from before the layout
    // changed by dragging alone, read back as the rail); a drag sets the open column's width.
    setSidebarPref: (pref) => {
      const next = pref === 'rail' || pref === 'hidden' ? pref : 'open'
      sidebarSaved = { ...sidebarSaved, pref: next, ...(next === 'hidden' ? {} : { shown: next }) }
      writeSidebar(sidebarSaved)
      sidebarPref.set(next)
    },
    toggleLeftHidden: () => {
      // Muse: a window too narrow for the rail floats the column as a drawer instead (switchColumn).
      const pref = sidebarPref.getSnapshot()
      const next = switchColumn({ viewport: frame.getSnapshot().viewport, pref, shown: sidebarSaved.shown, drawer: ui.getSnapshot().leftDrawer === true })
      // Frame synchronization discards a drawer while the column preference is hidden.
      if (next.pref !== pref) actions.setSidebarPref(next.pref)
      ui.set(state => (state.leftDrawer === next.drawer && !state.panelYield ? state : { ...state, leftDrawer: next.drawer, panelYield: false }))
    },
    setSidebarWidth: (width) => {
      sidebarSaved = { ...sidebarSaved, width }
      writeSidebar(sidebarSaved)
      frame.set(state => (state.sidebarWidth === width ? state : { ...state, sidebarWidth: width }))
    },
    setLeftDrawer: (on) => ui.set(state => (state.leftDrawer === on ? state : { ...state, leftDrawer: on })),
    // Muse: a company member picked in the top search. Their row is in the open column's
    // list, so a folded or hidden column comes back, floating as a drawer where it cannot
    // dock; the token keeps the list from clearing a later pick.
    revealMember: (id) => {
      if (sidebarPref.getSnapshot() !== 'open') actions.setSidebarPref('open')
      ui.set(state => ({ ...state, leftDrawer: true, panelYield: false, memberFocus: { id, token: Date.now() } }))
    },
    clearMemberFocus: token => ui.set(state => (state.memberFocus?.token === token ? { ...state, memberFocus: null } : state)),
    setPanelYield: (on) => ui.set(state => (state.panelYield === on ? state : { ...state, panelYield: on })),
    retryStart: () => retryPoll(),
    markUnread: id => writeUnread(id, true),
    beginVisit: (id) => {
      // A conversation a Bot started, never opened here, is unread from its start.
      const made = roster.getSnapshot().byId[id] ?? roster.getSnapshot().roomsById[id]
      const seen = seenAt[seenKey(id)] ?? (made?.createdBy && Number.isFinite(made.createdAt) ? made.createdAt : null)
      ui.set(state => ({ ...state, visits: { ...state.visits, [id]: { seen, entered: Date.now() } } }))
    },
    endVisit: (id) => {
      leaveVisits([id])
      ui.set((state) => {
        if (!(id in (state.visits ?? {}))) return state
        const visits = { ...state.visits }
        delete visits[id]
        return { ...state, visits }
      })
    },
    toggleReaction: (key, index, emoji) => {
      const reactions = reactionStore.update(saved => toggleReaction(saved, key, index, emoji), ui.getSnapshot().reactions)
      ui.set(state => ({ ...state, reactions }))
    },
    clearUnread: id => writeUnread(id, false),
  }
  // Without the Desktop bridge these stay undefined, and no browser control renders.
  if (browsers) {
    Object.assign(actions, {
      // The globe button: the Bot's active tab in the browser view, or a new tab.
      openBrowser: (id) => {
        const bot = roster.getSnapshot().byId[id]
        if (!bot) return
        browsers.ensureTabs(bot.id)
        if (browsers.tabs.getSnapshot()[bot.id]?.active == null) browsers.openTab(bot.id)
        ui.set(state => ({ ...state, inbox: false, details: id, view: 'browser', renaming: false, tab: null, panelYield: yieldBrowser(state) }))
      },
      // '+' on the strip or the drawer's new-tab card: a blank tab in the browser view.
      browserNewTab: (id) => {
        const bot = roster.getSnapshot().byId[id]
        if (!bot) return null
        browsers.ensureTabs(bot.id)
        const tabId = browsers.openTab(bot.id)
        ui.set(state => ({ ...state, inbox: false, details: id, view: 'browser', renaming: false, tab: null, panelYield: yieldBrowser(state) }))
        return tabId
      },
      // A drawer card: its tab active, the panel on the browser view.
      browserPick: (id, tabId) => {
        const bot = roster.getSnapshot().byId[id]
        if (!bot) return
        browsers.activate(bot.id, tabId)
        ui.set(state => ({ ...state, details: id, view: 'browser', panelYield: yieldBrowser(state) }))
      },
      browserEnsure: botId => browsers.ensureTabs(botId),
      browserCloseTab: (botId, tabId) => browsers.closeTab(botId, tabId),
      browserActivate: (botId, tabId) => browsers.activate(botId, tabId),
      browserShow: (tabId, box) => browsers.show(tabId, box),
      browserNavigate: (tabId, input) => browsers.navigate(tabId, input),
      browserCommand: (tabId, name) => browsers.command(tabId, name),
      browserFocus: (tabId) => browsers.focus(tabId),
      browserTakeover: bridge.views ? async botId => {
        const result = await call('browser-takeover', { botId })
        await bridge.views.hold(botId, true)
        return result
      } : undefined,
      browserStop: bridge.views ? async botId => {
        const result = await call('browser-stop', { botId })
        await bridge.views.hold(botId, true)
        return result
      } : undefined,
      // `answer` is a handoff card's { callId, outcome }; the panel's Give back sends none.
      browserGiveBack: bridge.views ? async (botId, answer = {}) => {
        const result = await call('browser-give-back', { botId, ...answer })
        await bridge.views.hold(botId, false)
        return result
      } : undefined,
      // Cookie imports, only where the bridge offers them (the desktop app): a file or an
      // installed browser's profile is previewed, then applied into the Bot's storage key.
      browserImport: typeof bridge.importSources === 'function' ? {
        sources: () => bridge.importSources(),
        pick: () => bridge.importPick(),
        live: (source, close) => bridge.importLive(source, close),
        apply: (botId, pending) => bridge.importApply(`bot:${botId}`, pending),
        cancel: (pending) => bridge.importCancel(pending),
      } : null,
    })
  }
  // Whether AccountLauncher holds the shell's settings seat; FooterAccount steps aside if so.
  actions.signInEntry = () => ctx.slots.entries?.('settings.models.sign-in')?.[0] ?? null
  actions.canSignIn = () => Boolean(actions.signInEntry())
  actions.signIn = () => ui.set(state => ({ ...state, signIn: (state.signIn ?? 0) + 1 }))
  actions.closeSignIn = () => ui.set(state => ({ ...state, signIn: null }))
  actions.accountT = () => ctx.get('locale').bind('settings.account')
  // DSH's Plugins page (bundle install and management): its navigation face is
  // absent where the peer may not list bundles, such as the app's own profile.
  actions.hasPlugins = () => ctx.get('pluginNavigation') !== undefined
  actions.openPlugins = () => ctx.get('pluginNavigation')?.openList()
  // Muse: the signed-in Muse account's user name for the sidebar's account capsule, read
  // when the account Remote is there and again whenever the account changes.
  let museAccount = null
  actions.museUserName = () => ui.getSnapshot().museUser ?? ''
  actions.canOpenAccount = () => (ctx.slots.entries?.('settings.section') ?? []).some(entry => entry.options.id === 'muse-account')
  actions.museAccountDetails = () => (museAccount ? museAccount.details({ period: 'today', limit: 1 }) : Promise.resolve(null))
  // Muse: the account's money over a range (ms), chat included, for the usage page; null whenever the ledger does not answer.
  actions.museAccountSpent = range => (typeof museAccount?.creditSpent === 'function'
    ? museAccount.creditSpent(range).then(result => (result?.ok ? result.value : null), () => null)
    : Promise.resolve(null))
  // Muse: a failed start sends its log to the administrator through the account plugin's feedback
  // inbox, which needs no Bot API; it attaches the signed-in account and redacts on the way.
  // The hint reads the account plugin's failure code, not its message, and shows its own line.
  const codedFailure = (code) => Object.assign(new Error(`muse-feedback/${code}`), { code })
  // The hint freezes one request at its first press (its text, id and conversation) and sends it on every press.
  actions.canSendStartLog = () => typeof museAccount?.feedback === 'function' && mainView() !== undefined
  // The conversation the first press files the report under; later presses reuse it.
  actions.startLogSession = () => mainView()
  // Whether the account plugin has nobody signed in, as the sidebar's capsule reads it.
  actions.museSignedIn = () => museAccount === null ? undefined : (ui.getSnapshot().museUser ?? '') !== ''
  actions.sendStartLog = async ({ report, requestId, sessionId }) => {
    if (museAccount === null || typeof sessionId !== 'string') throw codedFailure('unavailable')
    const result = await museAccount.feedback({
      sessionId, target: { kind: 'session' }, kind: 'bug', title: 'Muse Desktop · Bot team could not start',
      text: report, includeDiagnostics: false, requestId,
    })
    if (!result?.ok) throw codedFailure(String(result?.error?.code ?? 'unconfirmed').replace(/^muse-feedback\//, ''))
  }
  ctx.inject(['remote', 'remote.museAccount'], (scope) => {
    let live = true
    museAccount = scope.remote.museAccount
    let expiryAnnounced = false
    let userRead = 0
    const read = () => {
      const revision = ++userRead
      void scope.remote.museAccount.status({}).then(
        (result) => {
          if (!live || revision !== userRead) return
          const name = result.ok && result.value.state === 'signed-in' ? result.value.username : ''
          const expiry = signInExpiry(result, expiryAnnounced)
          expiryAnnounced = expiry.announced
          ui.set((state) => {
            const named = state.museUser === name ? state : { ...state, museUser: name }
            return expiry.toast === null ? named : { ...named, toast: expiry.toast }
          })
        },
        // The capsule keeps the name it shows until a later read works.
        quietly('muse account name'),
      )
    }
    read()
    const off = scope.remote.$on('muse-account/session-changed', () => {
      // Ignore outstanding replies from the previous login, including a delayed state poll.
      applied = ++pulls
      liveKey = undefined
      workKey = ''
      clearLoginPayments(roster, work)
      ui.set(state => (state.museUser ? { ...state, museUser: '' } : state))
      read()
      void pull().catch(quietly('refresh approvals'))
    })
    scope.effect(() => () => { live = false; museAccount = null; off() }, 'ds-bot: muse account name')
    scope.effect(() => {
      const watch = watchCredit(scope.remote, CREDIT_READ_MS,
        museCredit => ui.set(state => ({ ...state, museCredit })), quietly('muse money'))
      actions.refreshCredit = watch.refresh
      return () => {
        if (actions.refreshCredit === watch.refresh) actions.refreshCredit = undefined
        watch.dispose()
      }
    }, 'ds-bot: muse money')
  })
  // Muse: the approval a Session waits for, and how it ended in this window.
  actions.notePendingApproval = (pending) => {
    approvalCards.set(state => withPending(state, pending))
    return () => approvalCards.set((state) => {
      const next = withoutPending(state, pending)
      const ended = pending.callId !== undefined && state[pending.sessionId]?.settled?.[pending.callId] === undefined && !pending.answerable
      return ended ? withSettled(next, pending.sessionId, pending.callId, { key: pending.key, ...endedText(pending), outcome: 'closed' }) : next
    })
  }
  actions.noteApprovalAnswer = (pending, entry) => {
    if (pending.callId === undefined) return
    approvalCards.set((state) => {
      if (entry !== undefined) return withSettled(state, pending.sessionId, pending.callId, entry)
      const { [pending.callId]: _gone, ...rest } = state[pending.sessionId]?.settled ?? {}
      return { ...state, [pending.sessionId]: { ...state[pending.sessionId], settled: rest } }
    })
  }
  actions.drawsCard = tool => (ctx.slots.entries?.(CARD_SLOT) ?? []).some(entry => entry.options.key === tool)
  // The cards that stand as their own block across the conversation and can fill the window (bubble-cards.js).
  actions.cardIsBlock = tool => BLOCK_CARD_TOOLS.has(tool)
  actions.hasDrawerSlot = name => (ctx.slots.entries?.(name) ?? []).length > 0
  // Background jobs of a conversation, where the jobs plugin runs.
  actions.backgroundJobs = () => ctx.get('jobs') ?? null
  // The Voice Input plugin's speech Remote; absent while that plugin is off.
  actions.speech = () => ctx.get('remote.speech') ?? undefined
  // One of DSH's onboarding editors, such as the DeepSeek API key form, opened by id
  // through the settings shell's coordinator.
  actions.openHarnessOnboarding = id => settingsShell?.openOnboarding(id)
  // With the plugin manager mounted, setup is its bundle page (the model's size
  // and download notes live there). Where it is not mounted — the desktop app's
  // profile has no plugin manager — the speech Remote prepares the provider
  // itself, and the voice pane follows its progress.
  actions.voiceSetup = (providerId) => {
    const navigation = ctx.get('pluginNavigation')
    if (navigation !== undefined) return { navigate: () => navigation.openBundle(VOICE_BUNDLE) }
    const speech = ctx.get('remote.speech')
    return speech === undefined || providerId === undefined ? null : { prepare: () => requestPreparation(speech, providerId) }
  }
  // The full text the voice chat reads aloud: the turn's closing Assistant
  // message, not the turn outline's bounded preview. undefined while the chat
  // view has not materialized the turn; null when the Session is not bound.
  actions.closingReply = (sessionId, turn) => {
    try {
      const binding = ctx.sessions.binding(sessionId)
      if (binding === undefined) return null
      return closingReplyText(ctx.uiConversation.binding(binding).target('chat').getSnapshot(), turn)
    } catch {
      return null
    }
  }
  actions.seatAccount = on => ui.set(state => (state.accountSeated === on ? state : { ...state, accountSeated: on }))
  // The install runs on the host; the check loop follows it every two seconds.
  actions.installUpdate = async () => {
    const value = await call('update-install')
    update.set(previous => ({ ...previous, ...value }))
    wakeUpdate()
  }
  // The DSH the newest released DS Bot verified installs the same way.
  actions.installDshUpdate = async () => {
    const dsh = await call('dsh-update-install')
    update.set(previous => ({ ...previous, dsh }))
    wakeUpdate()
  }
  // The app's panel installs whatever its updater found by now, so it opens only
  // while that is still the verified version.
  actions.openAppUpdates = async (verified) => {
    const app = await appUpdates?.status?.()
    if (app) update.set(previous => ({ ...previous, app }))
    if (sameVersion(app?.version, verified)) await appUpdates.open()
  }
  actions.checkUpdate = async () => {
    const value = await call('update-check', { fresh: true })
    update.set(previous => ({ ...value, app: previous.app, ownApp: previous.ownApp }))
    wakeUpdate()
  }
  // The app's own updater answers through its bridge; the state it pushes back re-renders
  // the About row.
  actions.checkOwnApp = async () => { await ownAppUpdates?.check?.() }
  actions.installOwnApp = async () => { await ownAppUpdates?.install?.() }
  actions.openOwnApp = async () => { await ownAppUpdates?.open?.() }
  const browserPages = browsers?.pages ?? createSource({})
  const browserTabs = browsers?.tabs ?? createSource({})
  const browserHolds = browsers?.holds ?? createSource({})

  // The desktop app carries the floating indicator and the tray entries, and reads the
  // OS idle time for the foreground gate; the entries and the pushes ride its bridge.
  const appComputer = globalThis.dsBotApp
  if (typeof appComputer?.computer === 'function') {
    ctx.effect(() => {
      const nameOf = id => roster.getSnapshot().byId[id]?.name ?? 'a Bot'
      const sync = () => {
        const live = computer.getSnapshot()
        const name = id => nameOf(id)
        const look = id => lookOf(roster.getSnapshot().byId[id])
        const rows = (live.leases ?? []).map(entry => ({
          botId: entry.botId,
          name: name(entry.botId),
          app: entry.kind === 'foreground' ? t('In the foreground') : entry.appName,
          label: entry.kind === 'foreground' ? t('{name} · foreground', { name: name(entry.botId) }) : `${name(entry.botId)} · ${entry.appName}`,
          color: look(entry.botId).color,
          avatar: look(entry.botId).image,
        }))
        for (const [botId, entry] of Object.entries(live.bots ?? {})) {
          if (entry.waitingFor === 'user-idle') rows.push({ botId, waiting: true, name: name(botId), app: t('waits for the computer'), label: t('{name} waits for the computer', { name: name(botId) }), color: look(botId).color, avatar: look(botId).image })
        }
        appComputer.computer({
          rows,
          labels: { stop: t('Stop'), stopAll: t('Stop all'), letGo: t('Let it continue') },
        })
      }
      sync()
      return computer.subscribe(sync)
    }, 'ds-bot: computer indicator')
  }
  if (typeof appComputer?.computerCursor === 'function') {
    ctx.effect(() => {
      // Cursor events get their own long-poll: the shared state poll drops to
      // 10 s while the window is hidden, far too slow for an on-screen cursor.
      let dead = false
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
      const run = async () => {
        let after = 0
        while (!dead) {
          if (roster.getSnapshot().computer?.enabled !== true) { await pause(2000); continue }
          try {
            const reply = await call('computer-cursor-wait', { after })
            for (const event of reply?.events ?? []) {
              if (Number.isFinite(event.seq) && event.seq > after) after = event.seq
              if (Number.isFinite(event.t) && Number.isFinite(reply?.now) && reply.now - event.t > 3000) continue
              appComputer.computerCursor({ ...event, color: lookOf(roster.getSnapshot().byId[event.botId]).color, avatar: lookOf(roster.getSnapshot().byId[event.botId]).image })
            }
          } catch {
            await pause(2000)
          }
        }
      }
      void run()
      return () => { dead = true }
    }, 'ds-bot: computer cursor')
  }
  if (typeof appComputer?.idleSeconds === 'function') {
    ctx.effect(() => {
      const push = () => {
        const current = roster.getSnapshot()
        if (current.computer?.enabled !== true) return
        // Read OS idle time whenever a Bot can claim foreground control or is waiting for idle.
        if (!needsIdleSample(computer.getSnapshot(), current.computer)) return
        void Promise.resolve(appComputer.idleSeconds()).then((idle) => {
          if (Number.isFinite(idle)) call('computer-user-active', { idleSeconds: idle }).catch(() => {})
        }).catch(() => {})
      }
      const timer = setInterval(push, 2000)
      return () => { clearInterval(timer) }
    }, 'ds-bot: computer user active')
  }
  if (typeof appComputer?.onComputerAction === 'function') {
    appComputer.onComputerAction(({ kind, botId }) => {
      if (kind === 'stop') void actions.computerStop(botId)
      else if (kind === 'stopall') void actions.computerStop(null, true)
      else if (kind === 'letgo') void actions.computerAllowForeground(botId)
    })
  }
  const face = () => ({ actions, hooks: { roster, ui, activity, work, memoryNews, registry, turnClock, live, computer, cards, heldCards, bubbleCards, approvalCards, browserPages, browserTabs, browserHolds, surface, update, frame, sidebarPref, settingsShellHeld } })
  // Since DSH 0.2.1-alpha.3 user text is drawn by rules and a content factory, not the
  // primitives' text projection; the user's bubble draws with either (user-message.js).
  const hostDrawsUserText = typeof ctx.uiConversation.userText?.register === 'function'
  // DS Bot's own rows in the `/` menu of a Bot chat and a group chat (the DSH rows stay;
  // the host module stops their execution there).
  ctx.effect(() => installCommandActions(ctx, { roster, actions }), 'ds-bot: bot command actions')
  // DS Bot holds the settings seat in every mode, Agent mode included: the bundle patch
  // turns DSH's own shell off, and this one draws DSH's settings pages in DS Bot's dialog.
  ctx.effect(() => {
    const offStyles = installCompiledStyles(SETTINGS_SHELL_CSS, 'settings-shell')
    settingsShell = installSettingsShell(ctx, { face, actions, ui, held: settingsShellHeld })
    return () => { settingsShell?.dispose(); settingsShell = null; offStyles() }
  }, 'ds-bot: settings shell')
  // The queue dock's per-session verbs, supplied the way the shell's own dock
  // injects them (the session facade and the conversation service).
  const queueFace = (sessionId) => ({
    ...face(),
    updateQueue: async (itemId, action) => (await ctx.sessions.binding(sessionId)?.session?.updateQueue(itemId, action)) ?? { ok: false },
    loadImage: (attachment) => ctx.uiConversation.imageUrl(sessionId, attachment),
  })
  ctx.effect(() => noticeApprovals({
    work,
    roster,
    shownSession: () => Object.values(ctx.sessions.list.getSnapshot().byId ?? {}).find(session => (session?.retainedBy?.mainView ?? 0) > 0)?.id,
    openSession: id => actions.openSession(id),
  }), 'ds-bot: approval notifications')
  const assistantFace = (sessionId) => {
    const binding = ctx.sessions.binding(sessionId)
    if (binding === undefined) throw new Error(`ds-bot: unknown session "${sessionId}"`)
    const chat = ctx.uiConversation.binding(binding).target('chat')
    return { ...face(), fileMentions: fileMentionSource(ctx, sessionId), keyedHooks: {
      turnSteps: (turn) => {
        const snapshot = chat.getSnapshot()
        if (snapshot === undefined) throw new Error('ds-bot: Chat target is unavailable')
        return snapshot.nodes.turnDataSource(Number(turn), 'assistant-step')
      },
      turnContext: (turn) => {
        const snapshot = chat.getSnapshot()
        if (snapshot === undefined) throw new Error('ds-bot: Chat target is unavailable')
        return snapshot.nodes.turnDataSource(Number(turn), 'context')
      },
    } }
  }

  // The dock lives outside the chat snapshot, so it subscribes for the turn that
  // owns a card. Until that turn closes, the card stays by the composer.
  actions.turnFacts = (sessionId) => {
    try {
      const binding = ctx.sessions.binding(sessionId)
      if (binding === undefined) return { turns: undefined, openTurn: undefined }
      const conversation = ctx.uiConversation.binding(binding)
      const chat = conversation.target('chat').getSnapshot()
      return { turns: chat?.timeline?.turns, openTurn: conversation.openTurn.getSnapshot() }
    } catch {
      return { turns: undefined, openTurn: undefined }
    }
  }
  actions.watchTurns = (sessionId, listener) => {
    try {
      const binding = ctx.sessions.binding(sessionId)
      if (binding === undefined) return () => {}
      const conversation = ctx.uiConversation.binding(binding)
      const offChat = conversation.target('chat').subscribe(listener)
      const offOpen = conversation.openTurn.subscribe(listener)
      return () => { offChat(); offOpen() }
    } catch {
      return () => {}
    }
  }
  // Enter on an empty composer while the Bot works sends the user's queued
  // messages into the running turn (the "+" owns the key; #839).
  actions.steerQueued = async (sessionId) => {
    const session = ctx.sessions.binding(sessionId)?.session
    if (session === undefined) return
    if (await steerQueued(session) === 'failed') {
      actions.reportError(new Error(t('Couldn’t steer the queued messages. Try again.')), 'steer-queue')
    }
  }
  // Muse: Settings → Connectors shows whether Jubian is connected; the Jubian plugin owns the
  // token and its form, and only reports that one is stored.
  actions.jubianStatus = async () => {
    const remote = ctx.get('remote.jubianToken')
    if (remote === undefined) return null
    const result = await remote.describe()
    return result.ok ? result.value : null
  }
  // Muse: the gateway's connectors (消耗, 剧壳). Their tokens are saved on the web console and stay on the gateway;
  // this Muse reads only whether each one works and the page that saves it. The last answer is kept for the next
  // time Settings → Connectors opens.
  let gatewayConnectors = null
  actions.gatewayConnectorStates = () => gatewayConnectors
  actions.gatewayConnectors = async () => {
    const remote = ctx.get('remote.museAccount')
    if (remote === undefined || typeof remote.connectorStates !== 'function') return null
    const result = await remote.connectorStates()
    if (!result.ok) return null
    gatewayConnectors = result.value.connectors
    return gatewayConnectors
  }
  // Muse: a card for a connection's own key hands the value to the connection's plugin, over the
  // namespace its Settings form writes through. Nothing here keeps the value, and no method reads one back.
  const KEY_NAMESPACES = { jubian: 'remote.jubianToken' }
  actions.connectionKeySet = async (connection, value) => {
    const remote = Object.hasOwn(KEY_NAMESPACES, connection) ? ctx.get(KEY_NAMESPACES[connection]) : undefined
    if (remote === undefined) throw new Error(t('This connection is not part of this Muse.'))
    const result = await remote.set(value)
    if (!result.ok) throw new Error(result.error?.message ?? t('The key could not be saved.'))
  }
  // Muse: the drawer's export button downloads the conversation's Session log through DSH's own
  // export (a ZIP of the Session, its sub-sessions and attachments), where that plugin runs.
  actions.canDownloadLog = () => ctx.get('sessionLogDownload') !== undefined
  actions.downloadLog = id => ctx.get('sessionLogDownload').download(partFor(id))
  // Muse: terminals open as tabs of the Bot's own panel where the terminal plugin fills the
  // panel's slot. A tab's key is also the content identity its terminal is saved under.
  const terminals = () => ctx.get('webTerminals')
  actions.canHostTerminal = () => terminals() !== undefined && actions.hasDrawerSlot('bot.drawer.terminal')
  actions.terminalOf = tab => tab.terminalId ?? terminals()?.boundTerminal(tab.session, tab.key)
  actions.watchTerminals = (session, listener) => terminals()?.watch(session, listener) ?? (() => {})
  // Shows the open tab of `terminalId`, else opens a tab: for that terminal, or for a new one.
  actions.openTerminal = (id, session, terminalId) => {
    const open = actions.terminalTabsOf(id)
    const shown = terminalId === undefined ? undefined : open.find(tab => actions.terminalOf(tab) === terminalId)
    if (shown !== undefined) return actions.showDetails(id, `terminal:${shown.key}`)
    actions.openTerminalTab(id, { key: `bot-terminal:${crypto.randomUUID()}`, session, ...(terminalId === undefined ? {} : { terminalId }) })
  }
  // Ends a terminal and closes its tab; a listed terminal without a tab ends by its id.
  actions.endTerminal = (id, session, { tab = null, terminalId } = {}) => {
    const entry = actions.terminalTabsOf(id).find(open => open.key === tab)
    if (entry !== undefined) {
      terminals()?.close(entry.session, entry.key, entry.key, entry.terminalId)
      actions.closeTerminalTab(id, entry.key)
    } else if (terminalId !== undefined) terminals()?.close(session, `bot-terminal-card:${terminalId}`, `bot-terminal-card:${terminalId}`, terminalId)
  }
  actions.replaceTerminal = (id, session, tab) => {
    actions.endTerminal(id, session, { tab })
    actions.openTerminal(id, session)
  }
  // The open tabs keep their terminals: the terminal service holds what each layout reports.
  let heldTerminals
  const holdTerminals = () => {
    const open = ui.getSnapshot().terminalTabs
    if (open === heldTerminals) return
    heldTerminals = open
    terminals()?.retainTabs(Object.values(open ?? {}).flat().map(tab => ({ sessionId: tab.session, tabId: tab.key, contentId: tab.key })), 'bot-panel')
  }
  const offTerminals = ui.subscribe(holdTerminals)
  ctx.effect(() => () => { offTerminals(); terminals()?.retainTabs([], 'bot-panel') }, 'bot: terminal holds')
  // Else a terminal tab in DSH's right column, only where the terminal plugin
  // registered its type and the column face is there.
  actions.canOpenTerminal = () => actions.canHostTerminal()
    || (ctx.get('sidebarRight') !== undefined && ctx.get('sidebarRightTabs')?.get('terminal') !== undefined)
  actions.newTerminal = (id, session) => {
    if (id !== undefined && actions.canHostTerminal()) return actions.openTerminal(id, session ?? partFor(id))
    // The column takes the drawer's space: hand it over first.
    actions.closePanel()
    try {
      ctx.get('sidebarRight')?.openTab('terminal')
    } catch (error) {
      actions.reportError(error, 'right-sidebar')
    }
  }
  // Muse: a file tab's full preview is DSH's own file preview, in the right column (file-view.js).
  actions.canFullPreview = () => ctx.get('sidebarRight') !== undefined
  actions.openFullPreview = (session, path) => openFullPreview({
    session, path, sidebar: ctx.get('sidebarRight'), mainView,
    openSession: actions.openSession, closePanel: actions.closePanel, notice: actions.notice,
  })

  // The drawer and DSH's right column never share the window: whichever the
  // user asked for last wins. The column's state is read off the frame's
  // attributes through a MutationObserver. `mounted` moves before the DOM of a
  // Session switch does, so a switch opens a timed window (createSwitchWindow):
  // an attribute batch inside it is the switch revealing that Session's own
  // column — the drawer wins and folds it back — while one outside it is the
  // user's own opening and takes the space.
  ctx.effect(() => {
    const sidebar = ctx.get('sidebarRight')
    if (!sidebar) return undefined
    let open = rightColumnOpen(document)
    // Long enough for a fullscreen panel's slide, which reports only once it ends.
    const switchWindow = createSwitchWindow(done => setTimeout(done, 400))
    const collapseColumn = () => {
      try {
        if (sidebar.isExpanded()) sidebar.toggleExpanded()
      } catch (error) {
        actions.reportError(error, 'right-sidebar')
      }
    }
    const observer = new MutationObserver(() => {
      const next = rightColumnOpen(document)
      const opening = next && !open
      open = next
      const verdict = opening ? columnOpened(ui.getSnapshot().details !== null, switchWindow.pending) : null
      if (verdict === 'close-drawer') actions.closePanel()
      else if (verdict === 'collapse-column') collapseColumn()
    })
    observer.observe(document.documentElement, {
      subtree: true, attributes: true, attributeFilter: RIGHTBAR_ATTRIBUTES,
    })
    const offMounted = sidebar.mounted.subscribe(() => switchWindow.moved())
    let drawer = ui.getSnapshot().details !== null
    const offUi = ui.subscribe(() => {
      const next = ui.getSnapshot().details !== null
      if (next && !drawer && drawerOpened(rightColumnOpen(document)) === 'collapse-column') collapseColumn()
      drawer = next
    })
    return () => { observer.disconnect(); offMounted(); offUi() }
  }, 'ds-bot: one right panel')

  // A Bot surface owns the cells it shadows. It starts far below the -10 that plugins
  // commonly use and goes below whatever already holds the cell, so a plugin that
  // shadows the same cell neither breaks the install nor shows through.
  const BOT_PRIORITY = -100
  const shadow = (name, options, component) => ctx.slots.inject(name, () => ctx.slots.register({
    name, ...options, ...(options.priority === undefined ? {} : { priority: freePriority(ctx.slots.entries(name), options) }),
  }, component))
  const installHeader = () => ctx.slots.inject('conversation.session.header', () => installHeaderNavigation(ctx.slots, face, HeaderPill, BOT_PRIORITY))

  // The "@" menu's Bot group and the chats "+" references. The composer's controller
  // for a Session is the shell's own, so the chats open at its caret.
  let atMenu = null
  const installAtMenu = () => {
    const fiber = ctx.inject(['inputTriggers'], (scope) => {
      scope.effect(() => {
        const triggers = scope.inputTriggers
        const controllerOf = (sessionId) => {
          const binding = ctx.sessions.binding(sessionId)
          return binding === undefined ? undefined : triggers.sessionOf(binding.ctx)
        }
        const launched = sessionId => controllerOf(sessionId)?.launcher.getSnapshot() === CHATS_SOURCE
        const offs = [
          ...atSources({ roster, sessions: ctx.sessions, launched, iconFor: menuIcons(roster) }).map(source => triggers.registerSource(source)),
          triggers.registerSource(sideSource({ roster, actions })),
        ]
        atMenu = { controllerOf }
        return () => {
          atMenu = null
          for (const off of offs) off()
        }
      }, 'ds-bot: @ menu')
    })
    return () => fiber.dispose()
  }
  actions.canReferenceChat = () => atMenu !== null
  actions.referenceChat = (sessionId, span) => {
    const controller = atMenu?.controllerOf(sessionId)
    if (controller === undefined || span === undefined) return
    controller.toggleSource(CHATS_SOURCE, { trigger: '@', query: '', quoted: false, position: 'inline', span })
  }

  // The panel's yield flag and the drawer's flag follow the frame: opening (or
  // re-aiming) a panel that does not fit yields the column to the rail; a panel
  // that fits again, or is closed, and a drawer that no longer applies drop
  // their flags.
  const installFrameSync = () => {
    let lastDetails = ui.getSnapshot().details
    const sync = () => {
      const s = ui.getSnapshot()
      const f = frame.getSnapshot()
      // Only a fresh open counts: a folded panel that just follows the chat to
      // another subject is not the user asking to see it — the openers in
      // team-actions carry the yield themselves.
      const opened = s.details !== null && lastDetails === null
      lastDetails = s.details
      const layout = frameLayout({ viewport: f.viewport, sidebarWidth: f.sidebarWidth, pref: sidebarPref.getSnapshot(), drawer: s.leftDrawer === true, panel: s.details === null ? null : { view: s.view, yielded: false } })
      if (s.details === null) {
        if (s.panelYield) actions.setPanelYield(false)
      } else if (!s.panelYield && opened && layout.panel === 'folded') actions.setPanelYield(true)
      else if (s.panelYield && layout.panel === 'shown') actions.setPanelYield(false)
      if (s.leftDrawer === true && layout.left !== 'drawer') actions.setLeftDrawer(false)
    }
    const offs = [ui.subscribe(sync), frame.subscribe(sync), sidebarPref.subscribe(sync)]
    return () => { for (const off of offs) off() }
  }

  // The shell group paints the team surface around the session; the conversation
  // group re-skins the session itself. Each step returns a disposer from slots.inject,
  // so a surface change withdraws the whole group and the outlets re-render.
  // The shell group's sheets. Strip and panel styles also serve the side-chat tabs, which need no bridge.
  const SHELL_SHEETS = [
    [SHELL_CSS, 'shell'],
    [SIDEBAR_CSS + MUSE_BRAND_CSS + ACCOUNT_CSS + FILES_TREE_CSS + FILE_VIEW_CSS + TERMINAL_CSS + BACKGROUND_CSS, 'sidebar'],
    [SECRET_CSS + CONNECTOR_CSS + CONNECTORS_PAGE_CSS + PROVIDERS_CSS, 'secrets'],
    [LEARNING_CSS, 'learning'],
    [AGENT_PRESET_CSS, 'agent-presets'],
    [MODEL_CSS + FOLDER_CSS + BOT_SETTINGS_CSS + AGENT_CARDS_CSS + GROUP_SETTINGS_CSS + AVATAR_LIBRARY_CSS, 'models'],
    [USAGE_CSS, 'usage'],
    [APPROVAL_CSS, 'approvals'],
    [SCHEDULE_CSS, 'schedules'],
    [INBOX_CSS, 'inbox'],
    [APPEARANCE_PAGE_CSS, 'appearance-page'],
    [SHORTCUTS_PAGE_CSS, 'shortcuts-page'],
    [FEEDBACK_CSS, 'feedback'],
    [ABOUT_CSS, 'about'],
    [MEMBER_CSS, 'members'],
    [TASK_CSS, 'tasks'],
    [PASTE_CSS, 'paste'],
    [OPENING_CSS, 'opening'],
    [IM_CSS, 'im'],
    [GOAL_CSS, 'goal'],
    [USER_MESSAGE_CSS, 'user-messages'],
    [WIDGET_CSS, 'widgets'],
    [CHANGES_CSS, 'changes'],
    [HANDOFF_CSS, 'handoff'],
    [SIDE_CSS, 'side'],
    [BROWSER_CSS, 'browser'],
  ]
  // Settings outside Bot mode (Agent mode) brings DS Bot's own rules and colors while it
  // shows; the shell overrides and DSH's tokens stay as Agent mode has them.
  let shellSheets = 0
  actions.holdSettingsLook = () => {
    if (shellSheets > 0) return () => {}
    const syncEffects = () => {
      const current = roster.getSnapshot()
      document.body.dataset.btEffects = effectsOf(current.ready ? current.prefs ?? {} : savedPrefs)
    }
    syncEffects()
    const snapshot = roster.getSnapshot()
    const prefs = snapshot.ready ? snapshot.prefs ?? {} : savedPrefs
    const themes = allThemes()
    const theme = themes[selectedThemeId(themes, prefs.theme)]
    const offs = [
      roster.subscribe(syncEffects),
      ...SHELL_SHEETS.map(([text, tag]) => installCompiledStyles(botOwnCss(text), `settings-${tag}`)),
      installCompiledStyles(botOwnCss(themeCss(theme, isHex(prefs.accent) ? prefs.accent : undefined)), 'settings-theme'),
    ]
    return () => {
      delete document.body.dataset.btEffects
      for (const off of offs) off()
    }
  }
  const installShell = () => [
    () => { shellSheets += 1; return () => { shellSheets -= 1 } },
    ...SHELL_SHEETS.map(([text, tag]) => () => installCompiledStyles(text, tag)),
    // Our own column takes the collapsed shell sidebar's place, so the shell keeps no
    // rail track under it: on the web as in the desktop apps, at every width.
    () => ctx.layout.hideSidebarRail(),
    () => installFrameWatch(frame),
    () => installFrameSync(),
    () => installTheme(),
    () => shadow('sidebar.workspaces', { priority: BOT_PRIORITY, inject: face }, TeamSidebar),
    () => shadow('sidebar.brand.mark', { priority: BOT_PRIORITY }, BrandMark),
    () => shadow('sidebar.brand.name', { priority: BOT_PRIORITY }, BrandName),
    () => shadow('sidebar.footer.action', { id: 'bot-account', order: -200, inject: face }, FooterAccount),
    () => shadow('settings.trigger', { priority: BOT_PRIORITY }, YouAvatar),
    // The whale wins the seat over a shell account plugin's own launcher (the
    // Desktop's "··· More"), which comes back in Agent mode.
    () => shadow('settings.launcher', { priority: BOT_PRIORITY, inject: face }, AccountLauncher),
    () => shadow('shell.overlay', { id: 'bot-computer', order: 40, inject: face }, ComputerIndicator),
    // Muse: the details drawer hosts views other plugins add (the data station and
    // the asset library) in these slots.
    () => shadow('shell.overlay', { id: 'bot', order: 50, inject: face, children: DRAWER_SLOTS }, Overlays),
    () => shadow('shell.overlay', { id: 'bot-signin', order: 55, inject: face }, DeepSeekSignIn),
    () => shadow('shell.overlay', { id: 'bot-toast', order: 60, inject: face }, ErrorToast),
  ]
  const installConversation = () => [
    () => installCompiledStyles(CONVERSATION_CSS + READ_ONLY_CSS, 'conversation'),
    () => installCompiledStyles(CARD_CSS, 'bubble-cards'),
    // The edit card (剪辑卡片) for the tool muse_cut_card; it sends its requests as messages of the conversation it is in.
    () => ctx.slots.inject(CARD_SLOT, () => ctx.slots.register({ name: CARD_SLOT, key: CUT_TOOL, inject: sessionId => ({ cutSession: sessionId, cutSend: text => actions.send?.(sessionId, text), cutQuote: citation => quoteToComposer(actions, sessionId, citation) }) }, CutCard)),
    // The asset card (全资产卡) for the tool muse_asset_card; it asks the Bot for images with a message of the conversation it is in.
    () => installCompiledStyles(ASSET_CARD_CSS, 'asset-card'),
    () => ctx.slots.inject(CARD_SLOT, () => ctx.slots.register({ name: CARD_SLOT, key: ASSET_TOOL, inject: sessionId => ({ assetSession: sessionId, assetSend: text => actions.send?.(sessionId, text) }) }, AssetCard)),
    // Console pages (管理台) as cards for the tool muse_console_card; at most a few hold a live page at once.
    () => installCompiledStyles(CONSOLE_CARD_CSS, 'console-card'),
    () => installCompiledStyles(CONSOLE_FIGURES_CSS, 'console-figures'),
    () => { const consoleSeats = createLiveSeats(); return ctx.slots.inject(CARD_SLOT, () => ctx.slots.register({ name: CARD_SLOT, key: CONSOLE_TOOL, inject: () => ({ consoleSeats }) }, ConsoleCard)) },
    () => installCompiledStyles(TURN_ERROR_CSS, 'turn-errors'),
    () => installCompiledStyles(QUEUE_CSS, 'queue'),
    () => installCompiledStyles(ANNOTATION_CSS, 'text-annotation'),
    () => installMentions(),
    () => installAtMenu(),
    installHeader,
    () => shadow('conversation.chat.text-interaction', { key: 'quote', priority: BOT_PRIORITY, locale: 'messageQuotes', inject: face }, TextSelectionAction),
    () => shadow('conversation.chat.node', { key: 'assistant-step', priority: BOT_PRIORITY, locale: 'chat', inject: assistantFace }, AssistantCell),
    () => shadow('conversation.chat.node', { key: 'turn-trigger', priority: BOT_PRIORITY, locale: 'chat', inject: face }, TriggerCell),
    () => shadow('conversation.chat.node', { key: 'tool-call', priority: BOT_PRIORITY, locale: 'chat', inject: face, children: { [CARD_SLOT]: { kind: 'keyed', scope: 'session' } } }, ToolCell),
    () => shadow('conversation.chat.node', { key: 'turn-process', priority: BOT_PRIORITY, locale: 'chat', inject: face }, TurnProcessCell),
    // A failed turn shows what the user can do about it instead of the provider's raw text.
    () => shadow('conversation.chat.node', { key: 'turn-error', priority: BOT_PRIORITY, locale: 'chat', inject: face }, FailureCell),
    // DSH's own turn tail stays, so what other plugins add there shows, such as the
    // cards of the files a turn delivered; its copy and branch row is hidden.
    () => shadow('conversation.chat.turnTail', { id: 'bot-turn-separators', order: 1000, inject: face }, TurnTailCell),
    // A side question is not a transcript row. After its snapshot turn closes it
    // sits on that turn's tail, ahead of the time separator.
    () => shadow('conversation.chat.turnTail', { id: 'bot-btw', order: 800, priority: BOT_PRIORITY, inject: face }, BtwTurnTail),
    () => shadow('conversation.chat.turnTail', { id: 'bot-learning', order: 850, priority: BOT_PRIORITY, inject: face }, LearningTurnTail),
    // The cards of the files a turn delivered get a Save action beside DSH's own
    // actions, so a phone browser can put the file on the device.
    () => ctx.slots.inject('deliverables.file.actions', () => ctx.slots.register({ name: 'deliverables.file.actions', id: 'bot-file-save', locale: 'chat' }, SaveFileAction)),
    // A Bot condenses its conversation without telling anyone; the chat keeps showing
    // every message.
    () => shadow('conversation.chat.node', { key: 'question-reply', priority: BOT_PRIORITY, locale: 'chat' }, AnsweredReply),
    () => shadow('conversation.chat.node', { key: 'compaction', priority: BOT_PRIORITY, locale: 'chat' }, CellEmpty),
    // A Bot chat leaves DSH's context lines (tool updates, injected context) out; a Bot
    // message spliced in mid-turn gets an event line from the step that reads it instead.
    () => shadow('conversation.chat.node', { key: 'context', priority: BOT_PRIORITY, locale: 'chat' }, CellEmpty),
    ...(canDrawUserMessages(hostDrawsUserText) ? [() => installUserBubble(ctx.slots, () => {
      const offs = ['user', 'steering'].map(key => shadow('conversation.chat.node', { key, priority: BOT_PRIORITY, locale: 'chat', inject: face }, UserMessageCell))
      return () => { for (const off of offs) off() }
    })] : []),
    // DSH 0.2.2-rc.1 draws user text by rules, and its file rule cuts "@新 Bot" at the
    // space. A rule of ours claims a whole Bot name first; releases that still have the
    // text projection (above) have no such registry.
    ...(typeof ctx.uiConversation.userText?.register === 'function' ? [
      () => installBotMentionRule(ctx.uiConversation.userText, roster),
      () => shadow('conversation.user.text.node', { key: BOT_MENTION_ID, inject: face }, BotMention),
    ] : []),
    () => shadow('conversation.input.permission', { priority: BOT_PRIORITY }, Nothing),
    () => shadow('conversation.input.plan', { priority: BOT_PRIORITY }, Nothing),
    // The composer carries no model picker or run statistics; a Bot's model lives
    // in its details panel.
    () => shadow('conversation.input.model', { priority: BOT_PRIORITY }, Nothing),
    () => shadow('conversation.composer.dock', { id: 'activity', order: 0, priority: BOT_PRIORITY }, Nothing),
    () => shadow('conversation.composer.dock', { id: 'usage', order: 1, priority: BOT_PRIORITY }, Nothing),
    () => shadow('conversation.composer.dock', { id: 'btw', order: 2, priority: BOT_PRIORITY, inject: face }, BtwDock),
    () => shadow('conversation.input.left', { id: 'bot-paste', order: -110, inject: face }, PasteGuard),
    () => shadow('conversation.input.left', { id: 'bot-plus', order: -100, inject: face }, ComposerPlus),
    () => shadow('conversation.input.right', { id: 'bot-voice', order: 100, inject: face }, ComposerVoice),
    () => shadow('conversation.composer', {
      priority: BOT_PRIORITY,
      select: owner => (owner.pendingInteraction?.kind === 'question' ? owner.pendingInteraction : null),
    }, QuestionCard),
    // Muse: an approval waits in the transcript like a question; see approval-card.js.
    () => shadow('conversation.composer', {
      priority: BOT_PRIORITY,
      select: owner => (owner.pendingInteraction?.kind === 'approval' ? owner.pendingInteraction : null),
      inject: face,
    }, ApprovalSeat),
    () => shadow('conversation.input.dock', { id: 'bot-paste', order: -130, inject: face }, PasteDock),
    () => shadow('conversation.input.dock', { id: 'bot-members', order: -120, inject: face }, MemberDock),
    () => shadow('conversation.input.dock', { id: 'bot-model', order: -110, inject: face }, ModelChoiceDock),
    () => shadow('conversation.input.dock', { id: 'bot-readonly', order: -105, inject: face }, ReadOnlyDock),
    () => shadow('conversation.input.dock', { id: 'bot-question', order: -100, inject: face }, QuestionDock),
    () => shadow('conversation.input.dock', { id: 'bot-view', order: -95, inject: face }, WidgetDock),
    () => shadow('conversation.input.dock', { id: 'bot-secret', order: -90, inject: face }, SecretDock),
    () => shadow('conversation.input.dock', { id: 'bot-connector', order: -89, inject: face }, ConnectorDock),
    () => shadow('conversation.input.dock', { id: 'bot-mail', order: -88, inject: face }, MailDock),
    () => shadow('conversation.input.dock', { id: 'bot-handoff', order: -85, inject: face }, HandoffDock),
    () => shadow('conversation.input.dock', { id: 'bot-computer-handoff', order: -84, inject: face }, ComputerHandoffDock),
    () => shadow('conversation.input.dock', { id: 'bot-computer-app', order: -83, inject: face }, AppAccessDock),
    () => shadow('conversation.input.dock', { id: 'bot-learning', order: 850, priority: BOT_PRIORITY, inject: face }, LearningDock),
    // The shell's own queue dock lists every queued inbox row as the user's
    // drafts — including the team's relayed mail. Reusing its id puts ours in
    // its cell; it lists only the sends the user authored (#663).
    () => shadow('conversation.input.dock', { id: 'queue', order: 20, priority: BOT_PRIORITY, inject: queueFace }, QueueDock),
  ]
  ctx.effect(() => installCompiledStyles(COMPUTER_CSS, 'computer'), 'ds-bot: computer styles')

  ctx.effect(() => {
    const groups = surfaceGroups({ shell: installShell, conversation: installConversation }, {
      onError: (_group, error) => actions.reportError(new Error(t('Bot mode could not be set up here: {error}', { error: error?.message ?? String(error) })), 'surface'),
    })
    // A shadow step can mount "successfully" with nothing registered: when a
    // slot's inject callback throws inside the host, the host cancels the
    // declaration's subscription but the step's disposer still counts the group
    // as mounted. After the shell goes on, check that its sidebar entry really
    // landed; remount a few times when it did not (cold start race).
    let verifyTimer = 0
    let verifyAttempts = 0
    const verifySidebar = () => {
      if (!groupsFor(surface.getSnapshot()).shell) return
      let landed = false
      let declared = true
      try {
        landed = ctx.slots.entries('sidebar.workspaces').some(entry => entry.component === TeamSidebar)
        declared = ctx.slots.spec?.('sidebar.workspaces') !== undefined
      } catch {
        declared = false
      }
      if (landed) return
      if (!declared) {
        // The slot itself is not declared yet; keep watching for a while.
        if (verifyAttempts < 20) {
          verifyAttempts += 1
          verifyTimer = setTimeout(verifySidebar, 250)
        }
        return
      }
      if (verifyAttempts >= 3) return
      verifyAttempts += 1
      console.warn('[ds-bot] sidebar entry missing after shell mount; remounting')
      groups.remount('shell')
      verifyTimer = setTimeout(verifySidebar, 250)
    }
    const reconcile = () => {
      groups.reconcile(groupsFor(surface.getSnapshot()))
      clearTimeout(verifyTimer)
      verifyAttempts = 0
      verifyTimer = setTimeout(verifySidebar, 250)
    }
    reconcile()
    if (surface.getSnapshot().mode === 'bot') ensureBotHome()
    const unsub = surface.subscribe(reconcile)
    return () => {
      unsub()
      clearTimeout(verifyTimer)
      groups.dispose()
    }
  }, 'ds-bot: surface')
}
