/** Project-relative paths to the original, frozen video previews used by paid submissions. */
import { lstat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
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

/**
 * Give model selection, submission, and its recovery watch the same original file.
 * @param args - Validated storyboard arguments with original preview fingerprints.
 * @param ownedProject - Resolve the Session's registered workspace when needed.
 * @returns Arguments with explicit project-relative video previews made absolute.
 */
export async function resolveVideoSubmitPaths<T extends Pick<MethodArgs, 'method' | 'project_dir' | 'video_previews' | 'preview_path'>>(args: T,
  ownedProject: () => Promise<string | undefined>): Promise<T> {
  const batch = args.method === 'submit_video_batch' ? (args.video_previews ?? []) : []
  const single = args.method === 'submit_video' || args.method === 'generate' ? args.preview_path : undefined
  if ((single === undefined || isAbsolute(single)) && !batch.some(item => !isAbsolute(item.preview_path))) return args
  const owner = await ownedProject()
  const project = args.project_dir ?? owner
  if (project === undefined || !isAbsolute(project)) throw new Error('Relative video previews require an absolute project_dir or an owned workspace')
  const root = await realpath(project)
  if (relative(resolve(project), root) !== '') throw new Error('Relative video previews require the original project directory')
  if (owner !== undefined) {
    const fromOwner = relative(await realpath(owner), root)
    if (fromOwner === '..' || fromOwner.startsWith('..' + sep) || isAbsolute(fromOwner)) throw new Error('Video preview project is outside the owned workspace')
  }
  const prepared = join(root, 'video_tasks')
  const resolveFile = async (path: string): Promise<string> => {
    const file = isAbsolute(path) ? resolve(path) : projectPreviewPath(root, path)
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
