/** Project-relative paths to the original, frozen video previews used by paid submissions. */
import { realpathSync } from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, format, isAbsolute, join, normalize, parse, relative, resolve, sep, win32 } from 'node:path'
import { validateNativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import type { MethodArgs } from './methods.ts'

type OwnedPreviewLocation = { workspacePath: string; workingDirectory: string }

/** Compare the actual directories used by the operator and a validated preview.
 * @param left - First project directory.
 * @param right - Second project directory.
 * @returns Whether both names resolve to the same existing directory path.
 */
export function sameVideoProjectDirectory(left: string, right: string): boolean {
  try { return relative(realpathSync.native(left), realpathSync.native(right)) === '' }
  catch { return false }
}

/**
 * Resolve only a project-relative filename produced by native video preparation.
 * @param project - Absolute project directory.
 * @param path - Recorded or supplied project-relative path.
 * @returns The absolute preview path, or undefined for a different path format.
 */
export function projectPreviewPath(project: string, path: string): string | undefined {
  if (!isAbsolute(project)) return undefined
  const match = /^(?:\.[\\/])?video_tasks[\\/]([^\\/:\0]+\.storyboard-native\.prepared\.json)$/u.exec(path)
  return match?.[1] === undefined ? undefined : join(project, 'video_tasks', match[1])
}

/** Older headless handoffs locate a project's video_tasks directory from the Session directory. */
function nestedSessionPreview(directory: string, path: string): string | undefined {
  const parts = path.split(/[\\/]/u)
  if (parts[0] === '.') parts.shift()
  const folders = parts.slice(0, -2)
  if (folders.some(part => !part || part === '.' || part === '..' || part.includes(':'))) return undefined
  return projectPreviewPath(join(directory, ...folders), parts.slice(-2).join('/'))
}

/** A Windows root without a drive depends on the Host process's current drive. */
function fullyQualified(path: string): boolean {
  return isAbsolute(path) && parse(normalize(path)).root === parse(resolve(path)).root
}

/** Verify the named entry and all its ancestors without mistaking a Windows short name for a link. */
async function originalEntry(path: string) {
  // Strip a trailing separator while retaining named ancestors, including those before "..".
  let current = format(parse(path))
  const entry = await lstat(current)
  let component = entry
  for (;;) {
    if (component.isSymbolicLink()) return undefined
    const parent = dirname(current)
    if (parent === current) return entry
    current = parent
    component = await lstat(current)
  }
}

function belongsTo(root: string, target: string): boolean {
  const descendant = relative(root, target)
  return descendant !== '..' && !descendant.startsWith('..' + sep) && !isAbsolute(descendant)
}

/** Choose the single registered directory that contains the handed-off native preview. */
async function ownedPreviewProject(location: OwnedPreviewLocation, paths: readonly string[]): Promise<string> {
  const [workspace, current] = await Promise.all([realpath(location.workspacePath), realpath(location.workingDirectory)])
  if (!belongsTo(workspace, current)) throw new Error('Video preview Session directory is outside the owned workspace')
  if (relative(workspace, current) === '') return workspace
  const matches = await Promise.all([workspace, current].map(async (root) => {
    for (const path of paths) {
      const preview = projectPreviewPath(root, path)
      if (preview === undefined) continue
      try { if ((await originalEntry(preview))?.isFile()) return root }
      catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error }
    }
    return undefined
  }))
  if (matches[0] && matches[1]) throw new Error('Video preview matches more than one project directory; use the original project_dir')
  return matches[0] ?? matches[1] ?? workspace
}

/**
 * Verify two spellings of the same stored, unchanged preview before reusing its watch.
 * @param stored - Absolute path retained by the original watch.
 * @param supplied - Absolute path of the incoming request for the same key.
 * @param key - Original frozen fingerprint.
 * @returns Whether both unlinked paths still point to the same valid preview and fingerprint.
 */
export async function sameFrozenPreview(stored: string, supplied: string, key: string): Promise<boolean> {
  try {
    const physical = await realpath(stored)
    if (relative(physical, await realpath(supplied)) !== '') return false
    if (!(await originalEntry(stored))?.isFile() || !(await originalEntry(supplied))?.isFile()) return false
    return validateNativeVideoPreview(JSON.parse(await readFile(physical, 'utf8'))).idempotencyKey === key
  } catch { return false }
}

/**
 * Give model selection, submission, and its recovery watch the same original file.
 * @param args - Validated storyboard arguments with original preview fingerprints.
 * @param location - Resolve the registered workspace or, for an ordinary headless Session, its working directory.
 * @returns Arguments with explicit project-relative video previews made absolute.
 */
export async function resolveVideoSubmitPaths<T extends Pick<MethodArgs, 'method' | 'project_dir' | 'video_previews' | 'preview_path'>>(args: T,
  location: () => Promise<string | OwnedPreviewLocation | { sessionDirectory: string } | undefined>): Promise<T> {
  const batch = args.method === 'submit_video_batch' ? (args.video_previews ?? []) : []
  const single = args.method === 'submit_video' || args.method === 'generate' ? args.preview_path : undefined
  const requested = single ?? batch.find(item => !fullyQualified(item.preview_path))?.preview_path
  if (requested === undefined || fullyQualified(requested)) return args
  const base = await location()
  const directory = typeof base === 'object' && 'sessionDirectory' in base ? base.sessionDirectory : undefined
  const owned = typeof base === 'object' && 'workspacePath' in base ? base : undefined
  const owner = typeof base === 'string' ? base : owned?.workspacePath ?? directory
  if (directory !== undefined && !fullyQualified(directory)) throw new Error('Headless video previews require an absolute Session working directory')
  const nested = directory && nestedSessionPreview(directory, requested)
  const relativeBatch = single === undefined ? batch.map(item => item.preview_path).filter(path => !fullyQualified(path)) : [single]
  let project = args.project_dir ?? (owned ? await ownedPreviewProject(owned, relativeBatch)
    : nested ? dirname(dirname(nested)) : owner)
  if (project === undefined) throw new Error('Relative video previews require an absolute project_dir or an owned workspace')
  if (!fullyQualified(project)) {
    if (!directory || win32.parse(project).root) throw new Error('Relative video previews require an absolute project_dir or an owned workspace')
    project = resolve(directory, project)
  }
  const root = await realpath(project)
  if (!await originalEntry(project)) throw new Error('Relative video previews require the original project directory')
  if (owner !== undefined && !belongsTo(await realpath(owner), root)) throw new Error('Video preview project is outside the owned workspace')
  const prepared = join(root, 'video_tasks')
  const resolveFile = async (path: string): Promise<string> => {
    const file = fullyQualified(path) ? resolve(path)
      : projectPreviewPath(root, path) ?? (directory && nestedSessionPreview(directory, path))
    if (!file) throw new Error('Video preview must be inside the project video_tasks directory')
    const parent = await realpath(dirname(file)).catch(() => undefined)
    if (!parent || relative(prepared, parent) !== '') throw new Error('Video preview must be inside the project video_tasks directory')
    if (!(await originalEntry(file))?.isFile()) throw new Error('Video preview must be an original regular file')
    return realpath(file)
  }
  if (single !== undefined) return { ...args, preview_path: await resolveFile(single) }
  return { ...args, video_previews: await Promise.all(batch.map(async item => ({
    ...item, preview_path: await resolveFile(item.preview_path),
  }))) }
}
