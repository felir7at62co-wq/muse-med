/** Desktop tunnel capability implemented by the pinned Muse bridge provider. */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Opaque identity of one desktop installation, retained across restarts. */
export type MuseDesktopDeviceId = Branded<'muse-desktop-device-id'>

/** Observed state of the authenticated desktop control connection. */
export type MuseDesktopConnectionState = 'connecting' | 'online' | 'offline' | 'rejected'

/** Account-authenticated control connection and the private local Host target. */
export interface MuseDesktopTunnelOptions {
  readonly serverUrl: string
  readonly headers: Readonly<Record<string, string>>
  /** Canonical IPv4 or IPv6 literal the local Host listens on; forwarded requests connect there and name it in Host and Origin. */
  readonly localHost: string
  readonly localPort: number
  readonly loopbackCookie: string
  readonly deviceId: MuseDesktopDeviceId
  /** Computer name shown only to browsers signed into its account. */
  readonly deviceName: string
  /** Operating system used to distinguish installations in the computer picker. */
  readonly platform: 'win32' | 'darwin' | 'linux' | 'unknown'
  readonly chunkBytes: number
  readonly ackTimeoutMs: number
  /** Largest reconnect delay: the delay starts at `reconnectMinIntervalMs` and doubles per failed attempt up to this. */
  readonly reconnectMaxIntervalMs: number
  /** First reconnect delay; a computer that wakes or joins another network reconnects at once instead. */
  readonly reconnectMinIntervalMs: number
  /** Silence from the relay, which pings every 15 seconds, after which the connection counts as dead and is replaced. */
  readonly deadAfterMs: number
  /** Wait before one more attempt after a login rejection the relay may lift; other rejections stop reconnection for good. */
  readonly rejectedRetryMs: number
  readonly onState: (state: MuseDesktopConnectionState) => void
}

/** Connection lifetime; stopping closes observers without cancelling agent turns. */
export interface MuseDesktopTunnel {
  /** Connect and enable automatic reconnection until stopped. */
  start(): Promise<void>
  /** Close connections and await all local proxy requests and timers. */
  stop(): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    museDesktopBridge: MuseDesktopBridge
  }
}

/** Provider factory for an account-bound desktop, using the existing Host authority. */
export abstract class MuseDesktopBridge extends Service {
  /** @param ctx - Host context owning this provider. */
  constructor(ctx: Context) {
    super(ctx, 'museDesktopBridge')
  }

  /**
   * Create a stopped tunnel. Neither account cookies nor loopback cookies appear in URLs.
   * @param options - Verified account and local Host connection settings.
   * @returns Tunnel whose owner must await stop during account changes and disposal.
   */
  abstract createTunnel(options: MuseDesktopTunnelOptions): MuseDesktopTunnel
}
