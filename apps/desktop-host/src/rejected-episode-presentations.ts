/** Reconcile rejected episode presentations with later native deliveries in the same assignment. */
import { realpath } from 'node:fs/promises'
import { basename, dirname, extname, resolve } from 'node:path'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { z } from 'zod'

const presentation = z.object({ files: z.array(z.object({ path: z.string() })) })
const videos = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v'])
const acceptedDirs = new Set(['01_可交付视频', '00-交付上传', '交付视频'])

/** Platform-native identity used for episode files in both registration and report reconciliation.
 * @param file - File or project path.
 */
export function pathKey(file: string): string {
  const absolute = resolve(file)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

async function directoryKey(directory: string): Promise<string> {
  // The native presentation records physical paths. Historical tool arguments can use a junction or 8.3 name.
  try { return pathKey(await realpath(directory)) } catch { return pathKey(directory) }
}

async function presentedFileKey(file: string): Promise<string> {
  return pathKey(resolve(await directoryKey(dirname(file)), basename(file)))
}

function attemptPaths(raw: string): string[] {
  try { return presentation.parse(JSON.parse(raw)).files.map(file => file.path) }
  catch { return [] }
}

function episodeKey(file: string): string | undefined {
  const stem = basename(file, extname(file))
  const number = /第(\d+)集/u.exec(stem)?.[1] ?? /^(\d+)(?:\.resume-[a-f\d]+)?$/iu.exec(stem)?.[1]
  return number?.replace(/^0+(?=\d)/u, '')
}

/**
 * A report-only task is still eligible for completion. An episode presentation rejected by the media
 * validator needs a later native presentation of the same file or its staged episode.
 * @param events - Durable events of the worker reporting the result.
 * @param briefSeq - Sequence of the current assignment brief.
 * @param cwd - Working directory used for relative paths.
 * @param projectOf - Canonical project identity for recognized short-drama output paths.
 */
export async function missingEpisodeDeliveries(events: readonly SessionEvent[], briefSeq: number,
  cwd: string, projectOf: (file: string) => Promise<string | undefined>): Promise<string[]> {
  let directory = cwd
  const calls = new Map<string, { raw: string; directory: string }>()
  const missing = new Map<string, { project: string; episode: string | undefined }>()
  for (const event of events) {
    if (event.type === 'working-directory/change') directory = event.data.cwd
    if (event.seq <= briefSeq) continue
    if (event.type === 'tool/call' && event.data.name === 'present') calls.set(event.data.callId, { raw: event.data.arguments, directory })
    if (event.type === 'tool/result' && event.data.message.isError && event.data.message.content.some(
      block => block.type === 'text' && /^(?:Error: )?short_drama_delivery_\w+:/u.test(block.text))) {
      const call = calls.get(event.data.message.toolCallId)
      if (call === undefined) continue
      for (const path of attemptPaths(call.raw)) {
        if (!videos.has(extname(path).toLowerCase())) continue
        const file = resolve(call.directory, path), project = await projectOf(file)
        if (project !== undefined) {
          missing.set(await presentedFileKey(file), { project: await directoryKey(project), episode: episodeKey(file) })
        }
      }
    }
    if (missing.size === 0 || event.type !== 'deliverables/presented') continue
    for (const { path } of event.data.files) {
      const file = resolve(directory, path)
      if (!videos.has(extname(file).toLowerCase())) continue
      missing.delete(await presentedFileKey(file))
      if (!acceptedDirs.has(basename(dirname(file)))) continue
      const episode = episodeKey(file), project = await projectOf(file)
      if (episode === undefined || project === undefined) continue
      const key = await directoryKey(project)
      for (const [original, prior] of missing) {
        if (prior.episode === episode && prior.project === key) missing.delete(original)
      }
    }
  }
  return [...missing.keys()]
}
