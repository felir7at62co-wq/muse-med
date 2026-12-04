// Muse: the first page of the app, in place of DS Bot's pairing page. The person signs in
// with Feishu through the Muse gateway, then picks one of their computers that is online
// (the gateway's 「我的电脑」); with one online computer the app goes straight in.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, AppState, Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { cancelSignIn, checkSignIn, SignInError, startSignIn, type SignInAttempt } from './login.ts'
import { DevicesError, listMuseComputers, savedComputerOf, type MuseComputer } from './devices.ts'
import { clearSession, hasSession, signOut } from './session.ts'
import { openSignInPage, type SignInPageOpener } from './signin-page.ts'
import type { SavedComputer } from '../store.ts'
import { radius, type as typeScale, useTheme } from '../ui/tokens.ts'

const LOGO = require('../../assets/muse/splash-logo.png')

/** What to do on the sign-in page, by where it opened. */
const WAITING_HINT: Record<SignInPageOpener, string> = {
  feishu: '在飞书里核对这个码并确认，再回到 Muse',
  browser: '在浏览器里核对这个码并确认，再回到 Muse',
  none: '登录页没有打开，请点「再打开一次」',
}

type Phase =
  | { kind: 'checking' }
  | { kind: 'signin'; error?: string }
  | { kind: 'waiting'; attempt: SignInAttempt; opener: SignInPageOpener }
  | { kind: 'computers'; computers: MuseComputer[]; error?: string }

export function MuseSignIn({ autoPick, onPicked, onCancel }: { autoPick: boolean; onPicked: (computer: SavedComputer) => void; onCancel?: () => void }) {
  const { p, dark } = useTheme()
  const insets = useSafeAreaInsets()
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' })
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])

  const loadComputers = useCallback(async (pick: boolean) => {
    try {
      const computers = await listMuseComputers()
      if (!alive.current) return
      const online = computers.filter(item => item.online)
      if (pick && online.length === 1) { onPicked(savedComputerOf(online[0])); return }
      setPhase({ kind: 'computers', computers })
    } catch (failure) {
      if (!alive.current) return
      if (failure instanceof DevicesError && failure.code === 'signed-out') {
        await clearSession()
        setPhase({ kind: 'signin' })
      } else {
        setPhase(previous => ({ kind: 'computers', computers: previous.kind === 'computers' ? previous.computers : [], error: '连不上 Muse，请检查网络。' }))
      }
    }
  }, [onPicked])

  useEffect(() => {
    void hasSession().then(signedIn => {
      if (!alive.current) return
      if (signedIn) void loadComputers(autoPick)
      else setPhase({ kind: 'signin' })
    })
  }, [autoPick, loadComputers])

  const begin = useCallback(async () => {
    if (busy) return
    setBusy(true)
    try {
      const attempt = await startSignIn()
      if (!alive.current) return
      // A phone that can open neither Feishu nor a browser still keeps the attempt: the code stays
      // up and 「再打开一次」 tries again.
      const opener = await openSignInPage(attempt.authorizeUrl, url => Linking.openURL(url))
      if (alive.current) setPhase({ kind: 'waiting', attempt, opener })
    } catch (failure) {
      if (alive.current) setPhase({ kind: 'signin', error: failure instanceof SignInError && failure.code === 'unreachable' ? '连不上 Muse，请检查网络。' : '登录没有开始，请再试一次。' })
    } finally {
      if (alive.current) setBusy(false)
    }
  }, [busy])

  // While the person confirms in the browser, ask the gateway now and then, and at once on return.
  const attempt = phase.kind === 'waiting' ? phase.attempt : null
  useEffect(() => {
    if (attempt === null) return
    let stopped = false
    let checking = false
    const check = async () => {
      if (stopped || checking) return
      checking = true
      try {
        const state = await checkSignIn(attempt)
        if (stopped || !alive.current) return
        if (state === 'signed-in') { stopped = true; setPhase({ kind: 'checking' }); await loadComputers(true) }
        else if (state === 'expired' || Date.now() > attempt.expiresAt) { stopped = true; setPhase({ kind: 'signin', error: '登录码过期了，请再试一次。' }) }
        else if (state === 'cancelled') { stopped = true; setPhase({ kind: 'signin' }) }
      } catch {
        if (!stopped && alive.current) { stopped = true; setPhase({ kind: 'signin', error: '登录没有完成，请再试一次。' }) }
      } finally {
        checking = false
      }
    }
    const timer = setInterval(() => { void check() }, attempt.pollIntervalMs)
    const sub = AppState.addEventListener('change', next => { if (next === 'active') void check() })
    return () => { stopped = true; clearInterval(timer); sub.remove() }
  }, [attempt, loadComputers])

  const reopen = useCallback(async (shown: SignInAttempt) => {
    const opener = await openSignInPage(shown.authorizeUrl, url => Linking.openURL(url))
    if (alive.current) setPhase(previous => previous.kind === 'waiting' && previous.attempt === shown ? { ...previous, opener } : previous)
  }, [])

  const giveUp = useCallback(() => {
    if (attempt !== null) void cancelSignIn(attempt)
    setPhase({ kind: 'signin' })
  }, [attempt])

  const endSession = async () => {
    if (busy) return
    setBusy(true)
    try {
      await signOut()
      if (alive.current) setPhase({ kind: 'signin' })
    } catch {
      if (alive.current) setPhase(previous => previous.kind === 'computers'
        ? { ...previous, error: '退出登录未完成，请检查网络后重试。' } : previous)
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const button = (label: string, onPress: () => void, primary = true) => (
    <Pressable accessibilityRole="button" disabled={busy} onPress={onPress}
      style={[styles.button, primary ? { backgroundColor: p.accent } : { backgroundColor: p.hover }, busy ? { opacity: 0.5 } : null]}>
      <Text style={[typeScale.settingsRow, { color: primary ? p.accentInk : p.ink, fontWeight: '600' }]}>{label}</Text>
    </Pressable>
  )

  let body: React.ReactNode
  if (phase.kind === 'checking') {
    body = <ActivityIndicator color={p.accent} />
  } else if (phase.kind === 'signin') {
    body = (
      <View style={styles.signIn}>
        {/* The logo's tile is near-black, so a dark page outlines it. */}
        <View style={[styles.logoFrame, dark ? { borderColor: p.line2 } : null]}>
          <Image source={LOGO} style={styles.logo} accessibilityIgnoresInvertColors />
        </View>
        <Text style={[typeScale.largeTitle, { color: p.ink, marginTop: 16 }]}>Muse</Text>
        <Text style={[typeScale.settingsRow, styles.note, { color: p.ink2 }]}>用公司的飞书账号登录，手机就能连上你电脑上的 Muse，看进度、给 Bot 发消息。</Text>
        <View style={styles.actions}>{button('用飞书登录', () => void begin())}</View>
        <Text style={[typeScale.small, styles.note, { color: p.ink3 }]}>还没有飞书账号，请找团队管理员开通。</Text>
        {phase.error ? <Text style={[typeScale.settingsRow, { color: p.danger, marginTop: 12, textAlign: 'center' }]} accessibilityRole="alert">{phase.error}</Text> : null}
        {busy ? <ActivityIndicator style={{ marginTop: 16 }} color={p.accent} /> : null}
      </View>
    )
  } else if (phase.kind === 'waiting') {
    body = (
      <>
        <Image source={LOGO} style={styles.logoSmall} accessibilityIgnoresInvertColors />
        <Text style={[styles.code, { color: p.ink }]} accessibilityLabel={`核对码 ${phase.attempt.code.split('').join(' ')}`}>{phase.attempt.code}</Text>
        <Text style={[typeScale.settingsRow, { color: p.ink2, marginTop: 8, textAlign: 'center' }]}>{WAITING_HINT[phase.opener]}</Text>
        <ActivityIndicator style={{ marginTop: 20 }} color={p.accent} />
        <View style={styles.actions}>
          {button('再打开一次', () => { void reopen(phase.attempt) }, false)}
        </View>
        <Pressable accessibilityRole="button" onPress={giveUp} hitSlop={8} style={styles.link}>
          <Text style={[typeScale.settingsRow, { color: p.ink2 }]}>取消</Text>
        </Pressable>
      </>
    )
  } else {
    body = (
      <View style={{ alignSelf: 'stretch' }}>
        <Text style={[typeScale.largeTitle, { color: p.ink, marginBottom: 12 }]}>我的电脑</Text>
        {phase.computers.length === 0 && phase.error === undefined
          ? <Text style={[typeScale.settingsRow, { color: p.ink2 }]}>还没有登录着 Muse 的电脑</Text>
          : null}
        {phase.computers.map(item => (
          <Pressable key={item.id} accessibilityRole="button" disabled={busy || !item.online} onPress={() => onPicked(savedComputerOf(item))}
            style={({ pressed }) => [styles.row, { borderColor: p.line, backgroundColor: pressed ? p.hover : 'transparent', opacity: item.online ? 1 : 0.4 }]}>
            <View style={[styles.dot, { backgroundColor: item.online ? p.green : p.ink3 }]} />
            <Text style={[typeScale.settingsRow, { color: p.ink, flex: 1 }]} numberOfLines={1}>{item.name}</Text>
          </Pressable>
        ))}
        {phase.error ? <Text style={[typeScale.settingsRow, { color: p.danger, marginTop: 12 }]} accessibilityRole="alert">{phase.error}</Text> : null}
        <View style={styles.actions}>{button('刷新', () => { setPhase({ kind: 'checking' }); void loadComputers(false) }, false)}</View>
        <View style={styles.footer}>
          {onCancel !== undefined ? (
            <Pressable accessibilityRole="button" disabled={busy} onPress={onCancel} hitSlop={8} style={styles.link}>
              <Text style={[typeScale.settingsRow, { color: p.ink2 }]}>返回</Text>
            </Pressable>
          ) : <View />}
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => { void endSession() }} hitSlop={8} style={styles.link}>
            <Text style={[typeScale.settingsRow, { color: p.ink3 }]}>退出登录</Text>
          </Pressable>
        </View>
      </View>
    )
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: p.main }} contentContainerStyle={[styles.center, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}>
      {body}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  signIn: { alignSelf: 'stretch', alignItems: 'center', paddingBottom: 48 },
  logoFrame: { borderRadius: 16, borderWidth: 1, borderColor: 'transparent' },
  logo: { width: 64, height: 64 },
  note: { marginTop: 12, maxWidth: 320, textAlign: 'center' },
  logoSmall: { width: 40, height: 40, marginBottom: 20 },
  code: { fontSize: 34, lineHeight: 42, fontWeight: '600', letterSpacing: 6, fontVariant: ['tabular-nums'] },
  actions: { alignSelf: 'stretch', marginTop: 28, gap: 10 },
  button: { minHeight: 48, borderRadius: radius.pill, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center' },
  link: { marginTop: 16, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderRadius: radius.row },
  dot: { width: 9, height: 9, borderRadius: 5 },
  footer: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 },
})
