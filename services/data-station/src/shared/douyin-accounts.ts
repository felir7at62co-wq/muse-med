/** Wire types of the Douyin accounts the station manages, served by `/api/admin/douyin-identity`. */

/** What the station last saw of the account's login. `unknown` means it was not checked since it was added. */
export type DouyinIdentityLogin = 'live' | 'expired' | 'unknown';

/** The Douyin search account, as DTK named it. The cookie is never part of this record. */
export interface DouyinIdentity {
  /** DTK identity id, the only handle the station keeps. */
  id: string;
  /** Administrator's label, shown on the page. */
  label: string;
  /** Paused after Douyin asked the account to verify, until this ISO time; null while it may search. */
  pausedUntil: string | null;
  /** `live` when the last login check passed, `expired` when it did not, `unknown` before any check. */
  login: DouyinIdentityLogin;
  /** When the login was last checked, ISO time, or null. */
  lastCheckedAt: string | null;
  /** DTK's short result of that check, such as `live`, or its failure code; null before any check. */
  lastCheckNote: string | null;
  addedAt: string;
}

/** The accounts as the administrator page shows them. */
export interface DouyinIdentityList {
  /** The managed accounts in the order they were added; searches and topic reads take them in turn. */
  identities: DouyinIdentity[];
  /** Most accounts the station manages at once. */
  maxIdentities: number;
  /**
   * While no account is registered, searches go to DTK's own rotation (the account imported on the server with
   * `import-identity.py`); this is that rotation's verification pause, ISO time, or null.
   */
  rotationPausedUntil: string | null;
  /** Whether the station holds a DTK administrator credential; without it accounts cannot be added or checked. */
  manageable: boolean;
  /** The verification pause that follows a request to verify, in minutes. */
  pauseMinutes: number;
  /**
   * Present when the saved record no longer parses: the page shows no account and offers a repair, and every add,
   * check, delete and search fails until it is done. DTK identities and their cookies are not part of this state.
   */
  damaged?: true;
}
