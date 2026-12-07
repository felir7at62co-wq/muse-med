/** Public JSON types shared by project-budget tools, Remote services and clients. */

/** The effective project authorization and unchanged append-only accounting. */
export interface ProjectBudget {
  script_id: number
  limit_cents: number | null
  unit: string
  /**
   * `project`: a saved ceiling applies. `uncapped`: no saved ceiling and the ledger sends paid calls
   * without one. `unconfigured`: no saved ceiling and paid calls are refused until one is saved.
   */
  source: 'project' | 'uncapped' | 'unconfigured'
  /** Approved base video ceilings in CNY cents, by provider episode. */
  episode_video_limits_cents?: Record<string, number>
  /** Accepted spend: each request at its tasks' `real_cost` once read, otherwise at its quote or estimate. */
  settled_cents: number
  reserved_cents: number
  remaining_cents: number | null
  revision: string
  authorization_path: string
  note: string
  accounting_complete: boolean
}
