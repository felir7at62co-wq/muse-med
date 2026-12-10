import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-subprocess';
import type {} from '@deepseek-ai/dsh-sandbox-policy';
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox';
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess';

/** Deployment fields never store signing credentials. */
export interface HongguoDownloadConfig {
  maxMergeEpisodes?: number; maxMergeBytes?: number; mergeTimeoutMs?: number; mergeThreads?: number;
  mergePreset?: string; mergeFrameRate?: number; mergeCrf?: number; mergeAudioBitrate?: number; mergeDurationToleranceMs?: number;
  taskDirectory?: string; taskMaxRecords?: number; taskMaxStateBytes?: number; taskPollIntervalMs?: number;
  taskControlWaitMs?: number; taskLockWaitMs?: number;
  quality?: '1080p' | '720p' | 'auto'; sdkMaxHeight?: number | null; sdkSourceBudgetMs?: number;
  legacyBackend?: 'v1' | 'v2'; v2RuntimeDir?: string; v2StateDir?: string; v2Quality?: '1080p' | '720p' | '540p' | '480p' | '360p';
  v2PollIntervalMs?: number; v2RequestTimeoutMs?: number; v2StartupTimeoutMs?: number; v2ShutdownTimeoutMs?: number;
  v2MaxLineBytes?: number; v2MaxPendingRequests?: number; v2MaxEpisodesPerJob?: number; v2EpisodesAtOnce?: number; v2ConnectionsPerFile?: number;
  sourceMode?: 'legacy' | 'manifest' | 'public'; legacyAppDir?: string; signServer?: string;
  signTokenEnv?: string; catalogPath?: string; outputRoot?: string; mediaHosts?: string[]; mediaPorts?: number[];
  pythonExecutable?: string; ffmpegExecutable?: string; ffprobeExecutable?: string;
  bytevc2Executable?: string; bytevc2Concurrency?: number; bytevc2Threads?: number;
  decryptionConcurrency?: number; maxDecryptionBytes?: number; decryptionWorkerHeapMb?: number;
  javaExecutable?: string; signerStartupTimeoutMs?: number; signerHeapMb?: number;
  signerPollIntervalMs?: number; signerPortAttempts?: number;
  bootstrapDevices?: boolean; deviceBootstrapTimeoutMs?: number;
  mediaUserAgent?: string; retryDelayMs?: number; sourceRetries?: number; sourceRetryDelayMs?: number; deferredSourceCooldownMs?: number;
  mediaRequestIntervalMs?: number; mediaIdleTimeoutMs?: number; mediaBatchSize?: number;
  mediaConnections?: number; mediaConnectionLimit?: number; mediaSegmentMinBytes?: number;
  emptySourceCooldownMs?: number; resumeSearchDepth?: number; resumeSearchEntries?: number;
  requestTimeoutMs?: number; downloadTimeoutMs?: number; callTimeoutMs?: number;
  mediaProcessGraceMs?: number;
  maxResponseBytes?: number; maxEpisodeBytes?: number; maxSeries?: number; concurrency?: number; retries?: number;
}
export interface DownloadOptions {
  seriesIds: string[]; sourceMode?: 'legacy' | 'manifest' | 'public'; episodes?: number[]; outputDir?: string;
  quality?: '1080p' | '720p' | 'auto';
}
export interface DownloadedEpisode {
  index: number; title: string; path: string; durationSeconds: number | null; bytes: number; sha256: string;
  sourceBytes: number | null; sourceSha256: string | null; encryptedSource: boolean | null; convertedFrom?: 'bytevc2'; origin?: 'engine-output';
  width?: number | null; height?: number | null; quality?: string | null; videoCodec?: string | null;
  format: 'mp4'; validationLevel: 'ffprobe-full-decode-sha256'; fullDecodeChecked: true;
  /** Duration the catalog states for the episode, or null when it states none. */
  expectedDurationSeconds?: number | null;
  /** Whether the Hongguo website opens the episode, or null when the catalog does not say. */
  webAvailable?: boolean | null;
  /** Engine route that served the episode, when the engine names one. */
  sourceRoute?: string;
  /** Whether the episode is probably only the opening of a locked episode; information only, never a refusal. */
  previewSuspected?: boolean;
}
export interface DownloadFailure {
  ok: false; complete: false; code: string; message: string; sourceBackend?: 'v2';
  safeReason?: string; freeUsed?: number; freeLimit?: number;
  /** For `operation_failed`: a recognized engine diagnostic or system cause. */
  cause?: string;
  upstreamCode?: number | string; sourceStage?: 'catalog' | 'video_model' | 'source_api'; retryable?: boolean;
  sourceFailures?: { source: 'web' | 'app' | 'api' | 'sdk' | 'openhongguo'; code: string; registrationFailure?: string }[];
  httpStatus?: number; responseBytes?: number;
  path?: string; checkpoint?: string; cleanupPendingPath?: string; retainedEpisodeCount?: number; reusedEpisodeCount?: number;
  /** Why a native process was retained: this Host lost its exit confirmation, or an earlier run left a lease in this workspace. */
  cleanupCause?: 'exit_unconfirmed' | 'pending_lease';
  /** Processing stage whose exit was not confirmed, such as `probe`, `decode`, `convert`, `decrypt-worker` or `merge`. */
  cleanupStep?: string;
  requestedQuality?: '1080p' | '720p' | 'auto';
  remainingEpisodeCount?: number; discoveryTruncated?: boolean; resume?: DownloadOptions;
  /** Chinese sentences naming the verified episodes that are probably only previews; absent when none is suspected. */
  previewNotice?: string;
}
export interface DownloadResult {
  ok: true; sourceBackend?: 'v2'; sourceMode: 'legacy' | 'manifest' | 'public'; complete: boolean; path: string; validatedBytes: number;
  checkpoint: string; retainedEpisodeCount: number; reusedEpisodeCount: number; remainingEpisodeCount: number;
  newlyDownloadedEpisodeCount: number; discoveryTruncated: boolean; sourceIdentity: string | null;
  requestedQuality: '1080p' | '720p' | 'auto';
  validationLevel: 'ffprobe-full-decode-sha256'; fullDecodeChecked: true; note: string;
  /** Every item's preview notice joined by newlines; absent when no episode is suspected. */
  previewNotice?: string;
  items: { seriesId: string; title: string; source: string; episodeCount: number; accessibleEpisodeCount: number | null; downloadedEpisodeCount: number;
    complete: boolean; path: string; previewSuspectedEpisodeCount: number; previewNotice: string | null; episodes: DownloadedEpisode[] }[];
}
export interface DownloadInfo {
  ok: true; sourceBackend?: 'v2'; sourceMode: 'legacy' | 'manifest' | 'public'; verifiedDownload: false; note: string;
  items: { seriesId: string; title: string; source: string; episodeCount: number; accessibleEpisodeCount: number | null;
    completeCatalog: boolean; downloaded: false; mediaUrlsVerified: false; fullSeriesAvailable: false | null }[];
}
/** Downloads require a managed subprocess provider and workspace; external destinations additionally require full-access policy. */
export class HongguoDownloadClient {
  constructor(config?: HongguoDownloadConfig, dependencies?: { subprocess?: SubprocessRuntime });
  readonly config: Readonly<Required<HongguoDownloadConfig>>;
  info(options: Pick<DownloadOptions, 'seriesIds' | 'sourceMode'>, signal?: AbortSignal): Promise<DownloadInfo | DownloadFailure>;
  resolveTaskRequest(options: DownloadOptions, workspace: string, filePolicy: SandboxExecutionPolicy): Promise<{ request: DownloadOptions & { quality: '1080p' | '720p' | 'auto'; sourceMode: 'legacy' | 'manifest' | 'public'; outputDir: string }; sourceIdentity: string | null; checkpointDirectory: string }>;
  resolveTaskOutput(request: DownloadOptions & { outputDir: string }, workspace: string, filePolicy: SandboxExecutionPolicy): Promise<{ path: string; create(): Promise<void> }>;
  download(options: DownloadOptions, signal?: AbortSignal, workspace?: string, filePolicy?: SandboxExecutionPolicy, observer?: { onProgress?(progress: Record<string, number | string | boolean>): void | Promise<void> }): Promise<DownloadResult | DownloadFailure>;

  dispose(): Promise<void>;
}
export const name: 'muse-hongguo-download';
export const inject: readonly ['tools', 'agents', 'subprocess'];
export function resolveConfig(config?: HongguoDownloadConfig): Readonly<Required<HongguoDownloadConfig>>;
/** Register tools on the owning Cordis context; its effects dispose owned downloads on unload. */
export function apply(ctx: Context, config?: HongguoDownloadConfig): void;

export type { HongguoTaskId, HongguoRunId, HongguoTaskCaller, HongguoTaskEnvelope, HongguoTaskResult } from './tasks.js';

export type { HongguoMergeOptions, HongguoMergeResult } from './merger.js';
