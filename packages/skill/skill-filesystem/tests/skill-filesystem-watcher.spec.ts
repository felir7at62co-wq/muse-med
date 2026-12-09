import { EventEmitter } from 'node:events'
import { renameSync, type Stats } from 'node:fs'
import { mkdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import * as files from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'

interface FakeWatcherControl {
  emitter: EventEmitter & { close(): Promise<void> }
  closeCalls: number
  options: Record<string, unknown>
  path: string
}

interface FakeNativeWatchControl {
  emitter: EventEmitter & { close(): void }
  closeCalls: number
  options: Record<string, unknown>
  path: string
  listener(event: string, filename: string | null): void
}

interface FakeWatchFileControl {
  path: string
  listener(current: Stats, previous: Stats): void
}

interface FakeStatGate {
  started: PromiseWithResolvers<undefined>
  release: PromiseWithResolvers<undefined>
  completed?: PromiseWithResolvers<undefined>
}

const watcherHarness = vi.hoisted(() => ({
  watchers: [] as FakeWatcherControl[],
  startupErrors: [] as Error[],
  closeErrors: 0,
  deferredReady: 0,
  watchFiles: [] as FakeWatchFileControl[],
  nativeWatches: [] as FakeNativeWatchControl[],
  onNativeOpen: undefined as (() => void) | undefined,
  statGates: [] as FakeStatGate[],
  statCalls: [] as string[],
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    watch(path: string, options: Record<string, unknown>, listener: FakeNativeWatchControl['listener']) {
      const emitter = new EventEmitter() as EventEmitter & { close(): void }
      const control: FakeNativeWatchControl = { emitter, closeCalls: 0, options, path, listener }
      emitter.close = () => { control.closeCalls += 1 }
      watcherHarness.nativeWatches.push(control)
      const onOpen = watcherHarness.onNativeOpen
      watcherHarness.onNativeOpen = undefined
      onOpen?.()
      return emitter
    },
    watchFile(path: string, _options: unknown, listener: FakeWatchFileControl['listener']) {
      watcherHarness.watchFiles.push({ path, listener })
    },
    unwatchFile(path: string, listener: FakeWatchFileControl['listener']) {
      const index = watcherHarness.watchFiles.findIndex(control => control.path === path && control.listener === listener)
      if (index !== -1) watcherHarness.watchFiles.splice(index, 1)
    },
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async stat(...args: Parameters<typeof actual.stat>) {
      watcherHarness.statCalls.push(String(args[0]))
      const gate = watcherHarness.statGates.shift()
      if (gate !== undefined) {
        gate.started.resolve(undefined)
        await gate.release.promise
      }
      const result = await actual.stat(...args)
      gate?.completed?.resolve(undefined)
      return result
    },
  }
})

vi.mock('chokidar', () => ({
  default: {
    watch(path: unknown, options: Record<string, unknown>) {
      const emitter = new EventEmitter() as EventEmitter & { close(): Promise<void> }
      const control: FakeWatcherControl = { emitter, closeCalls: 0, options, path: String(path) }
      emitter.close = async () => {
        control.closeCalls += 1
        if (watcherHarness.closeErrors > 0) {
          watcherHarness.closeErrors -= 1
          throw new Error('close failed')
        }
      }
      watcherHarness.watchers.push(control)
      queueMicrotask(() => {
        if (watcherHarness.deferredReady > 0) {
          watcherHarness.deferredReady -= 1
          return
        }
        const error = watcherHarness.startupErrors.shift()
        if (error === undefined) emitter.emit('ready')
        else emitter.emit('error', error)
      })
      return emitter
    },
  },
}))

const SkillFileSystem = await import('../src/index.ts')

/** Every temp dir created by this file, removed after each test. */
const tempDirs: string[] = []
let previousMuseHome: string | undefined
afterEach(async () => {
  if (previousMuseHome === undefined) delete process.env.MUSE_HOME
  else process.env.MUSE_HOME = previousMuseHome
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempDir(name: string): Promise<string> {
  const dir = await import('node:fs/promises').then(fs => fs.mkdtemp(join(tmpdir(), `dsh-${name}-`)))
  tempDirs.push(dir)
  return dir
}

async function writeSkill(root: string, name: string): Promise<void> {
  const directory = join(root, name)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n\nBody.\n`)
}

async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}

beforeEach(async () => {
  watcherHarness.watchers.length = 0
  watcherHarness.startupErrors.length = 0
  watcherHarness.closeErrors = 0
  watcherHarness.deferredReady = 0
  watcherHarness.watchFiles.length = 0
  watcherHarness.nativeWatches.length = 0
  watcherHarness.onNativeOpen = undefined
  watcherHarness.statGates.length = 0
  watcherHarness.statCalls.length = 0
  // The muse user root defaults to `$MUSE_HOME` or `~/.muse`; pin it inside a
  // temp dir so no case here probes or watches the machine's real muse home.
  previousMuseHome = process.env.MUSE_HOME
  process.env.MUSE_HOME = await tempDir('skill-watch-muse-home')
})

describe('skill-filesystem watcher failures', () => {
  it('watches opted-in project roots without opening shared user roots', async () => {
    const home = await tempDir('skill-project-watch-home')
    const project = await tempDir('skill-project-watch')
    await mkdir(join(project, '.git'), { recursive: true })
    for (const directory of ['.muse', '.dsh', '.agents']) {
      await mkdir(join(project, directory, 'skills'), { recursive: true })
      await writeSkill(join(home, directory, 'skills'), 'shared-user-skill')
    }
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillFileSystem, { watchStrategy: 'chokidar',
      includeDefaultRoots: false, includeProjectRoots: true,
      dshHome: join(home, '.dsh'), museHome: join(home, '.muse'), agentsHome: join(home, '.agents'),
    })
    try {
      expect(await ctx.skills.list({ cwd: project })).toEqual([])
      const expected = (await Promise.all(['.muse', '.dsh', '.agents']
        .map(directory => realpath(join(project, directory, 'skills'))))).sort()
      expect(watcherHarness.watchers.map(watcher => watcher.path).sort()).toEqual(expected)
      const root = await realpath(join(project, '.dsh/skills'))
      await writeSkill(root, 'late-project-skill')
      const watcher = watcherHarness.watchers.find(watcher => watcher.path === root)
      if (watcher === undefined) throw new Error('Expected the project skill watcher')
      const changed = Promise.withResolvers<undefined>()
      ctx.on('skills/change', () => { changed.resolve(undefined) })
      watcher.emitter.emit('add', join(root, 'late-project-skill/SKILL.md'))
      await changed.promise
      expect((await ctx.skills.list({ cwd: project })).map(skill => skill.name)).toEqual(['late-project-skill'])
    } finally { await fiber.dispose() }
    expect(watcherHarness.watchers.every(watcher => watcher.closeCalls === 1)).toBe(true)
  })

  it('bounds missing readiness, closes the failed watcher, and reuses recovered hot catalogs', async () => {
    const root = await tempDir('skill-watch-ready-deadline')
    await writeSkill(root, 'ready-skill')
    watcherHarness.deferredReady = 1
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillFileSystem, { watchStrategy: 'chokidar',
      includeDefaultRoots: false, customSkillDirs: [root], watchReadyTimeoutMs: 20,
    })
    try {
      const cold = await ctx.skills.snapshot()
      expect(cold).toMatchObject({ skills: [{ name: 'ready-skill' }], complete: false })
      expect(watcherHarness.watchers[0]?.closeCalls).toBe(1)
      expect(watcherHarness.watchers[0]?.emitter.listenerCount('ready')).toBe(0)
      expect(await ctx.skills.snapshot()).toMatchObject({ skills: [{ name: 'ready-skill' }], complete: true })
      expect(watcherHarness.watchers).toHaveLength(2)
      await ctx.skills.snapshot()
      await ctx.skills.snapshot({ cwd: join(root, 'other') })
      expect(watcherHarness.watchers).toHaveLength(2)
    } finally {
      await fiber.dispose()
    }
    expect(watcherHarness.watchers.every(watcher => watcher.closeCalls === 1)).toBe(true)
  })

  it('cancels one discovery without cancelling a shared watcher or another waiting caller', async () => {
    const root = await tempDir('skill-watch-cancel-caller')
    await writeSkill(root, 'shared-skill')
    watcherHarness.deferredReady = 1
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    let provider!: InstanceType<typeof SkillFileSystem.FileSystemSkillProvider>
    const unregister = ctx.skills.registerProvider((control) => {
      provider = new SkillFileSystem.FileSystemSkillProvider(ctx, control, { watchStrategy: 'chokidar',
        includeDefaultRoots: false, customSkillDirs: [root],
      })
      return provider
    })
    const cancellation = new AbortController()
    const cancelled = provider.list({ signal: cancellation.signal })
    const rejected = expect(cancelled).rejects.toThrow('cancel preparation')
    const survivor = provider.list({})
    try {
      await vi.waitFor(() => { expect(watcherHarness.watchers).toHaveLength(1) })
      cancellation.abort(new Error('cancel preparation'))
      await rejected
      expect(watcherHarness.watchers[0]?.closeCalls).toBe(0)
      watcherHarness.watchers[0]?.emitter.emit('ready')
      expect(await survivor).toMatchObject([{ name: 'shared-skill' }])
    } finally {
      await provider.dispose()
      unregister()
      await Promise.allSettled([cancelled, survivor])
    }
    expect(watcherHarness.watchers[0]?.closeCalls).toBe(1)
  })

  it('bounds the complete discovery while a root probe is stalled and stops after cancellation', async () => {
    const root = await tempDir('skill-watch-discovery-deadline')
    await writeSkill(root, 'delayed-skill')
    const gate: FakeStatGate = {
      started: Promise.withResolvers<undefined>(), release: Promise.withResolvers<undefined>(),
    }
    watcherHarness.statGates.push(gate)
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    let provider!: InstanceType<typeof SkillFileSystem.FileSystemSkillProvider>
    const unregister = ctx.skills.registerProvider((control) => {
      provider = new SkillFileSystem.FileSystemSkillProvider(ctx, control, { watchStrategy: 'chokidar',
        includeDefaultRoots: false, customSkillDirs: [root], discoveryTimeoutMs: 20,
      })
      return provider
    })
    const discovery = provider.list({})
    const rejected = expect(discovery).rejects.toThrow('discovery timed out after 20ms')
    try {
      await gate.started.promise
      await rejected
    } finally {
      gate.release.resolve(undefined)
      await provider.dispose()
      unregister()
    }
    expect(watcherHarness.watchers.every(watcher => watcher.closeCalls === 1)).toBe(true)
  })

  it('stops inspecting native symlinks after discovery cancellation', async () => {
    const root = await tempDir('skill-native-cancel')
    const target = await tempDir('skill-native-target')
    for (const name of ['first', 'second', 'third']) {
      await symlink(target, join(root, name), process.platform === 'win32' ? 'junction' : 'dir')
    }
    const gate = {
      started: Promise.withResolvers<undefined>(), release: Promise.withResolvers<undefined>(),
      completed: Promise.withResolvers<undefined>(),
    }
    watcherHarness.statGates.push(gate)
    const provider = new SkillFileSystem.FileSystemSkillProvider(new Context(), {
      signal: new AbortController().signal, invalidate() {},
    }, { includeDefaultRoots: false, customSkillDirs: [root], watch: false })
    const cancellation = new AbortController()
    const discovery = provider.list({ signal: cancellation.signal })
    const rejected = expect(discovery).rejects.toThrow('stop discovery')
    try {
      await gate.started.promise
      cancellation.abort(new Error('stop discovery'))
      await rejected
      await provider.dispose()
      gate.release.resolve(undefined)
      await gate.completed.promise
      await new Promise<void>((resolve) => { setImmediate(resolve) })
      expect(watcherHarness.statCalls.filter(path => path.startsWith(root))).toHaveLength(1)
    } finally {
      gate.release.resolve(undefined)
      await provider.dispose()
    }
  })

  it.each(['watchReadyTimeoutMs', 'discoveryTimeoutMs'] as const)('rejects invalid %s timer bounds', async (field) => {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    for (const value of [0, -1, 0.5, 2_147_483_648, Infinity]) {
      expect(() => ctx.skills.registerProvider(control => new SkillFileSystem.FileSystemSkillProvider(ctx, control, { watchStrategy: 'chokidar',
        includeDefaultRoots: false, [field]: value,
      }))).toThrow(field)
    }
  })

  it('canonicalizes an existing root before opening its native watcher', async () => {
    const target = await tempDir('skill-watch-canonical-target')
    const aliasParent = await tempDir('skill-watch-canonical-alias')
    const alias = join(aliasParent, 'alias')
    await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const root = join(alias, '.dsh/skills')
    await writeSkill(root, 'canonical-skill')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillFileSystem, { watchStrategy: 'chokidar',
      dshHome: join(alias, '.dsh'),
      agentsHome: join(alias, '.agents'),
      watch: true,
    })

    expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['canonical-skill'])
    expect(watcherHarness.watchers[0]?.path).toBe(await realpath(root))
    expect(watcherHarness.watchers[0]?.options.persistent).toBe(true)
    await fiber.dispose()
  })

  it('preserves a symlink root when link following is disabled', async () => {
    const target = await tempDir('skill-watch-link-target')
    const aliasParent = await tempDir('skill-watch-link-alias')
    const alias = join(aliasParent, 'skills')
    await writeSkill(target, 'linked-skill')
    await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillFileSystem, { watchStrategy: 'chokidar',
      includeDefaultRoots: false,
      customSkillDirs: [alias],
      watch: true,
      watchFollowSymlinks: false,
    })

    try {
      expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['linked-skill'])
      expect(watcherHarness.watchers[0]?.path).toBe(alias)
      expect(watcherHarness.watchers[0]?.options.followSymlinks).toBe(false)
    } finally {
      await fiber.dispose()
      await rm(aliasParent, { recursive: true, force: true })
      await rm(target, { recursive: true, force: true })
    }
  })

  it('ignores missing-path probes until the observed path actually changes', async () => {
    const home = await tempDir('skill-watch-missing-stable')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillFileSystem, { watchStrategy: 'chokidar',
      dshHome: join(home, '.dsh'),
      agentsHome: join(home, '.agents'),
      watch: true,
      watchPollIntervalMs: 10,
    })
    expect(await ctx.skills.snapshot()).toEqual({ skills: [], complete: true })
    // One missing-path probe per absent user root: muse, dsh, and agents.
    expect(watcherHarness.watchFiles).toHaveLength(3)
    let invalidations = 0
    ctx.on('skills/change', () => { invalidations += 1 })

    for (const control of watcherHarness.watchFiles) {
      control.listener({} as Stats, {} as Stats)
    }
    await settle()

    expect(invalidations).toBe(0)
    expect(watcherHarness.watchFiles).toHaveLength(3)
    await fiber.dispose()
  })

  it('keeps skills loadable across persistent watcher startup failures without caching them', async () => {
    const home = await tempDir('skill-watch-start-error')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'retry-skill')
    watcherHarness.startupErrors.push(
      new Error('watch failed once'),
      new Error('watch failed twice'),
      new Error('watch failed three times'),
    )
    watcherHarness.closeErrors = 1
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillFileSystem, { watchStrategy: 'chokidar',
      dshHome: join(home, '.dsh'),
      agentsHome: join(home, '.agents'),
      watch: true,
      watchUsePolling: true,
      watchFollowSymlinks: false,
      watchPollIntervalMs: 10,
      watchStabilityThresholdMs: 20,
    })

    expect(await ctx.skills.snapshot()).toMatchObject({
      skills: [{ name: 'retry-skill' }],
      complete: false,
    })
    expect((await ctx.skills.get('retry-skill'))?.content).toBe('Body.')
    expect(await ctx.skills.snapshot()).toMatchObject({
      skills: [{ name: 'retry-skill' }],
      complete: false,
    })
    expect(watcherHarness.watchers).toHaveLength(3)
    expect(watcherHarness.watchers[0]?.options).toMatchObject({
      atomic: true,
      depth: 1,
      followSymlinks: false,
      usePolling: true,
      interval: 10,
      awaitWriteFinish: {
        stabilityThreshold: 20,
        pollInterval: 10,
      },
    })

    await fiber.dispose()
  })

  it('filters events, coalesces invalidation, recovers runtime errors, and contains late callbacks', async () => {
    const home = await tempDir('skill-watch-runtime-error')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'watched-skill')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillFileSystem, { watchStrategy: 'chokidar',
      dshHome: join(home, '.dsh'),
      agentsHome: join(home, '.agents'),
      watch: true,
      watchPollIntervalMs: 10,
      watchStabilityThresholdMs: 20,
    })
    expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['watched-skill'])
    let invalidations = 0
    ctx.on('skills/change', () => { invalidations += 1 })
    const first = watcherHarness.watchers[0]
    if (first === undefined) throw new Error('expected a root watcher')

    first.emitter.emit('change', join(first.path, 'notes.txt'))
    first.emitter.emit('change', join(home, 'outside.md'))
    first.emitter.emit('change', join(first.path, 'watched-skill/references.md'))
    first.emitter.emit('change', join(first.path, '.system/SKILL.md'))
    await settle()
    expect(invalidations).toBe(0)

    first.emitter.emit('change', join(first.path, 'watched-skill/SKILL.md'))
    first.emitter.emit('change', join(first.path, 'watched-skill/SKILL.md'))
    await settle()
    expect(invalidations).toBe(1)

    watcherHarness.closeErrors = 1
    watcherHarness.startupErrors.push(new Error('runtime rewatch failed'))
    first.emitter.emit('error', new Error('runtime watch failed'))
    await vi.waitFor(() => { expect(watcherHarness.watchers.length).toBeGreaterThanOrEqual(2) })
    expect(invalidations).toBeGreaterThanOrEqual(2)
    expect(await ctx.skills.snapshot()).toMatchObject({
      skills: [{ name: 'watched-skill' }],
      complete: true,
    })

    await fiber.dispose()
    first.emitter.emit('change', join(first.path, 'watched-skill/SKILL.md'))
    first.emitter.emit('error', new Error('late error'))
    await settle()
  })

  it('replaces a retained watcher when its root emits unlinkDir', async () => {
    const home = await tempDir('skill-watch-root-unlink')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'removed-skill')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillFileSystem, { watchStrategy: 'chokidar',
      dshHome: join(home, '.dsh'),
      agentsHome: join(home, '.agents'),
      watch: true,
      watchPollIntervalMs: 10,
      watchStabilityThresholdMs: 20,
    })

    expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['removed-skill'])
    const original = watcherHarness.watchers[0]
    if (original === undefined) throw new Error('expected a root watcher')

    await rm(root, { recursive: true })
    original.emitter.emit('unlinkDir', original.path)
    await vi.waitFor(() => { expect(original.closeCalls).toBeGreaterThan(0) })
    await vi.waitFor(() => {
      expect(watcherHarness.watchFiles.some(control => control.path === original.path)).toBe(true)
    })

    await fiber.dispose()
  })

  it('re-probes a retained root after child unlink and observes immediate recreation', async () => {
    const home = await tempDir('skill-watch-root-reprobe')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'old-skill')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillFileSystem, { watchStrategy: 'chokidar',
      dshHome: join(home, '.dsh'),
      agentsHome: join(home, '.agents'),
      watch: true,
      watchPollIntervalMs: 10,
      watchStabilityThresholdMs: 20,
    })

    expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['old-skill'])
    const original = watcherHarness.watchers[0]
    if (original === undefined) throw new Error('expected a root watcher')

    await rm(root, { recursive: true })
    original.emitter.emit('unlink', join(original.path, 'old-skill/SKILL.md'))
    await settle()
    expect(await ctx.skills.snapshot()).toEqual({ skills: [], complete: true })

    const missingRoot = watcherHarness.watchFiles.find(control => control.path === original.path)
    expect(missingRoot).toBeDefined()
    await writeSkill(root, 'recreated-skill')
    missingRoot!.listener({} as Stats, {} as Stats)
    await vi.waitFor(() => { expect(watcherHarness.watchers).toHaveLength(2) })
    await settle()

    expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['recreated-skill'])
    await fiber.dispose()
  })

  it('settles an opening watcher when plugin disposal races its ready event', async () => {
    const home = await tempDir('skill-watch-opening-dispose')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'racing-skill')
    watcherHarness.deferredReady = 1
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    let provider!: InstanceType<typeof SkillFileSystem.FileSystemSkillProvider>
    const disposeProvider = ctx.skills.registerProvider((control) => {
      provider = new SkillFileSystem.FileSystemSkillProvider(ctx, control, { watchStrategy: 'chokidar',
        dshHome: join(home, '.dsh'),
        agentsHome: join(home, '.agents'),
        watch: true,
        watchPollIntervalMs: 10,
        watchStabilityThresholdMs: 20,
      })
      return provider
    })

    const discovery = provider.list({})
    await vi.waitFor(() => { expect(watcherHarness.watchers).toHaveLength(1) })
    const first = watcherHarness.watchers[0]
    if (first === undefined) throw new Error('expected an opening root watcher')
    const disposal = provider.dispose()

    await expect(discovery).rejects.toThrow('skill-filesystem watcher disposed')
    await disposal
    disposeProvider()
    await settle()
    expect(first.closeCalls).toBeGreaterThan(0)
  })

  it('closes an opening watcher when disposal wins the mode probe', async () => {
    const home = await tempDir('skill-watch-probe-dispose')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'racing-skill')
    watcherHarness.deferredReady = 1
    const statGate: FakeStatGate = {
      started: Promise.withResolvers<undefined>(),
      release: Promise.withResolvers<undefined>(),
    }
    watcherHarness.statGates.push(statGate)
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    let provider!: InstanceType<typeof SkillFileSystem.FileSystemSkillProvider>
    const disposeProvider = ctx.skills.registerProvider((control) => {
      provider = new SkillFileSystem.FileSystemSkillProvider(ctx, control, { watchStrategy: 'chokidar',
        dshHome: join(home, '.dsh'),
        agentsHome: join(home, '.agents'),
        watch: true,
        watchPollIntervalMs: 10,
        watchStabilityThresholdMs: 20,
      })
      return provider
    })

    const discovery = provider.list({})
    await statGate.started.promise
    const disposal = provider.dispose()
    statGate.release.resolve(undefined)

    await expect(discovery).rejects.toThrow('skill-filesystem watcher disposed')
    await disposal
    expect(watcherHarness.watchers).toHaveLength(1)
    expect(watcherHarness.watchers[0]?.closeCalls).toBeGreaterThan(0)
    disposeProvider()
  })

  it('contains an opening watcher rejection during provider teardown', async () => {
    const home = await tempDir('skill-watch-opening-reject')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'rejected-skill')
    watcherHarness.deferredReady = 1
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    let provider!: InstanceType<typeof SkillFileSystem.FileSystemSkillProvider>
    const disposeProvider = ctx.skills.registerProvider((control) => {
      provider = new SkillFileSystem.FileSystemSkillProvider(ctx, control, { watchStrategy: 'chokidar',
        dshHome: join(home, '.dsh'),
        agentsHome: join(home, '.agents'),
        watch: true,
        watchPollIntervalMs: 10,
        watchStabilityThresholdMs: 20,
      })
      return provider
    })

    const discovery = provider.list({})
    await vi.waitFor(() => { expect(watcherHarness.watchers).toHaveLength(1) })
    const first = watcherHarness.watchers[0]
    if (first === undefined) throw new Error('expected an opening root watcher')
    first.emitter.emit('error', new Error('opening failed during disposal'))
    const disposal = provider.dispose()

    await expect(discovery).rejects.toThrow('opening failed during disposal')
    await disposal
    disposeProvider()
  })

  it('contains a watcher error emitted after close removed its listeners', async () => {
    const home = await tempDir('skill-watch-close-error')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'closing-skill')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    let provider!: InstanceType<typeof SkillFileSystem.FileSystemSkillProvider>
    const disposeProvider = ctx.skills.registerProvider((control) => {
      provider = new SkillFileSystem.FileSystemSkillProvider(ctx, control, { watchStrategy: 'chokidar',
        dshHome: join(home, '.dsh'),
        agentsHome: join(home, '.agents'),
        watch: true,
        watchPollIntervalMs: 10,
        watchStabilityThresholdMs: 20,
      })
      return provider
    })

    await provider.list({})
    await vi.waitFor(() => { expect(watcherHarness.watchers).toHaveLength(1) })
    const control = watcherHarness.watchers[0]
    if (control === undefined) throw new Error('expected an open root watcher')
    // Mirror the real close(): it drops every listener before a pending write-settle poll fires.
    control.emitter.close = async () => {
      control.closeCalls += 1
      control.emitter.removeAllListeners()
    }
    await provider.dispose()
    disposeProvider()
    expect(control.emitter.listenerCount('error')).toBe(1)

    expect(() => control.emitter.emit('error', Object.assign(
      new Error("EPERM: operation not permitted, stat 'C:\\Temp\\dsh\\.credentials.yaml'"),
      { code: 'EPERM', syscall: 'stat' },
    ))).not.toThrow()
  })
})

describe('skill-filesystem recursive watch strategy', () => {
  interface Mounted { ctx: Context; dispose: () => Promise<void> }

  async function mountRecursive(home: string, options: Record<string, unknown> = {}): Promise<Mounted> {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillFileSystem, {
      dshHome: join(home, '.dsh'),
      agentsHome: join(home, '.agents'),
      watch: true,
      watchStrategy: 'recursive',
      watchPollIntervalMs: 10,
      watchStabilityThresholdMs: 20,
      ...options,
    })
    return { ctx, dispose: async () => { await fiber.dispose() } }
  }

  async function quiet(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 60))
  }

  it('watches an existing root with one recursive handle and maps settled native events onto skill changes', async () => {
    const home = await tempDir('skill-watch-recursive')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'watched-skill')
    const { ctx, dispose } = await mountRecursive(home)
    expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['watched-skill'])
    expect(watcherHarness.watchers).toHaveLength(0)
    expect(watcherHarness.nativeWatches).toHaveLength(1)
    const native = watcherHarness.nativeWatches[0]!
    expect(native.path).toBe(await realpath(root))
    expect(native.options).toMatchObject({ recursive: true, persistent: true })
    let invalidations = 0
    ctx.on('skills/change', () => { invalidations += 1 })

    await writeFile(join(root, 'notes.txt'), 'x')
    await writeFile(join(root, 'watched-skill/references.md'), 'x')
    native.listener('rename', 'notes.txt')
    native.listener('change', join('watched-skill', 'references.md'))
    await quiet()
    expect(invalidations).toBe(0)

    native.listener('change', join('watched-skill', 'SKILL.md'))
    native.listener('change', join('watched-skill', 'SKILL.md'))
    await quiet()
    expect(invalidations).toBe(1)

    await writeSkill(root, 'added-skill')
    native.listener('rename', 'added-skill')
    await quiet()
    expect(invalidations).toBe(2)
    await rm(join(root, 'added-skill'), { recursive: true })
    native.listener('rename', 'added-skill')
    await quiet()
    expect(invalidations).toBe(3)
    await rm(join(root, 'watched-skill/SKILL.md'))
    native.listener('rename', join('watched-skill', 'SKILL.md'))
    await quiet()
    expect(invalidations).toBe(4)
    native.listener('rename', null)
    await quiet()
    expect(invalidations).toBe(5)

    native.emitter.emit('error', new Error('native watch failed'))
    await vi.waitFor(() => { expect(watcherHarness.nativeWatches).toHaveLength(2) })
    expect(native.closeCalls).toBe(1)
    const replacement = watcherHarness.nativeWatches[1]!
    replacement.listener('change', join('watched-skill', 'SKILL.md'))
    await dispose()
    expect(replacement.closeCalls).toBe(1)
    replacement.listener('change', join('watched-skill', 'SKILL.md'))
    replacement.emitter.emit('error', new Error('late error'))
    await quiet()
  })

  it('follows a removed recursive root from its nearest existing ancestor', async () => {
    const home = await tempDir('skill-watch-recursive-root')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'removed-skill')
    const { ctx, dispose } = await mountRecursive(home)
    expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['removed-skill'])
    const native = watcherHarness.nativeWatches[0]!

    await rm(root, { recursive: true })
    native.listener('rename', join('removed-skill', 'SKILL.md'))
    await vi.waitFor(() => { expect(native.closeCalls).toBe(1) })
    await vi.waitFor(() => {
      expect(watcherHarness.watchFiles.some(control => control.path === native.path)).toBe(true)
    })
    await dispose()
  })

  it('keeps the existing watcher when a root stat still identifies the same directory', async () => {
    const home = await tempDir('skill-watch-same-root')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'retained-skill')
    const { ctx, dispose } = await mountRecursive(home)
    onTestFinished(dispose)
    await ctx.skills.list()
    const canonical = await realpath(root)
    const native = await vi.waitFor(() => {
      const watcher = watcherHarness.nativeWatches.find(control => control.path === canonical)
      if (watcher === undefined) throw new Error('Expected a recursive watcher for the root')
      return watcher
    })
    const observed = await stat(root)
    const rootWatch = await vi.waitFor(async () => {
      for (const watcher of watcherHarness.watchFiles) {
        if (await realpath(watcher.path).catch(() => undefined) === canonical) return watcher
      }
      throw new Error('Expected a directory stat watcher for the root')
    })
    const changed = vi.fn()
    ctx.on('skills/change', changed)

    rootWatch.listener(observed, observed)
    await quiet()

    expect(watcherHarness.nativeWatches).toHaveLength(1)
    expect(native.closeCalls).toBe(0)
    expect(changed).not.toHaveBeenCalled()
  })

  it('discards a native observation that finishes after its provider is disposed', async () => {
    const home = await tempDir('skill-watch-disposed-observation')
    const root = join(home, '.dsh/skills')
    await writeSkill(root, 'retained-skill')
    const { ctx, dispose } = await mountRecursive(home)
    await ctx.skills.list()
    const started = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
    const readFileInfo = files.lstat
    const read = vi.spyOn(files, 'lstat').mockImplementationOnce(async (...args) => {
      started.resolve(undefined)
      await release.promise
      return await readFileInfo(...args)
    })
    onTestFinished(async () => { release.resolve(undefined); read.mockRestore(); await dispose() })
    const changed = vi.fn()
    ctx.on('skills/change', changed)
    const native = watcherHarness.nativeWatches[0]!

    native.listener('change', join('retained-skill', 'SKILL.md'))
    await started.promise
    await dispose()
    const changesAfterRemoval = changed.mock.calls.length
    release.resolve(undefined)
    await quiet()

    expect(native.closeCalls).toBe(1)
    expect(changed).toHaveBeenCalledTimes(changesAfterRemoval)
  })

  it('recovers the recursive watch after an observation fails for reasons other than a missing entry', async () => {
    const home = await tempDir('skill-watch-unreadable-observation')
    await writeSkill(join(home, '.dsh/skills'), 'retained-skill')
    const { ctx, dispose } = await mountRecursive(home)
    onTestFinished(dispose)
    await ctx.skills.list()
    const native = watcherHarness.nativeWatches[0]!
    const read = vi.spyOn(files, 'lstat').mockRejectedValueOnce(Object.assign(new Error('File stat refused'), { code: 'EACCES' }))
    onTestFinished(() => { read.mockRestore() })

    native.listener('change', join('retained-skill', 'SKILL.md'))
    await vi.waitFor(() => { expect(watcherHarness.nativeWatches).toHaveLength(2) })
    expect(native.closeCalls).toBe(1)
  })

  it('reattaches when a recursive root is replaced while the native watcher opens', async () => {
    const home = await tempDir('skill-watch-recursive-opening')
    const root = join(home, 'skills')
    const replacement = join(home, 'replacement')
    await writeSkill(root, 'old-skill')
    await writeSkill(replacement, 'new-skill')
    const { ctx, dispose } = await mountRecursive(home, {
      includeDefaultRoots: false, customSkillDirs: [root],
    })
    watcherHarness.onNativeOpen = () => {
      renameSync(root, join(home, 'detached'))
      renameSync(replacement, root)
    }
    try {
      expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['new-skill'])
      expect(watcherHarness.nativeWatches.map(watcher => watcher.closeCalls)).toEqual([1, 0])
      expect(watcherHarness.watchFiles.map(watcher => watcher.path)).toEqual([root])
      const native = watcherHarness.nativeWatches[1]!
      const changed = Promise.withResolvers<undefined>()
      ctx.on('skills/change', () => { changed.resolve(undefined) })
      await writeSkill(root, 'added-skill')
      native.listener('rename', 'added-skill')
      await changed.promise
      expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['added-skill', 'new-skill'])
    } finally {
      await dispose()
    }
    expect(watcherHarness.nativeWatches.map(watcher => watcher.closeCalls)).toEqual([1, 1])
    expect(watcherHarness.watchFiles).toHaveLength(0)
  })

  it('keeps Chokidar for a root with a linked entry and switches when a linked entry appears', async () => {
    const home = await tempDir('skill-watch-recursive-linked')
    const root = join(home, '.dsh/skills')
    const elsewhere = await tempDir('skill-watch-recursive-target')
    await writeSkill(root, 'plain-skill')
    await writeSkill(elsewhere, 'linked-skill')
    const { ctx, dispose } = await mountRecursive(home)
    expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['plain-skill'])
    const native = watcherHarness.nativeWatches[0]!
    expect(watcherHarness.watchers).toHaveLength(0)

    await symlink(join(elsewhere, 'linked-skill'), join(root, 'linked-skill'))
    native.listener('rename', 'linked-skill')
    await vi.waitFor(() => { expect(watcherHarness.watchers).toHaveLength(1) })
    expect(native.closeCalls).toBe(1)
    expect(watcherHarness.nativeWatches).toHaveLength(1)
    expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(['linked-skill', 'plain-skill'])
    await dispose()
  })

  it('watches a linked entry natively when link following is disabled', async () => {
    const home = await tempDir('skill-watch-recursive-nofollow')
    const root = join(home, '.dsh/skills')
    const elsewhere = await tempDir('skill-watch-recursive-nofollow-target')
    await writeSkill(elsewhere, 'linked-skill')
    await mkdir(root, { recursive: true })
    await symlink(join(elsewhere, 'linked-skill'), join(root, 'linked-skill'))
    const { ctx, dispose } = await mountRecursive(home, { watchFollowSymlinks: false })
    await ctx.skills.list()
    expect(watcherHarness.watchers).toHaveLength(0)
    const native = watcherHarness.nativeWatches[0]!
    let invalidations = 0
    ctx.on('skills/change', () => { invalidations += 1 })
    native.listener('rename', 'linked-skill')
    await quiet()
    expect(invalidations).toBe(0)
    await dispose()
  })

  it('watches through Chokidar whenever polling is chosen', async () => {
    const home = await tempDir('skill-watch-recursive-polling')
    await writeSkill(join(home, '.dsh/skills'), 'polled-skill')
    const { ctx, dispose } = await mountRecursive(home, { watchUsePolling: true })
    await ctx.skills.list()
    expect(watcherHarness.nativeWatches).toHaveLength(0)
    expect(watcherHarness.watchers[0]?.options).toMatchObject({ usePolling: true })
    await dispose()
  })
})
