import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { useNavigation, type NavigationProp, type ParamListBase } from '@react-navigation/native'
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { onPrefsChange, readPrefs } from '../store.ts'
import { useTeam } from '../team/context.tsx'
import { clearChatNotifications, deliverSystemNotice } from '../team/notification-bridge.ts'
import { ALL_NOTICE_KINDS, formatNoticeNotification, readNotifyPrefsFromRecord, type NoticeEntry, type OpenChatLink } from '../team/notifications.ts'
import { ErrorBoundary } from '../ui/error-boundary.tsx'
import { t } from '../ui/i18n.ts'
import { roomTitle } from '../ui/phrases.ts'
import { shadow, type as typeScale, useTheme } from '../ui/tokens.ts'
import { Avatar, RoomAvatar } from '../ui/marks.tsx'
import { ChevronLeftIcon, SideIcon } from '../ui/icons.tsx'
import { AppUpdate } from '../screens/AppUpdate.tsx'
import { ChatView, prefetchChat } from '../screens/Chat.tsx'
import { NotificationsSettings } from '../screens/NotificationsSettings.tsx'
import { Settings } from '../screens/Settings.tsx'
import type { ChatTarget } from '../screens/TeamList.tsx'
import { BotDetails, BotEdit, NewBot, NewGroup, GroupDetails, GroupSettings, Memory, Schedules, Folder, Usage, Computers, Secrets } from '../screens/manage.tsx'
import { Providers, Connectors, Capabilities, TeamUsage, Location, Updates, About } from '../screens/settings-pages.tsx'
import { Side } from '../screens/side.tsx'
import { BotBrowser } from '../screens/manage.tsx'
import type { Bot, Room } from '../connection.ts'
import { botMarkState } from '../team/mark-state.ts'
import { activeChatTarget, openChat } from './open-chat.ts'
import { Sheet, SheetHeader } from './sheet.tsx'
import { Home } from '../muse/Home.tsx'
import { Inbox } from '../muse/Inbox.tsx'
import { Progress } from '../muse/Progress.tsx'

const Stack = createNativeStackNavigator()

function Pill({ title, bot, room, bots }: { title: string; bot?: Parameters<typeof Avatar>[0]['bot']; room?: Room; bots: Bot[] }) {
  const { p, dark } = useTheme()
  const { team } = useTeam()
  return (
    <View style={[styles.pill, { backgroundColor: p.card, borderColor: p.line2 }]}>
      {bot ? <Avatar bot={bot} dark={dark} size={24} ring={p.card} state={botMarkState(team, bot)} badge={false} live /> : room ? <RoomAvatar room={room} bots={bots} dark={dark} size={24} ring={p.card} /> : null}
      <Text style={{ color: p.ink, fontSize: 14, lineHeight: 20, fontWeight: '500', marginLeft: bot || room ? 8 : 0, flexShrink: 1 }} numberOfLines={1}>{title}</Text>
    </View>
  )
}

function Header({ title, bot, room, bots = [], onBack, onPill, onSide }: { title: string; bot?: Parameters<typeof Avatar>[0]['bot']; room?: Room; bots?: Bot[]; onBack: () => void; onPill?: () => void; onSide?: () => void }) {
  const { p } = useTheme()
  const { team, online } = useTeam()
  const insets = useSafeAreaInsets()
  // The link dropped after the team loaded: the screen keeps what it shows and says so.
  const reconnecting = team !== null && !online
  return (
    <View style={{ backgroundColor: p.main }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingTop: insets.top + 4, paddingBottom: 8, paddingHorizontal: 10 }}>
      {/* Muse: the chat sits on the home page, so its left button goes back there. */}
      <Pressable accessibilityRole="button" accessibilityLabel={t('Back')} onPress={onBack} hitSlop={8} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
        <ChevronLeftIcon size={22} color={p.ink2} />
      </Pressable>
      {/* A long group name ends in an ellipsis inside the pill instead of pushing past the side buttons. */}
      <View style={{ flex: 1, alignItems: 'center', minWidth: 0 }}>
        {title === '' ? null
          : bot === undefined && room === undefined ? <Text style={[typeScale.headerTitle, { color: p.ink }]} numberOfLines={1}>{title}</Text>
            : onPill !== undefined ? <Pressable accessibilityRole="button" onPress={onPill} style={{ maxWidth: '100%' }}><Pill title={title} bot={bot} room={room} bots={bots} /></Pressable> : <Pill title={title} bot={bot} room={room} bots={bots} />}
      </View>
      {onSide !== undefined ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t('Side chat')} onPress={onSide} hitSlop={8} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <SideIcon size={20} color={p.ink2} />
        </Pressable>
      ) : <View style={{ width: 44 }} />}
    </View>
    {reconnecting ? (
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingBottom: 6 }} accessibilityRole="alert">
        <ActivityIndicator size="small" color={p.ink3} />
        <Text style={[typeScale.caption, { color: p.ink3 }]}>{t('Reconnecting…')}</Text>
      </View>
    ) : null}
    </View>
  )
}

function ChatScreenB({ route, navigation }: any) {
  const { team, error, linked, call, computer } = useTeam()
  const { p, dark } = useTheme()
  const params = route.params as ChatTarget | undefined
  // On launch the saved chat is read while the team state is still on its way.
  useEffect(() => { if (linked === true && team === null && params !== undefined) prefetchChat(call, computer?.hostDeviceId ?? '', params) }, [linked, team === null])
  const fallback = team?.bots?.find(b => b.id === team?.mainBotId) ?? team?.bots?.[0]
  const kind = params?.kind ?? 'bot'
  const id = params?.id ?? fallback?.id ?? ''
  const bot = kind === 'bot' ? team?.bots?.find(b => b.id === id) : undefined
  const room = kind === 'room' ? team?.rooms?.find(r => r.id === id) : undefined
  // A saved chat that the team no longer has, or of a kind Muse does not show (an older
  // build's plain-session chat), is dropped for the first Main Bot instead of an empty screen.
  const missing = team !== null && params !== undefined && bot === undefined && room === undefined
  useEffect(() => {
    if (!missing) return
    if (fallback !== undefined) navigation.setParams({ kind: 'bot', id: fallback.id })
  }, [missing])
  const header = <Header title={bot?.name ?? (room && roomTitle(room)) ?? ''} bot={bot} room={room} bots={team?.bots ?? []} onBack={() => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Home'))} onPill={() => { if (bot) navigation.navigate('BotDetails', { botId: bot.id }); else if (room) navigation.navigate('GroupDetails', { roomId: room.id }) }} onSide={bot !== undefined && bot.sessionId !== undefined ? () => navigation.navigate('Side', { bot, sessionId: bot.sessionId }) : undefined} />
  if (team === null) return (
    <View style={{ flex: 1, backgroundColor: p.main }}>
      {header}
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 }}>
        <ActivityIndicator color={p.accent} />
        <Text style={[typeScale.caption, { color: p.ink3, textAlign: 'center' }]}>{error ?? t('Connecting…')}</Text>
        <Pressable accessibilityRole="button" onPress={() => navigation.navigate('Settings', { screen: 'Computers', initial: false })} hitSlop={8} style={{ minHeight: 44, justifyContent: 'center' }}>
          <Text style={[typeScale.caption, { color: p.accent }]}>{t('Computers')}</Text>
        </Pressable>
      </View>
    </View>
  )
  const onMissing = () => { if (fallback !== undefined) navigation.setParams({ kind: 'bot', id: fallback.id }) }
  return <ChatView key={`${computer?.hostDeviceId ?? ''}:${kind}:${id}`} bot={bot} room={room} focus={params?.focus} focusToken={params} header={header} onMissing={onMissing} />
}

// Settings is a sheet with its own pages: they open inside it, and Done takes the
// whole sheet down to the chat underneath.
const SettingsStack = createNativeStackNavigator()
function SettingsHome({ navigation }: any) {
  return (
    <View style={{ flex: 1 }}>
      <SheetHeader title={t('Settings')} right={{ label: t('Done'), onPress: () => navigation.getParent()?.goBack(), strong: true }} />
      <Settings navigation={navigation} />
    </View>
  )
}
function SettingsSheet() {
  const { p } = useTheme()
  return (
    <Sheet>
      <SettingsStack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: p.main }, animation: Platform.OS === 'android' ? 'slide_from_right' : 'default' }}>
        <SettingsStack.Screen name="SettingsHome" component={SettingsHome} />
        <SettingsStack.Screen name="NotificationsSettings" component={NotificationsSettings} />
        <SettingsStack.Screen name="AppUpdate" component={AppUpdate} />
        <SettingsStack.Screen name="Computers" component={Computers} />
        <SettingsStack.Screen name="Secrets" component={Secrets} />
        <SettingsStack.Screen name="Providers" component={Providers} />
        <SettingsStack.Screen name="Connectors" component={Connectors} />
        <SettingsStack.Screen name="Capabilities" component={Capabilities} />
        <SettingsStack.Screen name="TeamUsage" component={TeamUsage} />
        <SettingsStack.Screen name="Location" component={Location} />
        <SettingsStack.Screen name="Updates" component={Updates} />
        <SettingsStack.Screen name="About" component={About} />
        <SettingsStack.Screen name="Folder" component={Folder} />
      </SettingsStack.Navigator>
    </Sheet>
  )
}

// A notice that lands while the app is open shows as a banner at the top when
// it belongs to another chat; while backgrounded on Android it posts a native
// system notification. Opening a chat clears any system notification for it.
function NoticeBanner() {
  const { p } = useTheme()
  const { team, computer, hello, onFeed } = useTeam()
  const navigation = useNavigation<NavigationProp<ParamListBase>>()
  const insets = useSafeAreaInsets()
  const [notice, setNotice] = useState<{ text: string; target: ChatTarget; seq: number } | null>(null)
  const banners = useRef(true)
  const fallbackRef = useRef<string | undefined>(undefined)
  const hostIdRef = useRef<string>('')
  const hostNameRef = useRef<string | undefined>(undefined)
  const bootRef = useRef<string | undefined>(undefined)
  const fallbackId = (team?.bots?.find(b => b.id === team?.mainBotId) ?? team?.bots?.[0])?.id
  fallbackRef.current = fallbackId
  hostIdRef.current = computer?.hostDeviceId ?? ''
  hostNameRef.current = computer?.name
  bootRef.current = hello?.boot
  useEffect(() => {
    const read = () => void readPrefs().then(prefs => {
      const parsed = readNotifyPrefsFromRecord(prefs)
      banners.current = Platform.OS === 'android' ? parsed.enabled && parsed.banners : parsed.banners
    })
    read()
    return onPrefsChange(read)
  }, [])
  useEffect(() => {
    const clearActive = () => {
      if (AppState.currentState !== 'active') return
      const active = activeChatTarget(navigation.getState(), fallbackRef.current)
      void clearChatNotifications(hostIdRef.current, active)
    }
    clearActive()
    const offNav = navigation.addListener('state', clearActive)
    const offApp = AppState.addEventListener('change', next => { if (next === 'active') clearActive() })
    return () => { offNav(); offApp.remove() }
  }, [navigation, fallbackId, computer?.hostDeviceId])
  useEffect(() => {
    if (onFeed === undefined) return
    let seq = 0
    return onFeed((event, data) => {
      if (event !== 'notice' || !ALL_NOTICE_KINDS.has(String(data?.kind ?? ''))) return
      const entry = data as NoticeEntry
      const target: ChatTarget = entry.roomId !== undefined && entry.roomId !== null && entry.roomId !== ''
        ? { kind: 'room', id: entry.roomId }
        : { kind: 'bot', id: entry.botId ?? '' }
      if (!target.id) return
      const active = activeChatTarget(navigation.getState(), fallbackRef.current)
      if (AppState.currentState !== 'active') {
        const entryBoot = typeof (entry as { boot?: unknown }).boot === 'string' && (entry as { boot: string }).boot.length > 0
          ? (entry as { boot: string }).boot
          : bootRef.current
        void deliverSystemNotice(entry, {
          hostId: hostIdRef.current,
          hostName: hostNameRef.current,
          boot: entryBoot,
          activeChat: active,
          appActive: false,
          dedupe: true,
        })
        return
      }
      if (!banners.current) return
      // The chat on screen already shows its own messages and cards.
      if (active?.kind === target.kind && active.id === target.id) return
      const copy = formatNoticeNotification(entry, { preview: true })
      const text = copy.title && copy.title !== 'DS Bot' ? `${copy.title}：${copy.body}` : copy.body
      const mine = ++seq
      setNotice({ text, target, seq: mine })
      setTimeout(() => setNotice(current => (current?.seq === mine ? null : current)), 8000)
    })
  }, [onFeed, navigation])
  if (notice === null) return null
  return (
    <Pressable accessibilityRole="button" onPress={() => { openChat(navigation, notice.target); setNotice(null) }}
      style={[{ position: 'absolute', top: insets.top + 8, left: 12, right: 12, zIndex: 10, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: p.card, borderColor: p.accent, borderWidth: 1 }, shadow(2)]}>
      <Text style={[typeScale.small, { color: p.ink }]} numberOfLines={2}>{notice.text}</Text>
    </Pressable>
  )
}

// Muse: the home page is the base (in place of the drawer), with the progress page beside it under the
// bottom entries. A chat, the Inbox and the details of a Bot or group push in from the side, with a back
// button and the back swipe; Settings and the two Create forms slide up as sheets with Done or Cancel.
const PUSH = Platform.OS === 'android' ? 'slide_from_right' as const : 'default' as const
const RISE = Platform.OS === 'android' ? 'slide_from_bottom' as const : 'default' as const
function Inner() {
  const { p } = useTheme()
  return (
    <View style={{ flex: 1 }}>
    <NoticeBanner />
    <Stack.Navigator initialRouteName="Home" screenOptions={{ headerShown: false, animation: PUSH, contentStyle: { backgroundColor: p.main } }}>
      <Stack.Screen name="Home" component={Home} options={{ animation: 'none' }} />
      <Stack.Screen name="Progress" component={Progress} options={{ animation: 'none' }} />
      <Stack.Screen name="Needs" component={Inbox} />
      <Stack.Screen name="Chat" component={ChatScreenB} />
      <Stack.Screen name="BotDetails" component={BotDetails} />
      <Stack.Screen name="BotEdit" component={BotEdit} />
      <Stack.Screen name="GroupDetails" component={GroupDetails} />
      <Stack.Screen name="GroupSettings" component={GroupSettings} />
      <Stack.Screen name="Memory" component={Memory} />
      <Stack.Screen name="Schedules" component={Schedules} />
      <Stack.Screen name="Folder" component={Folder} />
      <Stack.Screen name="Usage" component={Usage} />
      <Stack.Screen name="BotBrowser">{({ route, navigation }: any) => <BotBrowser bot={route.params.bot} navigation={navigation} />}</Stack.Screen>
      <Stack.Screen name="Side">{({ route, navigation }: any) => <Side bot={route.params.bot} sessionId={route.params.sessionId} navigation={navigation} />}</Stack.Screen>
      <Stack.Group screenOptions={{ presentation: 'modal', animation: RISE }}>
        <Stack.Screen name="Settings" component={SettingsSheet} />
        <Stack.Screen name="NewBot" component={NewBot} />
        <Stack.Screen name="NewGroup" component={NewGroup} />
      </Stack.Group>
    </Stack.Navigator>
    </View>
  )
}

export default function ShellB({ openLink, onOpenLinkHandled }: { openLink?: OpenChatLink | null; onOpenLinkHandled?: () => void } = {}) {
  const { computer } = useTeam()
  // The shell sits outside the navigator, so it opens a linked chat through the container's own
  // navigation object; the chat opens over the home page, which is always the base.
  const navigation = useNavigation<NavigationProp<ParamListBase>>()
  const hostMatches = !openLink?.hostId || computer?.hostDeviceId === openLink.hostId
  useEffect(() => {
    if (!openLink || !hostMatches) return
    if (openLink.kind === 'needs') {
      navigation.navigate('Needs')
    } else if (openLink.id) {
      openChat(navigation, { kind: openLink.kind, id: openLink.id })
    }
    onOpenLinkHandled?.()
  }, [openLink, hostMatches, navigation, onOpenLinkHandled])
  return (
    <ErrorBoundary>
      <Inner />
    </ErrorBoundary>
  )
}

const styles = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', height: 40, borderRadius: 20, paddingHorizontal: 14, borderWidth: 0.5, maxWidth: '100%', ...shadow(1) },
})
