// Muse: the Inbox, laid out as the desktop's (ds-bot client inbox.js, owner 12-02): 「等你处理」 by group, each
// item a card headed by who asks, what kind and how long it has waited, and 「新回复」, the chats with unread
// messages. A Bot or group chip narrows the list. Every row opens its chat, at the card when there is one;
// the cards are answered there.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useIsFocused } from '@react-navigation/native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { INBOX_SECTIONS, inboxTag } from '../../../ds-bot/src/client/inbox-text.js'
import { useTeam } from '../team/context.tsx'
import { seenAt, seenVersion, subscribeSeen } from '../team/seen.ts'
import { chatTargetOf, pendingItemsOf, type PendingGroup, type PendingItem } from '../nav/pending.ts'
import { openChat } from '../nav/open-chat.ts'
import type { ChatItem } from '../screens/chat/items.tsx'
import { t } from '../ui/i18n.ts'
import { roomTitle } from '../ui/phrases.ts'
import { Avatar, RoomAvatar } from '../ui/marks.tsx'
import { ChevronLeftIcon, ChevronRightIcon } from '../ui/icons.tsx'
import { type as typeScale, useTheme, type Palette } from '../ui/tokens.ts'
import { elapsedText } from './home.ts'
import { latestReplyOf, replyCandidates, type ReplyCandidate, type ReplyPreview } from './inbox-replies.ts'
import { MONEY_CARD_TITLE, moneyAmountText } from './money.ts'

type Tab = 'wait' | 'replies'
type Reply = ReplyCandidate & ReplyPreview
type ReplyCheck = { status: 'ready'; reply: ReplyPreview | undefined } | { status: 'error' }
const readKey = (host: string, entry: ReplyCandidate) => `${host}:${entry.kind}:${entry.item.id}`

// The desktop's group colors: your call amber, needs a fix red, suggestions the accent.
const dotOf = (group: PendingGroup, p: Palette) => (group === 'decide' ? p.star : group === 'fix' ? p.danger : p.accent)
const kindColor = (group: PendingGroup, p: Palette, dark: boolean) => (group === 'decide' ? (dark ? '#ffb74d' : '#b26a00') : dotOf(group, p))

export function Inbox({ navigation }: any) {
  const { p, dark } = useTheme()
  const { team, refresh, computer, call, online } = useTeam()
  const insets = useSafeAreaInsets()
  const focused = useIsFocused()
  const seen = useSyncExternalStore(subscribeSeen, seenVersion)
  useEffect(() => { refresh?.() }, [refresh])
  const [tab, setTab] = useState<Tab>('wait')
  const [who, setWho] = useState<string>('all')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const hostId = computer?.hostDeviceId ?? ''
  const bots = team?.bots ?? []
  const rooms = team?.rooms ?? []
  const items = pendingItemsOf(team)
  const sourceOf = (item: PendingItem) => item.roomId ?? item.botId ?? ''
  const sources = [...new Set(items.map(sourceOf).filter(id => id !== ''))]
  const shown = who === 'all' ? items : items.filter(item => sourceOf(item) === who)
  const candidates = useMemo(() => replyCandidates(team, id => seenAt(hostId, id)), [team, hostId, seen])
  const replyReads = useRef(new Map<string, { at: number; result: Promise<ReplyCheck> }>())
  const [checks, setChecks] = useState<Record<string, { at: number; result: ReplyCheck }>>({})
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!focused || !online || tab !== 'replies') return
    let active = true
    let index = 0
    const checkNext = async () => {
      while (active && index < candidates.length) {
        const candidate = candidates[index++]
        const key = readKey(hostId, candidate)
        const { changedAt: at, kind, item } = candidate
        let current = replyReads.current.get(key)
        if (current?.at !== at) {
          const read = kind === 'bot' ? () => call('chat', { botId: item.id }) : () => call('room-chat', { roomId: item.id })
          const result = (current?.result ?? Promise.resolve()).then(read).then<ReplyCheck>(value => {
            const page = value as { items?: ChatItem[] } | null
            if (!Array.isArray(page?.items)) return { status: 'error' }
            return { status: 'ready', reply: latestReplyOf(page.items) }
          }).catch((): ReplyCheck => ({ status: 'error' }))
          current = { at, result }
          replyReads.current.set(key, current)
        }
        const result = await current.result
        if (active) setChecks(checks => checks[key]?.at === at && checks[key]?.result === result ? checks : { ...checks, [key]: { at, result } })
      }
    }
    for (let worker = 0; worker < Math.min(3, candidates.length); worker++) void checkNext()
    return () => { active = false }
  }, [call, candidates, focused, hostId, online, retry, tab])

  let checking = false
  let checkFailed = false
  const replies: Reply[] = []
  for (const entry of candidates) {
    const check = checks[readKey(hostId, entry)]
    if (check?.at !== entry.changedAt) checking = true
    if (check?.at === entry.changedAt && check.result.status === 'error') checkFailed = true
    if (check?.result.status !== 'ready') continue
    const reply = check.result.reply
    if (reply && reply.at > seenAt(hostId, entry.item.id)) replies.push({ ...entry, ...reply })
  }
  replies.sort((a, b) => b.at - a.at)
  const retryReplies = () => {
    for (const [key, check] of Object.entries(checks)) {
      if (check.result.status === 'error' && replyReads.current.get(key)?.at === check.at) replyReads.current.delete(key)
    }
    setChecks(checks => Object.fromEntries(Object.entries(checks).filter(([, check]) => check.result.status === 'ready')))
    setRetry(value => value + 1)
  }
  const open = (target: ReturnType<typeof chatTargetOf>) => { if (target !== null) openChat(navigation, target) }
  const nameOfSource = (id: string) => bots.find(bot => bot.id === id)?.name ?? (() => { const room = rooms.find(r => r.id === id); return room ? roomTitle(room) : id })()

  const card = (item: PendingItem) => {
    const bot = item.botId ? bots.find(b => b.id === item.botId) : undefined
    const room = item.roomId ? rooms.find(r => r.id === item.roomId) : undefined
    const name = [bot?.name, room ? roomTitle(room) : undefined].filter(Boolean).join(' · ')
    const target = chatTargetOf(item)
    const body = item.money === true ? item.text ?? item.summary : item.summary
    // A money item's sum stands on its own line; without one, its cost line is shown whole.
    const amountText = item.money === true ? moneyAmountText(item.amount) : null
    return (
      <Pressable key={item.key} accessibilityRole="button" disabled={target === null} onPress={() => open(target)}
        style={({ pressed }) => [styles.card, { backgroundColor: p.card, borderColor: pressed ? p.line2 : p.line }]}>
        <View style={[styles.bar, { borderBottomColor: p.line }]}>
          <View style={styles.who}>
            {bot ? <Avatar bot={bot} dark={dark} size={20} ring={p.card} badge={false} />
              : room ? <RoomAvatar room={room} bots={bots} dark={dark} size={20} ring={p.card} /> : null}
            {name ? <Text style={[styles.name, { color: p.ink }]} numberOfLines={1}>{name}</Text> : null}
            {name ? <Text style={[styles.sep, { color: p.ink3 }]}>·</Text> : null}
            <Text style={[styles.kind, { color: kindColor(item.group, p, dark) }]}>{item.money === true ? MONEY_CARD_TITLE : t(inboxTag(item))}</Text>
            {item.at ? <Text style={[styles.sep, { color: p.ink3 }]}>·</Text> : null}
            {item.at ? <Text style={[styles.time, { color: p.ink3 }]}>{elapsedText(now - item.at)}</Text> : null}
          </View>
          {target !== null ? (
            <View style={styles.link}>
              <Text style={[styles.linkText, { color: p.ink2 }]}>{t('Open in chat')}</Text>
              <ChevronRightIcon size={14} color={p.ink2} />
            </View>
          ) : null}
        </View>
        {amountText !== null ? <Text style={[styles.amount, { color: p.ink }]}>{amountText}</Text> : null}
        {body ? <Text style={[styles.detail, amountText !== null && styles.detailAfterAmount, { color: amountText !== null ? p.ink2 : p.ink }]} numberOfLines={item.money === true && amountText === null ? undefined : 6}>{body}</Text> : null}
      </Pressable>
    )
  }

  const reply = (entry: Reply) => {
    const name = entry.kind === 'bot' ? entry.item.name : roomTitle(entry.item)
    const preview = entry.text
    return (
      <Pressable key={`${entry.kind}-${entry.item.id}`} accessibilityRole="button" onPress={() => openChat(navigation, { kind: entry.kind, id: entry.item.id })}
        style={({ pressed }) => [styles.card, styles.replyRow, { backgroundColor: p.card, borderColor: pressed ? p.line2 : p.line }]}>
        {entry.kind === 'bot' ? <Avatar bot={entry.item} dark={dark} size={36} ring={p.card} badge={false} />
          : <RoomAvatar room={entry.item} bots={bots} dark={dark} size={36} ring={p.card} />}
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.replyHead}>
            <View style={[styles.unread, { backgroundColor: p.accent }]} />
            <Text style={[styles.name, { color: p.ink, flex: 1 }]} numberOfLines={1}>{name}</Text>
            {entry.at > 0 ? <Text style={[styles.time, { color: p.ink3 }]}>{elapsedText(now - entry.at)}</Text> : null}
          </View>
          {preview ? <Text style={[typeScale.rowPreview, { color: p.ink2 }]} numberOfLines={1}>{preview}</Text> : null}
        </View>
        <ChevronRightIcon size={16} color={p.ink3} />
      </Pressable>
    )
  }

  const segment = (value: Tab, label: string, count: number) => (
    <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: tab === value }} onPress={() => setTab(value)}
      style={[styles.segButton, tab === value && { backgroundColor: p.card }]}>
      <Text style={[styles.segText, { color: tab === value ? p.ink : p.ink2, fontWeight: tab === value ? '600' : '400' }]}>{label}</Text>
      {count > 0 ? <Text style={[styles.segText, { color: p.ink3 }]}>{count}</Text> : null}
    </Pressable>
  )

  return (
    <View style={{ flex: 1, backgroundColor: p.main }}>
      <View style={[styles.head, { paddingTop: insets.top + 8 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('Back')} onPress={() => navigation.goBack()} hitSlop={6}
          style={[styles.round, { backgroundColor: p.card, borderColor: p.line2 }]}>
          <ChevronLeftIcon size={20} color={p.ink} />
        </Pressable>
        <Text style={[styles.title, { color: p.ink }]} accessibilityRole="header">{t('Inbox')}</Text>
      </View>
      <View style={[styles.seg, { backgroundColor: p.hover }]} accessibilityRole="tablist">
        {segment('wait', t('Waiting for you'), items.length)}
        {segment('replies', t('New replies'), replies.length)}
      </View>
      {tab === 'wait' && sources.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pillRow} contentContainerStyle={styles.pills}>
          {['all', ...sources].map(id => {
            const on = who === id
            const bot = bots.find(b => b.id === id)
            const room = rooms.find(r => r.id === id)
            return (
              <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => setWho(current => (current === id ? 'all' : id))}
                style={[styles.pill, { backgroundColor: on ? p.ink : p.card, borderColor: on ? p.ink : p.line2 }]}>
                {bot ? <Avatar bot={bot} dark={dark} size={16} ring={on ? p.ink : p.card} badge={false} />
                  : room ? <RoomAvatar room={room} bots={bots} dark={dark} size={16} ring={on ? p.ink : p.card} /> : null}
                <Text style={{ fontSize: 13, color: on ? p.main : p.ink2 }}>{id === 'all' ? t('All') : nameOfSource(id)}</Text>
              </Pressable>
            )
          })}
        </ScrollView>
      ) : null}
      <ScrollView contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]}>
        {tab === 'wait'
          ? (shown.length === 0
              ? <Text style={[typeScale.small, styles.empty, { color: p.ink3 }]}>{t('Nothing waits for you')}</Text>
              : INBOX_SECTIONS.map(([group, title]) => {
                  const rows = shown.filter(item => item.group === group)
                  if (rows.length === 0) return null
                  return (
                    <View key={group} style={styles.section}>
                      <View style={styles.secHead}>
                        <View style={[styles.dot, { backgroundColor: dotOf(group as PendingGroup, p) }]} />
                        <Text style={[styles.secTitle, { color: p.ink2 }]}>{t(title)}</Text>
                        <Text style={[styles.secTitle, { color: p.ink3, fontWeight: '500' }]}>{rows.length}</Text>
                      </View>
                      {rows.map(card)}
                    </View>
                  )
                }))
          : <View style={styles.section}>
              {replies.map(reply)}
              {!online ? <Text accessibilityRole="alert" style={[typeScale.small, { color: p.ink3 }]}>{t('Not connected')}</Text> : null}
              {online && checkFailed ? (
                <Pressable accessibilityRole="button" onPress={retryReplies}>
                  <Text style={[typeScale.small, { color: p.danger }]}>{t('Something went wrong')} · {t('Retry')}</Text>
                </Pressable>
              ) : null}
              {online && checking ? <ActivityIndicator color={p.accent} /> : null}
              {online && !checking && !checkFailed && replies.length === 0
                ? <Text style={[typeScale.small, styles.empty, { color: p.ink3 }]}>{t('No new replies')}</Text> : null}
            </View>}
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 6 },
  round: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 22, fontWeight: '600' },
  seg: { flexDirection: 'row', alignSelf: 'flex-start', gap: 2, padding: 3, marginHorizontal: 16, marginTop: 6, borderRadius: 11 },
  segButton: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 14, borderRadius: 8 },
  segText: { fontSize: 14 },
  // The chip row keeps its height: a ScrollView shrinks by default and the list would draw over it.
  pillRow: { flexGrow: 0, flexShrink: 0 },
  pills: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 30, paddingHorizontal: 11, borderRadius: 15, borderWidth: StyleSheet.hairlineWidth },
  list: { paddingHorizontal: 16, paddingTop: 8, gap: 20 },
  empty: { textAlign: 'center', marginTop: 60 },
  section: { gap: 10 },
  secHead: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 2, marginTop: 8 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  secTitle: { fontSize: 12.5, fontWeight: '600' },
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 42, paddingVertical: 8, paddingLeft: 14, paddingRight: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  who: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
  name: { fontSize: 14, fontWeight: '500', flexShrink: 1 },
  sep: { fontSize: 12.5 },
  kind: { fontSize: 13, fontWeight: '500' },
  time: { fontSize: 12, fontVariant: ['tabular-nums'] },
  link: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  linkText: { fontSize: 12.5 },
  detail: { fontSize: 15, lineHeight: 22, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 12 },
  detailAfterAmount: { paddingTop: 2 },
  amount: { fontSize: 22, lineHeight: 28, fontWeight: '700', fontVariant: ['tabular-nums'], paddingHorizontal: 14, paddingTop: 10 },
  replyRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 },
  replyHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  unread: { width: 8, height: 8, borderRadius: 4 },
})
