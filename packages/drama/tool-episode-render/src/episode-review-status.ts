/** Durable episode-scoped review state shared by staging and the final delivery assembler. */
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

/** Identify the episode and exact version whose next action is recorded. */
export interface EpisodeReviewState {
  readonly episode: string
  readonly sha256: string
  readonly status: 'needs_review' | 'repair_required' | 'verified'
  readonly pending: readonly string[]
  readonly working_output: string
  readonly candidate_receipt?: string
}

/**
 * Create or reopen the episode-local review directory.
 * @param project - Actual local project root.
 * @param episode - Zero-padded episode number used in the project.
 * @returns A verified directory below that root.
 */
export async function episodeReviewDirectory(project: string, episode: string): Promise<string> {
  if (!/^\d{2,}$/u.test(episode)) throw Error('无效集号。')
  let path = project
  for (const part of ['_probe', 'delivery-config', 'episode-reviews', episode]) {
    path = join(path, part)
    try { await mkdir(path) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    const info = await lstat(path)
    if (!info.isDirectory() || info.isSymbolicLink() || relative(await realpath(dirname(path)), await realpath(path)) !== part) {
      throw Error('逐集复核目录发生重定向。')
    }
  }
  return path
}

/**
 * Retain the current verdict for precisely one master version.
 * @param project - Actual local project root.
 * @param state - Episode identity, working-master digest and review evidence.
 * @returns The exact report path accepted by the delivery assembler.
 */
export async function recordEpisodeReview(project: string, state: EpisodeReviewState): Promise<string> {
  if (!/^[a-f0-9]{64}$/u.test(state.sha256)) throw Error('无效母版摘要。')
  const directory = await episodeReviewDirectory(project, state.episode)
  const report = resolve(directory, state.sha256 + '.json')
  await writeFileAtomic(report, JSON.stringify({ version: 1, ...state }, null, 2) + '\n', { mode: 0o600 })
  return report
}
