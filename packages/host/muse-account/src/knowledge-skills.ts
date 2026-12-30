/** Optional company Markdown skills supplied to the existing registry through the console's authorized knowledge reads. */
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { isSkillName, type SkillCandidate, type SkillDefinition } from '@deepseek-ai/dsh-skill'
import { agentCarrier, type Agent } from '@deepseek-ai/dsh-agent'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { z } from 'zod'
import { callBotOf } from './call-labels.ts'
import { MuseConsoleError, type MuseConsoleClient } from './console.ts'
import { taskId, type CompanyLink, type CompanyReader, type DesktopKnowledge } from './knowledge-desktop.ts'
import { knowledgeFailure } from './knowledge-tool.ts'

/** Deployment-owned bounds for the optional knowledge skill source. */
export interface KnowledgeSkillsConfig {
  /** Use the desktop gateway's read-only knowledge tools with the current Muse sign-in. */
  readonly desktopMcp: boolean
  /** Same-layer priority; project, custom and personal filesystem skills normally precede this source. */
  readonly rank: number
  /** Exact published methods that take desktop priority over same-layer local names. Empty preserves normal ranks. */
  readonly preferredMethods: string[]
  /** Maximum console pages used by one complete directory or body read. */
  readonly maxPages: number
  /** Maximum complete instruction body; an over-limit body is never partially loaded. */
  readonly maxChars: number
  /** Deadline for each knowledge read, within the existing account request deadline. */
  readonly requestTimeoutMs: number
  /** Delay before retrying an unavailable source during ordinary preparation. */
  readonly retryMs: number
}

/** Optional source settings. Only the desktop profile chooses which published methods to prefer. */
export const KnowledgeSkillsConfig: Schema<Partial<KnowledgeSkillsConfig>, KnowledgeSkillsConfig> = Schema.object({
  desktopMcp: Schema.boolean().default(false),
  rank: Schema.number().step(1).min(501).max(599).default(550),
  preferredMethods: Schema.array(Schema.string().max(200).pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)).default([]),
  maxPages: Schema.number().step(1).min(1).max(100).default(20),
  maxChars: Schema.number().step(1).min(512).max(100_000).default(20_000),
  requestTimeoutMs: Schema.number().step(1).min(100).max(30_000).default(5000),
  retryMs: Schema.number().step(1).min(0).max(300_000).default(10_000),
})

const provider = 'company-knowledge'
// Lower ranks win within the Host layer. Explicitly scoped providers retain their own precedence.
const preferredMethodRank = 0
type KnowledgePageId = Branded<'MuseKnowledgePageId'>
const pageId = z.string().min(1).transform(brandString<KnowledgePageId>)
const identifier = z.string().min(1).max(200).refine(isSkillName)
const version = z.string().regex(/^[a-f0-9]{64}$/u)
const page = z.object({
  id: pageId, title: z.string(), source: z.string(), path: z.string(),
  summary: z.string().trim().min(1), skill: identifier, sha256: version, updated: z.string().nullable(),
})
const directoryAnswer = z.object({ version: z.literal(2), do: z.literal('knowledge.list'), result: z.object({
  audience: z.literal('company'), skillCatalog: z.literal(true), docs: z.array(page),
  skillRelease: version.optional(), taskBound: z.boolean().optional(),
  docsNext: z.number().int().nonnegative().nullable(), docsSha256: version, catalogEpoch: version.optional(),
  sources: z.array(z.object({ unavailable: z.boolean() })),
}) })
const bodyAnswer = z.object({ version: z.literal(2), do: z.literal('knowledge.read'), result: page.extend({
  audience: z.literal('company'), body: z.string(), more: z.number().int().nonnegative().nullable(),
}) })
const locator = z.object({
  id: pageId, name: identifier, sha256: version, source: z.string(), mcp: z.boolean(), release: version.optional(),
})
const originAnswer = z.object({
  audience: z.literal('company'), skillCatalog: z.literal(true), taskBound: z.boolean(), skillRelease: version,
  sources: z.array(z.object({ unavailable: z.boolean() })).min(1),
})

interface DirectoryOwner {
  readonly epoch: number
  readonly catalogEpoch: string | undefined
  readonly task: string | undefined
  readonly bound: boolean
  readonly account: MuseConsoleClient
}

interface PreparedDirectory {
  readonly epoch: number
  readonly items: SkillCandidate[]
  readonly signal: AbortSignal
  readonly task: string
  readonly limit: number
  readonly bodies: Map<string, { owner: DirectoryOwner; page: z.infer<typeof locator>; content: string; description: string }>
}

// Never reflect an exception, upstream response text, or a source Session identifier to a model.
function loadProblem(error: unknown): string {
  if (error instanceof MuseConsoleError && error.reason === 'knowledge_too_long') {
    return '公司技能正文超过本次可完整加载的长度。请核对长度限制，未加载截断的正文。'
  }
  if (error instanceof MuseConsoleError && error.reason === 'knowledge_page_limit') {
    return '公司知识的分页超过读取上限。请核对分页和版本，未使用不完整的内容。'
  }
  if (error instanceof z.ZodError) return knowledgeFailure(new MuseConsoleError('invalid-response')).guidance
  if (error instanceof DOMException && error.name === 'TimeoutError') return knowledgeFailure(new MuseConsoleError('timeout')).guidance
  return knowledgeFailure(error).guidance
}

/**
 * Register company-approved knowledge pages as an optional, on-demand native skill source.
 * @param ctx - Global account scope. Individual presets retain their scoped overrides.
 * @param client - The same authorized console client used by `muse_kb`.
 * @param config - Read bounds and priority resolved by the plugin schema.
 * @param desktop - Login-bound MCP and attachment resolver for the desktop account profile.
 */
export function mountMuseKnowledgeSkills(
  ctx: Context, client: MuseConsoleClient, config: KnowledgeSkillsConfig, desktop?: DesktopKnowledge,
): void {
  if (scopeOf(ctx) !== undefined) throw new TypeError('knowledgeSkills requires the global account scope to preserve personal skills')
  const preferred = new Set(desktop ? config.preferredMethods : [])
  let fingerprints = new WeakMap<Agent, string>()
  let generation = 0
  let unavailable = new WeakMap<Agent | MuseConsoleClient, number>()
  let problems = new WeakMap<object, { name?: string; guidance: string }>()
  const known = new WeakMap<object, { agent: Agent; epoch: number; task: string | undefined; names: Set<string> }>()
  const owners = new WeakMap<SkillCandidate, DirectoryOwner>()
  const taskOf = (agent: Agent | undefined) => agent && desktop?.taskOf(agent)
  const selectionOf = (agent: Agent | undefined) => desktop && agent && !callBotOf(ctx, agent.id)
    ? ctx.bail(agentCarrier(agent), 'skills/task-boundary', { scope: agent, id: agent.id, provider })?.selection : undefined
  let status = ''
  const report = (code: string) => {
    if (code !== status && code !== 'ready' && code !== 'sign-in-required') ctx.logger.warn(
      `company knowledge skills unavailable: ${code}; directory discarded, read it again after resolving the failure`,
    )
    status = code
  }
  // A Bot must retain its console label and exam restrictions. The desktop route is only for direct account reads.
  const open = async (agent: Agent | undefined, signal: AbortSignal): Promise<CompanyReader> => {
    if (desktop && !callBotOf(ctx, agent?.id)) return desktop.open(agent, signal)
    return { account: client, mcp: false }
  }
  const directory = async (agent: Agent | undefined, signal: AbortSignal): Promise<SkillCandidate[]> => {
    const epoch = generation
    const task = taskOf(agent)
    const reader = await open(agent, signal)
    const found: z.infer<typeof page>[] = []
    let from = 0
    let catalogVersion: string | undefined
    let catalogEpoch: string | undefined
    let release: string | undefined
    let bound: boolean | undefined
    for (let count = 0; count < config.maxPages; count += 1) {
      const args = { skills: true, doc_from: from }
      const input = reader.mcp
        ? { version: 2, do: 'knowledge.list', result: await reader.account.knowledgeMcp('company_knowledge_search', {
          ...args, task_ref: reader.task, expected_docs_sha256: catalogVersion, expected_release: release,
          ...reader.resume ? { resume_from_task: reader.resume } : {},
        }) }
        : await reader.account.ability('knowledge.list', { ...args, audience: 'company' }, { bot: callBotOf(ctx, agent?.id) }, signal)
      const result = directoryAnswer.parse(input).result
      if (result.sources.some(source => source.unavailable) || reader.mcp && !result.sources.length) throw new MuseConsoleError('unavailable')
      // Even an incomplete binding can identify a name collision. A name alone never grants a load.
      const step = agent && reader.task ? known.get(agent) : undefined
      if (step?.epoch === epoch) for (const item of result.docs) step.names.add(item.skill)
      if (reader.task && (result.skillRelease === undefined || result.taskBound === undefined)) throw new MuseConsoleError('invalid-response')
      // A new task binds on its first read. Never let a read silently recreate an existing binding.
      if (reader.task && !result.taskBound && selectionOf(agent)?.names.length) throw new MuseConsoleError('conflict')
      if (catalogVersion !== undefined && (catalogVersion !== result.docsSha256
        || catalogEpoch !== result.catalogEpoch || release !== result.skillRelease || bound !== result.taskBound)) {
        throw new MuseConsoleError('conflict')
      }
      release = result.skillRelease
      bound = result.taskBound
      catalogEpoch = result.catalogEpoch
      catalogVersion = result.docsSha256
      found.push(...result.docs)
      if (result.docsNext === null) {
        const counts = new Map<string, number>()
        for (const item of found) counts.set(item.skill, (counts.get(item.skill) ?? 0) + 1)
        if ([...counts.values()].some(count => count > 1)) throw new MuseConsoleError('invalid-response')
        if (epoch !== generation || task !== taskOf(agent)) throw new MuseConsoleError('conflict')
        // A same-name page from another source cannot stand in for a published method.
        const published = found.filter(item => !reader.mcp || !preferred.has(item.skill) || item.source === 'company-methods')
        const candidates: SkillCandidate[] = published.map((item) => {
          const edition = reader.mcp && item.source === 'company-methods' ? release : undefined
          if (reader.mcp && item.source === 'company-methods' && !edition) throw new MuseConsoleError('invalid-response')
          return {
            name: item.skill, description: `${edition ? '公司版本 ' + edition.slice(0, 12) + ' · ' : ''}${item.title}（公司知识页 ${item.sha256.slice(0, 12)}）：${item.summary}`,
            source: 'company', provider, rank: edition && preferred.has(item.skill) ? preferredMethodRank : config.rank,
            invocation: { modelInvocable: true, userInvocable: true },
            locator: { id: item.id, name: item.skill, sha256: item.sha256, source: item.source, mcp: reader.mcp, release: edition },
            metadata: { knowledge: { id: item.id, sha256: item.sha256, updated: item.updated, release: edition } },
          }
        })
        if (reader.mcp) {
          const owner = { account: reader.account, epoch, catalogEpoch, task, bound: bound === true }
          for (const candidate of candidates) owners.set(candidate, owner)
        }
        return candidates
      }
      if (result.docsNext <= from) throw new MuseConsoleError('invalid-response')
      from = result.docsNext
    }
    throw new MuseConsoleError('invalid-response', 'knowledge_page_limit')
  }
  const available = async (agent: Agent | undefined, signal: AbortSignal): Promise<SkillCandidate[]> => {
    if (Date.now() < (unavailable.get(agent ?? client) ?? 0)) return []
    const started = generation
    try {
      const candidates = await directory(agent, AbortSignal.any([signal, AbortSignal.timeout(config.requestTimeoutMs)]))
      if (started !== generation) return []
      if (agent && !problems.get(agent)?.name) problems.delete(agent)
      report('ready')
      return candidates
    } catch (error) {
      if (signal.aborted) throw signal.reason
      if (started !== generation) return []
      if (agent) problems.set(agent, { guidance: loadProblem(error) })
      if (!(error instanceof MuseConsoleError && error.code === 'sign-in-required')) {
        unavailable.set(agent ?? client, Date.now() + config.retryMs)
      }
      report(error instanceof MuseConsoleError ? error.code : 'unavailable')
      // This optional provider advertises only currently loadable methods. A failed source contributes none;
      // personal/local providers remain usable, and the next preparation retries after the bounded cooldown.
      return []
    }
  }
  ctx.skills.registerProvider((control) => {
    let prepared = new WeakMap<Agent, PreparedDirectory>()
    const reset = ctx.on('muse-account/session-changed', () => {
      generation += 1
      prepared = new WeakMap()
      fingerprints = new WeakMap()
      unavailable = new WeakMap()
      problems = new WeakMap()
      status = ''
      control.invalidate()
    })
    control.signal.addEventListener('abort', reset, { once: true })
    const signalFor = (signal?: AbortSignal) => AbortSignal.any([control.signal, ...signal === undefined ? [] : [signal]])
    const fingerprint = (candidates: readonly SkillCandidate[]) => JSON.stringify(candidates.map(item => [
      item.name, item.description, item.metadata, owners.get(item)?.bound,
    ]))
    // Login replacement may arrive after admission while the model is responding. Only a stale
    // step using company instructions needs this local denial, independent of preset tool rules.
    if (desktop) ctx.effect(() => ctx.tools.guard(({ agent }) => {
      if (!agent) return
      const step = known.get(agent)
      if (!step || step.epoch === generation || !selectionOf(agent)?.names.length) return
      return {
        reason: '本步使用的公司技能来自先前登录。本次操作未执行，请先核对当前账号和原任务权限。',
        info: { name: 'TaskSkillUnavailable', code: 'TASK_SKILL_UNAVAILABLE' },
      }
    }), 'muse-account: invalidate a company step on login replacement')
    const removeProblem = ctx.on('skills/load-problem', ({ scope, name, alternative }) => {
      const problem = problems.get(scope)
      if (alternative) {
        if (alternative.provider === provider || alternative.source === 'company' || !known.get(scope)?.names.has(name)) return
        return `[来源 ${alternative.source}，非公司版]`
      }
      return problem && (!problem.name || problem.name === name) ? problem.guidance : undefined
    })
    control.signal.addEventListener('abort', removeProblem, { once: true })
    const removeAccess = ctx.on('skills/task-access', ({ scope }) => {
      const agent = ctx.agents.currentInitiator() ?? known.get(scope)?.agent
      if (!desktop || !agent || agent !== scope || callBotOf(ctx, agent.id)) return
      const epoch = generation
      let owner: MuseConsoleClient | undefined
      // A page grants no access itself. Check each opaque source with the live login, including on selection.
      return async (from, signal) => {
        if (epoch !== generation) throw new MuseConsoleError('sign-in-required')
        if (from.providers && !from.providers.includes(provider)) return false
        const deadline = AbortSignal.any([signalFor(signal), AbortSignal.timeout(config.requestTimeoutMs)])
        const reader = await desktop.open(undefined, deadline)
        owner ??= reader.account
        if (epoch !== generation || !owner.sameLogin(reader.account)) throw new MuseConsoleError('sign-in-required')
        const origin = originAnswer.parse(await reader.account.knowledgeMcp('company_knowledge_search', {
          skills: true, source: 'company-methods', task_ref: taskId(from.id, from.start), doc_from: 0,
        }))
        deadline.throwIfAborted()
        if (epoch !== generation) throw new MuseConsoleError('sign-in-required')
        if (origin.sources.some(source => source.unavailable)) throw new MuseConsoleError('unavailable')
        return origin.taskBound
      }
    })
    control.signal.addEventListener('abort', removeAccess, { once: true })
    // A prepared directory and the registry's collected directory are independent caches. Authorize
    // both, even between model steps that share a signal. An older gateway may require a fresh list.
    const currentOwner = (owner: DirectoryOwner | undefined, agent: Agent | undefined, account: MuseConsoleClient) =>
      owner !== undefined && owner.epoch === generation && owner.task === taskOf(agent) && owner.account.sameLogin(account)
    const reusable = async (agent: Agent | undefined, candidates: readonly SkillCandidate[], signal: AbortSignal) => {
      if (!desktop || callBotOf(ctx, agent?.id)) return !candidates.some(item => owners.has(item))
      const owner = candidates[0] && owners.get(candidates[0])
      if (!owner || owner.epoch !== generation || owner.task !== taskOf(agent)) return false
      try {
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(config.requestTimeoutMs)])
        const account = await client.forDesktop(deadline)
        if (!currentOwner(owner, agent, account)) return false
        const valid = await account.revalidateKnowledgeMember(owner.catalogEpoch)
        deadline.throwIfAborted()
        return valid && currentOwner(owner, agent, account)
      } catch (error) {
        if (signal.aborted) throw signal.reason
        if (owner.epoch === generation) {
          if (agent) {
            prepared.delete(agent)
            problems.set(agent, { guidance: loadProblem(error) })
          }
          unavailable.set(agent ?? client, Date.now() + Math.max(1, config.retryMs))
          report(error instanceof MuseConsoleError ? error.code : 'unavailable')
        }
        return false
      }
    }
    const removePreparation = ctx.on('agent/pre-step', async ({ agent, signal, step }, next) => {
      const epoch = generation
      const task = desktop?.taskOf(agent)
      const earlier = prepared.get(agent)
      const selection = selectionOf(agent)
      const names = new Set(selection?.names)
      // A first offline step has no earlier directory from which to learn these collisions.
      if (task && !callBotOf(ctx, agent.id)) for (const name of preferred) names.add(name)
      // Keep just the collision hints during cooldown, never a rejected directory or body.
      const prior = known.get(agent)
      if (task && prior?.epoch === epoch && prior.task === task && problems.has(agent)) {
        for (const name of prior.names) names.add(name)
      }
      if (task && earlier?.task === task) for (const item of earlier.items) names.add(item.name)
      known.set(agent, { agent, epoch, task, names })
      // HEAD only proves membership. Recheck the page list and binding on every step using a selected edition.
      if (!selection?.names.length && step > 1 && earlier?.epoch === epoch && earlier.signal === signal && earlier.task === task
        && await reusable(agent, earlier.items, signalFor(signal))) return next()
      prepared.delete(agent)
      const items = await available(agent, signalFor(signal))
      if (epoch !== generation || task !== taskOf(agent)) return next()
      const current = fingerprint(items)
      const previous = fingerprints.get(agent)
      fingerprints.set(agent, current)
      if (task && items[0]) {
        const bodies: PreparedDirectory['bodies'] = new Map()
        const owner = owners.get(items[0])
        if (selection && owner?.bound && owner.catalogEpoch && earlier?.task === task) {
          for (const name of selection.names) {
            const body = earlier.bodies.get(name)
            if (body && body.owner.catalogEpoch === owner.catalogEpoch && currentOwner(body.owner, agent, owner.account)
              && items.some(item => item.name === name)) bodies.set(name, body)
          }
        }
        prepared.set(agent, { epoch, items, signal, task, limit: selection?.limit ?? 0, bodies })
      }
      if (previous !== undefined && previous !== current) control.invalidate()
      return next()
    })
    control.signal.addEventListener('abort', removePreparation, { once: true })
    return {
      name: provider,
      ...desktop ? { validateCache: (options, items) => reusable(ctx.agents.currentInitiator(), items, signalFor(options.signal)) } : {},
      async list(options) {
        const agent = ctx.agents.currentInitiator()
        const recent = agent && prepared.get(agent)
        if (agent && recent && recent.epoch === generation && recent.signal === options.signal && !recent.signal.aborted
          && recent.task === desktop?.taskOf(agent) && await reusable(agent, recent.items, signalFor(options.signal))) return recent.items
        const candidates = await available(agent, signalFor(options.signal))
        if (agent !== undefined) fingerprints.set(agent, fingerprint(candidates))
        return candidates
      },
      async get(candidate, options): Promise<SkillDefinition | undefined> {
        const target = locator.parse(candidate.locator)
        const signal = signalFor(options.signal)
        const agent = ctx.agents.currentInitiator()
        const epoch = generation
        const owner = owners.get(candidate)
        let from = 0, text = ''
        let proof: { chars: unknown; digest: unknown } | undefined
        try {
          const deadline = AbortSignal.any([signal, AbortSignal.timeout(config.requestTimeoutMs)])
          const reader = await open(agent, deadline)
          if (reader.mcp !== target.mcp || reader.mcp && !currentOwner(owner, agent, reader.account)) throw new MuseConsoleError('conflict')
          const recent = agent && prepared.get(agent)
          const reusableBody = recent && recent.limit && owner?.catalogEpoch && target.release && reader.task && !reader.resume
            && recent.task === reader.task && recent.epoch === epoch && !recent.signal.aborted
          const saved = reusableBody && owner.bound && recent.signal === options.signal && recent.bodies.get(target.name)
          if (saved && saved.page.id === target.id && saved.page.sha256 === target.sha256 && saved.page.release === target.release
            && saved.owner.catalogEpoch === owner.catalogEpoch && currentOwner(saved.owner, agent, reader.account)) {
            return { ...candidate, content: saved.content, resourceBase: { kind: 'opaque', description: saved.description } }
          }
          const links = new Map<string, CompanyLink>()
          for (let count = 0; count < config.maxPages; count += 1) {
            const args = { page: target.id, from }
            const remote = reader.mcp ? await reader.account.knowledgeMcp('company_knowledge_read', {
              ...args, expected_sha256: target.sha256, expected_skill: target.name,
              ...target.release ? { task_ref: reader.task, expected_release: target.release,
                ...reader.resume ? { resume_from_task: reader.resume } : {} } : {},
            }) : undefined
            const input = remote ? { version: 2, do: 'knowledge.read', result: remote }
              : await reader.account.ability('knowledge.read', { ...args, audience: 'company' }, { bot: callBotOf(ctx, agent?.id) }, deadline)
            const result = bodyAnswer.parse(input).result
            if (epoch !== generation || reader.mcp && !currentOwner(owner, agent, reader.account)
              || result.id !== target.id || result.skill !== target.name
              || result.source !== target.source || result.sha256 !== target.sha256) {
              throw new MuseConsoleError('invalid-response')
            }
            if (remote && desktop) {
              const references = desktop.links(remote, target.release, reader.task, from, text)
              proof ??= { chars: remote.bodyChars, digest: remote.bodySha256 }
              if (proof.chars !== remote.bodyChars || proof.digest !== remote.bodySha256) throw new MuseConsoleError('invalid-response')
              if (typeof proof.chars === 'number' && proof.chars > config.maxChars) {
                throw new MuseConsoleError('invalid-response', 'knowledge_too_long')
              }
              for (const link of references) {
                if (links.has(link.id) && links.get(link.id)?.sha256 !== link.sha256) throw new MuseConsoleError('conflict')
                links.set(link.id, link)
              }
            }
            text += result.body
            if (text.length > config.maxChars) throw new MuseConsoleError('invalid-response', 'knowledge_too_long')
            if (result.more === null) {
              if (!text.trim()) throw new MuseConsoleError('invalid-response')
              const files = [...links.values()]
              if (agent) problems.delete(agent)
              const roots = desktop?.remember(agent, reader, files, target.release, target.name)
              const edition = target.release ? ` Release ${target.release}.` : ''
              const refs = files.map(link => `\n${link.target} → muse_kb(do="read", page="${link.id}")`).join('')
              const description = `Company knowledge page ${result.id}; SHA-256 ${result.sha256}.${edition} Read related pages with muse_kb.${refs}`
              // The skill directory cannot prove access to individual attached pages. Reload linked methods.
              if (reusableBody && files.length === 0 && (recent.bodies.size < recent.limit || recent.bodies.has(target.name))) {
                recent.bodies.set(target.name, { owner, page: target, content: text, description })
              }
              return { ...candidate, content: text, resourceBase: { kind: 'opaque', description },
                ...roots?.length ? { metadata: { ...candidate.metadata, knowledgeRoots: roots } } : {} }
            }
            if (result.more !== from + result.body.length || result.more <= from) throw new MuseConsoleError('invalid-response')
            from = result.more
          }
          throw new MuseConsoleError('invalid-response', 'knowledge_page_limit')
        } catch (error) {
          if (signal.aborted) throw signal.reason
          if (generation !== epoch) return undefined
          if (agent) {
            prepared.delete(agent)
            problems.set(agent, { name: candidate.name, guidance: loadProblem(error) })
          }
          report(error instanceof MuseConsoleError ? error.code : 'unavailable')
          control.invalidate()
          return undefined
        }
      },
    }
  })
}
