/** The company's encrypted 短剧创作者中心 login Cookie; it is decrypted only inside the station's single outbound read. */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';

/** What was wrong with a pasted Cookie, named without repeating any of it. */
export type CookieProblem = 'empty' | 'too-long' | 'control' | 'json' | 'segment' | 'none';

/** A pasted Cookie that is not usable; the message names the kind of problem and never quotes the input. */
export class CookieFormatError extends Error {
  constructor(readonly problem: CookieProblem) {
    super(({ empty: 'Cookie 是空的', 'too-long': 'Cookie 太长', control: 'Cookie 里有换行或控制字符', json: 'Cookie JSON 的格式不对',
      segment: 'Cookie 里有格式不对的一段（每段应是 名字=值，值里不能有空白或分号）', 'none': 'Cookie 里没有可用的一段' } satisfies Record<CookieProblem, string>)[problem]);
    this.name = 'CookieFormatError';
  }
}

const MAX_COOKIE = 16_384;
const NAME = /^[A-Za-z0-9_.-]+$/;
const VALUE = /^[^\s;]*$/;
const MAX_PARTS = 100;

/**
 * Turns a pasted Cookie into the request-header text the station sends, and finds when the login ends.
 * @param input - A whole `Cookie` request-header line (`a=1; b=2`, with or without the `Cookie:` prefix) or a Cookie-Editor JSON export.
 * @returns The header text and the earliest `expirationDate` of an export (null when the paste is a header line or no cookie carries one).
 * @throws CookieFormatError When the paste cannot be used; the error never repeats the input.
 */
export function parseCookieInput(input: string): { header: string; expiresAt: Date | null } {
  if (input.length > MAX_COOKIE) throw new CookieFormatError('too-long');
  const text = input.trim();
  if (!text) throw new CookieFormatError('empty');
  if (/[\u0000\r\n]/.test(text)) {
    // A JSON export spans lines; only a header line must stay on one.
    if (!text.startsWith('[')) throw new CookieFormatError('control');
  }
  const parts = new Map<string, string>();
  let expiresAt: number | null = null;
  if (text.startsWith('[')) {
    let list: unknown;
    try { list = JSON.parse(text); } catch { throw new CookieFormatError('json'); }
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PARTS) throw new CookieFormatError('json');
    for (const item of list) {
      if (typeof item !== 'object' || item === null) throw new CookieFormatError('json');
      const { name, value, expirationDate } = item as { name?: unknown; value?: unknown; expirationDate?: unknown };
      if (typeof name !== 'string' || typeof value !== 'string' || !NAME.test(name) || !VALUE.test(value) || /[\u0000\r\n]/.test(value)) throw new CookieFormatError('segment');
      if (typeof expirationDate === 'number' && Number.isFinite(expirationDate) && expirationDate > 0 && expirationDate <= 4_102_444_800) {
        expiresAt = expiresAt === null ? expirationDate : Math.min(expiresAt, expirationDate);
      }
      if (!parts.has(name)) parts.set(name, value);
    }
  } else {
    for (const segment of text.replace(/^cookie:\s*/i, '').split(';')) {
      const part = segment.trim();
      if (!part) continue;
      const at = part.indexOf('=');
      const name = at < 0 ? '' : part.slice(0, at), value = at < 0 ? '' : part.slice(at + 1);
      if (!NAME.test(name) || !VALUE.test(value)) throw new CookieFormatError('segment');
      if (parts.size >= MAX_PARTS) throw new CookieFormatError('too-long');
      if (!parts.has(name)) parts.set(name, value);
    }
  }
  if (parts.size === 0) throw new CookieFormatError('none');
  return { header: [...parts].map(([name, value]) => `${name}=${value}`).join('; '), expiresAt: expiresAt === null ? null : new Date(expiresAt * 1000) };
}

const AAD = Buffer.from('muse-data-shortdramas-credential-v1');

/** One encrypted company Cookie; no method returns it to a person. */
export class ShortdramasCredentials {
  constructor(private readonly database: PGlite, private readonly key: Buffer | undefined) {}

  /** Creates the credential table. */
  async initialize(): Promise<void> {
    await this.database.exec(`CREATE TABLE IF NOT EXISTS shortdramas_credentials (
      id integer PRIMARY KEY CHECK (id=1), iv bytea NOT NULL, tag bytea NOT NULL, sealed bytea NOT NULL,
      updated_at timestamptz NOT NULL, cookie_expires_at timestamptz
    )`);
  }

  /** Whether a key is configured, whether a Cookie is saved, and when it was saved and (when the export said so) ends. */
  async status(): Promise<{ manageable: boolean; saved: boolean; updatedAt: string | null; cookieExpiresAt: string | null }> {
    const row = (await this.database.query<{ updated_at: Date; cookie_expires_at: Date | null }>('SELECT updated_at,cookie_expires_at FROM shortdramas_credentials WHERE id=1')).rows[0];
    return { manageable: Boolean(this.key), saved: Boolean(row), updatedAt: row?.updated_at.toISOString() ?? null, cookieExpiresAt: row?.cookie_expires_at?.toISOString() ?? null };
  }

  /**
   * Encrypts a pasted Cookie, replacing the saved one as a whole.
   * @throws CookieFormatError When the paste cannot be used; Error when no key is configured.
   */
  async save(input: string): Promise<void> {
    if (!this.key) throw new Error('短剧创作者中心凭证存储尚未配置');
    const { header, expiresAt } = parseCookieInput(input);
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(AAD);
    const sealed = Buffer.concat([cipher.update(header, 'utf8'), cipher.final()]);
    await this.database.query(`INSERT INTO shortdramas_credentials (id,iv,tag,sealed,updated_at,cookie_expires_at) VALUES (1,$1,$2,$3,now(),$4)
      ON CONFLICT (id) DO UPDATE SET iv=excluded.iv,tag=excluded.tag,sealed=excluded.sealed,updated_at=excluded.updated_at,cookie_expires_at=excluded.cookie_expires_at`,
    [iv, cipher.getAuthTag(), sealed, expiresAt]);
  }

  /**
   * The Cookie header text for the station's own read; the only place the saved Cookie is decrypted.
   * @returns Null when nothing is saved or no key is configured.
   * @throws When the saved record cannot be decrypted, so a damaged record fails closed.
   */
  async header(): Promise<string | null> {
    if (!this.key) return null;
    const row = (await this.database.query<{ iv: Uint8Array; tag: Uint8Array; sealed: Uint8Array }>('SELECT iv,tag,sealed FROM shortdramas_credentials WHERE id=1')).rows[0];
    if (!row) return null;
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(row.iv));
    decipher.setAAD(AAD); decipher.setAuthTag(Buffer.from(row.tag));
    return Buffer.concat([decipher.update(Buffer.from(row.sealed)), decipher.final()]).toString('utf8');
  }
}
