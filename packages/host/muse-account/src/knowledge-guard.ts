/**
 * The cloud Muse's write check for its knowledge base (`knowledgeGuard`): `write`, `edit` and `apply_patch` into the
 * configured root are refused when the lines they add repeat a held exam original or name a held exam drama, as the
 * console's 考题 fingerprint file describes them (services/muse-console/exam-guard.mjs). The model is told only
 * {@link GUARD_REFUSAL}; which entry the text hit goes to the Host log, which Bots do not read.
 *
 * {@link createExamTextCheck} reads the file, again whenever it changes, and checks any text against it; every write path
 * of one Host shares that one check. A missing, unreadable or invalid file holds nothing and is logged once per change of
 * its state: the knowledge base's git hooks (deploy/cloud-muse/kb-guard) and root's nightly check stay behind it.
 * Shell commands are not checked here; the git hooks check what they commit.
 * @module
 */

import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { applyHunks, parsePatch } from '@deepseek-ai/dsh-fs-patch'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'

/** What the model is told when a write is refused: no drama, entry or reason. */
export const GUARD_REFUSAL = '这段内容不能写进知识库，请换个写法'

/** Where the guard applies and which fingerprint file it reads; both absolute. */
export interface KnowledgeGuardConfig {
  /** The knowledge base folder; writes below it are checked. */
  readonly root: string
  /** The console's `MUSE_CONSOLE_EXAM_GUARD_FILE`. */
  readonly fingerprints: string
}

/** One way a text reaches a held entry. */
export interface GuardHit {
  /** The console's exam entry id. */
  readonly entry: number
  /** `text`: pieces of an original in a row; `name`: a drama name; `id`: a 剧壳 or work id. */
  readonly kind: 'text' | 'name' | 'id'
  /** Pieces in a row for `text`, the folded name's length for `name`, 1 for `id`. */
  readonly size: number
}

const BASE64 = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/u)
const DOCUMENT = z.object({
  version: z.literal(1),
  salt: BASE64,
  gram: z.number().int().min(1).max(64),
  run: z.number().int().min(1).max(100),
  entries: z.array(z.object({
    id: z.number().int().positive(),
    texts: z.array(BASE64),
    names: z.record(z.string().regex(/^[1-9]\d{0,2}$/u), z.array(BASE64)),
    ids: z.array(BASE64),
  })),
})
const HASH_BYTES = 8
// Places one piece is remembered at; a piece repeated more often says little about which original a run is from.
const PLACES = 16

/**
 * Fold a text as the console folds it (exam-guard.mjs `guardFold`): NFKC, without whitespace, punctuation or symbols,
 * lower case.
 * @param text - text to fold.
 * @returns the folded text.
 */
export function guardFold(text: string): string {
  return text.normalize('NFKC').replace(/\s|[\x1c-\x1f\x85\p{P}\p{S}]/gu, '').toLowerCase()
}

/**
 * The fingerprints of one file, ready to check texts against.
 */
export class ExamGuard {
  readonly #salt: Buffer
  readonly #gram: number
  readonly #run: number
  // Piece hash → [entry, script, piece] places.
  readonly #pieces = new Map<string, Array<[number, number, number]>>()
  // Folded name length → name hash → entry.
  readonly #names = new Map<number, Map<string, number>>()
  readonly #ids = new Map<string, number>()

  /**
   * @param json - the file's text.
   * @throws Error when it is not a version 1 fingerprint document.
   */
  constructor(json: string) {
    const document = DOCUMENT.parse(JSON.parse(json))
    this.#salt = Buffer.from(document.salt, 'base64')
    this.#gram = document.gram
    this.#run = document.run
    document.entries.forEach(({ id, texts, names, ids }) => {
      texts.forEach((text, script) => {
        const bytes = Buffer.from(text, 'base64')
        for (let piece = 0; (piece + 1) * HASH_BYTES <= bytes.length; piece++) {
          const key = bytes.toString('latin1', piece * HASH_BYTES, (piece + 1) * HASH_BYTES)
          const places = this.#pieces.get(key)
          if (places === undefined) this.#pieces.set(key, [[id, script, piece]])
          else if (places.length < PLACES) places.push([id, script, piece])
        }
      })
      for (const [length, hashes] of Object.entries(names)) {
        const byHash = this.#names.get(Number(length)) ?? new Map<string, number>()
        for (const hash of hashes) byHash.set(Buffer.from(hash, 'base64').toString('latin1'), id)
        this.#names.set(Number(length), byHash)
      }
      for (const hash of ids) this.#ids.set(Buffer.from(hash, 'base64').toString('latin1'), id)
    })
  }

  #hash(value: string): string {
    return createHash('sha256').update(this.#salt).update(value, 'utf8').digest().toString('latin1', 0, HASH_BYTES)
  }

  /**
   * Every held entry a text reaches, at most one hit per entry and kind, the longest run for `text`.
   * @param text - the text to check.
   * @returns hits, empty when the text may be written.
   */
  check(text: string): GuardHit[] {
    const hits = new Map<string, GuardHit>()
    const hit = (found: GuardHit) => {
      const key = `${found.entry}:${found.kind}`
      if ((hits.get(key)?.size ?? 0) < found.size) hits.set(key, found)
    }
    const points = Array.from(guardFold(text))
    if (this.#pieces.size > 0) {
      // A diagonal is one alignment of the text with one script; RUN pieces GRAM apart on it are a refused run.
      const diagonals = new Map<string, { at: number; count: number }>()
      for (let at = 0; at + this.#gram <= points.length; at++) {
        for (const [entry, script, piece] of this.#pieces.get(this.#hash(points.slice(at, at + this.#gram).join(''))) ?? []) {
          const key = `${entry}:${script}:${at - piece * this.#gram}`
          const before = diagonals.get(key)
          const count = before !== undefined && before.at === at - this.#gram ? before.count + 1 : 1
          diagonals.set(key, { at, count })
          if (count >= this.#run) hit({ entry, kind: 'text', size: count })
        }
      }
    }
    for (const [length, byHash] of this.#names) {
      for (let at = 0; at + length <= points.length; at++) {
        const entry = byHash.get(this.#hash(points.slice(at, at + length).join('')))
        if (entry !== undefined) hit({ entry, kind: 'name', size: length })
      }
    }
    for (const value of idCandidates(text)) {
      const entry = this.#ids.get(this.#hash(value))
      if (entry !== undefined) hit({ entry, kind: 'id', size: 1 })
    }
    return [...hits.values()]
  }
}

// A word of letters, digits, `_` and `-`, its ends trimmed of `_` and `-`, and each of its parts between them.
function wordForms(word: string): string[] {
  const trimmed = word.replace(/^[-_]+|[-_]+$/gu, '')
  return trimmed === '' ? [] : [trimmed, ...trimmed.split(/[-_]+/u)]
}

/**
 * The id values a text may name, as the fingerprint file hashes them: `shell:<id>` for a word after 「剧壳」 (leading zeros
 * dropped too) or on a line that says `shell` or `shells`, and `work:<id>` for every word.
 * @param text - the text, unfolded.
 * @returns candidate values, without repeats.
 */
export function idCandidates(text: string): string[] {
  const plain = text.normalize('NFKC')
  const out = new Set<string>()
  const shell = (word: string) => {
    for (const form of wordForms(word)) { out.add(`shell:${form}`); out.add(`shell:${form.replace(/^0+(?=.)/u, '')}`) }
  }
  for (const [word] of plain.matchAll(/[0-9A-Za-z_-]+/gu)) for (const form of wordForms(word)) out.add(`work:${form}`)
  for (const [, word = ''] of plain.matchAll(/剧壳\s*[-—]?\s*([0-9A-Za-z_-]+)/gu)) shell(word)
  for (const line of plain.split('\n')) {
    if (/shells?(?![0-9a-z_])/iu.test(line)) for (const [word] of line.matchAll(/[0-9A-Za-z_-]+/gu)) shell(word)
  }
  return [...out]
}

/**
 * The lines `after` adds to `before`: each line of `after` that `before` does not hold as many times, in order, joined by
 * line breaks. Text already there before an exam is not the writer's to answer for.
 * @param before - the file's text before the write; empty for a new file.
 * @param after - its text after.
 * @returns the added lines.
 */
export function addedLines(before: string, after: string): string {
  const left = new Map<string, number>()
  for (const line of before.replace(/\r\n?/gu, '\n').split('\n')) left.set(line, (left.get(line) ?? 0) + 1)
  const added: string[] = []
  for (const line of after.replace(/\r\n?/gu, '\n').split('\n')) {
    const count = left.get(line) ?? 0
    if (count > 0) left.set(line, count - 1)
    else added.push(line)
  }
  return added.join('\n')
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    // A missing or unreadable file: a new file, or a write the tool itself refuses.
    return undefined
  }
}

// The path with every symbolic link in its existing part resolved.
function realPath(path: string): string {
  const rest: string[] = []
  let head = path
  for (;;) {
    try {
      return join(realpathSync(head), ...rest)
    } catch {
      // This part does not exist yet; resolve its parent.
      const parent = dirname(head)
      if (parent === head) return path
      rest.unshift(basename(head))
      head = parent
    }
  }
}

/** One file a call would change: where, and its text before and after. */
interface Change { readonly path: string; readonly before: string; readonly after: string }

/**
 * The files a `write`, `edit` or `apply_patch` call would change, with their text before and after; none for another
 * tool or a call the tool itself would refuse.
 * @param name - the tool name.
 * @param args - its parsed arguments.
 * @param cwd - the Session's working directory, against which relative paths resolve.
 * @returns the changes.
 */
export function callChanges(name: string, args: Record<string, unknown>, cwd: string): Change[] {
  const at = (path: string) => resolve(cwd, path)
  if (name === 'write' && typeof args['file_path'] === 'string' && typeof args['content'] === 'string') {
    const path = at(args['file_path'])
    return [{ path, before: readText(path) ?? '', after: args['content'] }]
  }
  if (name === 'edit' && typeof args['file_path'] === 'string' && typeof args['old_string'] === 'string' && typeof args['new_string'] === 'string') {
    const path = at(args['file_path'])
    const before = readText(path)
    const [old, next] = [args['old_string'], args['new_string']]
    if (before === undefined || old === '' || !before.includes(old)) return []
    const after = args['replace_all'] === true ? before.split(old).join(next) : before.replace(old, () => next)
    return [{ path, before, after }]
  }
  if (name === 'apply_patch' && typeof args['input'] === 'string') {
    let operations: ReturnType<typeof parsePatch>
    try {
      operations = parsePatch(args['input'])
    } catch {
      // The tool refuses a patch it cannot parse, and changes nothing.
      return []
    }
    return operations.flatMap((operation): Change[] => {
      if (operation.kind === 'add') return [{ path: at(operation.path), before: readText(at(operation.path)) ?? '', after: operation.content }]
      if (operation.kind === 'delete') return []
      const source = readText(at(operation.path))
      if (source === undefined) return []
      const applied = applyHunks(source.replace(/\r\n?/gu, '\n'), operation.hunks)
      if (!applied.ok) return []
      const path = at(operation.moveTo ?? operation.path)
      return [{ path, before: operation.moveTo === undefined ? source : readText(path) ?? '', after: applied.after }]
    })
  }
  return []
}

/**
 * Check one text against the held exam fingerprints. A hit is logged with `where`, never with the text.
 * @param text - the text as it would be written or sent.
 * @param where - what the text is, for the log line only: a tool and path, or a file name.
 * @returns every held entry the text reaches; empty when it may go on, also while the fingerprint file is missing,
 *  unreadable or invalid.
 */
export type ExamTextCheck = (text: string, where?: string) => readonly GuardHit[]

/**
 * The fingerprint check of one Host, shared by every path that checks what a Bot writes or sends: the file is read on
 * first use and again whenever its inode, size or modification time changes. A file that cannot be used holds nothing
 * and is logged once per change of its state.
 * @param ctx - Host context, for the log.
 * @param fingerprints - the console's `MUSE_CONSOLE_EXAM_GUARD_FILE`.
 * @returns the check.
 * @throws Error at load when `fingerprints` is not absolute.
 */
export function createExamTextCheck(ctx: Context, fingerprints: string): ExamTextCheck {
  if (!isAbsolute(fingerprints)) throw new Error('muse-account: knowledgeGuard fingerprints must be an absolute path')
  let loaded: { state: string; guard: ExamGuard | undefined } | undefined
  const current = (): ExamGuard | undefined => {
    let state: string
    try {
      const stat = statSync(fingerprints)
      state = `${stat.ino}:${stat.size}:${stat.mtimeMs}`
    } catch (error) {
      state = `missing:${(error as NodeJS.ErrnoException).code ?? 'unknown'}`
    }
    if (loaded?.state === state) return loaded.guard
    let guard: ExamGuard | undefined
    try {
      guard = new ExamGuard(readFileSync(fingerprints, 'utf8'))
    } catch (error) {
      ctx.logger.warn(`exam guard: the fingerprint file ${fingerprints} cannot be used (${error instanceof Error ? error.name : 'unknown'}); texts are not checked`)
    }
    loaded = { state, guard }
    return guard
  }
  return (text, where) => {
    const hits = current()?.check(text) ?? []
    if (hits.length > 0) ctx.logger.info(`exam guard held a text: ${JSON.stringify({ where: where ?? null, hits })}`)
    return hits
  }
}

/**
 * Refuse a file-tool call whose added lines inside `root` reach a held exam entry.
 * @param ctx - Host context; the listener is disposed with it.
 * @param root - the knowledge base folder.
 * @param check - the Host's {@link createExamTextCheck}.
 * @throws Error at load when `root` is not absolute.
 */
export function mountKnowledgeGuard(ctx: Context, root: string, check: ExamTextCheck): void {
  if (!isAbsolute(root)) throw new Error('muse-account: knowledgeGuard root must be an absolute path')
  ctx.on('tools/pre-execute', async (exec: ToolExecution, next): Promise<PreToolDecision> => {
    const changes = callChanges(exec.name, exec.arguments as Record<string, unknown>, exec.agent?.session.header.cwd ?? process.cwd())
    if (changes.length === 0) return await next()
    const base = realPath(root)
    for (const change of changes) {
      const where = relative(base, realPath(change.path))
      if (where.startsWith('..' + sep) || where === '..' || isAbsolute(where)) continue
      if (check(addedLines(change.before, change.after), `${exec.name} ${where}`).length > 0) return { kind: 'deny', reason: GUARD_REFUSAL }
    }
    return await next()
  })
}
