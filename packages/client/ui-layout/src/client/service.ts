/**
 * LayoutController: the cross-plugin panel-action face behind ctx.layout.
 * Panel geometry and main-panel selection live in the root layout store;
 * the current-session selection lives with the runtime sessions service, and
 * the per-session active view dissolved into ui-conversation's session store
 * (its only consumer). What remains here is the contract other plugins'
 * apply worlds reach for panel transitions (main-panel selection and sidebar toggle,
 * right-panel show/hide from ui-sidebar-right) — writes stay inside the
 * store's declared action set, shared with the root registration.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { BoundActions, HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { createLayoutStore } from './stores.ts'

/** Identity shared by a sidebar panel entry and its main-slot occupant. */
export type MainPanelId = Branded<'MainPanelId'>

/** Identity of an additional navigation entry, unique within the layout. */
export type LayoutFeatureEntryId = Branded<'LayoutFeatureEntryId'>

/** An owner-provided action for opening a feature from another UI surface. */
export interface LayoutFeatureEntry {
  readonly id: LayoutFeatureEntryId
  /** Read the entry's label in the current locale. */
  readonly title: () => string
  /** Match alternative names without global or sticky state. */
  readonly aliases: RegExp
  /** Open through the feature's ordinary navigation path after a user gesture. */
  readonly open: () => void
}

/** Root-scoped navigation state exposed to panel-aware components. */
export interface PanelInfo {
  /** Selected global panel; null displays the current Conversation. */
  readonly activePanelId: MainPanelId | null
}

/** The layout store's bound action set (framework-baked, draft params peeled). */
export type PanelActions = BoundActions<ReturnType<typeof createLayoutStore>>

/** Panel navigation and geometry actions exposed through ctx.layout. */
export interface ILayout {
  /** Selected central panel from the same root store used by `usePanelInfo`. */
  readonly panelInfo: HostObservable<PanelInfo>
  /** Current additional navigation entries in registration order. */
  readonly featureEntries: HostObservable<readonly LayoutFeatureEntry[]>
  /**
   * Expose navigation while the feature is available.
   * @param entry - the owner's localized action and alternative names.
   * @returns an idempotent disposer that removes the entry and invalidates its open callback.
   * @throws if the id is already registered or the alias pattern is global or sticky.
   */
  registerFeatureEntry(entry: LayoutFeatureEntry): () => void
  /**
   * Select a global central panel without changing the current Session.
   * @param panelId - registered main key, or null to show the Conversation.
   * @throws if the selected main key is not registered; preserves the current selection.
   */
  selectPanel(panelId: MainPanelId | null): void
  /**
   * Start an asynchronous navigation, superseding any earlier pending navigation.
   * @returns a signal aborted by the next navigation or layout disposal; check it before committing UI state.
   */
  beginNavigation(): AbortSignal
  /** Toggle the sidebar panel (closed ⟷ contract default width). */
  toggleSidebar(): void
  /**
   * Keep the standard compact icon rail visible while a navigation shell is mounted.
   * Multiple owners may retain it independently without changing the user's width or open state.
   * @returns an idempotent disposer; the last release restores the platform's collapsed presentation.
   */
  retainSidebarRail(): () => void
  /**
   * Report the right panel's presentation without changing its expanded state.
   * @param track - whether the normal panel width reserves a grid track,
   *   including beneath a fullscreen overlay.
   * @param fullscreen - whether the panel covers the frame and hides its outer
   *   resize handle; independent of the underlying grid track.
   */
  openRightbar(track: boolean, fullscreen: boolean): void
  /** Report the right panel as hidden: no track, no handle. */
  closeRightbar(): void
}

/** Cross-plugin panel-action face (ctx.layout). */
export class LayoutController implements ILayout {
  private navigation = new AbortController()
  private readonly sidebarRailOwners = new Set<symbol>()
  private readonly featureStore = createSnapshotStore<readonly LayoutFeatureEntry[]>([])
  readonly featureEntries: HostObservable<readonly LayoutFeatureEntry[]> = this.featureStore

  /**
   * @param panels - actions of the instance shared with the root entry.
   * @param hasMainPanel - checks the live main-slot registry for a panel id.
   * @param panelInfo - root store's shared central-panel selection source.
   */
  constructor(
    private readonly panels: PanelActions,
    private readonly hasMainPanel: (id: MainPanelId) => boolean,
    readonly panelInfo: HostObservable<PanelInfo>,
  ) {}

  /**
   * Register an available feature and publish it to the layout's navigation consumers.
   * @param entry - the owner's localized navigation action and aliases.
   * @returns an idempotent disposer for this registration.
   * @throws for a duplicate id or stateful alias pattern.
   */
  registerFeatureEntry(entry: LayoutFeatureEntry): () => void {
    const entries = this.featureStore.getSnapshot()
    if (entries.some(candidate => candidate.id === entry.id)) {
      throw new Error(`layout.registerFeatureEntry: entry "${entry.id}" is already registered`)
    }
    if (entry.aliases.global || entry.aliases.sticky) {
      throw new Error(`layout.registerFeatureEntry: entry "${entry.id}" has stateful aliases`)
    }
    const registration: LayoutFeatureEntry = { ...entry, open: () => {
      if (this.featureStore.getSnapshot().includes(registration)) entry.open()
    } }
    this.featureStore.set([...entries, registration])
    return () => {
      const current = this.featureStore.getSnapshot()
      if (current.includes(registration)) this.featureStore.set(current.filter(candidate => candidate !== registration))
    }
  }

  /** Select a global panel or return to the Conversation. */
  selectPanel(panelId: MainPanelId | null): void {
    if (panelId !== null && !this.hasMainPanel(panelId)) {
      throw new Error(`layout.selectPanel: main panel "${panelId}" is not registered`)
    }
    this.navigation.abort()
    this.panels.selectPanel(panelId)
  }

  /** @returns the new pending navigation's cancellation signal. */
  beginNavigation(): AbortSignal {
    this.navigation.abort()
    this.navigation = new AbortController()
    return this.navigation.signal
  }

  /** Invalidate pending navigation and feature registrations when the layout is unloaded. */
  dispose(): void {
    this.navigation.abort()
    if (this.featureStore.getSnapshot().length > 0) this.featureStore.set([])
    if (this.sidebarRailOwners.size > 0) {
      this.sidebarRailOwners.clear()
      this.panels.setSidebarRailRetained(false)
    }
  }

  /** Retain the compact rail until this owner or the layout is disposed. */
  retainSidebarRail(): () => void {
    const owner = Symbol('sidebar rail')
    this.sidebarRailOwners.add(owner)
    if (this.sidebarRailOwners.size === 1) this.panels.setSidebarRailRetained(true)
    return () => {
      if (!this.sidebarRailOwners.delete(owner)) return
      if (this.sidebarRailOwners.size === 0) this.panels.setSidebarRailRetained(false)
    }
  }

  /** Toggle the sidebar panel (closed ⟷ contract default width). */
  toggleSidebar(): void {
    this.panels.toggleSidebar()
  }

  /** Report the right panel's track and fullscreen presentation. */
  openRightbar(track: boolean, fullscreen: boolean): void {
    this.panels.openRightbar(track, fullscreen)
  }

  /** Report the right panel as hidden: no track, no handle. */
  closeRightbar(): void {
    this.panels.closeRightbar()
  }
}
