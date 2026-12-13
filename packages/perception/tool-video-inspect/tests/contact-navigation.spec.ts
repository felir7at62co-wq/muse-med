/** Loader-owned tool results reach a real AgentLoop through a deterministic, keyless adapter. */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { LlmAdapter, ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import * as Video from '../src/index.ts'
import * as SnapshotMedia from './snapshot-media.ts'
import { installReviewState, reviewsOf } from '../src/review-state.ts'

type Plan = { name: string; args: object }

class ScriptedAdapter extends LlmAdapter {
  plans: Plan[] = []
  requests: GenerateOptions[] = []

  override async resolveModel(provider: string, id: string) {
    return { provider, id, name: id, inputModalities: ['text', 'image'] as const }
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const plan = this.plans.shift()
    if (plan === undefined) {
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call',
      id: ToolCallId(`contact-navigation-${this.requests.length}`), name: plan.name, arguments: JSON.stringify(plan.args) } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}

const releases: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const release of releases.splice(0).reverse()) await release()
})

async function fixture(complete: boolean, contact = true, hideInspector = false, recording?: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-contact-navigation-')))
  releases.push(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  releases.push(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { tools: { mode: 'native' } })
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(WorkingDirectory)
  await ctx.plugin(LocalAttachmentStore, { dshHome: join(root, '.state') })
  await ctx.plugin(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: root })
  await ctx.plugin(SnapshotMedia)
  const media = vi.spyOn(ctx.subprocess, 'spawn')
  const config = Video.Config({ requireCompleteReview: complete, reviewContactSheets: contact,
    trustedEvidence: !complete, frameFormat: 'png', contactTileWidth: 160 })
  const configuration = join(root, 'cordis.yml')
  await writeFile(configuration, `- name: '@deepseek-ai/dsh-tool-video-inspect'\n  config: ${JSON.stringify(config)}\n`)
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.internal = {
    version: 'v2', loadCache: new Map(),
    register() { throw new Error('Unexpected Loader hooks') },
    getOrCreateModuleJob() { throw new Error('Unexpected Loader job') },
    resolveSync() { throw new Error('Unexpected Loader resolution') },
    load() { throw new Error('Unexpected Loader load') },
    async import(specifier: string) {
      if (specifier === '@deepseek-ai/dsh-tool-video-inspect') return Video
      throw new Error(`Unexpected Loader module: ${specifier}`)
    },
  }
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configuration).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  const adapter = new ScriptedAdapter()
  ctx.llm.registerAdapter(['contact-navigation'], adapter)
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId('contact-navigation'), { provider: 'contact-navigation', model: 'vision' }, { cwd: root })
  if (hideInspector) agent.ctx.tools.restrict({ deny: ['video_inspect'] })
  await writeFile(join(root, 'fixture.mp4'), 'T01/27 inert fixture marker; no real media.\n')
  const readReviews = await installReviewState(ctx)
  const run = async (...plans: Plan[]) => {
    adapter.plans = plans
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Return source overview facts.' }] }))
    await agent.whenIdle()
    const artifactRoot = process.env.T01_NAVIGATION_ARTIFACTS
    if (recording !== undefined && artifactRoot !== undefined) {
      await mkdir(artifactRoot, { recursive: true })
      await writeFile(join(artifactRoot, `${recording}.json`), JSON.stringify({
        header: agent.session.header, events: agent.session.snapshotEvents(),
        first_tools: adapter.requests[0]?.tools, final_tool_text: toolText(adapter.requests.at(-1)),
      }, null, 2) + '\n')
    }
    return agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  }
  const sheet: Plan = { name: 'video_contact_sheet', args: { file_path: 'fixture.mp4', columns: 1, rows: 1,
    tile_width: 160, start_seconds: 0, end_seconds: 1, timestamps_seconds: [0.5] } }
  return { ctx, root, agent, adapter, media, run, sheet, readReviews }
}

function toolText(request: GenerateOptions | undefined): string {
  return request?.messages.filter(message => message.role === 'tool')
    .flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n') ?? ''
}

const declaredMethods = z.object({ properties: z.object({ method: z.object({ enum: z.array(z.string()) }) }) })

it('reports available complete-review detail methods without offering legacy-only calls as the next step', async () => {
  const h = await fixture(true, true, false, 'complete-review')
  const results = await h.run(h.sheet)
  expect(results.at(-1)?.isError).toBe(false)
  const inspector = h.ctx.tools.get('video_inspect')
  expect(inspector).toBeDefined()
  const methods = declaredMethods.parse(inspector!.parameters).properties.method.enum
  expect(methods).toContain('scan')
  expect(methods).not.toContain('sample')
  const text = toolText(h.adapter.requests.at(-1))
  expect(text).not.toContain('Then use method=sample')
  expect(text).not.toContain('video_inspect strategy=scene_dialogue')
  expect(text).not.toContain('video_contact_sheet strategy=scene')
  expect(text).toContain('scan with timestamps_seconds')
  expect(text).toContain('next returns pending images')
  expect(text).toContain('overview indices are not review frame_ids')
  const first = results.at(-1)!.content.find(block => block.type === 'text')
  if (first?.type !== 'text') throw new Error('Missing overview result text')
  expect(JSON.parse(first.text.split('\n', 1)[0]!)).toMatchObject({ frame_count: 1, page_count: 1 })
  await expect(first.text.slice(first.text.indexOf('\n') + 1) + '\n')
    .toMatchFileSnapshot(join(import.meta.dirname, 'expected/contact-navigation.txt'))
  expect(reviewsOf(h.readReviews, h.agent.session)).toEqual({})
})

it('preserves legacy metadata and explicit sample calls and states their interval conditions', async () => {
  const h = await fixture(false)
  const results = await h.run(
    { name: 'video_inspect', args: { file_path: 'fixture.mp4', method: 'metadata' } },
    { name: 'video_inspect', args: { file_path: 'fixture.mp4', method: 'sample', start_seconds: 0, end_seconds: 1, timestamps_seconds: [0.5] } },
    h.sheet,
  )
  expect(results.map(result => result.isError)).toEqual([false, false, false])
  const methods = declaredMethods.parse(h.ctx.tools.get('video_inspect')!.parameters).properties.method.enum
  expect(methods).toEqual(['metadata', 'sample'])
  const text = results.at(-1)!.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  expect(text).toContain('legacy sample with timestamps_seconds inside start_seconds/end_seconds after any required metadata check')
  expect(text).not.toContain('Then use method=sample')
})

it('keeps timestamp readback useful when the initiating agent is not offered video_inspect', async () => {
  const h = await fixture(true, true, true)
  const results = await h.run(h.sheet)
  expect(results.at(-1)?.isError).toBe(false)
  expect(h.adapter.requests.every(request => !request.tools?.some(tool => tool.name === 'video_inspect'))).toBe(true)
  const text = toolText(h.adapter.requests.at(-1))
  expect(text).toContain('Where video_inspect is available, its declared methods')
  expect(text).toContain('Actual cell timestamps remain in manifest_path')
  expect(text).not.toContain('first obtain successful video_inspect')
  expect(results).toHaveLength(1)
})

it.each([
  { complete: true, method: 'sample' },
  { complete: false, method: 'scan' },
])('retains rejection of method=$method in complete=$complete', async ({ complete, method }) => {
  const h = await fixture(complete)
  const results = await h.run({ name: 'video_inspect', args: { file_path: 'fixture.mp4', method } })
  expect(results.at(-1)?.isError).toBe(true)
  expect(h.media).not.toHaveBeenCalled()
})

it('does not create a successful sheet result when complete-review sheets are not registered', async () => {
  const h = await fixture(true, false)
  expect(h.ctx.tools.get('video_contact_sheet')).toBeUndefined()
  const results = await h.run(h.sheet)
  expect(results.at(-1)?.isError).toBe(true)
  expect(h.media).not.toHaveBeenCalled()
  expect(toolText(h.adapter.requests.at(-1))).not.toContain('Actual cell timestamps remain in manifest_path')
})

it('preserves the complete-review guard against sparse overview strategies', async () => {
  const h = await fixture(true)
  const results = await h.run({ name: 'video_contact_sheet', args: { file_path: 'fixture.mp4', strategy: 'scene', frame_count: 1 } })
  expect(results.at(-1)?.isError).toBe(true)
  expect(toolText(h.adapter.requests.at(-1))).toContain('VIDEO_REVIEW_REQUIRED')
  expect(h.media).not.toHaveBeenCalled()
})
