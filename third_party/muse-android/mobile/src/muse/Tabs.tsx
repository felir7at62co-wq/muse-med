// Muse: the bottom entries of the home and progress pages, icons only (方案: 底部入口只放图标). The scripts and
// feedback entries come with the pages they open.
import type { ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { t } from '../ui/i18n.ts'
import { useTheme } from '../ui/tokens.ts'
import { ChatsIcon, ProgressIcon } from './icons.tsx'

/** Which bottom entry is open. */
export type MuseTab = 'home' | 'progress'

export function Tabs({ current, onOpen }: { current: MuseTab; onOpen: (tab: MuseTab) => void }) {
  const { p } = useTheme()
  const insets = useSafeAreaInsets()
  const entry = (tab: MuseTab, label: string, icon: (color: string) => ReactNode) => {
    const on = current === tab
    return (
      <Pressable key={tab} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: on }}
        onPress={() => { if (!on) onOpen(tab) }} style={styles.tab} hitSlop={6}>
        {icon(on ? p.ink : p.ink3)}
        <View style={[styles.mark, { backgroundColor: on ? p.ink : 'transparent' }]} />
      </Pressable>
    )
  }
  return (
    <View accessibilityRole="tablist" style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 8), backgroundColor: p.main, borderTopColor: p.line }]}>
      {entry('home', t('Bots'), color => <ChatsIcon color={color} />)}
      {entry('progress', t('Progress'), color => <ProgressIcon color={color} />)}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', justifyContent: 'space-evenly', paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth },
  tab: { width: 72, height: 48, alignItems: 'center', justifyContent: 'center' },
  mark: { width: 4, height: 4, borderRadius: 2, marginTop: 5 },
})
