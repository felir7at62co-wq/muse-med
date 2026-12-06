/** Public JSON types shared by project-budget tools, Remote services and clients. */

/** Real paid costs and outstanding reservations for a scoped group of cloud HD orders. */
export type UpscaleBatchBudget = {
  batch_id: string
  source_task_ids: number[]
  limit_cny: string
  actual_cny: string
  reserved_cny: string
  remaining_cny: string | null
  accounting_complete: boolean
}

/** The effective project authorization and unchanged append-only accounting. */
export interface ProjectBudget {
  script_id: number
  limit_cents: number | null
  unit: string
  source: 'project' | 'default' | 'unconfigured'
  upscale_batches?: UpscaleBatchBudget[]
  episode_video_limits_cents?: Record<string, number>
  settled_cents: number
  reserved_cents: number
  remaining_cents: number | null
  revision: string
  authorization_path: string
  note: string
  accounting_complete: boolean
}
