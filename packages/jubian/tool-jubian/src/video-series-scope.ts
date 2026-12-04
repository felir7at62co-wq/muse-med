/** Frozen boundaries of a user-authorized series, independent of provider canvas size. */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { manuscriptEpisodeIndex } from '@deepseek-ai/dsh-jubian-api'
import { z } from 'zod'

const episodeOrdinal = z.number().int().min(1).max(9999)
const manifestSchema = z.object({ version: z.literal(1), expected_episode_count: episodeOrdinal.optional(),
  episodes: z.record(z.string(), z.unknown()),
  work_scope: z.strictObject({ episode_ids: z.array(z.string()).nonempty() }).optional() })
const boundsSchema = z.object({ last: episodeOrdinal, assigned: z.array(episodeOrdinal).nullable() })
type Bounds = z.infer<typeof boundsSchema>
const missingScope = () => new JubianError('INVALID_ARGUMENT',
  '整剧制作需要核实原剧本和分工的集数范围。Muse 可先从当前项目的原剧本免费整理分集，再复核同一任务；若仍不清楚，请在本项目明确整剧集数。已有预览和原单均可继续使用。')

function boundedText(root: string, path: string): string | undefined {
  try {
    const name = fs.realpathSync(join(root, path)), inner = relative(fs.realpathSync(root), name)
    if (inner === '..' || inner.startsWith('..' + sep) || isAbsolute(inner)) throw missingScope()
    const fd = fs.openSync(name, 'r')
    try {
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw missingScope()
      const bytes = Buffer.alloc(stat.size)
      if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw missingScope()
      return bytes.toString('utf8').replace(/^\uFEFF/u, '').replace(/\r\n|\r/gu, '\n')
    } finally { fs.closeSync(fd) }
  } catch (cause) {
    if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return
    throw cause
  }
}

function inventory(project: string, limit: number | undefined): Bounds | undefined {
  const text = boundedText(project, 'episodes/manifest.json')
  const manifest = text === undefined ? undefined : manifestSchema.parse(JSON.parse(text))
  const assigned = manifest?.work_scope?.episode_ids.map(Number)
  if (manifest) {
    const canonical = (id: string) => /^\d{2,4}$/u.test(id) && Number(id) > 0 && id === String(Number(id)).padStart(2, '0')
      && (!manifest.expected_episode_count || Number(id) <= manifest.expected_episode_count)
    const ids = manifest.work_scope?.episode_ids
    if (!Object.keys(manifest.episodes).every(canonical) || ids && !ids.every((id, i) =>
      canonical(id) && (i === 0 || Number(id) > Number(ids[i - 1])))) throw missingScope()
  }
  // A known assignment or declared manuscript total remains usable while an editor revises or splits the text.
  let total = manifest?.expected_episode_count ?? assigned?.at(-1)
  if (!assigned) {
    let source: string | undefined
    try { source = boundedText(project, 'source/source_script.txt') }
    catch { if (!total && !limit) throw missingScope() }
    if (source !== undefined) {
      const index = manuscriptEpisodeIndex(source.split('\n'))
      if (index.state === 'indexed' && index.episodes.every((row, i) => row.episode === i + 1)
        && index.episodes.length <= 9999) total = Math.min(total ?? index.episodes.length, index.episodes.length)
    }
  }
  total ??= limit
  return total ? { last: Math.min(total, limit ?? total), assigned: assigned ?? null } : undefined
}

/** Freeze verified series boundaries on the operator's original project and instruction.
 * @param root - Host ledger.
 * @param session - Operator session identity.
 * @param message - Original production instruction.
 * @param scriptId - Bound provider project.
 * @param project - Actual workspace.
 * @param limit - Optional explicit human cap.
 * @param persist - Save a new bound on submission; inspections only read or calculate it.
 * @returns Frozen episode bounds if available.
 */
export function frozenSeriesBounds(root: string, session: string, message: string, scriptId: number,
  project: string, limit?: number, persist = true): Bounds | undefined {
  const key = createHash('sha256').update(JSON.stringify([session, message, scriptId])).digest('hex')
  const path = join(root, 'video-series-scopes', key + '.json')
  try { return boundsSchema.parse(JSON.parse(fs.readFileSync(path, 'utf8'))) }
  catch (cause) { if (!(cause instanceof Error && 'code' in cause && cause.code === 'ENOENT')) throw missingScope() }
  const scope = inventory(project, limit)
  if (!scope || !persist) return scope
  fs.mkdirSync(dirname(path), { recursive: true })
  try { fs.writeFileSync(path, JSON.stringify(scope), { flag: 'wx', mode: 0o600 }) }
  catch (cause) {
    if (!(cause instanceof Error && 'code' in cause && cause.code === 'EEXIST')) throw cause
    return boundsSchema.parse(JSON.parse(fs.readFileSync(path, 'utf8')))
  }
  return scope
}

/** Verify the addressed pack belongs to the approved source series and any assigned episode subset.
 * @param scope - Previously frozen whole-series evidence.
 * @param episode - Logical episode from the actual card, independent of its container.
 */
export function assertSeriesEpisode(scope: Bounds | undefined, episode: number | null): void {
  if (!scope) throw missingScope()
  if (episode === null || episode < 1 || episode > scope.last) {
    throw new JubianError('INVALID_ARGUMENT', '目标分镜的逻辑集号不在已核实的整剧范围内。')
  }
  if (scope.assigned && !scope.assigned.includes(episode)) throw new JubianError('INVALID_ARGUMENT', '该集超出用户确认的项目分工。')
}
