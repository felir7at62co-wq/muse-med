import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { executeModelToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import * as DramaGate from '@deepseek-ai/dsh-guard-drama'
import type { Config } from '@deepseek-ai/dsh-guard-drama'
import { WORKSPACE } from './harness.ts'

/**
 * Wiring suite for the drama gate: the plugin is mounted on a REAL tool registry
 * and driven through `ctx.tools.execute`, so the cases prove the interceptor
 * actually sits in the dispatch waterfall — a refused call never reaches the
 * tool body, and an allowed one does.
 */

const signal = new AbortController().signal
const contexts: Context[] = []
const directories: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

/** Whether each registered fixture body ran, keyed by tool name. */
type Ran = Map<string, number>

/** Mount SystemPrompt + the real tool registry + the gate, and register one counting fixture per name. */
async function harness(names: readonly string[], config: Config = {}): Promise<{ ctx: Context; ran: Ran }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  const ran: Ran = new Map()
  for (const name of names) {
    ctx.tools.register(defineContentToolFixture({
      name,
      description: `${name} fixture`,
      parameters: {
        method: { type: 'string' },
        input: { type: 'string' },
        project: { type: 'string' },
        audio_path: { type: 'string' },
        inputs: { type: 'array', items: { type: 'string' } },
        files: { type: 'array', items: { type: 'object', additionalProperties: false,
          properties: { path: { type: 'string', required: true } } } },
        asset_type: { type: 'number' },
        idempotency_key: { type: 'string' },
        preview_path: { type: 'string' },
        file_path: { type: 'string' },
        content: { type: 'string' },
        script_id: { type: 'number' },
        episode: { type: 'number' },
        project_dir: { type: 'string' },
      },
      async execute() {
        ran.set(name, (ran.get(name) ?? 0) + 1)
        return [{ type: 'text', text: 'ran' }]
      },
    }))
  }
  await ctx.plugin(DramaGate, config)
  return { ctx, ran }
}

describe('the gate intercepts real dispatch', () => {
  it('holds private media before tool execution, including mixed inputs and status recovery', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'private-media-'))
    directories.push(workspace)
    const root = join(workspace, 'reference')
    await mkdir(root)
    await writeFile(join(workspace, 'own.wav'), 'local fixture')
    await writeFile(join(root, 'mix.wav'), 'private fixture')
    vi.stubEnv('MUSE_REFERENCE_MEDIA_EGRESS_ROOT', root)
    const { ctx, ran } = await harness(['audio_transcribe', 'jubian_asset', 'drama_tos_upload'])
    const run = (name: string, method: string, project: string, extra = {}) => executeToolFixture(ctx,
      { signal, callId: ToolCallId(name + method), name, arguments: { method, project_dir: project, project, ...extra } })
    for (const method of ['start', 'status']) expect((await run('audio_transcribe', method, root)).isError).toBe(true)
    const mixed = { inputs: ['own.wav', join(root, 'mix.wav')] }
    expect((await run('audio_transcribe', 'start', workspace, mixed)).isError).toBe(true)
    for (const method of ['upload_audio', 'upload_reference', 'register']) {
      expect((await run('jubian_asset', method, root, { asset_type: 4 })).isError).toBe(true)
    }
    expect((await run('drama_tos_upload', 'upload', root)).isError).toBe(true)
    const files = [{ path: join(workspace, 'own.wav') }, { path: join(root, 'mix.wav') }]
    expect((await run('drama_tos_upload', 'upload', workspace, { files })).isError).toBe(true)
    expect((await run('audio_transcribe', 'start', 'relative-project')).isError).toBe(true)
    expect((await run('audio_transcribe', 'start', workspace, { project: 1 })).isError).toBe(true)
    expect((await executeToolFixture(ctx, { signal, callId: ToolCallId('no-project'), name: 'drama_tos_upload',
      arguments: { files } })).isError).toBe(true)
    expect((await run('jubian_asset', 'upload_audio', workspace, { audio_path: join(root, 'mix.wav') })).isError).toBe(true)
    expect((await run('audio_transcribe', 'start', workspace, { input: 'missing.wav' })).isError).toBe(true)
    expect(ran.size).toBe(0)
    for (const method of ['offline', 'inspect', 'pronunciation']) {
      expect((await run('audio_transcribe', method, root)).isError).toBe(false)
    }
    expect((await run('audio_transcribe', 'start', workspace, { input: 'own.wav' })).isError).toBe(false)
    expect((await run('drama_tos_upload', 'upload', workspace, { files: files.slice(0, 1) })).isError).toBe(false)
    expect((await run('jubian_asset', 'register', root, { asset_type: 1 })).isError).toBe(false)
    expect((await run('jubian_asset', 'upload_audio', workspace, { audio_path: join(workspace, 'own.wav') })).isError).toBe(false)
  })
  it.each(['ready', 'stale', 'wrong-project', 'no-file', 'tool-error', 'child-denied', 'replaced', 'context'] as const)(
    'refreshes missing reconciliation evidence once with the scoped native tool (%s)', async (mode) => {
      const workspace = await mkdtemp(join(tmpdir(), 'drama-gate-refresh-'))
      directories.push(workspace)
      await writeFile(join(workspace, 'project_config.json'), JSON.stringify({ jubian_script_id: 6943 }))
      await mkdir(join(workspace, 'episode_packages', '26'), { recursive: true })
      await writeFile(join(workspace, 'episode_packages', '26', 'package.json'), '{"episode":26}')
      if (mode === 'stale') {
        await mkdir(join(workspace, '_probe'))
        await writeFile(join(workspace, '_probe', 'asset-reconcile.json'), JSON.stringify({
          script_id: 6943, ran_at: '2020-01-01T00:00:00Z', blocking: [], ignored_without_note: [], ready: true }))
      }
      const replaced = mode === 'replaced' || mode === 'context'
      const shouldPass = mode === 'ready' || mode === 'stale' || replaced
      const { ctx, ran } = await harness(['jubian_video'], { workspaceRoot: workspace })
      if (mode === 'child-denied') ctx.tools.guard(exec => exec.name === 'drama_assets' ? { reason: 'reconcile denied' } : undefined)
      if (replaced) ctx.on('tools/post-execute', async (exec, _result, next) => {
        if (exec.name !== 'jubian_video') return next()
        return { kind: 'accept', value: [{ type: 'text', text: 'transformed result' }],
          ...(mode === 'context' ? { additionalContexts: [createUserMessage({ source: { kind: 'tool', callId: exec.callId },
            content: [{ type: 'text', text: 'preceding context' }] })] } : {}) }
      })
      let reads = 0
      ctx.tools.register(defineContentToolFixture({ name: 'drama_assets', description: 'Offline project reconcile',
        parameters: { method: { type: 'string', required: true }, project_dir: { type: 'string', required: true } },
        async execute(args) {
          expect(args).toEqual({ method: 'reconcile', project_dir: workspace })
          reads++
          if (mode === 'tool-error') throw new Error('provider unavailable')
          if (mode !== 'no-file') {
            await mkdir(join(workspace, '_probe'), { recursive: true })
            await writeFile(join(workspace, '_probe', 'asset-reconcile.json'), JSON.stringify({
              script_id: shouldPass ? 6943 : 7315, ran_at: new Date().toISOString(),
              blocking: [], ignored_without_note: [], ready: true }))
          }
          return [{ type: 'text', text: 'candidate refresh result' }]
        } }))
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('recover-6943'), name: 'jubian_video',
        arguments: { method: 'image_generate', project_dir: workspace, episode: 26, script_id: 6943, idempotency_key: 'original' } })
      expect(reads).toBe(mode === 'child-denied' ? 0 : 1)
      expect(result.isError).toBe(!shouldPass)
      expect(ran.get('jubian_video') ?? 0).toBe(shouldPass ? 1 : 0)
      if (shouldPass) expect(JSON.stringify(replaced ? result.additionalContexts : result.content)).toContain('放行提醒')
      if (shouldPass) {
        const notices = join(workspace, 'video_tasks', 'episode-warnings', 'EP26')
        const [file] = await readdir(notices)
        expect(file && await readFile(join(notices, file), 'utf8')).toContain('放行提醒')
      }
      if (replaced) expect(result.content).toEqual([{ type: 'text', text: 'transformed result' }])
      if (mode === 'context') expect(result.additionalContexts).toHaveLength(2)
      if (mode === 'tool-error') expect(JSON.stringify(result.content)).toContain('provider unavailable')
    })
  it.each(['ready', 'bad-config', 'changed-project', 'write-error', 'failed-tool', 'blocked-result'] as const)(
    'records only identifiable native results without blocking production when the journal fails (%s)', async (mode) => {
      const workspace = await mkdtemp(join(tmpdir(), 'drama-gate-journal-'))
      directories.push(workspace)
      await writeFile(join(workspace, 'project_config.json'), mode === 'bad-config' ? '{' : '{"script_id":7359}')
      await mkdir(join(workspace, 'episode_packages', '26'), { recursive: true })
      await writeFile(join(workspace, 'episode_packages', '26', 'package.json'), '{"episode":26}')
      if (mode === 'write-error') await writeFile(join(workspace, 'video_tasks'), 'occupied')
      const { ctx } = await harness([], { workspaceRoot: workspace })
      if (mode === 'blocked-result') ctx.on('tools/post-execute', async () => ({
        kind: 'block', feedback: [{ type: 'text', text: 'Result quarantined' }] }))
      ctx.tools.register(defineTool({ name: 'drama_local_report', description: 'Read-only recorded output fixture',
        parameters: { episode: { type: 'number' }, project: { type: 'string' }, script_id: { type: 'number' } },
        output: { schema: { type: 'object', additionalProperties: true }, render: () => [{ type: 'text', text: 'completed' }] },
        execute: async () => {
          if (mode === 'failed-tool') throw Error('Native operation failed')
          return { warnings: ['P01 listening pending'] }
        } }))
      const result = await executeToolFixture(ctx, { signal, callId: ToolCallId('tool-result'), name: 'drama_local_report',
        arguments: { project: workspace, episode: 26, script_id: mode === 'changed-project' ? 6943 : 7359 } })
      expect(result.isError).toBe(mode === 'failed-tool' || mode === 'blocked-result')
      const notices = join(workspace, 'video_tasks', 'episode-warnings', 'EP26')
      if (mode === 'ready') {
        const [file] = await readdir(notices)
        expect(file && await readFile(join(notices, file), 'utf8')).toContain('P01 listening pending')
      } else await expect(readdir(notices)).rejects.toThrow()
    })
  it.each([true, false])('discovers project directories through its host reader (workshop exists=%s)', async (exists) => {
    const workspace = await mkdtemp(join(tmpdir(), 'drama-gate-host-'))
    directories.push(workspace)
    if (exists) {
      const project = join(workspace, 'short-drama', 'selected')
      await mkdir(project, { recursive: true })
      await writeFile(join(workspace, 'short-drama', 'unrelated.txt'), 'not a directory')
      await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: 42 }))
      await writeFile(join(project, 'assets_manifest.json'), JSON.stringify({ items: [{ official: true }] }))
    }
    const { ctx, ran } = await harness(['jubian_storyboard'], { workspaceRoot: workspace })
    const result = await executeModelToolFixture(ctx, { signal, callId: ToolCallId('host-project-discovery'),
      name: 'jubian_storyboard', arguments: { method: 'generate', preview_path: 'prepared.json', script_id: 42, idempotency_key: 'key' } })
    expect(result.isError).toBe(!exists)
    expect(ran.get('jubian_storyboard')).toBe(exists ? 1 : undefined)
    if (!exists) expect(JSON.stringify(result.content)).toContain('门禁无法核对它引用的资产')
  })
  it('refuses a paid method without a key before the body runs', async () => {
    const { ctx, ran } = await harness(['jubian_storyboard'])
    const result = await executeModelToolFixture(ctx, {
      signal,
      callId: ToolCallId('c1'),
      name: 'jubian_storyboard',
      arguments: { method: 'generate', preview_path: 'prepared.json' },
    })
    expect(result.isError).toBe(true)
    expect(result.content[0]).toMatchObject({ type: 'text' })
    expect(ran.get('jubian_storyboard')).toBeUndefined()
    expect(JSON.stringify(result.content)).toContain('必须带 idempotency_key')
  })

  it('lets an allowed call reach the body', async () => {
    const { ctx, ran } = await harness(['jubian_storyboard'])
    const result = await executeModelToolFixture(ctx, {
      signal,
      callId: ToolCallId('c2'),
      name: 'jubian_storyboard',
      arguments: { method: 'get' },
    })
    expect(result.isError).toBe(false)
    expect(ran.get('jubian_storyboard')).toBe(1)
  })

  it('lets generate preparation and original-key replay reach the owning executor', async () => {
    const { ctx, ran } = await harness(['jubian_storyboard'])
    for (const [index, args] of [
      { method: 'generate', project_dir: WORKSPACE },
      { method: 'generate', idempotency_key: 'legacy-original' },
    ].entries()) {
      const result = await executeModelToolFixture(ctx, { signal, callId: ToolCallId(`generate-free-${index}`),
        name: 'jubian_storyboard', arguments: args })
      expect(result.isError).toBe(false)
    }
    expect(ran.get('jubian_storyboard')).toBe(2)
  })

  it('allows long slow narration in workshop writes', async () => {
    // A dispatched call carries no session cwd here, so the configured root is what
    // resolves the workshop-relative path the model wrote.
    const { ctx, ran } = await harness(['write'], { workspaceRoot: WORKSPACE })
    const result = await executeModelToolFixture(ctx, {
      signal,
      callId: ToolCallId('c3'),
      name: 'write',
      arguments: { file_path: 'short-drama/demo/prompts/01.txt', content: '【镜头1】\n时长：20秒\n旁白：他走了\n' },
    })
    expect(result.isError).toBe(false)
    expect(ran.get('write')).toBe(1)
  })

  it('leaves an unrelated tool untouched', async () => {
    const { ctx, ran } = await harness(['grep'])
    const result = await executeModelToolFixture(ctx, {
      signal,
      callId: ToolCallId('c4'),
      name: 'grep',
      arguments: { method: 'generate' },
    })
    expect(result.isError).toBe(false)
    expect(ran.get('grep')).toBe(1)
  })

  it('explains a retired MUSE tool name instead of returning a bare UNKNOWN_TOOL', async () => {
    const { ctx } = await harness([])
    const result = await executeModelToolFixture(ctx, {
      signal,
      callId: ToolCallId('c5'),
      name: 'timeline',
      arguments: {},
    })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('已下线的 MUSE 工具名')
  })

  it('refuses a paid asset creation while the project it names has no reconcile evidence', async () => {
    // The configured root stands in for the session cwd a dispatched call lacks;
    // `project_dir` is what binds the operation to one project.
    const { ctx, ran } = await harness(['jubian_video'], { workspaceRoot: WORKSPACE })
    const result = await executeModelToolFixture(ctx, {
      signal,
      callId: ToolCallId('c7'),
      name: 'jubian_video',
      arguments: {
        method: 'image_generate', idempotency_key: 'k', project_dir: join(WORKSPACE, 'short-drama', 'demo'),
      },
    })
    expect(result.isError).toBe(true)
    expect(ran.get('jubian_video')).toBeUndefined()
    expect(JSON.stringify(result.content)).toContain('drama_assets method=reconcile')
  })

  it('dispatches a paid asset creation when the workspace itself is the reconciled project', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'drama-gate-root-project-'))
    directories.push(workspace)
    await mkdir(join(workspace, '_probe'), { recursive: true })
    await writeFile(join(workspace, 'project_config.json'), JSON.stringify({ jubian_script_id: 42 }))
    await writeFile(join(workspace, '_probe', 'asset-reconcile.json'), JSON.stringify({
      script_id: 42,
      ran_at: new Date().toISOString(),
      blocking: [],
      ignored_without_note: [],
      ready: true,
    }))
    const { ctx, ran } = await harness(['jubian_video'], { workspaceRoot: workspace })
    const result = await executeModelToolFixture(ctx, {
      signal,
      callId: ToolCallId('root-project-image-generate'),
      name: 'jubian_video',
      arguments: { method: 'image_generate', script_id: 42, idempotency_key: 'k' },
    })
    expect(result.isError).toBe(false)
    expect(ran.get('jubian_video')).toBe(1)
  })

  it('refuses a paid asset creation that names no project at all', async () => {
    const { ctx, ran } = await harness(['jubian_video'], { workspaceRoot: WORKSPACE })
    const result = await executeModelToolFixture(ctx, {
      signal,
      callId: ToolCallId('c8'),
      name: 'jubian_video',
      arguments: { method: 'image_generate', idempotency_key: 'k' },
    })
    expect(result.isError).toBe(true)
    expect(ran.get('jubian_video')).toBeUndefined()
    expect(JSON.stringify(result.content)).toContain('门禁无法核对它引用的资产')
  })

  it('honors a switch, letting the same call through when the rule is off', async () => {
    const { ctx, ran } = await harness(['jubian_storyboard'], { idempotencyKey: false })
    const result = await executeModelToolFixture(ctx, {
      signal,
      callId: ToolCallId('c6'),
      name: 'jubian_storyboard',
      arguments: { method: 'save', idempotency_key: 'k' },
    })
    expect(result.isError).toBe(false)
    expect(ran.get('jubian_storyboard')).toBe(1)
  })
})

describe('config validation', () => {
  const BAD_CONFIGS: [string, Config][] = [
    ['a workshopDir with a separator', { workshopDir: join('a', 'b') }],
    ['an absolute workshopDir', { workshopDir: resolve('/drama') }],
    ['a blank workshopDir', { workshopDir: '   ' }],
    ['a parent workshopDir', { workshopDir: '..' }],
    ['a relative workspaceRoot', { workspaceRoot: join('relative', 'root') }],
    ['a relative projectRoot', { projectRoot: join('relative', 'root') }],
  ]

  it.each(BAD_CONFIGS)('rejects %s', async (_label, config) => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    await expect(ctx.plugin(DramaGate, config)).rejects.toThrow(/drama-gate:/)
  })

  it('accepts the shipped defaults and registers nothing model-facing', async () => {
    const { ctx } = await harness([])
    expect(ctx.tools.schemas()).toEqual([])
  })
})
