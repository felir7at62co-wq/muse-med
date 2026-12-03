// Muse: a card that spends money (the computer's approval.requestMoney). The phone answers it through the gateway's
// 「我的电脑」, which only the computer's own account reaches; the computer refuses it from chat apps and paired
// devices. The reason is the asking tool's own text: what it will do and what it costs.
import { useState } from 'react'
import * as Haptics from 'expo-haptics'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { Approval } from '../connection.ts'
import { t } from '../ui/i18n.ts'
import { radius, type as typeScale, type Palette } from '../ui/tokens.ts'
import { MONEY_CARD_TITLE } from './money.ts'

type Call = (endpoint: string, payload?: unknown) => Promise<unknown>

export function MoneyCard({ approval, call, p }: { approval: Approval; call: Call; p: Palette }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const answer = async (choice: 'allow' | 'reject') => {
    setBusy(true); setFailed(false)
    try {
      await call('approval-answer', { id: approval.id, choice })
      void Haptics.notificationAsync(choice === 'allow' ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning)
    } catch { setFailed(true) } finally { setBusy(false) }
  }
  return (
    <View accessibilityLabel={MONEY_CARD_TITLE}>
      {approval.taskTitle ? <Text style={[typeScale.caption, { color: p.ink2, marginBottom: 2 }]} numberOfLines={1}>{approval.taskTitle}</Text> : null}
      {approval.reason !== '' ? (
        <ScrollView nestedScrollEnabled style={styles.reason}>
          <Text selectable style={[typeScale.settingsRow, { color: p.ink }]}>{approval.reason}</Text>
        </ScrollView>
      ) : null}
      {approval.answerable === true
        ? <View style={styles.row}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void answer('reject')}
              style={[styles.choice, { backgroundColor: p.hover, opacity: busy ? 0.35 : 1 }]}>
              <Text style={[styles.label, { color: p.ink }]}>不做了</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void answer('allow')}
              style={[styles.choice, styles.go, { backgroundColor: p.accent, opacity: busy ? 0.35 : 1 }]}>
              <Text style={[styles.label, { color: p.accentInk }]}>确认</Text>
            </Pressable>
          </View>
        : <Text style={[typeScale.small, { color: p.ink2, marginTop: 8 }]}>{t('Answer on the computer.')}</Text>}
      {failed ? <Text style={[typeScale.small, { color: p.danger, marginTop: 8 }]}>{t('This approval is no longer open.')}</Text> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  reason: { maxHeight: 220, flexGrow: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14 },
  choice: { flex: 1, minHeight: 48, borderRadius: radius.pill, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
  go: { flex: 1.4 },
  label: { fontSize: 15, fontWeight: '600' },
})
