/** Performance detail preference, live immediately and reconciled with accepted Host settings. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { DEFAULT_PERFORMANCE_USAGE, type ChatSettings, type PerformanceUsageMode } from '../chat-settings.ts'

/** Shared live preference for the settings row and chat statistics. */
export class PerformanceUsagePolicy {
  private readonly unsubscribe: () => void
  /** Current choice, reconciled with accepted Host settings when available. */
  readonly mode: SnapshotStore<PerformanceUsageMode>

  /**
   * @param host - Chat settings scope persisted through the Host.
   * @param initialMode - Presentation until the Host sends the resolved preference.
   */
  constructor(private readonly host: ConfigForm<ChatSettings>, initialMode: PerformanceUsageMode = DEFAULT_PERFORMANCE_USAGE) {
    this.mode = createSnapshotStore(initialMode)
    const adopt = (): void => {
      const accepted = host.getSnapshot().value?.performanceUsage
      if (accepted !== undefined) this.mode.set(accepted)
    }
    this.unsubscribe = host.subscribe(adopt)
    adopt()
  }

  /** Release the accepted-value subscription. */
  dispose(): void { this.unsubscribe() }

  /**
   * Publish a choice immediately and queue its Host write.
   * @param mode - Statistics detail selected by the user.
   */
  setMode(mode: PerformanceUsageMode): void {
    if (mode === this.mode.getSnapshot()) return
    this.mode.set(mode)
    void this.host.set('performanceUsage', mode)
  }
}
