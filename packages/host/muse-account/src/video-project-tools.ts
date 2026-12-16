/**
 * `video_project`: read and write the video projects that the web console's workbench and the cut card share, through the
 * Muse gateway with the current login. The gateway decides who may read and change what; this tool passes its answers on.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { MuseGenerationError, type MuseGenerationClient } from './generation.ts'
import { generationFailure, generationResult } from './generation-tools.ts'

/** Object kinds the gateway keeps. */
export const VIDEO_PROJECT_KINDS = ['project', 'episode', 'shot', 'clip'] as const
/** Actions the tool takes. */
export const VIDEO_PROJECT_ACTIONS = ['get', 'list', 'create', 'update', 'delete', 'choose', 'media'] as const
type Kind = typeof VIDEO_PROJECT_KINDS[number]
type Action = typeof VIDEO_PROJECT_ACTIONS[number]

/** The tool's arguments after schema validation. */
export interface VideoProjectArgs {
  readonly action: Action
  readonly kind: Kind
  readonly id?: string | undefined
  readonly project_id?: string | undefined
  readonly episode_id?: string | undefined
  readonly shot_id?: string | undefined
  readonly clip_id?: string | undefined
  readonly rev?: number | undefined
  readonly cursor?: string | undefined
  readonly limit?: number | undefined
  readonly fields?: Readonly<Record<string, unknown>> | undefined
}

/** One gateway request a call maps to. */
interface Route { readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; readonly path: string; readonly body?: object }

const ID = /^[a-z]{2}_[0-9a-f]{16}$/u
const EPISODE_ID = /^ep_[0-9a-f]{16}$/u
const MAX_EPISODE_SHOTS = 500
const shotPage = z.object({
  episode_id: z.string().regex(EPISODE_ID), number: z.number().int().positive(),
  shots: z.array(z.unknown()).max(8), next_cursor: z.string().max(80).nullable(),
})
const fail = (reason: string): never => { throw new MuseGenerationError('invalid-input', reason) }
const need = (value: string | undefined, name: string): string => {
  if (value === undefined || !ID.test(value)) fail(`需要 ${name}。`)
  return value as string
}

/**
 * Map one call to its gateway route.
 * @param args - Validated arguments.
 * @returns The route, or throws with a Chinese reason for a combination the gateway does not have.
 */
export function videoProjectRoute(args: VideoProjectArgs): Route {
  const fields = args.fields ?? {}
  const rev = () => { if (args.rev === undefined || !Number.isSafeInteger(args.rev) || args.rev < 1) fail('update 和 delete 要带上读到的 rev。'); return args.rev as number }
  const plural = `${args.kind}s`
  switch (args.action) {
    case 'list':
      if (args.kind === 'project') return { method: 'GET', path: 'projects' }
      if (args.kind === 'shot') {
        const path = `episodes/${need(args.episode_id, 'episode_id')}/shots`
        const query = new URLSearchParams()
        if (args.cursor !== undefined) query.set('cursor', args.cursor)
        if (args.limit !== undefined) query.set('limit', String(args.limit))
        return { method: 'GET', path: query.size === 0 ? path : `${path}?${query}` }
      }
      if (args.kind === 'clip') {
        if (args.shot_id !== undefined) return { method: 'GET', path: `clips?shot=${need(args.shot_id, 'shot_id')}` }
        if (args.episode_id !== undefined) return { method: 'GET', path: `clips?episode=${need(args.episode_id, 'episode_id')}` }
        return { method: 'GET', path: `clips?project=${need(args.project_id, 'project_id、episode_id 或 shot_id')}` }
      }
      return fail('集数用 get project 看。')
    case 'get':
      if (args.kind === 'shot') return fail('镜头用 list shot 按集分页读取，也可以用 get episode 读整集。')
      return { method: 'GET', path: `${plural}/${need(args.id, 'id')}` }
    case 'create':
      if (args.kind === 'project') return { method: 'POST', path: 'projects', body: fields }
      if (args.kind === 'episode') return { method: 'POST', path: 'episodes', body: { ...fields, project_id: need(args.project_id, 'project_id') } }
      if (args.kind === 'shot') return { method: 'POST', path: 'shots', body: { ...fields, episode_id: need(args.episode_id, 'episode_id') } }
      return { method: 'POST', path: 'clips', body: { entrance: 'jubian', ...fields, project_id: need(args.project_id, 'project_id'),
        episode_id: need(args.episode_id, 'episode_id') } }
    case 'update':
      if (args.kind === 'clip') return { method: 'PATCH', path: `clips/${need(args.id, 'id')}`, body: fields }
      return { method: 'PATCH', path: `${plural}/${need(args.id, 'id')}`, body: { ...fields, rev: rev() } }
    case 'delete':
      if (args.kind === 'clip') return fail('片子不能删；重新生成的会记着它替换了哪一条。')
      return { method: 'DELETE', path: `${plural}/${need(args.id, 'id')}?rev=${rev()}` }
    case 'choose':
      if (args.kind !== 'shot') return fail('choose 用在 shot 上，配 clip_id。')
      return { method: 'POST', path: `shots/${need(args.id, 'id')}/choose`, body: { clip_id: need(args.clip_id, 'clip_id') } }
    case 'media':
      if (args.kind !== 'clip') return fail('media 用在 clip 上。')
      return { method: 'GET', path: `clips/${need(args.id, 'id')}/media` }
  }
}

/** The desktop cut card’s video-project access through the current login; provided as `museVideoProjects`. */
export interface MuseVideoProjectReader {
  /** One project with its episodes summarised. */
  project(id: string, signal?: AbortSignal): Promise<unknown>
  /** One episode with its shots in order, each with its chosen and newest clip. */
  episode(id: string, signal?: AbortSignal): Promise<unknown>
  /** A signed link to our clip, or a 剧变 clip's task ids. */
  media(clipId: string, signal?: AbortSignal): Promise<unknown>
  /** Clips covering one shot, at most 500 newest entries. */
  clips(shotId: string, signal?: AbortSignal): Promise<unknown>
  /** Choose one finished clip for one shot through the gateway. */
  choose(shotId: string, clipId: string, signal?: AbortSignal): Promise<unknown>
}

/**
 * The cut card's video-project access over the gateway client.
 * @param client - The gateway client of the current login.
 * @returns The reader; a refusal throws `MuseGenerationError` with the gateway's reason.
 */
export function videoProjectReader(client: Pick<MuseGenerationClient, 'videoProject'>): MuseVideoProjectReader {
  const read = async (path: string, signal: AbortSignal | undefined): Promise<unknown> => {
    const answer = await client.videoProject('GET', path, undefined, signal)
    if (answer.status === 200) return answer.body
    const reason = typeof answer.body === 'object' && answer.body !== null && 'reason' in answer.body && typeof answer.body.reason === 'string'
      ? answer.body.reason.slice(0, 160) : undefined
    throw new MuseGenerationError(answer.status === 403 ? 'forbidden' : answer.status === 503 ? 'server-not-configured' : answer.status === 404 ? 'invalid-input' : 'unavailable', reason)
  }
  const id = (value: string, pattern: RegExp): string => { if (!pattern.test(value)) throw new MuseGenerationError('invalid-input'); return value }
  const episode = async (episodeId: string, signal?: AbortSignal): Promise<unknown> => {
    const path = `episodes/${id(episodeId, EPISODE_ID)}`
    let answer: unknown
    try { answer = await read(`${path}/shots`, signal) }
    catch (error) {
      if (error instanceof MuseGenerationError && error.code === 'invalid-input' && error.reason === '没有这个地址') {
        return await read(path, signal)
      }
      throw error
    }
    const shots: unknown[] = [], cursors = new Set<string>()
    let number: number | undefined
    for (;;) {
      const page = shotPage.safeParse(answer)
      if (!page.success || page.data.episode_id !== episodeId || (number !== undefined && page.data.number !== number)) {
        throw new MuseGenerationError('invalid-response')
      }
      number = page.data.number
      shots.push(...page.data.shots)
      const cursor = page.data.next_cursor
      if (shots.length > MAX_EPISODE_SHOTS || (cursor !== null && (page.data.shots.length === 0 || cursors.has(cursor)))) {
        throw new MuseGenerationError('invalid-response')
      }
      if (cursor === null) return { id: episodeId, number, shots }
      cursors.add(cursor)
      answer = await read(`${path}/shots?${new URLSearchParams({ cursor })}`, signal)
    }
  }
  return {
    project: async (projectId, signal) => await read(`projects/${id(projectId, /^pj_[0-9a-f]{16}$/u)}`, signal),
    episode,
    media: async (clipId, signal) => await read(`clips/${id(clipId, /^cl_[0-9a-f]{16}$/u)}/media`, signal),
    clips: async (shotId, signal) => await read(`clips?${new URLSearchParams({ shot: id(shotId, /^sh_[0-9a-f]{16}$/u), limit: '500' })}`, signal),
    choose: async (shotId, clipId, signal) => {
      const answer = await client.videoProject('POST', `shots/${id(shotId, /^sh_[0-9a-f]{16}$/u)}/choose`, { clip_id: id(clipId, /^cl_[0-9a-f]{16}$/u) }, signal)
      if (answer.status === 200) return answer.body
      const reason = typeof answer.body === 'object' && answer.body !== null && 'reason' in answer.body && typeof answer.body.reason === 'string'
        ? answer.body.reason.slice(0, 160) : undefined
      throw new MuseGenerationError(answer.status === 403 ? 'forbidden' : answer.status === 503 ? 'server-not-configured' : answer.status === 404 ? 'invalid-input' : 'unavailable', reason)
    },
  }
}

/** What a created, changed or deleted shot leaves to the agent: the same shot in a shot script file in the working folder. */
const SHOT_SCRIPT_SYNC = 'This changed the shot in the video project only; no file in the working folder changed. If the shot is also written in a shot script or storyboard file there (such as episode_packages/<episode>/shot_script.txt or shot_reviews/<episode>/shot_script.txt), change it there to match in this turn without asking the person again, since they asked for this change; if you cannot, tell them which file and which shot still have the old text.'

/**
 * Register `video_project` on the current scope.
 * @param ctx - Tool scope.
 * @param client - The gateway client of the current login.
 */
export function mountMuseVideoProjectTools(ctx: Context, client: Pick<MuseGenerationClient, 'videoProject'>): void {
  const id = { type: 'string', description: 'Id of the project, episode, shot or clip acted on (pj_…, ep_…, sh_…, cl_…).' } as const
  ctx.tools.register(defineTool({
    name: 'video_project', deferLoading: true,
    description: 'Read and write the video projects shared with the web console\'s workbench and the cut card: projects, episodes, '
      + 'shots in episode order, and clips (one generated video covering adjacent shots, with its trace: entrance, prompt, model, '
      + 'assets, cost and task ids). get project lists its episodes. list shot pages through an episode with the chosen and newest '
      + 'clip for each shot. get episode reads the whole episode. update and delete take the rev you read; a stale rev returns the current object. Clips from video_generate are '
      + 'recorded automatically; create kind clip records one made on 剧变 (task ids in fields.jubian). choose makes a finished '
      + 'clip the one a shot uses; media returns a link to a clip.',
    parameters: {
      action: { type: 'string', enum: [...VIDEO_PROJECT_ACTIONS], required: true },
      kind: { type: 'string', enum: [...VIDEO_PROJECT_KINDS], required: true },
      id,
      project_id: { type: 'string', description: 'Project of a new episode or clip, or whose clips to list.' },
      episode_id: { type: 'string', description: 'Episode of a new shot or clip, or whose shots or clips to list.' },
      shot_id: { type: 'string', description: 'Shot whose clips to list.' },
      clip_id: { type: 'string', description: 'choose: the finished clip the shot uses.' },
      rev: { type: 'number', description: 'Revision read with the object; required for update and delete.' },
      cursor: { type: 'string', description: 'list shot only. Pass the returned next_cursor, or omit this for the first page.' },
      limit: { type: 'integer', description: 'list shot only. Maximum shots per page, from 1 to 8. Defaults to 8.' },
      fields: { type: 'object', additionalProperties: true, description: 'Values to create or change. project: name, ratio, style, defaults {model, resolution, ratio, '
        + 'seconds, audio}, jubian_script_id, members. episode: number, title, script, shot_order. shot: seconds, prompt, line, '
        + 'assets [{asset, version, kind?, jubian_asset_id?}], params, after (shot id, or null for first). 剧变 clip: shot_ids, '
        + 'jubian {task_id, sub_task_id?, storyboard_id?, script_id?}, prompt, model, assets, state, cost_fen, reason.' },
    },
    output: { schema: { type: 'json' }, render: (_args: unknown, value: JsonValue) => [{ type: 'text' as const, text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: `Video project: ${args.action} ${args.kind}`,
      kind: args.action === 'get' || args.action === 'list' || args.action === 'media' ? 'read' : 'edit' }),
    async execute(args, exec) {
      try {
        const route = videoProjectRoute(args as VideoProjectArgs)
        const answer = await client.videoProject(route.method, route.path, route.body, exec.signal)
        if (answer.status >= 200 && answer.status < 300) {
          const shotChanged = args.kind === 'shot' && (args.action === 'create' || args.action === 'update' || args.action === 'delete')
          return generationResult({ state: 'ok', value: answer.body, ...(shotChanged ? { guidance: SHOT_SCRIPT_SYNC } : {}) })
        }
        return generationResult({ state: 'refused', status: answer.status, ...(typeof answer.body === 'object' && answer.body !== null ? answer.body : {}) })
      } catch (error) {
        exec.signal.throwIfAborted()
        if (args.action === 'get' && args.kind === 'episode' && error instanceof MuseGenerationError && error.code === 'invalid-response') {
          return generationResult({ ...generationFailure(error), guidance: 'Read the shots in pages with list shot and episode_id.' })
        }
        return generationResult(generationFailure(error))
      }
    },
  }))
}
