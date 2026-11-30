import type { PGlite } from '@electric-sql/pglite';
import { z } from 'zod';
import type { DouyinIdentity, DouyinIdentityList, DouyinIdentityLogin } from '../shared/douyin-accounts.ts';
import { DouyinSearchBudget, DouyinSearchError, pacedRead, type DouyinSearchBudgetOptions, type DtkReader } from './douyin-search.ts';

const SETTINGS_KEY = 'douyin_identity';
const IDENTITY_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** Most accounts the station manages at once. */
export const MAX_IDENTITIES = 10;
const beijingTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const time = z.string().datetime({ offset: true });
const identitySchema = z.object({
  id: z.string().regex(IDENTITY_ID), label: z.string().max(100), pausedUntil: time.nullable(),
  login: z.enum(['live', 'expired', 'unknown']), lastCheckedAt: time.nullable(), lastCheckNote: z.string().max(200).nullable(), addedAt: time,
}).strict();
/** The record before the station managed several accounts; it is read as a list of that one account. */
const firstSchema = z.object({ version: z.literal(1), identity: identitySchema.nullable(), rotationPausedUntil: time.nullable() }).strict();
const storedSchema = z.object({
  version: z.literal(2),
  /** The managed accounts in the order they were added; empty while reads use DTK's own rotation. */
  identities: z.array(identitySchema).max(MAX_IDENTITIES)
    .refine(list => new Set(list.map(identity => identity.id)).size === list.length, 'duplicate identity'),
  rotationPausedUntil: time.nullable(),
}).strict();
type Stored = z.output<typeof storedSchema>;
type Clock = () => number;
type Fetch = (input: string, init: RequestInit) => Promise<Response>;

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** How one import ended, without any part of the pasted cookie. */
export interface DtkImportResult {
  /** DTK identity id of the stored account. */
  identityId: string;
  /** When DTK says the login expires, ISO time, or null when it states none. */
  expiresAt: string | null;
}

/** DTK's answer to one login check. */
export interface DtkLoginCheck {
  state: DouyinIdentityLogin;
  /** DTK's short reason, such as `live`, or its failure code. */
  note: string;
}

/** An actionable account-management failure without the cookie or any DTK administrator secret. */
export class DouyinIdentityError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 503,
    /** `IDENTITY_RECORD_INVALID` when the saved record cannot be read and only a reset makes the page usable again. */
    readonly code?: 'IDENTITY_RECORD_INVALID') { super(message); this.name = 'DouyinIdentityError'; }
}

/**
 * Reads the verification pause the station saved before it managed an account, so an upgrade does not search through an
 * account Douyin is still verifying.
 * @param saved - The previous `douyin_search` settings value, or null.
 * @returns The saved pause end, ISO time, or null.
 */
export function legacyRotationPause(saved: object | null): string | null {
  const parsed = z.object({ pausedUntil: time.nullable() }).safeParse(saved);
  return parsed.success ? parsed.data.pausedUntil : null;
}

/**
 * Persistent record of the Douyin accounts the station manages: each one's DTK identity id, verification pause and last
 * login check, plus the pause of DTK's own rotation that serves reads while no account is registered. A record saved when
 * the station managed one account reads as a list of that account and is written back in the list form on the next
 * change. Every change is one PGlite transaction, so a pause and an edit never overwrite each other.
 */
export class DouyinIdentityStore {
  #initialized: Promise<void> | undefined;
  readonly #now: Clock;
  readonly #initialRotationPause: string | null;

  /**
   * @param database - The station's PGlite database.
   * @param options - Clock override, and the pre-existing pause the first start carries into the new record.
   */
  constructor(readonly database: Pick<PGlite, 'query' | 'transaction'>, options: { now?: Clock; legacyPausedUntil?: string | null } = {}) {
    this.#now = options.now ?? Date.now;
    this.#initialRotationPause = options.legacyPausedUntil ?? null;
  }

  /** Creates the saved record the first time the station runs with it. */
  async initialize(): Promise<void> {
    this.#initialized ??= this.database.query('INSERT INTO data_settings(key,value) VALUES($1,$2::jsonb) ON CONFLICT DO NOTHING',
      [SETTINGS_KEY, JSON.stringify({ version: 2, identities: [], rotationPausedUntil: this.#initialRotationPause } satisfies Stored)]).then(() => undefined);
    await this.#initialized;
  }

  static async #read(client: Pick<PGlite, 'query'>): Promise<Stored> {
    const value = (await client.query<{ value: unknown }>('SELECT value FROM data_settings WHERE key=$1', [SETTINGS_KEY])).rows[0]?.value;
    const parsed = storedSchema.safeParse(value);
    if (parsed.success) return parsed.data;
    const first = firstSchema.safeParse(value);
    if (first.success) return { version: 2, identities: first.data.identity === null ? [] : [first.data.identity], rotationPausedUntil: first.data.rotationPausedUntil };
    // A damaged record refuses to run rather than reading through an account nobody verified.
    throw new DouyinIdentityError('保存的抖音账号记录已损坏，页面上的登记、删除和搜索都会失败；请在「抖音账号」页修复记录后重新登记',
      409, 'IDENTITY_RECORD_INVALID');
  }

  async #snapshot(): Promise<Stored> {
    await this.initialize();
    return DouyinIdentityStore.#read(this.database);
  }

  async #update<T>(change: (stored: Stored) => { next: Stored; result: T }): Promise<T> {
    await this.initialize();
    return this.database.transaction(async transaction => {
      const { next, result } = change(await DouyinIdentityStore.#read(transaction));
      await transaction.query('UPDATE data_settings SET value=$2::jsonb WHERE key=$1', [SETTINGS_KEY, JSON.stringify(next)]);
      return result;
    });
  }

  #current(until: string | null): string | null {
    return until !== null && Date.parse(until) > this.#now() ? until : null;
  }

  /** The managed accounts in the order they were added, with pauses that already ended shown as null. */
  async identities(): Promise<DouyinIdentity[]> {
    return (await this.#snapshot()).identities.map(identity => ({ ...identity, pausedUntil: this.#current(identity.pausedUntil) }));
  }

  /** The pause of DTK's own rotation, which serves reads while no account is registered; null when it may read. */
  async rotationPausedUntil(): Promise<string | null> {
    return this.#current((await this.#snapshot()).rotationPausedUntil);
  }

  /**
   * Registers one more account; the accounts registered before it stay.
   * @param identityId - DTK identity id returned by the import.
   * @param label - Administrator's label.
   * @returns The stored account.
   * @throws DouyinIdentityError when the station already manages `MAX_IDENTITIES` accounts.
   */
  async add(identityId: string, label: string): Promise<DouyinIdentity> {
    const identity: DouyinIdentity = { id: identityId, label, pausedUntil: null, login: 'unknown', lastCheckedAt: null, lastCheckNote: null,
      addedAt: new Date(this.#now()).toISOString() };
    return this.#update(stored => {
      const others = stored.identities.filter(item => item.id !== identityId);
      if (others.length >= MAX_IDENTITIES) throw new DouyinIdentityError(`最多登记 ${MAX_IDENTITIES} 个抖音号，请先删掉一个`, 409);
      // DTK answers a re-import of the same login with the same identity id; the entry is refreshed in its place.
      const index = stored.identities.findIndex(item => item.id === identityId);
      const identities = index < 0 ? [...stored.identities, identity] : stored.identities.map((item, at) => at === index ? identity : item);
      return { next: { ...stored, identities }, result: identity };
    });
  }

  /**
   * Unregisters one account; with none left, reads use DTK's own rotation again.
   * @param identityId - The account's DTK identity id.
   * @returns Whether the account was registered.
   */
  async remove(identityId: string): Promise<boolean> {
    return this.#update(stored => ({ next: { ...stored, identities: stored.identities.filter(item => item.id !== identityId) },
      result: stored.identities.some(item => item.id === identityId) }));
  }

  /**
   * Replaces a record that no longer parses with an empty one, without reading it first; the recovery for
   * `IDENTITY_RECORD_INVALID`. DTK keeps every identity it holds, so an account imported there stays until an
   * administrator removes it at DTK, and the verification pauses the record held are lost.
   * @returns Nothing.
   */
  async reset(): Promise<void> {
    await this.initialize();
    await this.database.query('UPDATE data_settings SET value=$2::jsonb WHERE key=$1',
      [SETTINGS_KEY, JSON.stringify({ version: 2, identities: [], rotationPausedUntil: null } satisfies Stored)]);
  }

  /**
   * Pauses one account, or DTK's own rotation, after Douyin asked it to verify.
   * @param identityId - The account's DTK identity id, or null for DTK's own rotation.
   * @param until - End of the pause, ISO time.
   */
  async pause(identityId: string | null, until: string): Promise<void> {
    await this.#update(stored => ({ result: undefined, next: identityId === null ? { ...stored, rotationPausedUntil: until }
      : { ...stored, identities: stored.identities.map(item => item.id === identityId ? { ...item, pausedUntil: until } : item) } }));
  }

  /**
   * Ends a pause early after an administrator verified the account in a browser.
   * @param identityId - The account, or null for DTK's own rotation and every account.
   * @returns Whether the named account is registered; the rotation always exists.
   */
  async resume(identityId: string | null): Promise<boolean> {
    return this.#update(stored => identityId === null
      ? { next: { ...stored, rotationPausedUntil: null, identities: stored.identities.map(item => ({ ...item, pausedUntil: null })) }, result: true }
      : { next: { ...stored, identities: stored.identities.map(item => item.id === identityId ? { ...item, pausedUntil: null } : item) },
        result: stored.identities.some(item => item.id === identityId) });
  }

  /**
   * Records the result of one login check.
   * @param identityId - The checked account.
   * @param check - What the check found.
   * @returns Whether the account is registered.
   */
  async checked(identityId: string, check: DtkLoginCheck): Promise<boolean> {
    const at = new Date(this.#now()).toISOString();
    return this.#update(stored => ({ next: { ...stored, identities: stored.identities.map(item => item.id === identityId
      ? { ...item, login: check.state, lastCheckedAt: at, lastCheckNote: check.note.slice(0, 200) } : item) },
      result: stored.identities.some(item => item.id === identityId) }));
  }
}

/** The reader under the pause: DTK, or the budget whose per-account refusal lets the pause pick an account with room. */
type PausedReader = Pick<DtkReader, 'read'> & Partial<Pick<DouyinSearchBudget, 'refusal'>>;

/**
 * Wraps searches (`search/*`) and topic reads (`hashtag`) so each names one managed account, taken in turn among the
 * accounts that are not paused, whose login was not found expired, and whose budget has room. A verification request
 * pauses only the account that met it for `pauseMs`; that read fails, telling the caller another account is ready when
 * one is, and the next read goes to the next account. While no account is registered, reads go to DTK's own rotation
 * with one shared pause. Other reads, such as downloads and series, pass through unchanged.
 */
export class DouyinSearchPause {
  readonly #now: Clock;
  #turn = 0;

  /**
   * @param store - The managed accounts and the rotation pause.
   * @param reader - The budget, or DTK directly, that the read goes through.
   * @param pauseMs - How long an account that Douyin asked to verify stays out of use.
   * @param options - Clock override.
   */
  constructor(readonly store: Pick<DouyinIdentityStore, 'identities' | 'pause' | 'rotationPausedUntil'>,
    readonly reader: PausedReader, readonly pauseMs: number, options: { now?: Clock } = {}) {
    if (!Number.isInteger(pauseMs) || pauseMs < 0) throw new Error('Invalid Douyin identity pause');
    this.#now = options.now ?? Date.now;
  }

  /**
   * The managed accounts, with a record that no longer parses reported as something a search can tell a member.
   * @throws DouyinSearchError `SEARCH_IDENTITY_INVALID` until an administrator repairs the record.
   */
  async #accounts(): Promise<DouyinIdentity[]> {
    try { return await this.store.identities(); }
    catch (error) {
      if (!(error instanceof DouyinIdentityError) || error.code !== 'IDENTITY_RECORD_INVALID') throw error;
      throw new DouyinSearchError('抖音搜索账号的记录需要管理员在「抖音账号」页修复后才能搜索', 503, 'SEARCH_IDENTITY_INVALID');
    }
  }

  static #refused(until: string): DouyinSearchError {
    return new DouyinSearchError(`抖音要求验证，搜索暂停到 ${beijingTime.format(new Date(until))}`, 503, 'SEARCH_PAUSED', until);
  }

  /** Why no account may read at all now, from the accounts alone, or the accounts that may. */
  static #usable(identities: DouyinIdentity[]): DouyinIdentity[] | DouyinSearchError {
    const usable = identities.filter(identity => identity.pausedUntil === null && identity.login !== 'expired');
    if (usable.length) return usable;
    const earliest = identities.map(identity => identity.pausedUntil).filter((until): until is string => until !== null).sort()[0];
    return earliest === undefined
      ? new DouyinSearchError('登记的抖音号登录都已过期，请管理员在「抖音账号」页重新登记', 503, 'SEARCH_IDENTITY_EXPIRED')
      : DouyinSearchPause.#refused(earliest);
  }

  /**
   * The pause as a refusal for a search that would answer without calling DTK, such as a cached page: refused only while
   * no account may search. The service asks this before it reads the cache, so a pause hides pages the cache still holds.
   * @returns The refusal, or null while an account may search.
   * @throws DouyinSearchError `SEARCH_IDENTITY_INVALID` when the saved record cannot be read.
   */
  async refusal(): Promise<DouyinSearchError | null> {
    const identities = await this.#accounts();
    if (identities.length === 0) {
      const paused = await this.store.rotationPausedUntil();
      return paused === null ? null : DouyinSearchPause.#refused(paused);
    }
    const usable = DouyinSearchPause.#usable(identities);
    return usable instanceof DouyinSearchError ? usable : null;
  }

  /**
   * Reads one DTK endpoint; a search or topic read names the next account that may read, and is refused while none may.
   * @param path - Path under `/api/v1/douyin/`.
   * @param query - Query parameters for that endpoint.
   * @returns The endpoint's `data` value.
   * @throws DouyinSearchError `SEARCH_PAUSED` when every account is paused, naming when the first comes back;
   *   `SEARCH_IDENTITY_PAUSED` when the account in use was just paused and another may read; `SEARCH_BUDGET` when every
   *   usable account is at its limit; `SEARCH_IDENTITY_EXPIRED` when every account's login was found expired.
   */
  async read(path: string, query: Record<string, string>): Promise<unknown> {
    const kind = pacedRead(path);
    if (kind === null) return this.reader.read(path, query);
    const identities = await this.#accounts();
    if (identities.length === 0) {
      const paused = await this.store.rotationPausedUntil();
      if (paused !== null) throw DouyinSearchPause.#refused(paused);
      return this.#guarded(null, () => this.reader.read(path, query), false);
    }
    const usable = DouyinSearchPause.#usable(identities);
    if (usable instanceof DouyinSearchError) throw usable;
    let refused: DouyinSearchError | null = null;
    for (let step = 0; step < usable.length; step++) {
      const identity = usable[(this.#turn + step) % usable.length]!;
      const budget = this.reader.refusal?.(identity.id, kind) ?? null;
      if (budget !== null) { refused ??= budget; continue; }
      this.#turn = (this.#turn + step + 1) % usable.length;
      return this.#guarded(identity.id, () => this.reader.read(path, { ...query, identity: identity.id }), usable.length > 1);
    }
    throw refused!;
  }

  async #guarded(identityId: string | null, read: () => Promise<unknown>, others: boolean): Promise<unknown> {
    try { return await read(); }
    catch (error) {
      if (!(error instanceof DouyinSearchError) || error.code !== 'UPSTREAM_RISK_CONTROL') throw error;
      const until = new Date(this.#now() + this.pauseMs).toISOString();
      await this.store.pause(identityId, until);
      console.error(`[muse-data-web] douyin search paused until ${until} (${identityId === null ? 'DTK rotation' : `identity ${identityId}`}): risk control`);
      if (!others) throw DouyinSearchPause.#refused(until);
      throw new DouyinSearchError(`抖音要求这个号验证，它暂停到 ${beijingTime.format(new Date(until))}；已换下一个号，请再试一次`, 503, 'SEARCH_IDENTITY_PAUSED', until);
    }
  }
}

/**
 * Calls DTK's administrator API for the accounts the station manages.
 * The administrator credential never leaves this client or reaches a response; a pasted cookie is sent as the import
 * body and is never stored, returned or logged here.
 */
export class DtkAdminClient {
  #session: string | null = null;
  readonly #fetch: Fetch;
  readonly #timeoutMs: number;
  readonly #pollMs: number;
  readonly #checkMs: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: Clock;

  /**
   * @param origin - Private DTK origin.
   * @param credentials - DTK administrator username and password from the station's private file.
   * @param options - Transport, timeouts and clock overrides.
   */
  constructor(readonly origin: string, readonly credentials: { username: string; password: string }, options: {
    fetch?: Fetch; timeoutMs?: number; pollMs?: number; checkMs?: number; now?: Clock; sleep?: (ms: number) => Promise<void>;
  } = {}) {
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#timeoutMs = options.timeoutMs ?? 15_000;
    this.#pollMs = options.pollMs ?? 2_000;
    this.#checkMs = options.checkMs ?? 90_000;
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  }

  async #raw(path: string, init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown; session: boolean }): Promise<Response> {
    try {
      return await this.#fetch(`${this.origin}${path}`, {
        method: init.method, redirect: 'error', signal: AbortSignal.timeout(this.#timeoutMs),
        headers: { accept: 'application/json', ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(init.session && this.#session !== null ? { cookie: this.#session } : {}) },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    } catch {
      throw new DouyinIdentityError('DTK 服务暂时连不上，请稍后再试', 503);
    }
  }

  async #login(): Promise<void> {
    const response = await this.#raw('/api/v1/auth/login', { method: 'POST', body: { username: this.credentials.username, password: this.credentials.password }, session: false });
    const cookies = response.headers.getSetCookie().map(value => value.split(';')[0]!.trim()).filter(value => /^[A-Za-z0-9_.-]+=/.test(value));
    if (response.status !== 200 || cookies.length === 0) throw new DouyinIdentityError('DTK 管理员登录失败，请检查数据站的 DTK 管理员凭据', 503);
    this.#session = cookies.join('; ');
  }

  /** Sends one administrator request, signing in first and once more when DTK says the session ended. */
  async #call(path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown): Promise<Response> {
    if (this.#session === null) await this.#login();
    const response = await this.#raw(path, { method, body, session: true });
    if (response.status !== 401) return response;
    this.#session = null;
    await this.#login();
    return this.#raw(path, { method, body, session: true });
  }

  static async #json(response: Response): Promise<Record<string, unknown>> {
    let body: unknown;
    try { body = JSON.parse(await response.text()); } catch { throw new DouyinIdentityError('DTK 返回了无法识别的内容', 503); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new DouyinIdentityError('DTK 返回了无法识别的内容', 503);
    return body as Record<string, unknown>;
  }

  /**
   * Imports a pasted logged-in cookie jar: DTK previews it, and the station stores it only when it carries a login.
   * The stored identity is reserved, so only requests that name it, which are the station's searches and topic reads, use it.
   * @param cookies - The `cookie` request header value from the logged-in browser.
   * @param userAgent - The same request's `user-agent` value, when the administrator pasted it.
   * @param label - Note stored with the identity.
   * @returns The stored identity's id and DTK's login expiry.
   * @throws DouyinIdentityError when DTK refuses the jar, finds no login in it, or does not store it.
   */
  async import(cookies: string, userAgent: string | null, label: string): Promise<DtkImportResult> {
    const body = { platform: 'douyin', cookies, note: label, reserved: true, ...(userAgent === null ? {} : { user_agent: userAgent }) };
    const preview = await this.#call('/api/v1/admin/identities/import', 'POST', { ...body, dry_run: true });
    if (preview.status !== 200) throw new DouyinIdentityError(`DTK 没有接受这份 cookie（HTTP ${preview.status}）：请粘贴完整的 cookie 一行，并填上同一个请求的 user-agent`, 400);
    const report = record(record((await DtkAdminClient.#json(preview)).data).report);
    if (report.usable !== true) throw new DouyinIdentityError('DTK 认不出这份 cookie，请复制完整的一行（含 sessionid）再试', 400);
    if (report.authenticated !== true) throw new DouyinIdentityError('这份 cookie 没有登录态（缺 sessionid 等），没有保存。请确认小号已在这个浏览器登录抖音', 400);
    const saved = await this.#call('/api/v1/admin/identities/import', 'POST', { ...body, dry_run: false });
    const identityId = record((await DtkAdminClient.#json(saved)).data).identity_id;
    if (saved.status !== 201 || typeof identityId !== 'string' || !IDENTITY_ID.test(identityId)) throw new DouyinIdentityError('DTK 没有保存这个账号，请稍后再试', 503);
    return { identityId, expiresAt: typeof report.expires_at === 'string' ? report.expires_at : null };
  }

  /**
   * Asks Douyin whether the identity still has a login, following the queued check until it settles.
   * @param identityId - DTK identity id.
   * @returns The check's outcome; a check that does not settle in time is `unknown`.
   */
  async check(identityId: string): Promise<DtkLoginCheck> {
    const queued = await this.#call(`/api/v1/admin/identities/${encodeURIComponent(identityId)}/session`, 'POST', {});
    const task = record((await DtkAdminClient.#json(queued)).data).task_id;
    if (queued.status !== 202 || typeof task !== 'string' || !/^[0-9a-f-]{36}$/.test(task)) throw new DouyinIdentityError('DTK 没有排上登录检查，请稍后再试', 503);
    const deadline = this.#now() + this.#checkMs;
    while (this.#now() < deadline) {
      await this.#sleep(this.#pollMs);
      const view = record((await DtkAdminClient.#json(await this.#call(`/api/v1/tasks/${task}`, 'GET'))).data);
      if (view.state === 'done') {
        const reason = record(view.data).reason;
        const note = typeof reason === 'string' && reason !== '' ? reason.slice(0, 200) : 'live';
        return { state: note === 'live' ? 'live' : 'expired', note };
      }
      if (view.state === 'failed') {
        const code = record(view.error).code;
        return { state: 'expired', note: typeof code === 'string' ? code.slice(0, 200) : 'failed' };
      }
    }
    return { state: 'unknown', note: '检查没有在限定时间内完成' };
  }

  /**
   * Deletes one identity from DTK.
   * @param identityId - DTK identity id.
   * @returns `deleted` when DTK confirmed it, `unconfirmed` when DTK answered 404 or 405, which this station cannot tell
   * apart from a DTK version without the delete route.
   * @throws DouyinIdentityError when DTK answers another failure.
   */
  async delete(identityId: string): Promise<'deleted' | 'unconfirmed'> {
    const response = await this.#call(`/api/v1/admin/identities/${encodeURIComponent(identityId)}`, 'DELETE');
    if ([200, 202, 204].includes(response.status)) return 'deleted';
    if (response.status === 404 || response.status === 405) return 'unconfirmed';
    throw new DouyinIdentityError('DTK 没有删除这个账号，请稍后再试', 503);
  }
}

/**
 * The administrator page's view of the managed accounts.
 * @param store - The managed accounts and DTK rotation pause.
 * @param manageable - Whether a DTK administrator credential is configured.
 * @param pauseMs - The verification pause that follows a request to verify.
 * @returns The state payload.
 */
export async function identityList(store: Pick<DouyinIdentityStore, 'identities' | 'rotationPausedUntil'>, manageable: boolean, pauseMs: number): Promise<DouyinIdentityList> {
  const base = { manageable, pauseMinutes: Math.round(pauseMs / 60_000), maxIdentities: MAX_IDENTITIES };
  try {
    return { ...base, identities: await store.identities(), rotationPausedUntil: await store.rotationPausedUntil() };
  } catch (error) {
    // A damaged record is the one state the page can still show, so an administrator can repair it instead of the page
    // failing for as long as the record stays unreadable.
    if (!(error instanceof DouyinIdentityError) || error.code !== 'IDENTITY_RECORD_INVALID') throw error;
    return { ...base, identities: [], rotationPausedUntil: null, damaged: true };
  }
}

/**
 * Builds the layers every Douyin search and topic read passes through, in the one order that keeps a refused read from
 * spending budget: the accounts' pauses outside the per-account budget. The returned `refuse` lets the search service
 * apply the same pause and stop switch before it reads the cache, so neither hides a page the cache still holds.
 * @param reader - DTK transport.
 * @param store - The managed accounts and the pause of DTK's rotation.
 * @param options - The verification pause, the budget limits with their save hook, and the clock both layers share.
 * @returns The budget, whose limits and stop switch the administrator page changes, the reader, and the refusal the
 * service checks before answering from the cache.
 */
export function managedDouyinSearch(reader: Pick<DtkReader, 'read'>,
  store: Pick<DouyinIdentityStore, 'identities' | 'pause' | 'rotationPausedUntil'>,
  options: { pauseMs: number; budget: DouyinSearchBudgetOptions; now?: Clock }):
  { budget: DouyinSearchBudget; search: DouyinSearchPause; refuse: () => Promise<DouyinSearchError | null> } {
  const budget = new DouyinSearchBudget(reader, options.budget);
  const search = new DouyinSearchPause(store, budget, options.pauseMs, options.now === undefined ? {} : { now: options.now });
  // The account pauses first, then the administrator's stop; either one hides a cached page.
  const refuse = async (): Promise<DouyinSearchError | null> => (await search.refusal()) ?? budget.stopRefusal();
  return { budget, search, refuse };
}
