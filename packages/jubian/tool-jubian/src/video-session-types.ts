/** Session-owned video generation choices shared with the composer. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session/types'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-session-projection/types'
import { z } from 'zod'

/**
 * Whether this Host runs without a person, read structurally from the session coordinator when it is mounted.
 * @param ctx - Any Host scope.
 * @returns True only when a mounted coordinator reports `unattended`.
 */
export function unattendedMode(ctx: Pick<Context, 'get'>): boolean {
  const coordinator: unknown = (ctx.get as (name: string) => unknown)('sessionCoordinator')
  const mode: unknown = typeof coordinator === 'object' && coordinator !== null ? Reflect.get(coordinator, 'mode') : undefined
  return typeof mode === 'object' && mode !== null && Reflect.get(mode, 'unattended') === true
}
/** One live video-model specification offered to a person. */
export type VideoModelOption = {
  /** Stable catalogue row and resolution identity. */
  key: string
  modelId: string
  modelName: string
  platformId: string
  standardId: number
  resolution: string
  /** Supported generation types and aspect ratios. */
  genTypes: number[]
  ratios: string[]
  /** Recorded duration ceiling, or null when this exact model has no recorded bound. */
  maxDurationSeconds: number | null
}

/** Complete session choice; the revision identifies concurrent edits. */
export type SessionVideoSelection = VideoModelOption & {
  revision: number
}

/** Configured initial specification; catalogue identity is verified before it becomes a saved choice. */
export type VideoModelDefault = Pick<VideoModelOption, 'modelId' | 'platformId' | 'resolution'>

/** Parser for the durable selection's client projection. */
export const videoSelectionSchema: z.ZodType<SessionVideoSelection | null> = z.object({
  key: z.string(), modelId: z.string(), modelName: z.string(), platformId: z.string(),
  standardId: z.number(), resolution: z.string(), genTypes: z.array(z.number()), ratios: z.array(z.string()),
  maxDurationSeconds: z.number().nullable(), revision: z.number(),
}).nullable()

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap { jubianVideoSelection: VideoSelectionState }
  interface SessionProjectionMap { jubianVideoSelection: SessionVideoSelection | null }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Configured, delegated or explicit user video selection; independent of the dialogue model and remote project defaults. */
    'jubian/video-selection': { selection: SessionVideoSelection; menuSession?: string }
  }
}
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The video catalogue, selected specification or caller could not be validated. */
    'jubian-video/rejected': {}
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * Historical extraction advice preserved as ordinary context; no current producer injects it.
     * @persistenceAttribution
     */
    'jubian-video-reuse': { kind: 'jubian-video-reuse' } & ContextFormed
    /**
     * Video-model selection and related advisory checks; consumers preserve the text as ordinary context.
     * @persistenceAttribution
     */
    'jubian-video-selection': { kind: 'jubian-video-selection' }
  }
}

/** Schema for the current selected provider, model and resolution used by video tools. */
export const videoSelectionStateSchema = z.object({
  selection: videoSelectionSchema,
  menuSession: z.string().optional(),
})
/** Validated session state that identifies the selected video model and its scope. */
export type VideoSelectionState = z.infer<typeof videoSelectionStateSchema>
