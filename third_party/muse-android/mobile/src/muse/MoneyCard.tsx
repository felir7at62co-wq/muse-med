// Muse: a card that spends money (the computer's approval.requestMoney). The phone answers it through the gateway's
// 「我的电脑」, which only the computer's own account reaches; the computer refuses it from chat apps and paired
// devices. The amount stands on its own line and is repeated inside the confirmation button. The reason (the asking
// tool's own text) scrolls inside a bounded box, so a long one can be read to the end with 确认 still in reach.
import { useState } from 'react'
import * as Haptics from 'expo-haptics'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { Approval } from '../connection.ts'
import { t } from '../ui/i18n.ts'
import { radius, type as typeScale, type Palette } from '../ui/tokens.ts'
import { MONEY_CARD_TITLE, MONEY_UNPRICED, moneyCardLayout } from './money.ts'

type Call = (endpoint: string, payload?: unknown) => Promise<unknown>

export function MoneyCard({ approval, call, p }: { approval: Approval; call: Call; p: Palette }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const layout = moneyCardLayout(approval, expanded)
  const answer = async (choice: 'allow' | 'reject') => {
    setBusy(true); setFailed(false)
    try {
      await call('approval-answer', { id: approval.id, choice })
      void Haptics.notificationAsync(choice === 'allow' ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning)
    } catch { setFailed(true) } finally { setBusy(false) }
  }
  const confirmable = !busy && layout.confirmAmountText !== null
  return (
    <View accessibilityLabel={MONEY_CARD_TITLE}>
      {approval.taskTitle ? <Text style={[typeScale.caption, { color: p.ink2, marginBottom: 2 }]} numberOfLines={1}>{approval.taskTitle}</Text> : null}
      {layout.amountText !== null ? (
        <Text accessibilityRole="header" style={[layout.amountText === MONEY_UNPRICED ? styles.unpriced : styles.amount, { color: p.ink }]}>{layout.amountText}</Text>
      ) : null}
      {approval.reason !== '' ? (
        <ScrollView nestedScrollEnabled style={styles.reason}>
          <Text selectable style={[typeScale.settingsRow, { color: layout.amountText !== null ? p.ink2 : p.ink }]} numberOfLines={layout.reasonLines}>{approval.reason}</Text>
        </ScrollView>
      ) : null}
      {layout.foldable ? (
        <Pressable accessibilityRole="button" onPress={() => setExpanded(open => !open)} hitSlop={8} style={styles.fold}>
          <Text style={{ fontSize: 13, color: p.accent }}>{expanded ? '收起' : '展开'}</Text>
        </Pressable>
      ) : null}
      {approval.answerable === true
        ? <View style={styles.row}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void answer('reject')}
              style={[styles.choice, { backgroundColor: p.hover, opacity: busy ? 0.35 : 1 }]}>
              <Text style={[styles.label, { color: p.ink }]}>不做了</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: !confirmable }} disabled={!confirmable} onPress={() => void answer('allow')}
              style={[styles.choice, styles.go, { backgroundColor: p.accent, opacity: confirmable ? 1 : 0.35 }]}>
              <Text style={[styles.label, { color: p.accentInk }]}>
                {layout.confirmAmountText === null ? t('Confirm') : t('Confirm {amount}', { amount: layout.confirmAmountText })}
              </Text>
            </Pressable>
          </View>
        : <Text style={[typeScale.small, { color: p.ink2, marginTop: 8 }]}>{t('Answer on the computer.')}</Text>}
      {approval.answerable === true && layout.confirmAmountText === null
        ? <Text style={[typeScale.small, { color: p.ink2, marginTop: 8 }]}>{t('Check the price on your computer.')}</Text>
        : null}
      {failed ? <Text style={[typeScale.small, { color: p.danger, marginTop: 8 }]}>{t('This approval is no longer open.')}</Text> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  amount: { fontSize: 28, lineHeight: 34, fontWeight: '700', fontVariant: ['tabular-nums'], marginBottom: 6 },
  unpriced: { fontSize: 20, lineHeight: 26, fontWeight: '700', marginBottom: 6 },
  fold: { alignSelf: 'flex-start', minHeight: 32, justifyContent: 'center', marginTop: 2 },
  reason: { maxHeight: 220, flexGrow: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14 },
  choice: { flex: 1, minHeight: 48, borderRadius: radius.pill, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
  go: { flex: 1.4 },
  label: { fontSize: 15, fontWeight: '600', textAlign: 'center' },
})
