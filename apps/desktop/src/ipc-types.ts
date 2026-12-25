/** Shared Desktop IPC payload types without Host runtime dependencies. */

/** Backend availability presented by the desktop window. */
export type DesktopBackendState =
  | { readonly phase: 'starting' }
  | { readonly phase: 'ready' }
  /** Rendered message, the original error, and whether the packaged application can still rebuild the profile. */
  | { readonly phase: 'error'; readonly message: string; readonly failure: unknown; readonly profileRecovery?: boolean }
