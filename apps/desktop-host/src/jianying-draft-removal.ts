/** Retire a confirmed Jianying draft while keeping a recoverable directory. */
import type { BigIntStats } from 'node:fs'
import { lstat, mkdtemp, realpath, rmdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { publishWorkspacePath } from './workspace-owner-lease.ts'

interface DraftEvidence {
  library: BigIntStats
  directory: BigIntStats
  content: BigIntStats
}

interface LibraryPath {
  declared: string
  physical: string | undefined
}

type LibraryRoots = readonly string[] | (() => readonly string[])

export type JianyingDraftRemovalResult = {
  status: 'preserved'
  draft_path: string
} | {
  status: 'removed'
  draft_path: string
  recovery_path: string
} | {
  status: 'recovery_required'
  draft_path: string
  recovery_path: string
  verified: false
  message: string
}

function usableAbsolute(path: string): boolean {
  return isAbsolute(path) && !path.includes('\0')
}

function within(directory: string, path: string): boolean {
  const fromDirectory = relative(directory, path)
  return fromDirectory !== '..' && !fromDirectory.startsWith('..' + sep) && !isAbsolute(fromDirectory)
}

async function inspectEntry(path: string, kind: 'directory' | 'file'): Promise<BigIntStats | undefined> {
  try {
    const entry = await lstat(path, { bigint: true })
    const matches = kind === 'directory' ? entry.isDirectory() : entry.isFile()
    if (!matches || entry.isSymbolicLink() || entry.ino === 0n
      || relative(path, await realpath(path)) !== '') return undefined
    return entry
  } catch {
    return undefined
  }
}

async function inspectDraft(root: string, draft: string): Promise<DraftEvidence | undefined> {
  const [library, directory, content] = await Promise.all([
    inspectEntry(root, 'directory'), inspectEntry(draft, 'directory'),
    inspectEntry(join(draft, 'draft_content.json'), 'file'),
  ])
  return library && directory && content ? { library, directory, content } : undefined
}

function sameEntry(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.birthtimeNs === right.birthtimeNs
}

function sameRevision(left: BigIntStats, right: BigIntStats): boolean {
  return sameEntry(left, right) && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs && left.size === right.size
}

function sameDraft(expected: DraftEvidence, observed: DraftEvidence | undefined): boolean {
  return observed !== undefined && sameEntry(expected.library, observed.library)
    && sameRevision(expected.directory, observed.directory) && sameRevision(expected.content, observed.content)
}

async function libraryPaths(libraries: LibraryRoots): Promise<LibraryPath[]> {
  const paths = typeof libraries === 'function' ? libraries() : libraries
  return Promise.all(paths.filter(usableAbsolute).map(async path => ({
    declared: resolve(path),
    physical: await realpath(path).catch(() => undefined),
  })))
}

function trustedDraftLocation(roots: readonly LibraryPath[], library: string, requested: string): boolean {
  const aliases = roots.filter(({ physical }) => physical !== undefined && relative(physical, library) === '')
  if (aliases.length === 0) return false
  const child = basename(requested)
  const sources = [requested, join(library, child), ...aliases.map(({ declared }) => join(declared, child))]
  const recoveryParent = dirname(library)
  const conflicts = (path: string) => within(path, recoveryParent) || sources.some(source => within(source, path))
  return roots.every(({ declared, physical }) => !conflicts(declared) && (physical === undefined || !conflicts(physical)))
}

async function approved(confirm: (target: string) => Promise<boolean>, target: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false
  let abort!: () => void
  const cancelled = new Promise<false>((settle) => {
    abort = () => { settle(false) }
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([Promise.resolve().then(() => confirm(target)), cancelled])
  } catch {
    return false
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

/**
 * Move one exact draft to a same-volume recovery directory following approval.
 * @param libraries - Trusted editor libraries, or a callback that reads the active host registrations.
 * @param draftPath - The absolute path of one immediate draft child.
 * @param confirm - Obtain approval to retire the canonical draft shown to the user.
 * @param signal - Lifetime of the request. Cancellation before the move preserves the draft.
 * @returns The resulting status and the recovery path when a directory was moved.
 */
export async function removeConfirmedDraft(libraries: LibraryRoots, draftPath: string,
  confirm: (target: string) => Promise<boolean>, signal: AbortSignal): Promise<JianyingDraftRemovalResult> {
  const preserved: JianyingDraftRemovalResult = { status: 'preserved', draft_path: draftPath }
  if (signal.aborted || !usableAbsolute(draftPath)) return preserved
  const requested = resolve(draftPath)
  const roots = await libraryPaths(libraries)
  const parent = await realpath(dirname(requested)).catch(() => undefined)
  const library = parent === undefined ? undefined
    : roots.find(({ physical }) => physical !== undefined && relative(physical, parent) === '')?.physical
  if (library === undefined || !trustedDraftLocation(roots, library, requested)) return preserved
  const recoveryParent = dirname(library)
  const recoverySite = await inspectEntry(recoveryParent, 'directory')

  const draft = join(library, basename(requested))
  preserved.draft_path = draft
  const before = await inspectDraft(library, draft)
  if (before === undefined || recoverySite === undefined || recoverySite.dev !== before.directory.dev
    || !await approved(confirm, draft, signal)) return preserved
  const [currentSite, currentDraft, currentRoots] = await Promise.all([
    inspectEntry(recoveryParent, 'directory'), inspectDraft(library, draft), libraryPaths(libraries),
  ])
  if (currentSite === undefined || !sameEntry(recoverySite, currentSite)
    || !sameDraft(before, currentDraft) || !trustedDraftLocation(currentRoots, library, requested)) return preserved

  let container: string | undefined
  let movedTo: string | undefined
  try {
    signal.throwIfAborted()
    container = await mkdtemp(join(recoveryParent, '.muse-removed-draft-'))
    const recovery = join(container, basename(draft))
    const [destination, finalDraft, finalRoots] = await Promise.all([
      inspectEntry(container, 'directory'), inspectDraft(library, draft), libraryPaths(libraries),
    ])
    if (destination === undefined || destination.dev !== before.directory.dev
      || !sameDraft(before, finalDraft) || !trustedDraftLocation(finalRoots, library, requested)) return preserved
    signal.throwIfAborted()
    await publishWorkspacePath(draft, recovery, false)
    movedTo = recovery
  } catch {
    return preserved
  } finally {
    if (container !== undefined && movedTo === undefined) await rmdir(container).catch(() => undefined)
  }

  const after = await inspectDraft(dirname(movedTo), movedTo)
  // A directory rename may change its metadata change time. The content file's
  // revision remains comparable, and both entries must keep their original identity.
  const verified = after !== undefined && sameEntry(before.directory, after.directory)
    && before.directory.mtimeNs === after.directory.mtimeNs && sameRevision(before.content, after.content)
  if (verified) return { status: 'removed', draft_path: draft, recovery_path: movedTo }
  return { status: 'recovery_required', draft_path: draft, recovery_path: movedTo, verified: false,
    message: '移动后未能核实草稿身份。请保留原位置与恢复位置的全部内容，由用户核对两处后决定如何恢复。请勿自动重试、移回、删除或覆盖。' }
}
