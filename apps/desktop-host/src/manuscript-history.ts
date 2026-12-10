/**
 * One record of who wrote each line of a workspace's manuscripts. Every version keeps its full text, its author and
 * how it arrived; line attribution is recomputed from those versions. A renamed draft joins the manuscript it resembles,
 * and a line the user wrote stays theirs when it turns up in another file.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { diffArrays } from 'diff'
import { z } from 'zod'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

const authorSchema = z.strictObject({ kind: z.enum(['user', 'outside', 'muse', 'subtask']), name: z.string().optional() })

/** Who produced a version. `outside` is a change no tool of Muse's made, which is most likely the user's. */
export type ManuscriptAuthor = z.infer<typeof authorSchema>

const versionSchema = z.strictObject({
  n: z.number().int().min(1), path: z.string().min(1), text: z.string(), at: z.string(), by: authorSchema,
  how: z.enum(['written', 'delivered', 'returned', 'outside']),
  /** Text the user worked from when it is not the version before: only what differs from it counts as theirs. */
  base: z.string().optional(),
  /** When this version was last handed to the user. */
  delivered: z.string().optional(),
})

/** One version of a manuscript. */
export type ManuscriptHistoryVersion = z.infer<typeof versionSchema>

const chainSchema = z.strictObject({ id: z.string(), versions: z.array(versionSchema).min(1) })

/** One manuscript across every file name it has had. */
export type ManuscriptChain = z.infer<typeof chainSchema>

const indexSchema = z.strictObject({ version: z.literal(1), manuscripts: z.array(chainSchema),
  user_lines: z.array(z.strictObject({ key: z.string(), by: authorSchema, at: z.string() })) })
type Index = z.infer<typeof indexSchema>

const ledgerSchema = z.object({
  baselines: z.array(z.object({ path: z.string(), text: z.string() })),
  userEdits: z.record(z.string(), z.object({ lines: z.array(z.object({ text: z.string(), unconfirmed: z.boolean().optional() })) }))
    .optional(),
})

/** Application-owned limits of the record. */
export interface ManuscriptHistoryLimits {
  maxVersions: number
  maxLedgerBytes: number
  lockWaitMs: number
  /** Shortest wording that is remembered as the user's wherever it turns up. */
  userLineMinChars: number
  userLineMax: number
}

/** One non-blank line with its 1-based line number in the file. */
export interface ManuscriptLine {
  line: number
  text: string
}

/** A line with the author and version that first wrote its wording. */
export interface ManuscriptBlameLine extends ManuscriptLine {
  by: ManuscriptAuthor
  version: number
  at: string
}

/** One contiguous difference between two versions. */
export interface ManuscriptChange {
  /** Line of the newer version where the difference starts. */
  line: number
  before: { text: string; by: ManuscriptAuthor }[]
  after: { text: string; by: ManuscriptAuthor }[]
}

/** What to record about one version. */
export interface ManuscriptEntry {
  path: string
  text: string
  by: ManuscriptAuthor
  how: ManuscriptHistoryVersion['how']
  base?: string
  /** Manuscript to add to, when the caller knows it and neither the file name nor the text would show it. */
  manuscript?: string
  /** Record only when the file already belongs to a manuscript on record. */
  onlyKnown?: boolean
}

/** Share of lines two texts need in common to be versions of one manuscript. */
const SAME_MANUSCRIPT = 0.4
const SAME_MANUSCRIPT_LINES = 3

/** @param by - Author. @returns Whether the wording is the user's, so a rewrite of it is pointed out. */
export function isUsers(by: ManuscriptAuthor): boolean {
  return by.kind === 'user' || by.kind === 'outside'
}

/** @param by - Author. @returns How the author reads in a listing. */
export function authorLabel(by: ManuscriptAuthor): string {
  const name = by.name === undefined ? '' : `（${by.name}）`
  if (by.kind === 'user') return `用户${name}`
  if (by.kind === 'outside') return `用户${name}`
  return by.kind === 'muse' ? 'Muse' : `子任务${name}`
}

/** @param text - Line. @returns Its wording alone, so Markdown marks and spacing do not read as a rewrite. */
export function lineKey(text: string): string {
  return text.replace(/^\s*(?:[-+]\s+|[>#]+\s*)/u, '').replace(/[*_`\s]/gu, '')
}

/** @param text - Manuscript body. @returns Its non-blank lines with their line numbers. */
export function manuscriptLines(text: string): ManuscriptLine[] {
  return text.split('\n').map((raw, index) => ({ line: index + 1, text: raw.replace(/\r$/u, '') }))
    .filter(entry => lineKey(entry.text))
}

interface Span { oldStart: number; oldEnd: number; newStart: number; newEnd: number }

/** Lines of `after` that carry on from `before` (new index to old index), and the spans where they differ. */
function align(before: readonly ManuscriptLine[], after: readonly ManuscriptLine[]):
{ kept: Map<number, number>; spans: Span[] } {
  const kept = new Map<number, number>(), spans: Span[] = []
  let oldAt = 0, newAt = 0, open: Span | undefined
  for (const part of diffArrays(before.map(entry => lineKey(entry.text)), after.map(entry => lineKey(entry.text)))) {
    const length = part.value.length
    if (part.added || part.removed) {
      open ??= { oldStart: oldAt, oldEnd: oldAt, newStart: newAt, newEnd: newAt }
      if (part.removed) { oldAt += length; open.oldEnd = oldAt }
      else { newAt += length; open.newEnd = newAt }
      continue
    }
    if (open) spans.push(open)
    open = undefined
    for (let index = 0; index < length; index++) kept.set(newAt++, oldAt++)
  }
  if (open) spans.push(open)
  return { kept, spans }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function resemblance(left: string, right: string): number {
  const a = new Set(manuscriptLines(left).map(entry => lineKey(entry.text)))
  const b = new Set(manuscriptLines(right).map(entry => lineKey(entry.text)))
  let shared = 0
  for (const key of a) if (b.has(key)) shared++
  return shared < SAME_MANUSCRIPT_LINES ? 0 : shared / Math.max(a.size, b.size)
}

/** Workspace record under `.muse/revisions`. */
export class ManuscriptHistory {
  constructor(private readonly limits: ManuscriptHistoryLimits) {}

  /**
   * The record travels with the manuscript: a file under another workspace that has a record uses that one.
   * @param cwd - The caller's workspace.
   * @param path - A file, absolute or relative to the workspace.
   * @returns The folder whose record covers the file.
   */
  async root(cwd: string, path: string): Promise<string> {
    const workspace = await realpath(cwd)
    for (let at = dirname(resolve(workspace, path)); at !== workspace && at !== dirname(at); at = dirname(at)) {
      try {
        await stat(join(at, '.muse', 'revisions', 'index.json'))
        return at
      } catch (error) {
        // A folder that cannot be looked into holds no record this caller can use.
        if (!(error instanceof Error && 'code' in error)) throw error
      }
    }
    return workspace
  }

  /** @param cwd - Workspace. @returns The wording remembered as the user's, with who wrote it. */
  async userWording(cwd: string): Promise<Map<string, ManuscriptAuthor>> {
    const index = await this.index(await this.directory(cwd))
    return new Map(index.user_lines.map(known => [known.key, known.by]))
  }

  /**
   * @param cwd - Workspace.
   * @param chain - Manuscript.
   * @param text - A copy that came back from the user.
   * @returns The version handed to the user that the copy is closest to: what they worked from.
   */
  async given(cwd: string, chain: ManuscriptChain, text: string): Promise<ManuscriptHistoryVersion | undefined> {
    let best: { version: ManuscriptHistoryVersion; score: number } | undefined
    for (const version of chain.versions) {
      if (version.delivered === undefined) continue
      const score = resemblance(await this.text(cwd, version.text), text)
      if (!best || score >= best.score) best = { version, score }
    }
    return best?.version ?? chain.versions.at(-1)
  }

  /** @param cwd - Workspace. @param sha - Version text identity. @returns Where that version's full text is kept. */
  async textPath(cwd: string, sha: string): Promise<string> {
    return join(await this.directory(cwd), 'texts', `${sha}.txt`)
  }

  private async directory(cwd: string): Promise<string> {
    return join(await realpath(cwd), '.muse', 'revisions')
  }

  private async index(directory: string): Promise<Index> {
    const file = join(directory, 'index.json')
    try {
      if ((await stat(file)).size > this.limits.maxLedgerBytes) {
        throw Error(`MANUSCRIPT_HISTORY_SIZE: ${file} 超过 ${this.limits.maxLedgerBytes} 字节上限，未改写。`)
      }
      return indexSchema.parse(JSON.parse(await readFile(file, 'utf8')))
    } catch (error) {
      if (isMissing(error)) return this.fromLedger(directory)
      throw error
    }
  }

  /**
   * Start the record from the returned-draft ledger earlier versions kept: each delivered file becomes a manuscript,
   * and the lines it remembered as the user's stay theirs. The ledger itself is left where it is.
   */
  private async fromLedger(directory: string): Promise<Index> {
    const index: Index = { version: 1, manuscripts: [], user_lines: [] }
    let ledger: z.infer<typeof ledgerSchema>
    try {
      ledger = ledgerSchema.parse(JSON.parse(await readFile(join(directory, '..', 'manuscript-revisions', 'ledger.json'), 'utf8')))
    } catch (error) {
      // A damaged old ledger does not stop a new record; the file stays for a person to look at.
      if (isMissing(error) || error instanceof SyntaxError || error instanceof z.ZodError) return index
      throw error
    }
    const at = new Date().toISOString()
    for (const baseline of new Map(ledger.baselines.map(entry => [entry.path, entry])).values()) {
      const sha = digest(baseline.text)
      await writeFileAtomic(join(directory, 'texts', `${sha}.txt`), baseline.text, { mode: 0o600, dirMode: 0o700 })
      index.manuscripts.push({ id: `m${index.manuscripts.length + 1}`,
        versions: [{ n: 1, path: baseline.path, text: sha, at, by: { kind: 'muse' }, how: 'delivered', delivered: at }] })
    }
    const lines = Object.values(ledger.userEdits ?? {}).flatMap(record => record.lines)
    for (const line of lines.slice(-this.limits.userLineMax)) {
      index.user_lines.push({ key: lineKey(line.text), by: { kind: line.unconfirmed ? 'outside' : 'user' }, at })
    }
    if (index.manuscripts.length) {
      await writeFileAtomic(join(directory, 'index.json'), `${JSON.stringify(index)}\n`, { mode: 0o600, dirMode: 0o700 })
    }
    return index
  }

  /** @param cwd - Workspace. @param sha - Version text identity. @returns The stored text. */
  async text(cwd: string, sha: string): Promise<string> {
    return readFile(await this.textPath(cwd, sha), 'utf8')
  }

  /** The manuscript a path belongs to: one that has had that file name, else the one its text resembles most. */
  private async find(cwd: string, index: Index, path: string, text: string | undefined): Promise<ManuscriptChain | undefined> {
    const named = index.manuscripts.flatMap(chain => chain.versions.filter(version => version.path === path)
      .slice(-1).map(version => ({ chain, at: version.at })))
    named.sort((left, right) => right.at.localeCompare(left.at))
    if (named[0] || text === undefined) return named[0]?.chain
    let best: { chain: ManuscriptChain; score: number } | undefined
    for (const chain of index.manuscripts) {
      // A copy the user sends back may come from any draft they were handed, not only the latest.
      for (const version of chain.versions.filter((known, at) => known.delivered !== undefined || at === chain.versions.length - 1)) {
        const score = resemblance(await this.text(cwd, version.text), text)
        if (score >= SAME_MANUSCRIPT && score > (best?.score ?? 0)) best = { chain, score }
      }
    }
    return best?.chain
  }

  /**
   * @param cwd - Workspace.
   * @param path - Canonical file path.
   * @param text - The file's current text, used when its name is new.
   * @returns The manuscript on record for the file, if any.
   */
  async manuscript(cwd: string, path: string, text?: string): Promise<ManuscriptChain | undefined> {
    return this.find(cwd, await this.index(await this.directory(cwd)), path, text)
  }

  /**
   * @param cwd - Workspace.
   * @returns Every file name on record with the identity of the text last recorded under it.
   */
  async files(cwd: string): Promise<Map<string, string>> {
    const index = await this.index(await this.directory(cwd))
    const latest = new Map<string, { text: string; at: string }>()
    for (const chain of index.manuscripts) {
      for (const version of chain.versions) {
        const known = latest.get(version.path)
        if (!known || known.at <= version.at) latest.set(version.path, { text: version.text, at: version.at })
      }
    }
    return new Map([...latest].map(([path, entry]) => [path, entry.text]))
  }

  /**
   * Add a version. Text already recorded as the latest under that file name adds nothing, except that a return by the
   * user of a text Muse produced records their acceptance, and a delivery marks that version as handed over.
   * @param cwd - Workspace.
   * @param entry - The version.
   * @returns The manuscript with its head and whether a version was added, or undefined when `onlyKnown` skipped it.
   */
  async record(cwd: string, entry: ManuscriptEntry):
  Promise<{ chain: ManuscriptChain; head: ManuscriptHistoryVersion; added: boolean } | undefined> {
    const directory = await this.directory(cwd)
    await mkdir(join(directory, 'texts'), { recursive: true, mode: 0o700 })
    const file = join(directory, 'index.json')
    return withFileLock(file, async () => {
      const index = await this.index(directory)
      let chain = index.manuscripts.find(known => known.id === entry.manuscript)
        ?? await this.find(cwd, index, entry.path, entry.text)
      if (!chain && entry.onlyKnown) return undefined
      const previous = chain?.versions.at(-1)
      const sha = digest(entry.text), at = new Date().toISOString()
      const accepted = entry.how === 'returned' && previous !== undefined && !isUsers(previous.by)
      const named = chain?.versions.findLast(version => version.path === entry.path)
      if (chain && previous && named?.text === sha && !accepted) {
        if (entry.how === 'delivered') {
          named.delivered = at
          await writeFileAtomic(file, `${JSON.stringify(index)}\n`, { mode: 0o600, dirMode: 0o700 })
        }
        return { chain, head: previous, added: false }
      }
      await writeFileAtomic(join(directory, 'texts', `${sha}.txt`), entry.text, { mode: 0o600 })
      let base: string | undefined
      if (entry.base !== undefined) {
        base = digest(entry.base)
        await writeFileAtomic(join(directory, 'texts', `${base}.txt`), entry.base, { mode: 0o600 })
      }
      const head: ManuscriptHistoryVersion = { n: (previous?.n ?? 0) + 1, path: entry.path, text: sha, at, by: entry.by,
        how: entry.how, ...base === undefined ? {} : { base }, ...entry.how === 'delivered' ? { delivered: at } : {} }
      if (chain) chain.versions.push(head)
      else {
        chain = { id: `m${index.manuscripts.length + 1}`, versions: [head] }
        index.manuscripts.push(chain)
      }
      // A draft the user brought is theirs through its own versions; only what they change is remembered across files,
      // so a whole script does not crowd their edits out of that memory.
      if (isUsers(entry.by) && (previous !== undefined || entry.base !== undefined)) {
        const before = entry.base ?? (previous ? await this.text(cwd, previous.text) : '')
        const old = new Set(manuscriptLines(before).map(line => lineKey(line.text)))
        for (const line of manuscriptLines(entry.text)) {
          const key = lineKey(line.text)
          if (key.length < this.limits.userLineMinChars || old.has(key) || index.user_lines.some(known => known.key === key)) continue
          index.user_lines.push({ key, by: entry.by, at })
        }
        index.user_lines.splice(0, Math.max(0, index.user_lines.length - this.limits.userLineMax))
      }
      // Over the limit, the oldest of Muse's own intermediate versions go; the first, the head and the user's stay.
      while (chain.versions.length > this.limits.maxVersions) {
        const spare = chain.versions.findIndex((version, at) => at > 0 && at < chain.versions.length - 1 && !isUsers(version.by))
        if (spare < 0) break
        chain.versions.splice(spare, 1)
      }
      await writeFileAtomic(file, `${JSON.stringify(index)}\n`, { mode: 0o600, dirMode: 0o700 })
      return { chain, head, added: true }
    }, { waitMs: this.limits.lockWaitMs })
  }

  /**
   * @param cwd - Workspace.
   * @param chain - Manuscript.
   * @param upto - Last version number to include; the head when omitted.
   * @returns Every non-blank line of that version with who wrote it.
   */
  async blame(cwd: string, chain: ManuscriptChain, upto?: number): Promise<ManuscriptBlameLine[]> {
    const index = await this.index(await this.directory(cwd))
    const users = new Map(index.user_lines.map(known => [known.key, known]))
    let lines: ManuscriptBlameLine[] = []
    for (const version of chain.versions) {
      if (upto !== undefined && version.n > upto) break
      const next = manuscriptLines(await this.text(cwd, version.text))
      const { kept } = align(lines, next)
      const untouched = version.base === undefined ? undefined : align(manuscriptLines(await this.text(cwd, version.base)), next).kept
      lines = next.map((line, at) => {
        const from = kept.get(at)
        const old = from === undefined ? undefined : lines[from]
        if (old) return { ...line, by: old.by, version: old.version, at: old.at }
        const carried = untouched?.has(at) === true
        const remembered = users.get(lineKey(line.text))
        if (remembered && (carried || !isUsers(version.by)) && remembered.at <= version.at) {
          return { ...line, by: remembered.by, version: version.n, at: remembered.at }
        }
        return { ...line, by: carried ? { kind: 'muse' as const } : version.by, version: version.n, at: version.at }
      })
    }
    return lines
  }

  /**
   * @param cwd - Workspace.
   * @param chain - Manuscript.
   * @param from - Older version number.
   * @param to - Newer version number; the head when omitted.
   * @returns The differences between them, with who wrote each side.
   */
  async changes(cwd: string, chain: ManuscriptChain, from: number, to?: number): Promise<ManuscriptChange[]> {
    const before = await this.blame(cwd, chain, from), after = await this.blame(cwd, chain, to)
    const side = (line: ManuscriptBlameLine) => ({ text: line.text, by: line.by })
    return align(before, after).spans.map(span => ({ line: after[span.newStart]?.line ?? (after.at(-1)?.line ?? 0) + 1,
      before: before.slice(span.oldStart, span.oldEnd).map(side), after: after.slice(span.newStart, span.newEnd).map(side) }))
  }

  /**
   * @param cwd - Workspace.
   * @param chain - Manuscript.
   * @returns Where the user's wording has been changed since the last version they had a hand in.
   */
  async rewritten(cwd: string, chain: ManuscriptChain): Promise<ManuscriptChange[]> {
    const since = lastUsers(chain)?.n ?? chain.versions[0]?.n ?? 1
    return (await this.changes(cwd, chain, since)).filter(change => change.before.some(line => isUsers(line.by)))
  }
}

/** The latest version the user had a hand in. */
function lastUsers(chain: ManuscriptChain): ManuscriptHistoryVersion | undefined {
  for (let at = chain.versions.length - 1; at >= 0; at--) {
    const version = chain.versions[at]
    if (version && isUsers(version.by)) return version
  }
  return undefined
}
