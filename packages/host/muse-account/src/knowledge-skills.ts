/** Optional company Markdown skills supplied to the existing registry through the console's authorized knowledge reads. */
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { isSkillName, type SkillCandidate, type SkillDefinition } from '@deepseek-ai/dsh-skill'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { z } from 'zod'
import { callBotOf } from './call-labels.ts'
import { MuseConsoleError, type MuseConsoleClient } from './console.ts'

/** Deployment-owned bounds for the optional knowledge skill source. */
export interface KnowledgeSkillsConfig {
  /** Same-layer priority; project, custom and personal filesystem skills normally precede this source. */
  readonly rank: number
  /** Maximum console pages used by one complete directory or body read. */
  readonly maxPages: number
  /** Maximum complete instruction body; an over-limit body is never partially loaded. */
  readonly maxChars: number
  /** Deadline for each knowledge read, within the existing account request deadline. */
  readonly requestTimeoutMs: number
  /** Delay before retrying an unavailable source during ordinary preparation. */
  readonly retryMs: number
}

/** Optional source settings; no skill names, task keywords, or method bodies are configured here. */
export const KnowledgeSkillsConfig: Schema<Partial<KnowledgeSkillsConfig>, KnowledgeSkillsConfig> = Schema.object({
  rank: Schema.number().step(1).min(501).max(599).default(550),
  maxPages: Schema.number().step(1).min(1).max(100).default(20),
  maxChars: Schema.number().step(1).min(512).max(100_000).default(20_000),
  requestTimeoutMs: Schema.number().step(1).min(100).max(30_000).default(1000),
  retryMs: Schema.number().step(1).min(0).max(300_000).default(10_000),
})

const provider = 'company-knowledge'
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
  docsNext: z.number().int().nonnegative().nullable(), docsSha256: version,
  sources: z.array(z.object({ unavailable: z.boolean() })),
}) })
const bodyAnswer = z.object({ version: z.literal(2), do: z.literal('knowledge.read'), result: page.extend({
  audience: z.literal('company'), body: z.string(), more: z.number().int().nonnegative().nullable(),
}) })
const locator = z.object({ id: pageId, name: identifier, sha256: version })

/**
 * Register company-approved knowledge pages as an optional, on-demand native skill source.
 * @param ctx - Global account scope; registering nearer an Agent would change existing personal-name precedence.
 * @param client - The same authorized console client used by `muse_kb`.
 * @param config - Read bounds and priority resolved by the plugin schema.
 */
export function mountMuseKnowledgeSkills(ctx: Context, client: MuseConsoleClient, config: KnowledgeSkillsConfig): void {
  if (scopeOf(ctx) !== undefined) throw new TypeError('knowledgeSkills requires the global account scope to preserve personal skills')
  const fingerprints = new WeakMap<Agent, string>()
  let unavailableUntil = 0
  let status = ''
  const report = (code: string) => {
    if (code !== status && code !== 'ready') ctx.logger.warn(
      `company knowledge skills unavailable: ${code}; directory discarded, read it again after resolving the failure`,
    )
    status = code
  }
  const read = async (name: string, args: Record<string, unknown>, agent: Agent | undefined, signal: AbortSignal) =>
    client.ability(name, { ...args, audience: 'company' }, { bot: callBotOf(ctx, agent?.id) }, signal)
  const directory = async (agent: Agent | undefined, signal: AbortSignal): Promise<SkillCandidate[]> => {
    const found: z.infer<typeof page>[] = []
    let from = 0
    let catalogVersion: string | undefined
    for (let count = 0; count < config.maxPages; count += 1) {
      const result = directoryAnswer.parse(await read('knowledge.list', { skills: true, doc_from: from }, agent, signal)).result
      if (result.sources.some(source => source.unavailable)) throw new MuseConsoleError('unavailable')
      if (catalogVersion !== undefined && catalogVersion !== result.docsSha256) throw new MuseConsoleError('conflict')
      catalogVersion = result.docsSha256
      found.push(...result.docs)
      if (result.docsNext === null) {
        const counts = new Map<string, number>()
        for (const item of found) counts.set(item.skill, (counts.get(item.skill) ?? 0) + 1)
        if ([...counts.values()].some(count => count > 1)) throw new MuseConsoleError('invalid-response')
        return found.map(item => ({
          name: item.skill, description: `${item.title}（公司知识页 ${item.sha256.slice(0, 12)}）：${item.summary}`, source: 'company', provider,
          rank: config.rank, invocation: { modelInvocable: true, userInvocable: true },
          locator: { id: item.id, name: item.skill, sha256: item.sha256 },
          metadata: { knowledge: { id: item.id, sha256: item.sha256, updated: item.updated } },
        }))
      }
      if (result.docsNext <= from) throw new MuseConsoleError('invalid-response')
      from = result.docsNext
    }
    throw new MuseConsoleError('invalid-response')
  }
  const available = async (agent: Agent | undefined, signal: AbortSignal): Promise<SkillCandidate[]> => {
    if (Date.now() < unavailableUntil) return []
    try {
      const candidates = await directory(agent, AbortSignal.any([signal, AbortSignal.timeout(config.requestTimeoutMs)]))
      report('ready')
      return candidates
    } catch (error) {
      if (signal.aborted) throw signal.reason
      unavailableUntil = Date.now() + config.retryMs
      report(error instanceof MuseConsoleError ? error.code : 'unavailable')
      // This optional provider advertises only currently loadable methods. A failed source contributes none;
      // personal/local providers remain usable, and the next preparation retries after the bounded cooldown.
      return []
    }
  }
  ctx.skills.registerProvider((control) => {
    const signalFor = (signal?: AbortSignal) => AbortSignal.any([control.signal, ...signal === undefined ? [] : [signal]])
    const fingerprint = (candidates: readonly SkillCandidate[]) => JSON.stringify(candidates.map(item => [
      item.name, item.description, item.metadata,
    ]))
    const removePreparation = ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      const current = fingerprint(await available(agent, signalFor(signal)))
      const previous = fingerprints.get(agent)
      fingerprints.set(agent, current)
      if (previous !== undefined && previous !== current) control.invalidate()
      return next()
    })
    control.signal.addEventListener('abort', removePreparation, { once: true })
    return {
      name: provider,
      async list(options) {
        const agent = ctx.agents.currentInitiator()
        const candidates = await available(agent, signalFor(options.signal))
        if (agent !== undefined) fingerprints.set(agent, fingerprint(candidates))
        return candidates
      },
      async get(candidate, options): Promise<SkillDefinition | undefined> {
        const target = locator.parse(candidate.locator)
        const signal = signalFor(options.signal)
        const agent = ctx.agents.currentInitiator()
        let from = 0, text = ''
        try {
          for (let count = 0; count < config.maxPages; count += 1) {
            const result = bodyAnswer.parse(await read('knowledge.read', { page: target.id, from }, agent,
              AbortSignal.any([signal, AbortSignal.timeout(config.requestTimeoutMs)]))).result
            if (result.id !== target.id || result.skill !== target.name || result.sha256 !== target.sha256) {
              throw new MuseConsoleError('invalid-response')
            }
            text += result.body
            if (text.length > config.maxChars) throw new MuseConsoleError('invalid-response')
            if (result.more === null) {
              if (!text.trim()) throw new MuseConsoleError('invalid-response')
              return { ...candidate, content: text, resourceBase: { kind: 'opaque',
                description: `Company knowledge page ${result.id}; SHA-256 ${result.sha256}. Read related pages with muse_kb.` },
              metadata: { knowledge: { id: result.id, sha256: result.sha256, updated: result.updated } } }
            }
            if (result.more !== from + result.body.length || result.more <= from) throw new MuseConsoleError('invalid-response')
            from = result.more
          }
          throw new MuseConsoleError('invalid-response')
        } catch (error) {
          if (signal.aborted) throw signal.reason
          report(error instanceof MuseConsoleError ? error.code : 'unavailable')
          control.invalidate()
          return undefined
        }
      },
    }
  })
}
