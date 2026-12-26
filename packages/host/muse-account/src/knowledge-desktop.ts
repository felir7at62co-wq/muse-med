/** Signed-in company reads. Only the console holds task releases, permissions and instruction bodies. */
import { createHash, type Hash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { agentCarrier, type Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-skill'
import { z } from 'zod'
import { MuseConsoleError, type MuseConsoleClient } from './console.ts'

const sha = z.string().regex(/^[a-f0-9]{64}$/u)
const link = z.object({
  target: z.string().min(1).max(500), source: z.string().min(1), path: z.string().min(1),
  id: z.string().regex(/^doc-[a-zA-Z0-9_-]+$/u).max(544), sha256: sha,
})
const resources = z.array(link).max(50)
const attachment = z.object({
  audience: z.literal('company'), readOnly: z.literal(true), id: z.string(), source: z.string(), sha256: sha,
  body: z.string(), more: z.number().int().nonnegative().nullable(), linkedDocs: resources,
  skillRelease: sha.optional(), taskBound: z.boolean().optional(),
  bodyChars: z.number().int().nonnegative(), bodySha256: sha, segmentSha256: sha,
})
const methods = 'company-methods'
const methodPrefix = methods + ':'
const searchAnswer = z.object({
  audience: z.literal('company'), taskBound: z.boolean(), skillRelease: sha,
  docs: z.array(z.object({ id: z.string(), source: z.string().optional(), path: z.string().optional(), sha256: sha.optional() })),
  docsNext: z.number().int().nonnegative().nullable(), docsSha256: sha.optional(),
  sources: z.array(z.object({ unavailable: z.boolean() })),
})

type ReferenceAccess = { start: number; verified: Set<string>; incoming: Set<string> }
type Boundary = {
  start: number
  active: boolean
  from?: { id: string; start: number; providers?: readonly string[] }
  companyMethods?: readonly string[]
  access?: ReferenceAccess
}

// Use only the canonical source/path encoding published by the console. Page access still requires a server lookup.
function methodPath(page: string): string | undefined {
  if (!/^doc-[A-Za-z0-9_-]{4,540}$/u.test(page)) return undefined
  const value = Buffer.from(page.slice(4), 'base64url').toString('utf8')
  if (!value.startsWith(methodPrefix) || Buffer.from(value).toString('base64url') !== page.slice(4)) return undefined
  return value.slice(methodPrefix.length)
}

/**
 * Derive the task reference shared by desktop knowledge and the Session's active skill loader.
 * @param session - Session identifier from the task projection.
 * @param start - First event of this task within that Session.
 * @returns The opaque reference used in signed-in company knowledge requests.
 */
export function taskId(session: string, start: number): string {
  return createHash('sha256').update(JSON.stringify(['muse-desktop', session, start])).digest('hex')
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

// The catalog hash includes frontmatter. The segment proof covers the returned text, cursor and
// ordered references, while bodySha256 identifies the exact complete text after removing frontmatter.
function verifiedSegment(data: Record<string, unknown>, release: string | undefined, task: string | undefined, from: number) {
  const parsed = attachment.safeParse(data)
  if (!parsed.success) throw new MuseConsoleError('invalid-response', 'knowledge_integrity')
  const page = parsed.data
  if (page.source === methods && (!release || page.skillRelease !== release || task !== undefined && page.taskBound !== true)) {
    throw new MuseConsoleError('conflict')
  }
  const end = from + page.body.length
  const proofs = page.linkedDocs.map(item => [item.target, item.id, item.source, item.path, item.sha256])
  const expected = digest(JSON.stringify([page.id, page.sha256, page.skillRelease ?? null, from, page.more, page.body, proofs]))
  if (!page.body.isWellFormed() || page.linkedDocs.some(item => item.source !== page.source)
    || page.segmentSha256 !== expected || end > page.bodyChars
    || (page.more === null ? end !== page.bodyChars : page.more !== end || end <= from || end === page.bodyChars)) {
    throw new MuseConsoleError('invalid-response', 'knowledge_integrity')
  }
  return page
}

/** One lookup is bound to a single saved login, task, and transport, including its continuation pages. */
export interface CompanyReader {
  readonly account: MuseConsoleClient
  readonly mcp: boolean
  readonly task?: string
  readonly resume?: string
}

/** Company resources returned by the current user's authorized reads. */
export type CompanyLink = z.infer<typeof link>
type Progress = { next: number; hash: Hash; total: number; digest: string }
type Resource = { link: CompanyLink; release: string | undefined; progress?: Progress; roots: Map<string, string> }
type References = { reader: CompanyReader; docs: Map<string, Resource> }
type CheckedReference = {
  answer: { version: 2; do: 'knowledge.read'; result: Record<string, unknown> }
  attachment?: { kind: 'company-skill-attachment'; release: string; taskStart: number; roots?: string[] }
}

/**
 * Read the loader's task boundary, including its actual activation limit, without an independent Session ledger.
 * @param ctx - Account Host owning task and account lifetimes.
 * @param client - Console login service with a fixed gateway origin.
 * @returns A reader shared by the native skill provider and the knowledge tool.
 */
export function desktopKnowledge(ctx: Context, client: MuseConsoleClient): DesktopKnowledge {
  client.protectDesktopMethods(page => methodPath(page) !== undefined)
  // A remembered id must never become the first read of a task whose binding disappeared.
  // Use the same verification that decides whether attachment text stays in the next request.
  let admitted = new WeakMap<object, ReferenceAccess>()
  const provider = 'company-knowledge'
  const roots = z.array(sha)
  ctx.on('skills/task-history', ({ scope, start, verified, messages }) => {
    const proofs = verified.flatMap(skill => skill.provider === provider ? roots.safeParse(skill.metadata?.knowledgeRoots).data ?? [] : [])
    // A fresh direct selection replaces its previous activation before the history check.
    const incoming = new Set(messages.flatMap(({ source }) =>
      source.kind === 'skill-invocation' && source.taskProvider === provider ? [source.name] : []))
    admitted.set(scope, { start, verified: new Set(proofs), incoming })
  })
  const bridge = new DesktopKnowledge(client, (agent) => {
    const task = ctx.bail(agentCarrier(agent), 'skills/task-boundary', { scope: agent, id: agent.id, provider })
    if (!task) return { start: 0, active: false }
    const access = admitted.get(agent)
    return { ...task, ...task.selection ? { companyMethods: task.selection.names } : {},
      ...access?.start === task.start ? { access } : {} }
  })
  ctx.on('muse-account/session-changed', () => {
    admitted = new WeakMap()
    bridge.clear()
  })
  return bridge
}

/** Sign-in-scoped capability discovery and per-Agent attachment references. Bodies always require a live read. */
export class DesktopKnowledge {
  private route: MuseConsoleClient | undefined
  private references = new WeakMap<Agent, References>()

  /**
   * @param client - Console authority for this Desktop profile.
   * @param boundary - First event of the active task, read from the Session projection.
   */
  constructor(private readonly client: MuseConsoleClient, private readonly boundary: (agent: Agent) => Boundary) {}

  /** Forget capability and document identifiers on login replacement and logout. */
  clear(): void {
    this.route = undefined
    this.references = new WeakMap()
  }

  /**
   * Keep a pending continuation distinct from a fresh task until its source is resolved.
   * @param agent - Session represented by the current catalog.
   * @returns The local catalog cache key, including any incoming transfer until the loader consumes it.
   */
  taskOf(agent: Agent): string {
    const { start, from } = this.boundary(agent)
    const target = taskId(agent.id, start)
    if (!from) return target
    return target + '/' + taskId(from.id, from.start) + (from.providers?.includes('company-knowledge') ? '/company' : '')
  }

  /**
   * Bind a paginated lookup before consulting the gateway. Logged-out clients make no network requests.
   * @param agent - Current task owner, absent for directory browsing outside a Session.
   * @param signal - Caller and provider lifetime.
   * @returns A login-bound MCP reader. An unsupported gateway cannot read a different edition.
   */
  async open(agent: Agent | undefined, signal: AbortSignal): Promise<CompanyReader> {
    const account = await this.client.forDesktop(signal)
    if (!this.route?.sameLogin(account) && !(await account.hasDesktopKnowledge())) {
      throw new MuseConsoleError('unavailable', 'knowledge_protocol')
    }
    this.route = account
    if (!agent) return { account, mcp: true }
    const { start, from } = this.boundary(agent)
    const task = taskId(agent.id, start)
    if (from) {
      const resume = taskId(from.id, from.start)
      const required = from.providers?.includes('company-knowledge')
      if (resume === task) {
        if (required) throw new MuseConsoleError('conflict')
        return { account, mcp: true, task }
      }
      // A carried local skill alone has no company binding. Only a prior company read requires a retained release.
      const origin = searchAnswer.parse(await account.knowledgeMcp('company_knowledge_search', {
        skills: true, source: methods, task_ref: resume, doc_from: 0,
      }))
      if (origin.sources.some(entry => entry.unavailable)) throw new MuseConsoleError('unavailable')
      if (origin.taskBound) return { account, mcp: true, task, resume }
      if (required) throw new MuseConsoleError('conflict')
    }
    return { account, mcp: true, task }
  }

  /**
   * Validate and collect reference metadata before publishing a complete instruction or reference page.
   * @param data - One structured knowledge result.
   * @param release - Required immutable release for company methods.
   * @param task - A task-bound read must confirm its release binding.
   * @param from - Requested UTF-16 offset into the instruction body.
   * @param prefix - Previously checked text for this method, before adding this slice.
   * @returns The authorized reference records for this slice.
   */
  links(data: Record<string, unknown>, release: string | undefined, task: string | undefined, from: number, prefix: string): CompanyLink[] {
    const page = verifiedSegment(data, release, task, from)
    if (prefix.length !== from || page.more === null && digest(prefix + page.body) !== page.bodySha256) {
      throw new MuseConsoleError('invalid-response', 'knowledge_integrity')
    }
    return page.linkedDocs
  }

  /**
   * Retain locators and in-progress hashes for one Agent and task. Every body requires a new authorized read.
   * @param agent - Task owner.
   * @param reader - Login which authorized these references.
   * @param links - Links verified by the console.
   * @param release - Release of the method containing these links.
   * @param parent - Verified method name, or its original link proofs for a nested page.
   * @returns Digests of the verified direct links that can retain attachment history.
   */
  remember(
    agent: Agent | undefined, reader: CompanyReader, links: readonly CompanyLink[], release?: string,
    parent?: string | ReadonlyMap<string, string>,
  ): string[] {
    if (!agent || !reader.mcp || !links.length) return []
    const previous = this.references.get(agent)
    const docs = previous && previous.reader.account.sameLogin(reader.account) && previous.reader.task === reader.task
      ? previous.docs : new Map<string, Resource>()
    const direct: string[] = []
    for (const child of links) {
      let resource = docs.get(child.id)
      if (!resource || resource.link.sha256 !== child.sha256 || resource.release !== release) {
        resource = { link: child, release, roots: new Map() }
        docs.set(child.id, resource)
      }
      // Keep every verified parent of a shared page. A name or a path alone cannot authorize it.
      if (typeof parent === 'string') {
        const proof = digest(JSON.stringify([release, child.id, child.sha256]))
        resource.roots.set(parent, proof)
        direct.push(proof)
      } else if (parent) for (const [name, proof] of parent) resource.roots.set(name, proof)
    }
    this.references.set(agent, { reader, docs })
    return direct
  }

  // A nested attachment may survive in the conversation after its in-memory locator has gone.
  // Find its exact digest under the saved task, never by looking up today's edition by filename alone.
  private async recoverReference(reader: CompanyReader, id: string, path: string): Promise<Resource> {
    const q = path.slice(-100)
    let release: string | undefined
    let version: string | undefined
    let offset = 0
    for (let n = 0; n < 20; n += 1) {
      const result = searchAnswer.parse(await reader.account.knowledgeMcp('company_knowledge_search', {
        source: methods, q, task_ref: reader.task, doc_from: offset,
        expected_release: release, expected_docs_sha256: version,
      }))
      if (!result.taskBound || result.sources.some(source => source.unavailable)
        || offset > 0 && (release !== result.skillRelease || version !== result.docsSha256)) {
        throw new MuseConsoleError('conflict')
      }
      const page = result.docs.find(entry => entry.id === id)
      if (page) {
        if (page.path !== path || page.source !== methods || !page.sha256) throw new MuseConsoleError('invalid-response')
        return { link: { id, path, target: path, source: methods, sha256: page.sha256 }, release: result.skillRelease, roots: new Map() }
      }
      if (result.docsNext === null) break
      if (!result.docsSha256 || result.docsNext <= offset) throw new MuseConsoleError('invalid-response')
      offset = result.docsNext
      release = result.skillRelease
      version = result.docsSha256
    }
    throw new MuseConsoleError('not-found', 'knowledge_task_document')
  }

  /**
   * Read one referenced page through the same task as its parent. Never retry a refused reference as an ordinary read.
   * @param agent - Calling agent.
   * @param page - Requested document id.
   * @param from - Offset returned by the preceding slice.
   * @param signal - Tool invocation lifetime.
   * @returns The checked answer and its optional task marker, or undefined for an ordinary knowledge page.
   */
  async reference(agent: Agent | undefined, page: string, from: number, signal: AbortSignal): Promise<CheckedReference | undefined> {
    const path = methodPath(page)
    if (!agent) {
      if (path !== undefined) throw new MuseConsoleError('conflict', 'knowledge_task_required')
      return undefined
    }
    const known = this.references.get(agent)
    let resource = known?.docs.get(page)
    if (!resource && path === undefined) return undefined
    const { companyMethods, access } = this.boundary(agent)
    const roots = resource?.roots
    if (companyMethods && !companyMethods.some((name) => {
      const proof = roots?.get(name)
      return proof && (access?.verified.has(proof) || access?.incoming.has(name))
    })) {
      throw new MuseConsoleError('conflict', 'knowledge_task_document')
    }
    const context = this.taskOf(agent)
    const reader = await this.open(agent, signal)
    if (resource && known && (!known.reader.account.sameLogin(reader.account) || reader.task !== known.reader.task
      || reader.resume && reader.resume !== known.reader.resume)) {
      throw new MuseConsoleError('conflict')
    }
    if (!resource) {
      if (!this.boundary(agent).active || !path || !reader.task || reader.resume) {
        throw new MuseConsoleError('conflict', 'knowledge_task_required')
      }
      resource = await this.recoverReference(reader, page, path)
    }
    const progress = from === 0 ? undefined : resource.progress
    if (from !== 0 && progress?.next !== from) throw new MuseConsoleError('invalid-response', 'knowledge_cursor')
    const value = await reader.account.knowledgeMcp('company_knowledge_read', {
      page, from, expected_sha256: resource.link.sha256,
      ...resource.release === undefined ? {} : { task_ref: reader.task, expected_release: resource.release },
    })
    if (context !== this.taskOf(agent)) throw new MuseConsoleError('conflict')
    const doc = verifiedSegment(value, resource.release, reader.task, from)
    if (doc.id !== page || doc.source !== resource.link.source || doc.sha256 !== resource.link.sha256
      || path !== undefined && (path !== resource.link.path || value.path !== path)
      || progress && (progress.total !== doc.bodyChars || progress.digest !== doc.bodySha256)) {
      throw new MuseConsoleError('invalid-response', 'knowledge_integrity')
    }
    // Copy before updating so a rejected slice cannot advance the cursor or spoil an accepted prefix.
    const hash = (progress?.hash.copy() ?? createHash('sha256')).update(doc.body)
    if (doc.more === null && hash.digest('hex') !== doc.bodySha256) {
      throw new MuseConsoleError('invalid-response', 'knowledge_integrity')
    }
    this.remember(agent, reader, [resource.link, ...doc.linkedDocs], resource.release, roots)
    const saved = this.references.get(agent)?.docs.get(page)
    if (saved) {
      if (doc.more === null) delete saved.progress
      else saved.progress = { next: doc.more, hash, total: doc.bodyChars, digest: doc.bodySha256 }
    }
    const answer = { version: 2, do: 'knowledge.read', result: value } as const
    // A replayed id or a method body is not an attachment. Mark only pages authenticated for this
    // exact task, after the endpoint, edition, cursor, bytes and declared links have all been checked.
    if (doc.source === methods && doc.taskBound === true && doc.skillRelease && reader.task
      && path !== undefined && /^methods\/[^/]+\/references\/[^/]+\.md$/u.test(path)) {
      return { answer, attachment: { kind: 'company-skill-attachment', release: doc.skillRelease, taskStart: this.boundary(agent).start,
        ...roots?.size ? { roots: [...new Set(roots.values())] } : {} } }
    }
    return { answer }
  }
}
