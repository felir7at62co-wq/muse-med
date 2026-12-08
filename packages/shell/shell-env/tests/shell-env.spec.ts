/**
 * Registry tests for `@deepseek-ai/dsh-shell-env`: built-in facts, contributor
 * ownership and validation, collection ordering, effect-scoped disposal, and
 * the explicit disposer contract.
 */

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { ShellEnvRegistry } from '@deepseek-ai/dsh-shell-env'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'

const testToolSignal = new AbortController().signal

/** Operating-system homes created by {@link stubOsHome}, removed after each test. */
const tempHomes: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const home of tempHomes.splice(0)) await rm(home, { recursive: true, force: true })
})

/**
 * Point `homedir()` at a temp directory whose legacy `.dsh` home exists only
 * when the case asks for it. POSIX reads `HOME` and Windows reads
 * `USERPROFILE`, so both are stubbed.
 * @param options - whether to create the legacy default home inside the temp home.
 * @returns the temp operating-system home now reported by `homedir()`.
 */
async function stubOsHome(options: { legacy?: boolean } = {}): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-shell-env-home-'))
  tempHomes.push(home)
  if (options.legacy === true) await mkdir(join(home, '.dsh'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  return home
}

function execution(sessionId?: string): ToolExecution {
  return {
    signal: testToolSignal,
    token: Symbol('bash-env-test') as ToolExecution['token'],
    callId: ToolCallId('bash-env-call'),
    rootCallId: ToolCallId('bash-env-call'),
    name: 'bash',
    arguments: { command: 'true' },
    ...(sessionId === undefined
      ? {}
      : {
        agent: {
          session: {
            header: { version: SESSION_FORMAT_VERSION, id: sessionId, createdAt: 0, isSeeded: false },
          },
        } as unknown as Agent,
      }),
  }
}

describe('ShellEnvRegistry', () => {
  it('collects unconditional shell facts and the current agent session id', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { dshHome: './test-dsh-home' })

    expect(registry.collect(execution())).toEqual({
      DSH_HOME: resolve('./test-dsh-home'),
      DSH_NODE_EXECUTABLE: process.execPath,
      DSH_SHELL: '1',
    })
    expect(registry.collect(execution('session-a'))).toEqual({
      DSH_HOME: resolve('./test-dsh-home'),
      DSH_NODE_EXECUTABLE: process.execPath,
      DSH_SESSION_ID: 'session-a',
      DSH_SHELL: '1',
    })
  })

  it('omits the Node executable inside a single-executable application', () => {
    vi.spyOn(process, 'getBuiltinModule').mockReturnValue({ isSea: () => true })
    expect(new ShellEnvRegistry(new Context()).collect(execution())).not.toHaveProperty('DSH_NODE_EXECUTABLE')
  })

  it('keeps the Node executable where the runtime answers no single-executable module', () => {
    vi.spyOn(process, 'getBuiltinModule').mockReturnValue(undefined)
    expect(new ShellEnvRegistry(new Context()).collect(execution()).DSH_NODE_EXECUTABLE).toBe(process.execPath)
  })

  it('collects the launcher-provided profile name, directory, and installation directory when a profile context exists', () => {
    const ctx = new Context()
    ctx.provide('profileContext', {
      name: 'web', dir: '/profiles/web', patchPath: '/profiles/web/cordis.patch.yml', installAnchor: '/dsh/package.json',
      cwd: '/work', home: '/home', startedBundles: [], overlays: [], telemetryDisabledEnv: undefined,
    })
    const registry = new ShellEnvRegistry(ctx, { dshHome: './test-dsh-home' })
    expect(registry.collect(execution())).toMatchObject({
      DSH_INSTALL_DIR: '/dsh', DSH_PROFILE: 'web', DSH_PROFILE_DIR: '/profiles/web',
    })
    for (const key of ['DSH_PROFILE', 'DSH_INSTALL_DIR', 'DSH_NODE_EXECUTABLE']) {
      expect(() => registry.register({
        name: `${key}-claimer`,
        variables: { [key]: { description: 'Reserved key.' } },
        resolve: () => ({}),
      })).toThrow(new RegExp(`reserved key "${key}"`))
    }
  })

  it('resolves DSH_HOME from the ambient override or the user-home default', async () => {
    vi.stubEnv('DSH_HOME', './ambient-dsh-home')
    const fromEnvironment = new ShellEnvRegistry(new Context())
    expect(fromEnvironment.collect(execution()).DSH_HOME).toBe(resolve('./ambient-dsh-home'))

    // With no override the harness default follows the legacy `~/.dsh` home
    // while it exists, and the muse default only on a machine without one.
    const legacyHome = await stubOsHome({ legacy: true })
    vi.stubEnv('DSH_HOME', undefined)
    const fromLegacyDefault = new ShellEnvRegistry(new Context())
    expect(fromLegacyDefault.collect(execution()).DSH_HOME).toBe(join(legacyHome, '.dsh'))

    const freshHome = await stubOsHome()
    const fromFreshDefault = new ShellEnvRegistry(new Context())
    expect(fromFreshDefault.collect(execution()).DSH_HOME).toBe(join(freshHome, '.muse'))
  })

  it('collects declared contributor variables and omits unavailable values', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { dshHome: './test-dsh-home' })
    registry.register({
      name: 'optional-session-fact',
      variables: {
        DSH_SESSION_OPTIONAL: { description: 'Optional session-scoped test fact.' },
      },
      resolve: exec => exec.agent === undefined ? {} : { DSH_SESSION_OPTIONAL: exec.agent.session.header.id },
    })
    registry.register({
      name: 'always-available-fact',
      variables: {
        DSH_ALWAYS_AVAILABLE: { description: 'Always-available test fact.' },
      },
      resolve: () => ({ DSH_ALWAYS_AVAILABLE: 'yes' }),
    })

    expect(registry.collect(execution())).not.toHaveProperty('DSH_SESSION_OPTIONAL')
    expect(registry.collect(execution()).DSH_ALWAYS_AVAILABLE).toBe('yes')
    expect(registry.collect(execution('session-b')).DSH_SESSION_OPTIONAL).toBe('session-b')
    expect(registry.list()).toEqual([
      {
        contributor: 'always-available-fact',
        description: 'Always-available test fact.',
        key: 'DSH_ALWAYS_AVAILABLE',
      },
      {
        contributor: 'optional-session-fact',
        description: 'Optional session-scoped test fact.',
        key: 'DSH_SESSION_OPTIONAL',
      },
    ])
  })

  it('rejects duplicate variable ownership at registration time', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { dshHome: './test-dsh-home' })
    registry.register({
      name: 'first',
      variables: { DSH_SHARED: { description: 'First owner.' } },
      resolve: () => ({ DSH_SHARED: 'first' }),
    })

    expect(() => registry.register({
      name: 'second',
      variables: { DSH_SHARED: { description: 'Second owner.' } },
      resolve: () => ({ DSH_SHARED: 'second' }),
    })).toThrow(/DSH_SHARED.*first.*second|DSH_SHARED.*second.*first/)
  })

  it('rejects duplicate contributor names and malformed declarations', () => {
    const registry = new ShellEnvRegistry(new Context(), { dshHome: './test-dsh-home' })
    registry.register({
      name: 'declared',
      variables: { DSH_DECLARED: { description: 'Declared fact.' } },
      resolve: () => ({}),
    })

    expect(() => registry.register({
      name: 'declared',
      variables: { DSH_ANOTHER: { description: 'Another fact.' } },
      resolve: () => ({}),
    })).toThrow(/already registered/)
    expect(() => registry.register({
      name: ' ',
      variables: { DSH_BLANK_NAME: { description: 'Blank owner.' } },
      resolve: () => ({}),
    })).toThrow(/name must be non-empty/)
    expect(() => registry.register({
      name: 'invalid-key',
      variables: { dsh_invalid: { description: 'Invalid key.' } } as unknown as Record<'DSH_INVALID', { description: string }>,
      resolve: () => ({}),
    })).toThrow(/invalid key/)
    expect(() => registry.register({
      name: 'reserved-key',
      variables: { DSH_HOME: { description: 'Reserved key.' } },
      resolve: () => ({}),
    })).toThrow(/reserved key/)
    expect(() => registry.register({
      name: 'blank-description',
      variables: { DSH_BLANK_DESCRIPTION: { description: ' ' } },
      resolve: () => ({}),
    })).toThrow(/must describe/)
  })

  it('rejects undeclared variables returned by a contributor', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { dshHome: './test-dsh-home' })
    registry.register({
      name: 'drifted-provider',
      variables: { DSH_DECLARED: { description: 'Declared fact.' } },
      resolve: () => ({ DSH_UNDECLARED: 'bad' }),
    })

    expect(() => registry.collect(execution())).toThrow(/drifted-provider.*DSH_UNDECLARED/)
    expect(() => registry.collect(execution())).toThrow(expect.objectContaining({ name: 'ShellEnvError', code: 'SHELL_ENV_CONTRIBUTION_INVALID' }))
  })

  it('rejects non-string values returned by a contributor', () => {
    const registry = new ShellEnvRegistry(new Context(), { dshHome: './test-dsh-home' })
    registry.register({
      name: 'wrong-value-type',
      variables: { DSH_STRING: { description: 'String fact.' } },
      resolve: () => ({ DSH_STRING: 42 }) as unknown as Record<'DSH_STRING', string>,
    })

    expect(() => registry.collect(execution())).toThrow(/wrong-value-type.*non-string.*DSH_STRING/)
    expect(() => registry.collect(execution())).toThrow(expect.objectContaining({ name: 'ShellEnvError', code: 'SHELL_ENV_CONTRIBUTION_INVALID' }))
  })

  it('removes an effect-scoped contributor when its plugin is disposed', async () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { dshHome: './test-dsh-home' })
    const fiber = await ctx.plugin({
      inject: ['shellEnv'],
      apply(inner: Context) {
        inner.shellEnv.register({
          name: 'temporary',
          variables: { DSH_TEMPORARY: { description: 'Temporary fact.' } },
          resolve: () => ({ DSH_TEMPORARY: 'present' }),
        })
      },
    })

    expect(registry.collect(execution()).DSH_TEMPORARY).toBe('present')
    await fiber.dispose()
    expect(registry.collect(execution())).not.toHaveProperty('DSH_TEMPORARY')
  })

  it('returns an explicit contributor disposer', () => {
    const registry = new ShellEnvRegistry(new Context(), { dshHome: './test-dsh-home' })
    const dispose = registry.register({
      name: 'explicit-disposal',
      variables: { DSH_EXPLICIT_DISPOSAL: { description: 'Explicitly disposed fact.' } },
      resolve: () => ({ DSH_EXPLICIT_DISPOSAL: 'present' }),
    })

    expect(registry.collect(execution()).DSH_EXPLICIT_DISPOSAL).toBe('present')
    dispose()
    expect(registry.collect(execution())).not.toHaveProperty('DSH_EXPLICIT_DISPOSAL')
  })

  describe('a shared contributor', () => {
    const variables = { DSH_SHARED_FACT: { description: 'A fact several mounts of one plugin declare.' } }
    const shared = (answer: string, overrides: Partial<Parameters<ShellEnvRegistry['register']>[0]> = {}): Parameters<ShellEnvRegistry['register']>[0] => ({
      name: 'shared-fact', shared: true, variables, resolve: () => ({ DSH_SHARED_FACT: answer }), ...overrides,
    })

    it('is registered by several mounts as one contributor, resolved by the oldest live registration', () => {
      const registry = new ShellEnvRegistry(new Context(), { dshHome: './test-dsh-home' })
      const disposeFirst = registry.register(shared('first'))
      const disposeSecond = registry.register(shared('second'))
      const disposeThird = registry.register(shared('third'))

      expect(registry.list()).toEqual([{ contributor: 'shared-fact', description: variables.DSH_SHARED_FACT.description, key: 'DSH_SHARED_FACT' }])
      expect(registry.collect(execution()).DSH_SHARED_FACT).toBe('first')
      disposeFirst()
      expect(registry.collect(execution()).DSH_SHARED_FACT).toBe('second')
      disposeThird()
      expect(registry.collect(execution()).DSH_SHARED_FACT).toBe('second')
      expect(registry.list()).toHaveLength(1)
      disposeSecond()
      expect(registry.list()).toEqual([])
      expect(registry.collect(execution())).not.toHaveProperty('DSH_SHARED_FACT')
    })

    it('frees its key and name once the last registration is disposed, and once a registration is disposed twice', () => {
      const registry = new ShellEnvRegistry(new Context(), { dshHome: './test-dsh-home' })
      const disposeFirst = registry.register(shared('first'))
      const disposeSecond = registry.register(shared('second'))
      disposeFirst()
      disposeFirst()
      expect(registry.collect(execution()).DSH_SHARED_FACT).toBe('second')
      disposeSecond()

      expect(() => registry.register({ name: 'other', variables, resolve: () => ({ DSH_SHARED_FACT: 'other' }) })).not.toThrow()
      expect(registry.collect(execution()).DSH_SHARED_FACT).toBe('other')
    })

    it('follows the plugin fibers that register it', async () => {
      const ctx = new Context()
      const registry = new ShellEnvRegistry(ctx, { dshHome: './test-dsh-home' })
      const mount = (answer: string) => ctx.plugin({ name: `mount-${answer}`, apply(inner: Context) { inner.effect(() => registry.register(shared(answer))) } })
      const first = mount('first')
      const second = mount('second')
      await Promise.all([first.await(), second.await()])

      expect(registry.collect(execution()).DSH_SHARED_FACT).toBe('first')
      await first.dispose()
      expect(registry.collect(execution()).DSH_SHARED_FACT).toBe('second')
      await second.dispose()
      expect(registry.list()).toEqual([])
    })

    it('still rejects what is not a second registration of the same shared declaration', () => {
      const registry = new ShellEnvRegistry(new Context(), { dshHome: './test-dsh-home' })
      registry.register(shared('first'))
      expect(() => registry.register(shared('second', { variables: { DSH_SHARED_FACT: { description: 'Another description.' } } })))
        .toThrow(/already registered with different variables/)
      expect(() => registry.register(shared('second', { variables: { DSH_SHARED_FACT: variables.DSH_SHARED_FACT, DSH_EXTRA_FACT: { description: 'More.' } } })))
        .toThrow(/already registered with different variables/)
      expect(() => registry.register(shared('second', { shared: false }))).toThrow(/already registered/)
      expect(() => registry.register({ name: 'thief', variables, resolve: () => ({}) })).toThrow(/DSH_SHARED_FACT.*shared-fact/)

      const plain = new ShellEnvRegistry(new Context(), { dshHome: './test-dsh-home' })
      plain.register(shared('plain', { shared: false }))
      expect(() => plain.register(shared('second'))).toThrow(/already registered/)
    })
  })

  it('the plugin registers the service with no contributors on load', async () => {
    const ctx = new Context()
    await ctx.plugin(BashEnvPlugin)
    expect(ctx.shellEnv).toBeInstanceOf(ShellEnvRegistry)
    expect(ctx.shellEnv.list()).toEqual([])
  })
})
