/** Project-relative paths to the original, frozen video previews used by paid submissions. */
import { lstat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, parse, relative, resolve, sep, win32 } from 'node:path'
import type { MethodArgs } from './methods.ts'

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

/**
 * Give model selection, submission, and its recovery watch the same original file.
 * @param args - Validated storyboard arguments with original preview fingerprints.
 * @param location - Resolve the registered workspace or, for an ordinary headless Session, its working directory.
 * @returns Arguments with explicit project-relative video previews made absolute.
 */
export async function resolveVideoSubmitPaths<T extends Pick<MethodArgs, 'method' | 'project_dir' | 'video_previews' | 'preview_path'>>(args: T,
  location: () => Promise<string | { sessionDirectory: string } | undefined>): Promise<T> {
  const batch = args.method === 'submit_video_batch' ? (args.video_previews ?? []) : []
  const single = args.method === 'submit_video' || args.method === 'generate' ? args.preview_path : undefined
  const requested = single ?? batch.find(item => !fullyQualified(item.preview_path))?.preview_path
  if (requested === undefined || fullyQualified(requested)) return args
  const base = await location()
  const directory = typeof base === 'object' ? base.sessionDirectory : undefined
  const owner = typeof base === 'string' ? base : directory
  if (directory !== undefined && !fullyQualified(directory)) throw new Error('Headless video previews require an absolute Session working directory')
  const nested = directory && nestedSessionPreview(directory, requested)
  let project = args.project_dir ?? (nested ? dirname(dirname(nested)) : owner)
  if (project === undefined) throw new Error('Relative video previews require an absolute project_dir or an owned workspace')
  if (!fullyQualified(project)) {
    if (!directory || win32.parse(project).root) throw new Error('Relative video previews require an absolute project_dir or an owned workspace')
    project = resolve(directory, project)
  }
  const root = await realpath(project)
  if (relative(resolve(project), root) !== '') throw new Error('Relative video previews require the original project directory')
  if (owner !== undefined) {
    const fromOwner = relative(await realpath(owner), root)
    if (fromOwner === '..' || fromOwner.startsWith('..' + sep) || isAbsolute(fromOwner)) throw new Error('Video preview project is outside the owned workspace')
  }
  const prepared = join(root, 'video_tasks')
  const resolveFile = async (path: string): Promise<string> => {
    const file = fullyQualified(path) ? resolve(path)
      : projectPreviewPath(root, path) ?? (directory && nestedSessionPreview(directory, path))
    if (!file || relative(prepared, dirname(file)) !== '') throw new Error('Video preview must be inside the project video_tasks directory')
    const physical = await realpath(file)
    if (relative(file, physical) !== '' || !(await lstat(file)).isFile()) throw new Error('Video preview must be an original regular file')
    return physical
  }
  if (single !== undefined) return { ...args, preview_path: await resolveFile(single) }
  return { ...args, video_previews: await Promise.all(batch.map(async item => ({
    ...item, preview_path: await resolveFile(item.preview_path),
  }))) }
}
