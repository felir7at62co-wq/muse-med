import type { DesktopFileActions } from '@deepseek-ai/dsh-client-ui-file-actions/types'
/** Typed preload operations exposed only by the Electron shell. */

import type { DesktopPluginRecord, DesktopPluginCatalog, DesktopBackendState } from './ipc-types.ts'
import type { DesktopLocale } from './locale.ts'
export type { DesktopChannelState, DesktopChannelChangeResult } from '@deepseek-ai/dsh-client-ui-settings-general/types'
import type { DesktopChannelBridge, DesktopChannelState } from '@deepseek-ai/dsh-client-ui-settings-general/types'
import type { DesktopKeyboardApi, DesktopShortcutsApi } from '@deepseek-ai/dsh-client-shortcuts/protocol'
import type { IpcMainInvokeEvent } from 'electron'
import type { DesktopBrowserBridge } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import type { DesktopFileDrag } from '@deepseek-ai/dsh-util-file-drag'

/** IPC channel names kept private to the desktop application bundle. */
export const DESKTOP_IPC = {
  updatesState: 'dsh-desktop:updates-state',
  updatesInstall: 'dsh-desktop:updates-install',
  updatesCheck: 'dsh-desktop:updates-check',
  backendState: 'dsh-desktop:backend-state',
  configurationReset: 'dsh-desktop:configuration-reset',
  applicationRestart: 'dsh-desktop:application-restart',
  backendRetry: 'dsh-desktop:backend-retry',
  backendStatus: 'dsh-desktop:backend-status',
  pluginsDisableAll: 'dsh-desktop:plugins-disable-all',
  pluginsToggle: 'dsh-desktop:plugins-toggle',
  pluginsUpdate: 'dsh-desktop:plugins-update',
  pluginsRemove: 'dsh-desktop:plugins-remove',
  pluginsAdd: 'dsh-desktop:plugins-add',
  pluginsCatalog: 'dsh-desktop:plugins-catalog',
  pluginsList: 'dsh-desktop:plugins-list',
  localeGet: 'dsh-desktop:locale-get',
  attentionSound: 'dsh-desktop:attention-sound',
  fileSave: 'dsh-desktop:file-save',
  clipboardImageRead: 'dsh-desktop:clipboard-image-read',
  shortcutsInput: 'dsh-desktop:shortcuts-input',
  shortcutsCloseWindow: 'dsh-desktop:shortcuts-close-window',
  shortcutsGet: 'dsh-desktop:shortcuts-get',
  shortcutsEdit: 'dsh-desktop:shortcuts-edit',
  shortcutsChanged: 'dsh-desktop:shortcuts-changed',
  shortcutsRecording: 'dsh-desktop:shortcuts-recording',
  boot: 'dsh-desktop:boot',
  clientPluginsLoading: 'dsh-desktop:client-plugins-loading',
  clientPluginsLoaded: 'dsh-desktop:client-plugins-loaded',
  uiInteractive: 'dsh-desktop:ui-interactive',
  enterWorkspace: 'dsh-desktop:enter-workspace',
  onboardingActive: 'dsh-desktop:onboarding-active',
  onboardingApiKey: 'dsh-desktop:onboarding-api-key',
  bootFailed: 'dsh-desktop:boot-failed',
  mainTileRequest: 'dsh-desktop:main-tile-request',
  mainTile: 'dsh-desktop:main-tile',
  browserAcquire: 'dsh-desktop:browser-acquire',
  browserRelease: 'dsh-desktop:browser-release',
  browserOpenRequested: 'dsh-desktop:browser-open-requested',
  browserEscape: 'dsh-desktop:browser-escape',
  browserDownloadPage: 'dsh-desktop:browser-download-page',
  browserActiveSession: 'dsh-desktop:browser-active-session',
  directoryPick: 'dsh-desktop:directory-pick',
  fileDragPrepare: 'dsh-desktop:file-drag-prepare',
  fileDragCancel: 'dsh-desktop:file-drag-cancel',
  fileDragStart: 'dsh-desktop:file-drag-start',
  fileDragRelease: 'dsh-desktop:file-drag-release',
  deviceInfo: 'dsh-desktop:device-info',
  notificationsNotify: 'dsh-desktop:notifications-notify',
  notificationsOpenSession: 'dsh-desktop:notifications-open-session',
  systemDnsStatus: 'dsh-desktop:system-dns-status',
  systemDnsSet: 'dsh-desktop:system-dns-set',
  localeBootstrap: 'dsh-desktop:locale-bootstrap',
  localeChanged: 'dsh-desktop:locale-changed',
  updatesChannelGet: 'dsh-desktop:updates-channel-get',
  updatesChannelSet: 'dsh-desktop:updates-channel-set',
  updatesChannelChanged: 'dsh-desktop:updates-channel-changed',
  updatesStatus: 'dsh-desktop:updates-status',
  updatesOpen: 'dsh-desktop:updates-open',
  updatesPresentation: 'dsh-desktop:updates-presentation',
  nativeThemeSet: 'dsh-desktop:native-theme-set',
  windowFullscreen: 'dsh-desktop:window-fullscreen',
  windowsAppearance: 'dsh-desktop:windows-appearance',
  windowsMenu: 'dsh-desktop:windows-menu',
} as const

/** Desktop release update state rendered by desktop-owned UI. */
export type DesktopUpdatePreparationFailureKind = 'stop-failed' | 'tasks-changed' | 'tasks-unavailable' | 'fullscreen-timeout'

export interface DesktopUpdateState {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'error'
  readonly version?: string
  readonly message?: string
  /** Main-owned diagnostics without subprocess output or credentials; hidden until expanded. */
  readonly technicalDetails?: string
  readonly percent?: number
  readonly failedOperation?: 'check' | 'download' | 'install' | 'configuration'
  /** Main-owned preparation cause; UI wording is selected by the active locale. */
  readonly preparationFailure?: DesktopUpdatePreparationFailureKind
  /** Current filesystem failure, independent of previous cache cleanup attempts. */
  readonly downloadFailure?: 'space' | 'permission' | 'busy'
}

/** Classified failure copy selected by the Web locale without exposing raw updater diagnostics. */
export type DesktopUpdateFailureKind =
  | 'configuration'
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'download-space'
  | 'download-permission'
  | 'download-busy'
  | 'install'
  | 'install-network'
  | 'stop-failed'
  | 'tasks-changed'
  | 'tasks-unavailable'
  | 'fullscreen-timeout'

/** Semantic status content; actions open main-process confirmation dialogs only. */
export interface DesktopUpdatePresentation {
  readonly phase: DesktopUpdateState['phase']
  readonly version?: string
  readonly percent?: number
  readonly failure?: DesktopUpdateFailureKind
  readonly configurationError?: DesktopChannelState['error']
}

/** DNS preference saved for the next launch and the value active in this process. */
export interface DesktopSystemDnsPreference { readonly saved: boolean; readonly active: boolean }

/** A failed write can be verified against disk or remain unknown. */
export type DesktopSystemDnsSetResult = DesktopSystemDnsPreference & { readonly saveFailed?: true } | { readonly unknown: true }

/** One notice the product document asks Desktop to show for a session; the document localizes the title and body. */
export interface DesktopSessionNoticeRequest {
  readonly sessionId: string
  readonly title: string
  readonly body: string
}

/**
 * `shown`: handed to the operating system; `refused`: the system rejected it, and Desktop shows its own help to turn notices on;
 * `unsupported`: this system or this moment cannot show notices.
 */
export type DesktopSessionNoticeResult = 'shown' | 'refused' | 'unsupported'

/** Silent native notices for the product document's sessions. */
export interface DesktopSessionNotifications {
  /**
   * Show one silent notice; a newer notice for the same session replaces the older one.
   * @param request - Session id of 1 to 256 characters and the localized title and body; Desktop cuts them to 120 and 400 characters.
   * @returns What became of the notice. Never rejects: a failed request answers `unsupported`.
   */
  notify(request: DesktopSessionNoticeRequest): Promise<DesktopSessionNoticeResult>
  /**
   * Observe clicks on these notices. A click brings Muse forward first.
   * @param listener - Receives the session id of the clicked notice.
   * @returns The subscription's disposer.
   */
  onOpenSession(listener: (sessionId: string) => void): () => void
}

/** Product documents cannot supply update versions, package URLs, or installation authorization. */
export interface DshDesktopProductApi {
  readonly fileActions: DesktopFileActions
  readonly protocolVersion: 1
  /** Product identity for first-run and primary-account browser surfaces. */
  readonly productName: 'muse-med'
  /** Explicit loopback origin for the optional standalone production studio. */
  readonly standaloneStudioOrigin?: string
  readonly browser: DesktopBrowserBridge
  readonly fileDrag: DesktopFileDrag
  readonly keyboard: DesktopKeyboardApi
  readonly shortcuts: DesktopShortcutsApi
  readonly notifications: DesktopSessionNotifications
  /** Device-local DNS preference; saved changes take effect after restarting Desktop. */
  readonly systemDns: {
    status(): Promise<DesktopSystemDnsPreference>
    set(enabled: boolean): Promise<DesktopSystemDnsSetResult>
  }
  /**
   * Local machine description for the feedback questionnaire.
   * @returns `name=value` fields separated by `; `, with no hostname, user name, or serial number.
   */
  deviceInfo(): Promise<string>
  readonly updates: {
    readonly channels: DesktopChannelBridge
    status(): Promise<DesktopUpdatePresentation>
    open(): Promise<void>
    subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
  }
}

/** Plugin-window bridge, exposed only to the shell-hosted plugin manager document. */
export interface DshDesktopPluginApi {
  readonly protocolVersion: 1
  /** Product identity for first-run and primary-account browser surfaces. */
  readonly productName?: 'muse-med'
  locale(): Promise<DesktopLocale>
  readonly plugins: {
    list(): Promise<readonly DesktopPluginRecord[]>
    /** Read local inventory; discover=true explicitly requests the public online catalog. */
    catalog(discover: boolean): Promise<DesktopPluginCatalog>
    add(spec: string): Promise<void>
    remove(name: string): Promise<void>
    update(name: string, version: string): Promise<void>
    toggle(name: string, enabled: boolean): Promise<void>
    disableAll(): Promise<void>
  }
  readonly backend: {
    status(): Promise<DesktopBackendState>
    retry(): Promise<void>
    subscribe(listener: (state: DesktopBackendState) => void): () => void
  }
  readonly updates: {
    check(): Promise<DesktopUpdateState>
    install(): Promise<void>
    subscribe(listener: (state: DesktopUpdateState) => void): () => void
  }
}

/** Scheme of Desktop-owned application documents. */
export const SCHEME = 'dsh-app'

/**
 * Reject IPC outside the allowed Desktop document origins.
 * @param event - IPC caller whose frame URL supplies the origin.
 * @param hostnames - Desktop document hosts allowed for this operation.
 */
export function assertDesktopSender(event: IpcMainInvokeEvent, hostnames: readonly string[]): void {
  const senderFrame = event.senderFrame
  if (senderFrame === null) throw new Error('dsh desktop: rejected IPC without a sender frame')
  const url = new URL(senderFrame.url)
  if (url.protocol !== `${SCHEME}:` || !hostnames.includes(url.hostname)) {
    throw new Error('dsh desktop: rejected IPC from an unowned renderer')
  }
}
