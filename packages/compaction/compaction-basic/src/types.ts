/**
 * Configuration vocabulary for the replay-aware basic compaction backend.
 *
 * @module @deepseek-ai/dsh-compaction-basic/types
 */

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'compaction': true
  }
}

import type { LlmCallConfig } from '@deepseek-ai/dsh-llm'

/** Policy fields shared by the default policy and exact model overrides. */
export interface CompactionPolicyConfig {
  /** Adapt headroom, retained tail and summary output to smaller model windows; defaults to false. */
  adaptiveBudget?: boolean
  /** Window fraction for pressure; capped at context window minus reserved output and `headroomTokens`. Defaults to `0.8`. */
  thresholdRatio?: number
  /**
   * Optional positive estimated compaction target; also caps the pressure
   * threshold. Retained context may continue below the calibrated safe input
   * budget without changing model capacity.
   */
  workingTokenLimit?: number
  /**
   * Optional positive hard ceiling for continuing with retained context after a
   * working-budget recovery misses `workingTokenLimit`. The continuation bound is
   * the lower of this ceiling and the calibrated safe input budget; at or above
   * it the request stops with a capacity error. Set it below a provider's real
   * request rejection line when the declared context window is larger. It also
   * caps summary input at this ceiling minus the summary output cap and tool
   * declarations, and a recovery at or above the bound summarizes the largest
   * feasible older range once even when that cannot reach the target.
   */
  continueCeilingTokens?: number
  /**
   * Optional non-negative token margin. After a working-budget recovery misses its
   * target in a turn, later requests of the same turn continue without another
   * recovery until the working context grows by this margin past that attempt.
   * Unset repeats recovery on every request above the target.
   */
  recoveryRegrowthTokens?: number
  /** Additional pressure headroom beyond the routed output reservation. Non-negative integer; defaults to `65536`. */
  headroomTokens?: number
  /**
   * Requested recent context as a fraction of context window minus reserved
   * output tokens. Pressure may reduce it to fit fixed content and a checkpoint.
   * Defaults to `0.16`.
   */
  retainRatio?: number
  /** Requested absolute recent-context budget; pressure may reduce it to fit a checkpoint. Mutually exclusive with `retainRatio`. */
  retainTokens?: number
  /** Summary provider; set together with `summarizationModel`, or inherit the conversation target. */
  summarizationProvider?: string
  /** Summary model; set together with `summarizationProvider`, or inherit the conversation target. */
  summarizationModel?: string
  /** Provider generation cap for summarization. Defaults to the resolved `headroomTokens`; an explicit cap must be positive. */
  maxTokens?: number
  /** Extra attempts after the first compaction when pressure remains above threshold. Defaults to `1`. */
  compactionRetries?: number
  /** Maximum recovery retries after canonical overflow or local working-budget rejection; `0` disables recovery. Defaults to `1`. */
  maxOverflowRetries?: number
}

/** Exact provider/model override merged over the default compaction policy. */
export interface ModelCompactPolicyConfig extends CompactionPolicyConfig {
  /** Registered provider route to match. */
  provider: string
  /** Exact routed model id to match within `provider`. */
  model: string
}

/** Basic compaction configuration with an optional exact-target policy table. */
export interface BasicCompactionConfig extends CompactionPolicyConfig {
  /** Exact provider/model overrides; duplicate targets fail plugin load. */
  modelPolicies?: ModelCompactPolicyConfig[]
  /** Enable automatic pressure, working-budget checks and overflow recovery. Defaults to `true`. */
  auto?: boolean
  /** Number of largest context entries a working-budget capacity error names. Non-negative integer; defaults to `3`. */
  capacityReportEntries?: number
}

/** Exactly one validated retention form. */
export type ResolvedRetention =
  | { readonly retainRatio: number; readonly retainTokens?: never }
  | { readonly retainRatio?: never; readonly retainTokens: number }

/** Validated policy fields shared before and after exact-target matching. */
interface ResolvedPolicyFields {
  readonly adaptiveBudget: boolean
  readonly thresholdRatio: number
  readonly workingTokenLimit?: number
  readonly continueCeilingTokens?: number
  readonly recoveryRegrowthTokens?: number
  readonly headroomTokens: number
  readonly summarizationProvider: string
  readonly summarizationModel: string
  readonly maxTokens: number
  readonly compactionRetries: number
  readonly maxOverflowRetries: number
}

/** Validated immutable config whose target-specific defaults remain unresolved. */
export type ResolvedConfig = ResolvedPolicyFields & ResolvedRetention & {
  readonly modelPolicies: readonly Readonly<ModelCompactPolicyConfig>[]
  readonly auto: boolean
  readonly capacityReportEntries: number
}

/** Fully merged policy for one routed conversation target, before capacity scaling. */
export type ResolvedTargetPolicy = ResolvedPolicyFields & ResolvedRetention & {
  readonly target: Pick<LlmCallConfig, 'provider' | 'model'>
}

/** One routed model's concrete pressure and retention budget. */
export type ResolvedCompactSpec = Omit<ResolvedTargetPolicy, 'retainRatio' | 'retainTokens' | 'headroomTokens'> & {
  /** Adapter-declared full window; token budgets below exclude reserved output tokens. */
  readonly contextWindow: number
  readonly thresholdTokens: number
  readonly retainTokens: number
}
