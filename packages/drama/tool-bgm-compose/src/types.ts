/** Types shared by the short-drama BGM composer. */

import type { BgmLicenseRecord, BgmUsage, LicenseInfo } from '@deepseek-ai/dsh-bgm-license-info'

/** One story interval assigned to one source track. */
export interface BgmPlanSegment {
  /** Selected candidate's audio/mood labels, copied with its source identity. */
  readonly tags?: string[]
  /** Actual plot development and intended audience response for this interval. */
  readonly story_context?: string
  /** Meaning of the actual dialogue, including subtext, irony or absence of speech. */
  readonly dialogue_context?: string
  /** Source-backed plot reason for an intentionally abrupt musical change. */
  readonly transition_reason?: string
  /** Human-readable track name. */
  readonly track: string
  /** Source audio path; absolute or relative to the project. */
  readonly source: string
  /** Optional stable catalog track identity. */
  readonly track_id?: string
  /** Declared audio license facts; omission remains unknown. */
  readonly license_info?: Partial<LicenseInfo>
  /** First second on the episode body timeline. */
  readonly start_seconds: number
  /** Exclusive end second on the episode body timeline. */
  readonly end_seconds: number
  /** Story reason for this selection. */
  readonly reason: string
  /** Optional caller-approved source offset. */
  readonly source_start_seconds?: number
  /** Optional frozen source digest. */
  readonly source_sha256?: string
  /** Optional measured valence from candidate matching. */
  readonly valence?: number
  /** Optional measured arousal from candidate matching. */
  readonly arousal?: number
}

/** One episode row in a BGM plan. */
export interface BgmEpisodePlan {
  /** Episode number, conventionally two digits. */
  readonly episode: string
  /** Declared distribution use; omission remains unknown. */
  readonly intended_use?: BgmUsage
  /** Explicit music choice; omission retains contiguous legacy plans. */
  readonly music_decision?: 'music' | 'none'
  /** Required explanation when an explicit music choice is supplied. */
  readonly decision_reason?: string
  /** Body duration excluding the ending. */
  readonly body_duration_seconds: number
  /** Crossfade duration centered on each adjacent segment boundary. */
  readonly crossfade_seconds?: number
  /** Ordered story intervals; explicit music plans may leave silent gaps. */
  readonly segments: BgmPlanSegment[]
}

/** One validated segment with its source contribution length. */
export interface ValidatedBgmSegment extends BgmPlanSegment {
  /** Source duration consumed before adjacent overlaps are removed. */
  readonly inputDurationSeconds: number
}

/** One completed external command. */
export interface ProcessOutcome {
  /** Exit code; non-zero is failure. */
  readonly code: number
  /** Captured standard output. */
  readonly stdout: string
  /** Captured standard error. */
  readonly stderr: string
}

/** Injectable process runner used by media operations and tests. */
export interface ProcessChannel {
  /**
   * Run one command to completion.
   * @param command - Executable path.
   * @param args - Command arguments.
   * @param signal - Optional cancellation signal.
   * @returns Captured process outcome.
   */
  run(command: string, args: readonly string[], signal?: AbortSignal): Promise<ProcessOutcome>
}

/** Detected source offset and the evidence used for it. */
export interface SourceStart {
  /** Source offset in seconds. */
  readonly seconds: number
  /** Detection method. */
  readonly kind: 'explicit' | 'onset'
}

/** FFmpeg operations required by the composer. */
export interface MediaToolkit {
  /**
   * Detect the first audible onset in the analysis window.
   * @param source - Source audio path.
   * @param signal - Optional cancellation signal.
   * @returns Detected offset.
   */
  detectSourceStart(source: string, signal?: AbortSignal): Promise<SourceStart>
  /**
   * Measure exactly the source window used by the mix graph.
   * @param source - Source audio path.
   * @param startSeconds - Source offset.
   * @param durationSeconds - Window duration.
   * @param integrated - Also measure integrated loudness and true peak for normalized mixes.
   * @param signal - Optional cancellation signal.
   * @returns Mean decibels and, when requested, the EBU R128 measurements.
   */
  measureWindow(source: string, startSeconds: number, durationSeconds: number, integrated: boolean, signal?: AbortSignal): Promise<{
    meanDb: number
    loudness?: WindowLoudness
  }>
}

/** Measurements from a single pass over the portion of music used in one segment. */
export interface WindowLoudness {
  /** Integrated loudness in LUFS. */
  readonly integratedLufs: number
  /** Maximum reconstructed peak across channels in dBTP. */
  readonly truePeakDb: number
}

/** Supported BGM composer operation. */
export type DramaBgmMethod = 'preview' | 'compose' | 'verify'

/** Model-facing call after snake_case mapping. */
export interface DramaBgmArguments {
  /** Operation to run. */
  readonly method: DramaBgmMethod
  /** Short-drama project root. */
  readonly project: string
  /** Positive episode number. */
  readonly episode: number
  /** Episode timeline JSON path. */
  readonly timeline: string
  /** BGM plan JSON path. */
  readonly plan: string
  /** WAV output path; defaulted for compose and required by verify. */
  readonly output?: string
}

/** One analyzed segment in a composer report. */
export interface BgmSegmentReport {
  /** Frozen selection labels and narrative notes; these are not independent listening approval. */
  readonly tags?: string[]
  /** Plot development and audience-response note retained from selection. */
  readonly story_context?: string
  /** Meaning of the real dialogue retained from selection. */
  readonly dialogue_context?: string
  /** Plot basis for a deliberately larger musical transition. */
  readonly transition_reason?: string
  /** Stable catalog identity, when supplied by the plan. */
  readonly track_id?: string
  /** Normalized audio license declaration, not independently verified rights. */
  readonly license_info: LicenseInfo
  /** Track label from the plan. */
  readonly track: string
  /** Resolved source path. */
  readonly source: string
  /** Actual source SHA-256. */
  readonly source_sha256: string
  /** Story timeline start. */
  readonly start_seconds: number
  /** Story timeline end. */
  readonly end_seconds: number
  /** Story reason from the plan. */
  readonly reason: string
  /** Source contribution duration before overlap removal. */
  readonly input_duration_seconds: number
  /** Selected source offset. */
  readonly source_start_seconds: number
  /** How the source offset was selected. */
  readonly source_start_kind: 'explicit' | 'onset'
  /** Source-window mean volume. */
  readonly source_mean_db: number
  /** Applied source-window gain. */
  readonly applied_gain_db: number
  /** Optional measured valence copied from the plan. */
  readonly valence?: number
  /** Optional measured arousal copied from the plan. */
  readonly arousal?: number
}

/** Parsed audio facts returned by ffprobe. */
export interface ProbedAudio {
  /** Container format names reported by ffprobe. */
  readonly formatName: string
  /** Audio codec. */
  readonly codec: string
  /** Sample rate in hertz. */
  readonly sampleRate: number
  /** Channel count. */
  readonly channels: number
  /** Container duration in seconds. */
  readonly durationSeconds: number
  /** Container size in bytes. */
  readonly sizeBytes: number
}

/** Audio facts returned by ffprobe. */
export interface BgmMediaReport {
  /** Audio codec or an empty string before output exists. */
  readonly codec: string
  /** Sample rate in hertz. */
  readonly sample_rate: number
  /** Channel count. */
  readonly channels: number
  /** Container duration in seconds. */
  readonly duration_seconds: number
  /** File size in bytes. */
  readonly size_bytes: number
  /** File SHA-256 or an empty string before output exists. */
  readonly sha256: string
}

/** Canonical report returned by every composer operation. */
export interface DramaBgmReport {
  /** Explicit plan choice, when declared. */
  readonly music_decision?: 'music' | 'none'
  /** Explanation copied from an explicit plan choice. */
  readonly decision_reason?: string
  /** No WAV is generated or verified for a no-music choice. */
  readonly status?: 'no_added_music'
  /** Preview analyzes a plan, not an audible final mix. */
  readonly preview_notice?: string
  /** Declared use of the selected episode. */
  readonly intended_use: BgmUsage
  /** License declarations and use risks, including for verify without source analysis. */
  readonly license_records: BgmLicenseRecord[]
  /** Operation that produced the report. */
  readonly method: DramaBgmMethod
  /** Two-digit episode number. */
  readonly episode: string
  /** Absolute project path. */
  readonly project: string
  /** Absolute plan path. */
  readonly plan: string
  /** Absolute timeline path. */
  readonly timeline: string
  /** Output WAV path. */
  readonly output: string
  /** Report sidecar path for compose, otherwise empty. */
  readonly report: string
  /** Body duration excluding the ending. */
  readonly body_duration_seconds: number
  /** Crossfade duration. */
  readonly crossfade_seconds: number
  /** Analyzed segments; verify returns the plan intervals without source analysis. */
  readonly segments: BgmSegmentReport[]
  /** Other episodes declaring the same ordered source sequence. */
  readonly repeated_sequence_episodes: string[]
  /** Every episode in the plan directory whose tracks this call was checked against. */
  readonly batch_episodes: string[]
  /** Batch rules this plan breaks, each with the change to make; empty when it breaks none. */
  readonly policy_findings: BgmPolicyFinding[]
  /** Output media facts. */
  readonly media: BgmMediaReport
}

/** One batch policy rule the plan breaks, with the change the agent should make. */
export interface BgmPolicyFinding {
  /** Rule identifier: R1 tracks per episode, R2 repeat inside one episode, R3 episodes per track, R4 fresh tracks, R5 cut placement. */
  readonly rule: string
  /** What the batch shows. */
  readonly detail: string
  /** What to change before delivering. */
  readonly fix: string
}

/** Validated values used by preview and compose. */
export interface ValidatedBgmEpisodePlan {
  /** Body duration excluding the ending. */
  readonly bodyDurationSeconds: number
  /** Crossfade duration. */
  readonly crossfadeSeconds: number
  /** Ordered segments with derived source lengths. */
  readonly segments: ValidatedBgmSegment[]
}
