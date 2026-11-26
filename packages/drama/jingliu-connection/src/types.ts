import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Project explicitly associated with a local conversation. */
export interface SelectedProject { id: string; title: string }

/** Data rendered by the Muse production panels. */
export interface StudioProject {
  id: string
  title: string
  episodes: number
  shots: number
  completed: number
  role: string
  thumbnail: string
  /** Production mode key, such as `drama`, `narration` or `anime`; '' when unknown. */
  mode: string
  /** Frame ratio such as `9:16`; '' when unknown. */
  aspect: string
  /** ISO creation time; '' for productions the studio never dated. */
  createdAt: string
  /** Technical defaults chosen at creation; '' where not set. */
  profile: { videoModel: string; generationMode: string; resolution: string }
}

/** The choices the studio offers for a new production. */
export interface StudioCatalog {
  /** Production modes with the art styles each allows, first style the default. */
  modes: { key: string; label: string; styles: { key: string; label: string; enabled: boolean }[] }[]
  aspects: string[]
  resolutions: string[]
  imageModels: { id: string; name: string }[]
  videoModels: { id: string; name: string }[]
  generationModes: { id: string; name: string }[]
}

/** Settings of a production to create; every value comes from {@link StudioCatalog}, '' for the studio default. */
export interface StudioNewProject {
  title: string
  mode: string
  artStyle: string
  aspect: string
  resolution: string
  videoModel: string
  imageModel: string
  generationMode: string
}

/** A production asset or a view-only reference from the signed-in studio library. */
export interface StudioAsset {
  id: string
  name: string
  kind: string
  thumbnail: string
  description: string
  referenceOnly: boolean
  /** Productions that use this asset. */
  uses: number
}

/** A page of shared assets and the total matching count. */
export interface StudioLibrary {
  total: number
  items: StudioAsset[]
}

/** Filter and offset for a shared asset page. */
export interface StudioLibraryQuery {
  kind: 'all' | 'character' | 'location' | 'prop'
  query: string
  offset: number
}

/** Allowance, spending and held credit reported by the studio. */
export interface StudioBalance {
  unlimited: boolean
  available: string
  usedFen: number
  heldFen: number
  /** Whether the studio stops generation at a zero balance; null when the studio does not say. */
  enforced: boolean | null
}

/** A signed change to the balance in the studio's account ledger. */
export interface StudioBillingEntry {
  /** Timestamp reported by the studio. */
  time: string
  /** Studio entry type, or `other` for an unrecognized type. */
  kind: 'adjust' | 'allot' | 'grant' | 'hold' | 'other' | 'reclaim' | 'refund' | 'revoke' | 'settle' | 'spend'
  /** Balance movement in fen. A settlement entry records only the adjustment after the hold. */
  amountFen: number
  /** The generation job that a hold or settlement belongs to; absent for a grant or a charge without a job. */
  jobId?: string
}

/** The signed-in account's credit and most recent ledger entries. */
export interface StudioBillingDetails {
  balance: StudioBalance
  /** Newest first, or null when the studio has no ledger for the account. */
  ledger: StudioBillingEntry[] | null
}

/** One person whose credit the signed-in administrator or group lead manages. */
export interface StudioCreditPerson {
  userId: number
  name: string
  /** Organization role; empty for a person in no group. */
  role: string
  /** Name of the direct superior; empty at the top and for a person in no group. */
  group: string
  balanceFen: number
  /** Whether a credit account exists; a person in no group may have none, and cannot receive credit then. */
  account: boolean
  active: boolean
  self: boolean
}

/** Credit the signed-in administrator or group lead manages. */
export interface StudioCredit {
  /** The caller's own organization role. */
  role: string
  /** Whether grants leave the caller's own balance untouched. */
  unlimited: boolean
  availableFen: number
  /** Whether the studio stops generation at a zero balance; null when the studio does not say. */
  enforced: boolean | null
  people: StudioCreditPerson[]
}

/** One numbered transfer the owner confirmed. */
export interface StudioCreditRequest {
  /** 16 to 64 letters, digits, `_` or `-`; the studio applies one number at most once. */
  requestId: string
  kind: 'grant' | 'revoke'
  userId: number
  amountFen: number
}

/** A transfer the studio applied. */
export interface StudioCreditTransfer extends StudioCreditRequest {
  /** The person's balance right after this transfer. */
  availableFen: number
}

/** Project-specific model overrides and video resolution from the native studio. */
export interface StudioOptions {
  projectId: string
  resolution: string
  resolutions: string[]
  models: { id: string; name: string }[]
  projectModel: string
  character: string
  location: string
  prop: string
}

/** A single changed project field; other users' concurrent settings are preserved. */
export type StudioSetting = 'resolution' | 'character' | 'location' | 'prop'

/** Current reference display preference for a production. */
export interface StudioPreferences {
  projectId: string
  hidePromptChips: boolean
}

/** Production-wide configuration of one project, read-only in the workbench. */
export interface StudioConfig {
  projectId: string
  title: string
  /** Frame ratio such as `9:16`. */
  aspect: string
  artStyle: string
  /** `drama` (live-action story) or `narration` (narrated drama), as the studio names it. */
  mode: string
  resolution: string
  imageModel: string
  videoModel: string
}

/** One episode of a production. */
export interface StudioEpisode {
  /** Episode number as the studio counts it, from 1. */
  number: number
  title: string
  hasShots: boolean
}

/** One shot of an episode with its locked or generated video prompt. */
export interface StudioShot {
  id: string
  /** Position within the whole production. */
  order: number
  episode: number
  /** Position within its episode, from 1. */
  index: number
  prompt: string
  characters: string[]
  location: string
  props: string[]
  durationSec: number | null
  hasVideo: boolean
  /** Why the last generation failed, or ''. */
  failReason: string
  stale: boolean
}

/** A video task of one shot that has not finished. */
export interface StudioShotTask {
  state: 'queued' | 'running'
  /** Percent reported by the studio; null while the task covers more shots than this one. */
  progress: number | null
}

/** Where one shot stands, without its prompt text or media. */
export interface StudioShotProgress {
  id: string
  /** Position within the whole production. */
  order: number
  episode: number
  /** Position within its episode, from 1. */
  index: number
  durationSec: number | null
  /** Whether the shot has the locked prompt that video generation requires. */
  locked: boolean
  hasVideo: boolean
  /** Why the last generation failed, or ''. */
  failReason: string
  stale: boolean
  /** The task generating this shot's video now, or null. */
  task: StudioShotTask | null
}

/** Where one production stands: its episodes, shots, asset images and unfinished tasks. */
export interface StudioProgress {
  projectId: string
  title: string
  /** Frame ratio such as `9:16`; '' when unknown. */
  aspect: string
  episodes: StudioEpisode[]
  shots: StudioShotProgress[]
  /** Assets of the production and how many of them have an image. */
  assets: { total: number; ready: number }
  /** Tasks of any kind that have not finished. */
  activeTasks: number
}

/** One generated version of a shot's video. */
export interface StudioShotVersion {
  number: number
  model: string
  videoPath: string
  createdAt: string
}

/** The media of one shot: the video in use, its first frame and every version. */
export interface StudioShotMedia {
  shotId: string
  videoPath: string
  firstFramePath: string
  adoptedVersion: number | null
  versions: StudioShotVersion[]
}

/** A character, location, prop, blocking diagram or other asset of one production. */
export interface StudioProjectAsset {
  id: string
  kind: string
  name: string
  imagePath: string
  prompt: string
  /** Where a blocking diagram applies, as the studio words it (scene and shots); empty for other kinds. */
  scope: string
}

/** A voice, narration, music or sound-effect clip of one production. */
export interface StudioAudioClip {
  id: string
  kind: string
  text: string
  path: string
  durationSec: number | null
}

/** Everything the workbench's asset page shows for one production. */
export interface StudioProjectAssets {
  assets: StudioProjectAsset[]
  audio: StudioAudioClip[]
}

/**
 * How the client shows one studio image: an inline copy, or a file on this computer that the client reads through the
 * Host's authenticated file route. Only a desktop Host returns files.
 */
export type StudioImage = { kind: 'inline'; url: string } | { kind: 'file'; path: string }

/** One studio video of a production, to be played from the workspace of a conversation. */
export interface StudioVideoRequest {
  /** Conversation whose workspace holds the production's media folder. */
  sessionId: SessionId
  /** Production the video belongs to. */
  projectId: string
  /** Stored video address. */
  path: string
}
