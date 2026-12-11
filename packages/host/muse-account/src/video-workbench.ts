/**
 * The workbench place of a video batch's shots. A batch named for a drama lands each shot it submits without a `clip` on the
 * signed-in person's own video project of that name, so the clip our gateway makes shows on the web console's workbench and in
 * the cut card. The project, and the episode whose number the episode label names, are made on first use. A shot that an
 * earlier batch shot of the same drama, episode label and shot label was placed on gets its newer clip on that same workbench
 * shot while the shot is still there; any other shot becomes a new workbench shot at the end of its episode. Placing never
 * stops a batch: a shot without a place is submitted without a `clip`, and the batch keeps the reason.
 *
 * One instance serves one run of one batch, so a project, episode or shot deleted on the console is noticed by the next run.
 *
 * @module
 */
import { MuseGenerationError, type MuseGenerationClient } from './generation.ts'

/** The video project call placing goes through, with the person's own login. */
export type MuseWorkbenchCall = MuseGenerationClient['videoProject']

/** Limits of the gateway's video projects (`services/muse-accounts/video-projects-store.mjs`). */
const NAME_MAX = 80
const PROMPT_MAX = 8000
const EPISODE_MAX = 9999
/** Characters of a gateway sentence a skipped shot keeps. */
const REASON_MAX = 200
const PROJECT_ID = /^pj_[0-9a-f]{16}$/u
const EPISODE_ID = /^ep_[0-9a-f]{16}$/u
const SHOT_ID = /^sh_[0-9a-f]{16}$/u

/** Where a shot lands: one shot of one episode of one video project. */
export interface MuseWorkbenchPlace {
  readonly project_id: string
  readonly episode_id: string
  readonly shot_ids: readonly [string]
}

/** One batch shot to place. */
export interface MuseWorkbenchShot {
  /** The batch's drama title, which names the project. */
  readonly project: string
  /** The episode number the shot's episode label names; undefined when it names none. */
  readonly episode: number | undefined
  readonly seconds: number
  readonly prompt: string
  readonly params: { readonly model: string; readonly resolution: string | null; readonly ratio: string | null }
  /** The place of the newest earlier batch shot with the same drama, episode label and shot label. */
  readonly earlier?: MuseWorkbenchPlace | undefined
}

/** A shot's place, or the Chinese sentence saying why it has none. */
export type MuseWorkbenchResult = { readonly place: MuseWorkbenchPlace } | { readonly skipped: string }

/** A gateway answer placing cannot use, with the sentence a skipped shot keeps. */
class WorkbenchRefused extends Error {
  /**
   * @param status - HTTP status of the answer.
   * @param reason - Chinese sentence.
   */
  constructor(readonly status: number, readonly reason: string) {
    super(reason)
  }
}

type Fields = Record<string, unknown>
const fieldsOf = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Fields : {})
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** The gateway's refusal as a `WorkbenchRefused`. */
function refused(answer: { readonly status: number; readonly body: unknown }): never {
  const reason = fieldsOf(answer.body)['reason']
  throw new WorkbenchRefused(answer.status, typeof reason === 'string' && reason.trim() !== ''
    ? Array.from(reason.trim()).slice(0, REASON_MAX).join('') : `网关回了 ${answer.status}`)
}

/** The ID an answer names, checked against its pattern. */
function idOf(value: unknown, pattern: RegExp): string {
  const id = fieldsOf(value)['id']
  if (typeof id !== 'string' || !pattern.test(id)) throw new WorkbenchRefused(502, '网关回的编号读不懂')
  return id
}

/** Why placing failed, for the batch to keep. */
function reasonOf(error: unknown): string {
  if (error instanceof WorkbenchRefused) return error.reason
  if (error instanceof MuseGenerationError) return error.code === 'sign-in-required' ? '没有登录' : '连不上网关的视频项目'
  return `出了意外：${Array.from(String(error)).slice(0, REASON_MAX).join('')}`
}

/** An episode found or made in this run; its live shots are read the first time an earlier place is checked against them. */
interface EpisodeEntry {
  readonly id: string
  shots?: Set<string>
}

/** Finds or makes the workbench shot of each batch shot during one run of a batch. */
export class MuseVideoWorkbench {
  private readonly projects = new Map<string, string>()
  private readonly episodes = new Map<string, EpisodeEntry>()

  /** @param call - The video project call. */
  constructor(private readonly call: MuseWorkbenchCall) {}

  /**
   * Find or make the workbench shot of one batch shot.
   * @param shot - The batch shot.
   * @param signal - Cancellation of the batch's runner.
   * @returns The place, or why the shot has none.
   * @throws The signal's reason once it is aborted.
   */
  async place(shot: MuseWorkbenchShot, signal: AbortSignal): Promise<MuseWorkbenchResult> {
    const name = shot.project.trim(), prompt = shot.prompt.trim(), number = shot.episode
    if (number === undefined || number > EPISODE_MAX) return { skipped: `集名里读不出 1–${EPISODE_MAX} 的集数，没记进工作台。` }
    if (name === '' || name.length > NAME_MAX) return { skipped: `剧名要在 1–${NAME_MAX} 字之间，没记进工作台。` }
    if (prompt.length > PROMPT_MAX) return { skipped: `提示词超过 ${PROMPT_MAX} 字，工作台不收，没记进去。` }
    for (let attempt = 0; ; attempt += 1) {
      try {
        return { place: await this.placed(name, number, prompt, shot, signal) }
      } catch (error) {
        signal.throwIfAborted()
        // A project or episode deleted on the console after this run looked it up answers 404: look both up again once.
        if (attempt === 0 && error instanceof WorkbenchRefused && error.status === 404) {
          this.forget(name)
          continue
        }
        return { skipped: `没记进工作台：${reasonOf(error)}` }
      }
    }
  }

  private async placed(name: string, number: number, prompt: string, shot: MuseWorkbenchShot,
    signal: AbortSignal): Promise<MuseWorkbenchPlace> {
    const projectId = await this.project(name, signal)
    const episode = await this.episode(projectId, number, signal)
    const earlier = shot.earlier
    if (earlier !== undefined && earlier.project_id === projectId && earlier.episode_id === episode.id
      && (await this.shotsOf(episode, signal)).has(earlier.shot_ids[0])) return earlier
    const { model, resolution, ratio } = shot.params
    const made = await this.write('shots', { episode_id: episode.id, seconds: shot.seconds, prompt,
      params: { model, ...(resolution === null ? {} : { resolution }), ...(ratio === null ? {} : { ratio }) } }, signal)
    const id = idOf(made.body, SHOT_ID)
    episode.shots?.add(id)
    return { project_id: projectId, episode_id: episode.id, shot_ids: [id] }
  }

  /** The person's own project of this name; asking to make one answers with the existing one's ID when it is there. */
  private async project(name: string, signal: AbortSignal): Promise<string> {
    const known = this.projects.get(name)
    if (known !== undefined) return known
    const answer = await this.call('POST', 'projects', { name }, signal)
    if (answer.status !== 201 && !(answer.status === 409 && fieldsOf(answer.body)['code'] === 'name_taken')) refused(answer)
    const id = idOf(answer.body, PROJECT_ID)
    this.projects.set(name, id)
    return id
  }

  private async episode(projectId: string, number: number, signal: AbortSignal): Promise<EpisodeEntry> {
    const key = `${projectId}:${number}`
    const known = this.episodes.get(key)
    if (known !== undefined) return known
    let id = await this.episodeId(projectId, number, signal)
    if (id === undefined) {
      const answer = await this.call('POST', 'episodes', { project_id: projectId, number }, signal)
      if (answer.status === 201) id = idOf(answer.body, EPISODE_ID)
      // Another batch made the same episode a moment ago: it is there now.
      else if (answer.status === 409 && fieldsOf(answer.body)['code'] === 'episode_taken') id = await this.episodeId(projectId, number, signal)
      else refused(answer)
      if (id === undefined) throw new WorkbenchRefused(409, `第 ${number} 集建不出来`)
    }
    const entry: EpisodeEntry = { id }
    this.episodes.set(key, entry)
    return entry
  }

  private async episodeId(projectId: string, number: number, signal: AbortSignal): Promise<string | undefined> {
    const found = listOf(fieldsOf(await this.read(`projects/${projectId}`, signal))['episodes']).find(each => fieldsOf(each)['number'] === number)
    return found === undefined ? undefined : idOf(found, EPISODE_ID)
  }

  private async shotsOf(entry: EpisodeEntry, signal: AbortSignal): Promise<Set<string>> {
    entry.shots ??= new Set(listOf(fieldsOf(await this.read(`episodes/${entry.id}`, signal))['shots'])
      .map(each => fieldsOf(each)['id']).filter((id): id is string => typeof id === 'string'))
    return entry.shots
  }

  private async read(path: string, signal: AbortSignal): Promise<unknown> {
    const answer = await this.call('GET', path, undefined, signal)
    if (answer.status !== 200) refused(answer)
    return answer.body
  }

  private async write(path: string, body: object, signal: AbortSignal): Promise<{ readonly status: number; readonly body: unknown }> {
    const answer = await this.call('POST', path, body, signal)
    if (answer.status !== 201) refused(answer)
    return answer
  }

  private forget(name: string): void {
    const projectId = this.projects.get(name)
    this.projects.delete(name)
    for (const key of [...this.episodes.keys()]) if (key.startsWith(`${projectId}:`)) this.episodes.delete(key)
  }
}
