/** Shared failure vocabulary for the account adapter and its response readers. */
/** Stable failure classes that can cross the authenticated Remote interface. */
export type MuseGatewayFailure =
  | 'invalid-credentials'
  | 'username-taken'
  | 'rate-limited'
  | 'registration-disabled'
  | 'account-not-allowed'
  | 'gateway-unavailable'
  | 'gateway-rejected'
  | 'unsupported-period'

/** Gateway failure without response bodies or credential-bearing request data. */
export class MuseGatewayError extends Error {
  constructor(readonly code: MuseGatewayFailure) {
    super(`MUSE account gateway: ${code}`)
    this.name = 'MuseGatewayError'
  }
}
