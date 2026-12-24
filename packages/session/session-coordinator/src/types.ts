/** Durable assignments between a routing Session and ordinary execution Sessions. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MessageId } from '@deepseek-ai/dsh-llm/brand'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { ProductionStep, ScheduledStep } from './production-step.ts'

/** Coordinator-owned goal identity, independent of the execution Session. */
export type CoordinationTaskId = Branded<'CoordinationTaskId'>

/** One execution revision's delivery and settlement state. */
export type AssignmentStatus = 'dispatching' | 'reconciling' | 'accepted' | 'running' | 'finishing'
  | 'needs-report' | 'interrupted' | 'stopping' | 'stopped'
  | 'completed' | 'blocked' | 'needs-input' | 'failed'

/** A worker's explicit account; completion remains distinct from human acceptance. */
export interface WorkerReport {
  readonly outcome: 'completed' | 'blocked' | 'needs-input' | 'failed'
  readonly candidate?: { readonly video: string; readonly draft: string } | undefined
  readonly summary: string
  /** Paths declared by successful native present calls in this assignment. */
  readonly files: readonly { readonly path: string; readonly description?: string | undefined }[]
  readonly throughSeq: number
}

/** Scope admitted from the original owner message for a batch of personal-review candidates. */
export interface ReviewBatchBasis {
  readonly sourceId: MessageId
  readonly projectDir: string
  readonly firstEpisode: number
  readonly lastEpisode: number
}

/** Immutable request and mutable receipt for one revision of a goal. */
export interface Assignment {
  readonly revision: number
  readonly key: string
  /** SHA-256 of the complete explicit routing request for conflicting-key detection. */
  readonly requestHash: string
  /** Main's short routing note; never human-authored requirements. */
  readonly instructions: string
  readonly reason: string
  readonly sourceSeq: number
  /** The verified current Main input explicitly asked to run this production without interactive questions. */
  readonly unattendedProduction?: true | undefined
  readonly humanReview?: { readonly project: number; readonly episode: number } | undefined
  readonly reviewBasis?: ReviewBatchBasis | undefined
  readonly production?: ScheduledStep | undefined
  /** Existing worker input and log position recorded at reconciliation; reconciliation never replays its business command. */
  readonly reconciliation?: {
    readonly throughSeq: number
    readonly humanSeq: number
    readonly humanMessageId: MessageId
  } | undefined
  readonly messageId: MessageId
  /** Stable relay metadata identity; never presented as human-authored requirements. */
  readonly briefId: MessageId
  /** New delivery identities for the exact verified human messages, in revision order. */
  readonly forwardedIds: readonly MessageId[]
  readonly sessionId: SessionId
  readonly createSession: boolean
  /** An unattended assignment waiting for its named worker; queued work owns no worker or slot yet. */
  readonly queuedForWorker?: boolean | undefined
  /** Recoverable workspace or model issues visible in the worker brief and owner receipt. */
  readonly warnings?: readonly string[] | undefined
  readonly cwd: string
  /** Directory in which the human supplied relative input references. */
  readonly sourceCwd: string | null
  readonly videoKey: string | null
  readonly status: AssignmentStatus
  readonly report: WorkerReport | null
  readonly issue: string | null
  readonly noticeId: MessageId
  /** Native receipt for the most recent terminal notification; null until one is durably enqueued. */
  readonly notifiedStatus: AssignmentStatus | null
  /** Most recent direct worker input requiring Main reconciliation; retained across receipt delivery. */
  readonly changedInputSeq?: number | undefined
  /** Input-change notification already durably delivered to Main. */
  readonly notifiedInputSeq?: number | undefined
  /** Present on a revision the unattended policy created; it forwards no new Main input of its own. */
  readonly redispatch?: {
    /** Status of the previous revision that triggered the re-dispatch. */
    readonly after: AssignmentStatus
  } | undefined
  /** Present once the unattended policy stops resolving this revision automatically. */
  readonly attention?: TaskAttention | undefined
}

/** Why an unattended task needs a person, and when the coordinator recorded it. */
export interface TaskAttention {
  readonly reason: string
  /** Epoch milliseconds. */
  readonly at: number
}

/** Deployment facts that change Main's routing instructions and tool list. */
export interface RoutingMode {
  /** Nobody answers questions; unresolved tasks are re-dispatched or marked for attention. */
  readonly unattended: boolean
  /** Each task runs in its own folder under the configured task root. */
  readonly taskFolders: boolean
  /** Tools that wait for a human answer, denied to Main and to assigned workers when unattended. */
  readonly humanTools: readonly string[]
}

/** Persisted task with the complete assignment history retained for routing and retry checks. */
export interface CoordinationTask {
  readonly id: CoordinationTaskId
  readonly owner: SessionId
  readonly title: string
  readonly createdAt: number
  readonly attempts: readonly Assignment[]
}

/** Display facts captured from one authoritative task revision. */
export interface ReportTask {
  readonly id: CoordinationTaskId
  readonly title: string
  readonly revision: number
  readonly sessionId: SessionId
  readonly cwd: string
  readonly status: AssignmentStatus
  readonly report: WorkerReport | null
  readonly issue: string | null
  readonly warnings?: readonly string[]
}

/** Main's routing facts for one task's latest revision; receipts and report cards carry the presented file paths. */
export interface RoutingTask {
  readonly production?: ScheduledStep
  readonly waitingFor?: string
  readonly id: CoordinationTaskId
  readonly title: string
  readonly revision: number
  readonly sessionId: SessionId
  readonly cwd: string
  readonly status: AssignmentStatus
  readonly issue: string | null
  readonly warnings?: readonly string[]
  readonly report: {
    readonly outcome: WorkerReport['outcome']
    readonly summary: string
    readonly fileCount: number
  } | null
  /** Present only after the unattended policy marked the latest revision for attention. */
  readonly attention?: TaskAttention
}

/** Main's bounded task list; `truncated` reports rows beyond the row limit or the character budget. */
export interface RoutingTaskList {
  readonly tasks: readonly RoutingTask[]
  readonly total: number
  readonly truncated: boolean
}

/** Versioned report receipt retained in a tool result for offline chat replay. */
export interface CoordinationReport {
  readonly version: 1
  readonly owner: SessionId
  readonly tasks: readonly ReportTask[]
  readonly total: number
  readonly truncated: boolean
}

/** Agent-selected routing decision. Omitted target creates an ordinary worker. */
export interface DispatchRequest {
  readonly humanReviewEpisode?: number
  readonly production?: ProductionStep
  readonly key: string
  readonly title: string
  /** Main's short routing note; never human-authored requirements. */
  readonly instructions: string
  readonly reason: string
  readonly sessionId?: SessionId
  readonly cwd?: string
  /** Omitted starts an independent goal; present continues that goal with an expected revision. */
  readonly taskId?: CoordinationTaskId
  readonly expectedRevision?: number
}

/** Main-authorized report recovery against a quiescent original worker. */
export interface ReconcileRequest {
  readonly key: string
  readonly taskId: CoordinationTaskId
  readonly expectedRevision: number
  /** Optional check: reject when the worker log advanced past this event. */
  readonly expectedWorkerSeq?: number
  /** Main's short routing note; never human-authored requirements. */
  readonly instructions: string
  readonly reason: string
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * Routing instructions or worker receipts, never human-authored authority.
     * @persistenceAttribution
     */
    'muse-coordination': {
      readonly kind: 'muse-coordination'
      readonly taskId: CoordinationTaskId
      readonly revision: number
      readonly sender: SessionId
      readonly purpose: 'assignment' | 'receipt'
    } & ContextFormed
  }
}
