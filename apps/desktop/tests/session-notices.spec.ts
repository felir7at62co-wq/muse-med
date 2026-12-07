import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DesktopSessionNotices, parseSessionNoticeRequest, type SessionNoticeNative } from '../src/session-notices.ts'

class Notice extends EventEmitter<{ show: []; click: []; failed: [event: Electron.Event, error: string] }> {
  show = vi.fn()
  close = vi.fn()
  constructor(readonly options: Electron.NotificationConstructorOptions) { super() }
}

function setup(settleMs = 1000) {
  const notices: Notice[] = []
  const app = new EventEmitter<{ focus: [] }>()
  const state = { foreground: false, supported: true, foregroundError: undefined as Error | undefined,
    createError: undefined as Error | undefined, showError: undefined as Error | undefined }
  const native = {
    isSupported: () => state.supported,
    isForeground: () => {
      if (state.foregroundError) throw state.foregroundError
      return state.foreground
    },
    create: (options: Electron.NotificationConstructorOptions) => {
      if (state.createError) throw state.createError
      const notice = new Notice(options)
      if (state.showError) notice.show.mockImplementation(() => { throw state.showError })
      notices.push(notice)
      return notice
    },
    onFocus(listener: () => void) {
      app.on('focus', listener)
      return () => { app.off('focus', listener) }
    },
  } satisfies SessionNoticeNative
  const open = vi.fn<(sessionId: string) => void>()
  const refused = vi.fn()
  const owner = new DesktopSessionNotices({ native, open, refused, settleMs })
  owners.push(() => {
    owner.dispose()
    expect(app.listenerCount('focus')).toBe(0)
    for (const notice of notices) expect(notice.eventNames()).toEqual([])
  })
  return { owner, notices, app, state, open, refused, latest: () => notices.at(-1)! }
}

const owners: (() => void)[] = []
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => {
  try { for (const dispose of owners.splice(0)) dispose() }
  finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})

it('shows a silent notice with the document\'s copy cut to 120 and 400 characters, and answers once the system shows it', async () => {
  const { owner, latest } = setup()
  const answer = owner.notify({ sessionId: 's1', title: '标'.repeat(130), body: `${'😀'.repeat(399)}ab` })
  expect(latest().options).toEqual({ title: '标'.repeat(120), body: `${'😀'.repeat(399)}a`, silent: true })
  expect(latest().show).toHaveBeenCalledOnce()
  latest().emit('show')
  await expect(answer).resolves.toBe('shown')
})

it('replaces the same session\'s notice and keeps other sessions\' notices', async () => {
  const { owner, notices } = setup()
  const first = owner.notify({ sessionId: 's1', title: 'a', body: '' })
  const other = owner.notify({ sessionId: 's2', title: 'b', body: '' })
  const second = owner.notify({ sessionId: 's1', title: 'c', body: '' })
  // A notice replaced before the system answered was handed to it.
  await expect(first).resolves.toBe('shown')
  expect(notices[0]?.close).toHaveBeenCalledOnce()
  expect(notices[1]?.close).not.toHaveBeenCalled()
  notices[1]?.emit('show'); notices[2]?.emit('show')
  await expect(Promise.all([other, second])).resolves.toEqual(['shown', 'shown'])
})

it('brings Muse forward with the clicked session and withdraws that notice', async () => {
  const { owner, latest, open } = setup()
  void owner.notify({ sessionId: 's1', title: 'a', body: 'b' })
  const notice = latest()
  notice.emit('click')
  expect(open).toHaveBeenCalledExactlyOnceWith('s1')
  expect(notice.close).toHaveBeenCalledOnce()
  notice.emit('click')
  expect(open).toHaveBeenCalledOnce()
})

it('answers refused and reports the refusal once when the system rejects a notice', async () => {
  const { owner, latest, refused } = setup()
  const answer = owner.notify({ sessionId: 's1', title: 'a', body: 'b' })
  const notice = latest()
  notice.emit('failed', {} as Electron.Event, 'denied')
  await expect(answer).resolves.toBe('refused')
  expect(refused).toHaveBeenCalledOnce()
  expect(notice.close).toHaveBeenCalledOnce()
})

it('ignores a rejection or a click that reaches a notice already replaced', async () => {
  const { owner, notices, refused, open } = setup()
  void owner.notify({ sessionId: 's1', title: 'a', body: '' })
  const stale = notices[0]!
  const failed = stale.listeners('failed')[0] as (event: Electron.Event, error: string) => void
  const clicked = stale.listeners('click')[0] as () => void
  void owner.notify({ sessionId: 's1', title: 'b', body: '' })
  failed({} as Electron.Event, 'late')
  clicked()
  expect(refused).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it('answers shown when the system says nothing within the wait', async () => {
  vi.useFakeTimers()
  const { owner } = setup(5000)
  const answer = owner.notify({ sessionId: 's1', title: 'a', body: '' })
  await vi.advanceTimersByTimeAsync(5000)
  await expect(answer).resolves.toBe('shown')
})

it('answers unsupported without notices, when creating or showing fails, and after disposal', async () => {
  const { owner, state, latest } = setup()
  state.supported = false
  await expect(owner.notify({ sessionId: 's1', title: 'a', body: '' })).resolves.toBe('unsupported')
  state.supported = true
  state.createError = new Error('native failure')
  await expect(owner.notify({ sessionId: 's1', title: 'a', body: '' })).resolves.toBe('unsupported')
  state.createError = undefined
  state.showError = new Error('show failure')
  await expect(owner.notify({ sessionId: 's1', title: 'a', body: '' })).resolves.toBe('unsupported')
  expect(latest().close).toHaveBeenCalledOnce()
  state.showError = undefined
  owner.dispose()
  await expect(owner.notify({ sessionId: 's1', title: 'a', body: '' })).resolves.toBe('unsupported')
})

it('withdraws every notice when a Muse window gains focus, and keeps them while Muse stays in the background', async () => {
  const { owner, notices, app, state } = setup()
  const answers = [owner.notify({ sessionId: 's1', title: 'a', body: '' }), owner.notify({ sessionId: 's2', title: 'b', body: '' })]
  app.emit('focus')
  expect(notices.map(notice => notice.close.mock.calls.length)).toEqual([0, 0])
  state.foreground = true
  app.emit('focus')
  expect(notices.map(notice => notice.close.mock.calls.length)).toEqual([1, 1])
  await expect(Promise.all(answers)).resolves.toEqual(['shown', 'shown'])
})

it('keeps working when a native call or the session opener throws', async () => {
  const { owner, latest, open, app, state } = setup()
  void owner.notify({ sessionId: 's1', title: 'a', body: '' })
  const notice = latest()
  notice.close.mockImplementation(() => { throw new Error('close failed') })
  open.mockImplementation(() => { throw new Error('window gone') })
  notice.emit('click')
  expect(open).toHaveBeenCalledOnce()
  state.foregroundError = new Error('focus unknown')
  app.emit('focus')
  expect(console.warn).toHaveBeenCalledWith('desktop session notice: could not open the session', expect.any(Error))
  expect(console.warn).toHaveBeenCalledWith('desktop session notice: could not inspect focus', expect.any(Error))
})

it('reads a request only with a session id of 1 to 256 characters and string title and body', () => {
  expect(parseSessionNoticeRequest({ sessionId: 's1', title: 't', body: '', extra: 1 })).toEqual({ sessionId: 's1', title: 't', body: '' })
  for (const value of [null, 'text', { sessionId: '', title: 't', body: 'b' }, { sessionId: 'x'.repeat(257), title: 't', body: 'b' },
    { sessionId: 's1', title: 1, body: 'b' }, { sessionId: 's1', title: 't' }]) {
    expect(parseSessionNoticeRequest(value)).toBeUndefined()
  }
})
