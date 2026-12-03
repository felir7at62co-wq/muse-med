// Muse: the progress page (mockup 4). 「我的」 is this computer's work (progress.ts mineOf); 「组里」 is the web
// console's task table by person (crewOf), read with this phone's session. A lead sees their group, a member
// themself, an administrator everyone, as the console decides.
import { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTeam } from '../team/context.tsx'
import { openChat } from '../nav/open-chat.ts'
import { t } from '../ui/i18n.ts'
import { Avatar } from '../ui/marks.tsx'
import { useTheme, type Palette } from '../ui/tokens.ts'
import { consoleRead, ConsoleError } from './session.ts'
import { crewOf, durationText, mineOf, type ConsoleTask, type CrewPerson, type MineRow } from './progress.ts'
import { Tabs } from './Tabs.tsx'

type Pane = 'mine' | 'group'
type Crew = { state: 'loading' } | { state: 'ready'; people: CrewPerson[] } | { state: 'error'; code: ConsoleError['code'] }

const INITIAL_COLORS = ['#4d6bfe', '#ec2f6b', '#10b981', '#f59e0b', '#8b5cf6', '#0ea5e9', '#ef4444']
const colorOf = (id: string) => INITIAL_COLORS[[...id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % INITIAL_COLORS.length]
const shortDate = (date: string) => date.slice(5)
const todayOf = (now: number) => {
  const day = new Date(now)
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
}

export function Progress({ navigation }: any) {
  const { p, dark } = useTheme()
  const { team, refresh, computer } = useTeam()
  const insets = useSafeAreaInsets()
  const [pane, setPane] = useState<Pane>('mine')
  const [crew, setCrew] = useState<Crew>({ state: 'loading' })
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  const loadCrew = useCallback(async () => {
    try {
      const abilities = await consoleRead('muse/abilities') as { me?: { id?: unknown; name?: unknown } }
      const me = abilities.me
      const answer = await consoleRead('tasks') as { rows?: ConsoleTask[]; names?: Record<string, string> }
      const own = typeof me?.id === 'string' ? { id: me.id, name: typeof me.name === 'string' && me.name !== '' ? me.name : t('Me') } : undefined
      setCrew({ state: 'ready', people: crewOf(answer, own, todayOf(Date.now())) })
    } catch (error) {
      setCrew({ state: 'error', code: error instanceof ConsoleError ? error.code : 'failed' })
    }
  }, [])
  useEffect(() => { if (pane === 'group' && crew.state !== 'ready') void loadCrew() }, [pane])
  const [pulling, setPulling] = useState(false)
  const pull = async () => {
    setPulling(true)
    try { await Promise.all([refresh?.(), pane === 'group' ? loadCrew() : undefined]) } finally { setPulling(false) }
  }

  const { rows, doneToday } = mineOf(team, now)
  const segment = (value: Pane, label: string) => (
    <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: pane === value }} onPress={() => setPane(value)}
      style={[styles.segButton, pane === value && { backgroundColor: p.card }]}>
      <Text style={[styles.segText, { color: pane === value ? p.ink : p.ink2, fontWeight: pane === value ? '600' : '400' }]}>{label}</Text>
    </Pressable>
  )

  return (
    <View style={{ flex: 1, backgroundColor: p.main }}>
      <Text style={[styles.title, { color: p.ink, paddingTop: insets.top + 12 }]} accessibilityRole="header">{t('Progress')}</Text>
      <View style={[styles.seg, { backgroundColor: p.hover }]} accessibilityRole="tablist">
        {segment('mine', t('Mine'))}
        {segment('group', t('My group'))}
      </View>
      <ScrollView contentContainerStyle={styles.list} refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void pull()} />}>
        {pane === 'mine' ? (
          <>
            <Who p={p} initial={t('Me')} color={p.accent} name={computer?.name ?? t('My computer')} count={rows.length > 0 ? t('{count} running', { count: rows.length }) : ''} />
            {rows.length === 0
              ? <Text style={[styles.empty, { color: p.ink3 }]}>{t('Nothing running')}</Text>
              : (
                <View style={[styles.card, { backgroundColor: p.card, borderColor: p.line }]}>
                  {rows.map((row, index) => <MineLine key={row.key} row={row} p={p} dark={dark} now={now} first={index === 0} onPress={() => openChat(navigation, row.target)} />)}
                </View>
              )}
            {doneToday > 0 ? (
              <View style={[styles.card, styles.more, { backgroundColor: p.card, borderColor: p.line }]}>
                <Text style={{ fontSize: 14, color: p.ink2 }}>{t('{count} done today', { count: doneToday })}</Text>
              </View>
            ) : null}
          </>
        ) : crew.state === 'loading' ? <ActivityIndicator style={{ marginTop: 40 }} color={p.accent} />
          : crew.state === 'error' ? (
            <View style={{ alignItems: 'center', marginTop: 40, gap: 12 }}>
              <Text style={[styles.empty, { color: p.ink3, marginTop: 0 }]}>{crew.code === 'sign-in' ? t('Sign in again to see your group') : t('The console did not answer')}</Text>
              {crew.code !== 'sign-in' ? (
                <Pressable accessibilityRole="button" onPress={() => { setCrew({ state: 'loading' }); void loadCrew() }} hitSlop={8} style={{ minHeight: 44, justifyContent: 'center' }}>
                  <Text style={{ fontSize: 14, color: p.accent }}>{t('Retry')}</Text>
                </Pressable>
              ) : null}
            </View>
          )
            : crew.people.length === 0 ? <Text style={[styles.empty, { color: p.ink3 }]}>{t('Nothing in your group yet')}</Text>
              : crew.people.map(person => (
                <View key={person.id}>
                  <Who p={p} initial={person.me ? t('Me') : [...person.name][0] ?? '?'} color={person.me ? p.accent : colorOf(person.id)} name={person.me ? t('Me') : person.name}
                    count={t('{count} dramas', { count: person.tasks.length })} />
                  <View style={[styles.card, { backgroundColor: p.card, borderColor: p.line }]}>
                    {person.tasks.map((task, index) => (
                      <View key={task.id} style={[styles.job, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.line }]}>
                        <View style={styles.line1}>
                          <Text style={[styles.jobTitle, { color: p.ink }]} numberOfLines={1}>{task.title}</Text>
                          <Text style={[styles.count, { color: task.overdue ? p.danger : p.ink2 }]}>
                            {task.overdue && task.due ? t('Due {date}, late', { date: shortDate(task.due) }) : stageText(task)}
                          </Text>
                        </View>
                        {task.total !== undefined ? <Bar p={p} share={(task.done ?? 0) / task.total} /> : null}
                        <Text style={[styles.sub, { color: p.ink3 }]}>
                          {task.overdue ? stageText(task) : task.due ? t('Due {date}', { date: shortDate(task.due) }) : ''}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              ))}
      </ScrollView>
      <Tabs current="progress" onOpen={() => navigation.navigate('Home')} />
    </View>
  )
}

const stageText = (task: { stage: string; done?: number; total?: number }) => (task.total !== undefined ? `${task.stage} ${task.done ?? 0} / ${task.total}` : task.stage)

function Who({ p, initial, color, name, count }: { p: Palette; initial: string; color: string; name: string; count: string }) {
  return (
    <View style={styles.who}>
      <View style={[styles.initial, { backgroundColor: color }]}><Text style={styles.initialText}>{initial}</Text></View>
      <Text style={[styles.whoName, { color: p.ink }]} numberOfLines={1}>{name}</Text>
      <Text style={[styles.whoCount, { color: p.ink3 }]}>{count}</Text>
    </View>
  )
}

function Bar({ p, share }: { p: Palette; share: number }) {
  return (
    <View style={[styles.bar, { backgroundColor: p.line }]}>
      <View style={{ width: `${Math.round(Math.min(1, Math.max(0, share)) * 100)}%`, height: '100%', borderRadius: 2, backgroundColor: share >= 1 ? p.green : p.accent }} />
    </View>
  )
}

function MineLine({ row, p, dark, now, first, onPress }: { row: MineRow; p: Palette; dark: boolean; now: number; first: boolean; onPress: () => void }) {
  const label = row.state === 'waiting' ? t('Waiting on you') : row.state === 'failed' ? t('Failed') : t('Running now')
  const color = row.state === 'waiting' ? p.accent : row.state === 'failed' ? p.danger : p.ink2
  const sub = row.state === 'running'
    ? (row.since ? t('Running for {time}', { time: durationText(now - row.since, count => t('{count} min', { count }), (hours, minutes) => t('{hours} h {minutes} min', { hours, minutes })) }) : '')
    : row.line ?? ''
  return (
    <Pressable accessibilityRole="button" onPress={onPress}
      style={({ pressed }) => [styles.job, styles.mine, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.line }, pressed && { backgroundColor: p.hover }]}>
      <Avatar bot={row.bot} dark={dark} size={34} ring={p.card} badge={false} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={styles.line1}>
          <Text style={[styles.jobTitle, { color: p.ink }]} numberOfLines={1}>{row.title}</Text>
          <Text style={[styles.count, { color }]}>{label}</Text>
        </View>
        {sub ? <Text style={[styles.sub, { color: p.ink3 }]} numberOfLines={2}>{sub}</Text> : null}
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  title: { fontSize: 26, fontWeight: '600', paddingHorizontal: 20, paddingBottom: 10 },
  seg: { flexDirection: 'row', alignSelf: 'flex-start', gap: 2, padding: 3, marginHorizontal: 18, borderRadius: 12 },
  segButton: { height: 32, paddingHorizontal: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  segText: { fontSize: 14.5 },
  list: { paddingHorizontal: 16, paddingBottom: 24 },
  empty: { textAlign: 'center', marginTop: 40, fontSize: 13 },
  who: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 16, paddingBottom: 8, paddingHorizontal: 4 },
  initial: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  initialText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  whoName: { flex: 1, fontSize: 14.5, fontWeight: '600' },
  whoCount: { fontSize: 12.5 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  more: { marginTop: 12, paddingHorizontal: 18, paddingVertical: 14 },
  job: { paddingHorizontal: 14, paddingVertical: 12 },
  mine: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  line1: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
  jobTitle: { flexShrink: 1, fontSize: 15, fontWeight: '500' },
  count: { fontSize: 13, fontVariant: ['tabular-nums'] },
  bar: { height: 3, borderRadius: 2, overflow: 'hidden', marginTop: 8, marginBottom: 6 },
  sub: { fontSize: 12.5, marginTop: 3 },
})
