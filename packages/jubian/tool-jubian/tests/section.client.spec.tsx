// @vitest-environment jsdom
/**
 * The Jubian token page's presentation behavior: the status line in each
 * credential state, the Save and Clear paths, and every failure it can show.
 *
 * Props are fed directly (the documented component tier): `t` is built from the
 * package's own `en` dictionary so every assertion reads the copy a user sees,
 * and the injected face is a stub standing in for the Host.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JubianTokenSection } from '../src/client/JubianTokenSection.tsx'
import type {
  JubianConsoleSave,
  JubianTokenOutcome,
  JubianTokenSectionProps,
  JubianTokenStatus,
} from '../src/client/JubianTokenSection.tsx'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { RecoveryDirectory } from '../src/client/recovery-directory.ts'
import { en, type JubianLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = ((key: JubianLocaleKey, params?: Record<string, string | number>): string =>
  Object.entries(params ?? {}).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    en[key],
  )) as JubianTokenSectionProps['t']

const CONFIGURED: JubianTokenStatus = { configured: true, source: 'file', writable: true }
const ABSENT: JubianTokenStatus = { configured: false, writable: true }
const READ_ONLY: JubianTokenStatus = { configured: true, source: 'env', writable: false }

/** One successful answer carrying the status the Host reported. */
function ok(status: JubianTokenStatus): JubianTokenOutcome {
  return { ok: true, status }
}

/** Props for one render, with a stubbed Host face. */
function props(overrides: Partial<JubianTokenSectionProps> = {}): JubianTokenSectionProps {
  const recovery = new RecoveryDirectory()
  return {
    t,
    close: vi.fn(),
    describe: async () => ok(ABSENT),
    set: async () => ok(CONFIGURED),
    unset: async () => ok(ABSENT),
    consoleSave: async () => undefined,
    useRecoveryState: bindSnapshotSelector(recovery.state),
    useEpisodeState: bindSnapshotSelector(recovery.episodes.state),
    useResource: () => ({ status: 'none', value: undefined, failure: undefined }),
    setEpisodeText: (value) => { recovery.episodes.retireSelection(value) },
    checkEpisode: (input) => { recovery.episodes.check(input) },
    loadEpisodeHistory: (input) => { recovery.episodes.history(input) },
    selectEpisodeOriginal: (input, address) => { recovery.episodes.selectOriginal(input, address) },
    refreshEpisode: () => { recovery.episodes.refresh() },
    admitEpisode: resume => recovery.episodes.admit(resume),
    setRecoveryProjectDir: (path) => { recovery.setProjectDir(path) },
    chooseRecoveryProject: () => recovery.chooseProject(),
    configureRecovery: enabled => recovery.configure(enabled),
    refreshRecovery: () => recovery.refresh(),
    openRecoveryAction: (action, report) => { recovery.open(action, report) },
    closeRecoveryDialog: () => { recovery.closeDialog() },
    confirmRecoveryDialog: (id, text) => recovery.confirm(id, text),
    deliverRecovery: report => recovery.deliver(report),
    ...overrides,
  } as JubianTokenSectionProps
}

/** Type one token into the password field. */
function typeToken(value: string): void {
  fireEvent.change(screen.getByLabelText(en.fieldLabel), { target: { value } })
}

describe('JubianTokenSection — status', () => {
  it('shows the loading line until the Host answers, then the unconfigured state and where to get a token', async () => {
    let answer: (outcome: JubianTokenOutcome) => void = () => {}
    render(<JubianTokenSection {...props({
      describe: () => new Promise<JubianTokenOutcome>((resolve) => { answer = resolve }),
    })} />)

    expect(screen.getByText(en.loading)).toBeDefined()
    answer(ok(ABSENT))
    await screen.findByText(`${en.statusLabel}: ${en.statusMissing}`)
    expect(screen.getByText(en.hint)).toBeDefined()
    expect(screen.queryByText(en.readOnly)).toBeNull()
  })

  it('names the source of a configured token and drops the hint', async () => {
    render(<JubianTokenSection {...props({ describe: async () => ok(CONFIGURED) })} />)

    await screen.findByText(`${en.statusLabel}: ${en.statusConfigured}`)
    expect(screen.getByText(en.sourceNamed.replace('{source}', 'file'))).toBeDefined()
    expect(screen.queryByText(en.hint)).toBeNull()
  })

  it('says a read-only deployment cannot be written here and disables both writes', async () => {
    render(<JubianTokenSection {...props({ describe: async () => ok(READ_ONLY) })} />)

    await screen.findByText(en.readOnly)
    typeToken('a-token')
    expect(screen.getByRole('button', { name: en.save }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: en.clear }).hasAttribute('disabled')).toBe(true)
  })

  it('shows the Host diagnostic for a status read that failed', async () => {
    render(<JubianTokenSection {...props({
      describe: async () => ({ ok: false, code: 'gateway/internal', message: 'host exploded' }),
    })} />)

    await screen.findByText('host exploded')
  })

  it('falls back to the stable code when a failure carried no diagnostic', async () => {
    render(<JubianTokenSection {...props({
      describe: async () => ({ ok: false, code: 'gateway/internal', message: '' }),
    })} />)

    await screen.findByText('gateway/internal')
  })

  it('ignores an answer that arrives after the page is gone', async () => {
    let answer: (outcome: JubianTokenOutcome) => void = () => {}
    const view = render(<JubianTokenSection {...props({
      describe: () => new Promise<JubianTokenOutcome>((resolve) => { answer = resolve }),
    })} />)

    view.unmount()
    answer(ok(CONFIGURED))
    await Promise.resolve()
    expect(view.container.innerHTML).toBe('')
  })
})

describe('JubianTokenSection — writes', () => {
  it('keeps Save disabled until a non-blank token is typed, then stores it and empties the field', async () => {
    const set = vi.fn(async () => ok(CONFIGURED))
    render(<JubianTokenSection {...props({ set })} />)
    await screen.findByText(`${en.statusLabel}: ${en.statusMissing}`)

    const save = screen.getByRole('button', { name: en.save })
    expect(save.hasAttribute('disabled')).toBe(true)
    typeToken('   ')
    expect(save.hasAttribute('disabled')).toBe(true)

    typeToken('  eyJhbGci.payload.sig  ')
    expect(save.hasAttribute('disabled')).toBe(false)
    fireEvent.click(save)

    await screen.findByText(en.saved)
    // The value is sent as typed; the Host is what repairs a paste's padding.
    expect(set).toHaveBeenCalledWith('  eyJhbGci.payload.sig  ')
    expect(screen.getByLabelText<HTMLInputElement>(en.fieldLabel).value).toBe('')
    expect(screen.getByText(`${en.statusLabel}: ${en.statusConfigured}`)).toBeDefined()
  })

  it('shows the busy label while a write is in flight', async () => {
    const pending: { resolve: (outcome: JubianTokenOutcome) => void } = { resolve: () => {} }
    const set = vi.fn(() => new Promise<JubianTokenOutcome>((resolve) => { pending.resolve = resolve }))
    render(<JubianTokenSection {...props({ set })} />)
    await screen.findByText(`${en.statusLabel}: ${en.statusMissing}`)

    typeToken('a-token')
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    const saving = screen.getByRole('button', { name: en.saving })
    expect(saving.hasAttribute('disabled')).toBe(true)

    pending.resolve(ok(CONFIGURED))
    await screen.findByRole('button', { name: en.save })
  })

  it('clears the stored token and reports the reference unconfigured afterwards', async () => {
    const unset = vi.fn(async () => ok(ABSENT))
    render(<JubianTokenSection {...props({ describe: async () => ok(CONFIGURED), unset })} />)
    await screen.findByText(`${en.statusLabel}: ${en.statusConfigured}`)

    const clear = screen.getByRole('button', { name: en.clear })
    expect(clear.hasAttribute('disabled')).toBe(false)
    typeToken('leftover')
    fireEvent.click(clear)

    await screen.findByText(en.cleared)
    expect(unset).toHaveBeenCalledOnce()
    expect(screen.getByLabelText<HTMLInputElement>(en.fieldLabel).value).toBe('')
    expect(screen.getByText(`${en.statusLabel}: ${en.statusMissing}`)).toBeDefined()
  })

  it('reports a refused write with the Host diagnostic and leaves the status alone', async () => {
    const set = vi.fn(async (): Promise<JubianTokenOutcome> => ({
      ok: false, code: 'credential/rejected', message: 'refusing to write a shadowed reference',
    }))
    render(<JubianTokenSection {...props({ describe: async () => ok(ABSENT), set })} />)
    await screen.findByText(`${en.statusLabel}: ${en.statusMissing}`)

    typeToken('a-token')
    fireEvent.click(screen.getByRole('button', { name: en.save }))

    await screen.findByText(en.failed.replace('{reason}', 'refusing to write a shadowed reference'))
    expect(screen.getByText(`${en.statusLabel}: ${en.statusMissing}`)).toBeDefined()
    expect(screen.getByLabelText<HTMLInputElement>(en.fieldLabel).value).toBe('a-token')
    await waitFor(() => {
      expect(screen.getByRole('button', { name: en.save }).hasAttribute('disabled')).toBe(false)
    })
  })
})

describe('JubianTokenSection — company console copy', () => {
  const fill = (text: string, reason: string): string => text.replace('{reason}', reason)

  it('says nothing about the console where this Muse does not copy the token', async () => {
    const consoleSave = vi.fn(async () => undefined)
    render(<JubianTokenSection {...props({ consoleSave })} />)
    await screen.findByText(`${en.statusLabel}: ${en.statusMissing}`)
    expect(screen.queryByText(en.consoleNote)).toBeNull()

    typeToken('a-token')
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await screen.findByText(en.saved)
    fireEvent.click(screen.getByRole('button', { name: en.clear }))
    await screen.findByText(en.cleared)
    expect(screen.queryByText(en.consoleKept)).toBeNull()
    expect(consoleSave).toHaveBeenCalledOnce()
  })

  it('says the token is also stored on the server and, after a save, how the copy went', async () => {
    const consoleSave = vi.fn(async (): Promise<JubianConsoleSave> => ({ state: 'idle' }))
    render(<JubianTokenSection {...props({ consoleSave })} />)
    await screen.findByText(en.consoleNote)
    expect(screen.queryByText(en.consoleSaved)).toBeNull()

    consoleSave.mockResolvedValueOnce({ state: 'saved', connector: 'ready' })
    typeToken('a-token')
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await screen.findByText(en.consoleSaved)
    expect(consoleSave).toHaveBeenCalledTimes(2)
  })

  it.each<[JubianConsoleSave, string]>([
    [{ state: 'signed-out' }, en.consoleSignedOut],
    [{ state: 'saved', connector: 'expired', reason: '对方说 token 无效或已过期' }, fill(en.consoleUnchecked, '对方说 token 无效或已过期')],
    [{ state: 'saved', connector: 'failed' }, fill(en.consoleUnchecked, 'failed')],
    [{ state: 'failed', code: 'invalid-input', reason: '令牌格式不对' }, fill(en.consoleFailed, '令牌格式不对')],
    [{ state: 'failed', code: 'unavailable' }, fill(en.consoleFailed, 'unavailable')],
  ])('shows the latest copy %j as it stands when the page opens', async (save, line) => {
    render(<JubianTokenSection {...props({ consoleSave: async () => save })} />)
    await screen.findByText(line)
    expect(screen.getByText(en.consoleNote)).toBeDefined()
  })

  it('says the latest Jubian call was refused for the login, with when, beside the copy\'s own line', async () => {
    const at = Date.UTC(2026, 11, 7, 12, 30)
    const failed = en.lastUseFailed.replace('{time}', new Date(at).toLocaleString())
    const consoleSave = vi.fn(async (): Promise<JubianConsoleSave> => ({ state: 'saved', connector: 'ready', lastUseFailed: { at } }))
    render(<JubianTokenSection {...props({ consoleSave })} />)
    await screen.findByText(failed)
    expect(screen.getByText(en.consoleSaved)).toBeTruthy()
    cleanup()
    render(<JubianTokenSection {...props({ consoleSave: async () => ({ state: 'idle' }) })} />)
    await screen.findByText(en.consoleNote)
    expect(screen.queryByText(failed)).toBeNull()
  })

  it('drops the line while a new copy runs and shows nothing when its answer is unreadable', async () => {
    const consoleSave = vi.fn(async (): Promise<JubianConsoleSave | undefined> => ({ state: 'signed-out' }))
    render(<JubianTokenSection {...props({ consoleSave })} />)
    await screen.findByText(en.consoleSignedOut)

    consoleSave.mockResolvedValueOnce(undefined)
    typeToken('a-token')
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await screen.findByText(en.saved)
    await waitFor(() => { expect(consoleSave).toHaveBeenCalledTimes(2) })
    expect(screen.queryByText(en.consoleSignedOut)).toBeNull()
  })

  it('says a clear leaves the console\'s copy, and where to disconnect it', async () => {
    render(<JubianTokenSection {...props({ describe: async () => ok(CONFIGURED),
      consoleSave: async () => ({ state: 'saved', connector: 'ready' }) })} />)
    await screen.findByText(en.consoleSaved)

    fireEvent.click(screen.getByRole('button', { name: en.clear }))
    await screen.findByText(en.consoleKept)
    expect(screen.queryByText(en.consoleSaved)).toBeNull()
  })

  it('ignores a copy status that arrives after the page is gone', async () => {
    let answer: (save: JubianConsoleSave) => void = () => {}
    const view = render(<JubianTokenSection {...props({
      consoleSave: () => new Promise<JubianConsoleSave>((resolve) => { answer = resolve }),
    })} />)

    view.unmount()
    answer({ state: 'idle' })
    await Promise.resolve()
    expect(view.container.innerHTML).toBe('')
  })
})
