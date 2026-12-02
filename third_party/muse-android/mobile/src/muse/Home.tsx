// Muse: the home page, in place of DS Bot's drawer (owner 12-02: the Inbox as on the desktop, the Main Bot
// on top). The head holds search, the Inbox with its count and 「我」 (Settings); the list holds the Main
// Bots, then the other Bots and the groups with their marks, latest line and time; the bottom entries switch
// to the progress page.
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Bot, Room } from '../connection.ts'
import { useTeam } from '../team/context.tsx'
import { botMarkState, hasUnreadBotReply } from '../team/mark-state.ts'
import { isUnread, seenVersion, subscribeSeen } from '../team/seen.ts'
import { pendingCountOf, roomHasPending } from '../nav/pending.ts'
import { openChat } from '../nav/open-chat.ts'
import { botPreviewLine, roomPreviewLine } from '../screens/TeamList.tsx'
import { teamListEmptyMessage } from '../nav/team-list-empty.ts'
import { t } from '../ui/i18n.ts'
import { roomTitle } from '../ui/phrases.ts'
import { Avatar, RoomAvatar } from '../ui/marks.tsx'
import { SearchIcon } from '../ui/icons.tsx'
import { type as typeScale, useTheme, type Palette } from '../ui/tokens.ts'
import { homeLists, rowTime, type HomeEntry } from './home.ts'
import { InboxIcon } from './icons.tsx'
import { Tabs } from './Tabs.tsx'

const LOGO = require('../../assets/muse/icon.png')

type Row = { kind: 'main'; bot: Bot } | { kind: 'split' } | HomeEntry

export function Home({ navigation }: any) {
  const { p, dark } = useTheme()
  const { team, error, computer } = useTeam()
  const insets = useSafeAreaInsets()
  useSyncExternalStore(subscribeSeen, seenVersion)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const hostId = computer?.hostDeviceId ?? ''
  const pending = pendingCountOf(team)
  const { mains, entries } = homeLists(team, searching ? query : '')
  const mainIds = new Set(mains.map(bot => bot.id))
  const rows: Row[] = [
    ...mains.map(bot => ({ kind: 'main' as const, bot })),
    ...(mains.length > 0 && entries.length > 0 ? [{ kind: 'split' as const }] : []),
    ...entries,
  ]
  const now = Date.now()
  const yesterday = t('Yesterday')
  const open = (kind: 'bot' | 'room', id: string) => openChat(navigation, { kind, id })

  const botRow = (bot: Bot, main: boolean) => {
    const unread = isUnread(hostId, bot.id, bot.lastAt, false)
    const replied = hasUnreadBotReply(bot, isUnread(hostId, bot.id, bot.lastBotAt, false))
    return (
      <RowShell p={p} onPress={() => open('bot', bot.id)} label={bot.name}
        avatar={<Avatar bot={bot} dark={dark} size={44} ring={p.main} main={main} state={botMarkState(team, bot, { replied })} live />}
        name={bot.name} preview={botPreviewLine(team, bot)} time={rowTime(bot.lastAt, now, yesterday)} unread={unread} />
    )
  }
  const roomRow = (room: Room) => {
    const waiting = roomHasPending(team, room)
    const working = (team?.work?.rooms?.[room.id] ?? []).length > 0
    return (
      <RowShell p={p} onPress={() => open('room', room.id)} label={roomTitle(room)}
        avatar={(
          <View>
            <RoomAvatar room={room} bots={team?.bots ?? []} dark={dark} size={44} ring={p.main} />
            {waiting ? <View style={[styles.mark, { borderColor: p.main }]}><View style={[styles.ask, { backgroundColor: p.accent }]}><Text style={styles.askText}>?</Text></View></View>
              : working ? <View style={[styles.mark, { borderColor: p.main }]}><View style={[styles.live, { backgroundColor: p.green }]} /></View> : null}
          </View>
        )}
        name={roomTitle(room)} preview={roomPreviewLine(team, room)} time={rowTime(room.lastAt, now, yesterday)} unread={isUnread(hostId, room.id, room.lastAt, false)} />
    )
  }

  return (
    <View style={{ flex: 1, backgroundColor: p.main }}>
      <View style={[styles.head, { paddingTop: insets.top + 8 }]}>
        <Image source={LOGO} style={styles.logo} accessibilityIgnoresInvertColors />
        <Text style={[styles.brand, { color: p.ink }]}>Muse</Text>
        <View style={{ flex: 1 }} />
        <Pressable accessibilityRole="button" accessibilityLabel={t('Search')} onPress={() => { setSearching(on => !on); setQuery('') }} hitSlop={4}
          style={[styles.round, { backgroundColor: searching ? p.active : p.card, borderColor: p.line2 }]}>
          <SearchIcon size={18} color={p.ink} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={pending > 0 ? t('Inbox, {count} waiting for you', { count: pending }) : t('Inbox')}
          onPress={() => navigation.navigate('Needs')} hitSlop={4} style={[styles.round, { backgroundColor: p.card, borderColor: p.line2 }]}>
          <InboxIcon color={p.ink} />
          {pending > 0 ? (
            <View style={[styles.badge, { backgroundColor: p.accent, borderColor: p.main }]}>
              <Text style={[styles.badgeText, { color: p.accentInk }]}>{pending > 99 ? '99+' : String(pending)}</Text>
            </View>
          ) : null}
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={t('Settings')} onPress={() => navigation.navigate('Settings')} hitSlop={4}
          style={[styles.round, styles.me, { backgroundColor: p.hover }]}>
          <Text style={{ color: p.accent, fontSize: 14, fontWeight: '600' }}>{t('Me')}</Text>
        </Pressable>
      </View>
      {searching ? (
        <View style={[styles.search, { backgroundColor: p.hover }]}>
          <SearchIcon size={15} color={p.ink3} />
          <TextInput value={query} onChangeText={setQuery} placeholder={t('Search the team')} placeholderTextColor={p.ink3} autoFocus
            style={{ flex: 1, fontSize: 15, paddingVertical: 4, color: p.ink }} autoCapitalize="none" autoCorrect={false} />
        </View>
      ) : null}
      {error ? <Text style={[typeScale.small, { color: p.danger, paddingHorizontal: 20, paddingBottom: 4 }]} accessibilityRole="alert">{error}</Text> : null}
      {team === null ? (
        <View style={styles.wait}>
          <ActivityIndicator color={p.accent} />
          <Text style={[typeScale.caption, { color: p.ink3, textAlign: 'center' }]}>{t('Connecting…')}</Text>
          <Pressable accessibilityRole="button" onPress={() => navigation.navigate('Settings', { screen: 'Computers', initial: false })} hitSlop={8} style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text style={[typeScale.caption, { color: p.accent }]}>{t('Computers')}</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(row, index) => (row.kind === 'main' ? `main-${row.bot.id}` : row.kind === 'split' ? `split-${index}` : `${row.kind}-${row.item.id}`)}
          contentContainerStyle={{ paddingBottom: 12 }}
          renderItem={({ item: row }) => row.kind === 'split'
            ? <View style={[styles.split, { backgroundColor: p.line }]} />
            : row.kind === 'main' ? botRow(row.bot, true)
              : row.kind === 'bot' ? botRow(row.item, mainIds.has(row.item.id)) : roomRow(row.item)}
          ListEmptyComponent={<Text style={[typeScale.small, { color: p.ink3, textAlign: 'center', marginTop: 40 }]}>{teamListEmptyMessage(true, searching ? query.trim().toLowerCase() : '', 0) ?? ''}</Text>}
        />
      )}
      <Tabs current="home" onOpen={() => navigation.navigate('Progress')} />
    </View>
  )
}

function RowShell({ p, avatar, name, preview, time, unread, label, onPress }: {
  p: Palette; avatar: ReactNode; name: string; preview?: string; time: string; unread: boolean; label: string; onPress: () => void
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.row, pressed && { backgroundColor: p.hover }]}>
      {avatar}
      <View style={styles.body}>
        <Text style={[typeScale.rowName, styles.name, { color: p.ink }]} numberOfLines={1}>{name}</Text>
        {preview ? <Text style={[typeScale.rowPreview, { color: p.ink2 }]} numberOfLines={1}>{preview}</Text> : null}
      </View>
      <View style={styles.side}>
        <Text style={[styles.time, { color: p.ink3 }]}>{time}</Text>
        <View style={[styles.unread, { backgroundColor: unread ? p.accent : 'transparent' }]} />
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingBottom: 10 },
  logo: { width: 34, height: 34, borderRadius: 9 },
  brand: { fontSize: 22, fontWeight: '600', letterSpacing: 0.2 },
  round: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  me: { borderWidth: 0 },
  badge: { position: 'absolute', top: -4, right: -5, minWidth: 19, height: 19, paddingHorizontal: 5, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 11, fontWeight: '600', lineHeight: 14 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginBottom: 8, borderRadius: 10, paddingHorizontal: 10, height: 38 },
  wait: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 72, paddingHorizontal: 16 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  name: { fontWeight: '600' },
  side: { alignSelf: 'stretch', alignItems: 'flex-end', justifyContent: 'center', gap: 8, minWidth: 40 },
  time: { fontSize: 12, fontVariant: ['tabular-nums'] },
  unread: { width: 9, height: 9, borderRadius: 5 },
  split: { height: StyleSheet.hairlineWidth, marginHorizontal: 16, marginVertical: 4 },
  mark: { position: 'absolute', bottom: -2, right: -2, width: 20, height: 20, borderRadius: 10, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  ask: { width: 14, height: 14, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  askText: { color: '#fff', fontSize: 10, fontWeight: '700', lineHeight: 12, textAlign: 'center' },
  live: { width: 9, height: 9, borderRadius: 5 },
})
