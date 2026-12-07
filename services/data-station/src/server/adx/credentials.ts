/** Encrypted company ADX browser and VPN credentials for the collector. */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, resolve, sep } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { z } from 'zod';
import { checkVpnProfile } from './vpn-profile.ts';

const names = ['SESSION', 'tokenglobal', 'HMACCOUNT', 'lang', 'Hm_lpvt_668a5da27d0f4e96282480bb932b49c3', 'Hm_lvt_668a5da27d0f4e96282480bb932b49c3'] as const;
const cookie = z.object({ name: z.enum(names), domain: z.enum(['.dataeye.com', 'adxray-app.dataeye.com']), value: z.string().min(1).max(4096),
  httpOnly: z.boolean().optional(), secure: z.boolean().optional(),
  sameSite: z.string().max(30).refine(value => ['lax', 'strict', 'none', 'no_restriction', 'unspecified'].includes(value.toLowerCase())).nullable().optional() });
const cookies = z.array(cookie).min(2).max(names.length).superRefine((items, context) => {
  const seen = new Set(items.map(item => item.name));
  if (seen.size !== items.length || !seen.has('SESSION') || !seen.has('tokenglobal')) context.addIssue({ code: 'custom', message: 'invalid cookie set' });
});
const vpnText = z.string().min(1).max(512).refine(value => !/[\u0000\r\n]/.test(value));
const vpnInput = z.string().max(512).refine(value => !/[\u0000\r\n]/.test(value));
const vpnProfileValue = z.object({ config: z.string().min(1).max(32_768), ca: z.string().min(1).max(16_384), cert: z.string().min(1).max(16_384), key: z.string().min(1).max(16_384) }).strict();
/** Write-only admin input; Cookie-Editor metadata is discarded before encryption. */
export const adxCredentialsInput = z.object({ cookieJson: z.string().max(16_384), vpnUsername: vpnInput, vpnPassword: vpnInput,
  vpnConfig: z.string().max(32_768).default(''), vpnCa: z.string().max(16_384).default(''), vpnCert: z.string().max(16_384).default(''), vpnKey: z.string().max(16_384).default('') }).strict();
const storedCredentials = z.object({ cookies, vpnUsername: vpnText, vpnPassword: vpnText, vpnProfile: vpnProfileValue }).strict();
export type AdxCredentialsValue = z.infer<typeof storedCredentials>;
const cookieDates = z.array(z.object({ name: z.string(), expirationDate: z.number().positive().max(4_102_444_800).optional() }));

/**
 * When the login Cookies end, from the Cookie-Editor export (`expirationDate`, in seconds): the earlier of SESSION and tokenglobal.
 * @param cookieJson - The Cookie JSON of a validated update.
 * @returns The end, or null when either has none (a browser-session Cookie), so the date is unknown.
 */
export function cookieExpiry(cookieJson: string): Date | null {
  const items = cookieDates.parse(JSON.parse(cookieJson));
  const dates = ['SESSION', 'tokenglobal'].map(name => items.find(item => item.name === name)?.expirationDate);
  return dates.every((date): date is number => date !== undefined) ? new Date(Math.min(...dates) * 1000) : null;
}

/** Normalize an update, retaining blank fields from an existing credential. */
export function parseAdxCredentials(input: z.infer<typeof adxCredentialsInput>, existing?: AdxCredentialsValue): AdxCredentialsValue {
  const hasCookies = input.cookieJson.trim().length > 0, hasUser = input.vpnUsername.length > 0, hasPassword = input.vpnPassword.length > 0;
  const profileParts = [input.vpnConfig, input.vpnCa, input.vpnCert, input.vpnKey].map(part => part.trim().length > 0);
  const hasProfile = profileParts.every(Boolean);
  if (hasUser !== hasPassword || profileParts.some(Boolean) !== hasProfile || !hasCookies && !hasUser && !hasProfile) throw new SyntaxError('invalid ADX credential update');
  const profile = hasProfile ? { config: input.vpnConfig, ca: input.vpnCa, cert: input.vpnCert, key: input.vpnKey } : undefined;
  if (profile) checkVpnProfile(profile);
  return storedCredentials.parse({ cookies: hasCookies ? cookies.parse(JSON.parse(input.cookieJson)) : existing?.cookies,
    vpnUsername: hasUser ? input.vpnUsername : existing?.vpnUsername, vpnPassword: hasPassword ? input.vpnPassword : existing?.vpnPassword,
    vpnProfile: profile ?? existing?.vpnProfile });
}

/** Load a 32-byte encryption key from a private, non-symlinked file. */
export async function loadAdxKey(path: string): Promise<Buffer> {
  const invalid = () => new Error('MUSE_DATA_ADX_KEY_FILE must be a private 32-byte key file');
  if (!isAbsolute(path) || resolve(path) !== path || path.split(sep).some(part => part === '.muse' || part === '.dsh')) throw invalid();
  try {
    const info = await lstat(path);
    if (!info.isFile() || ![0o600, 0o640].includes(info.mode & 0o7777) || info.size < 1 || info.size > 4096 || await realpath(path) !== path) throw invalid();
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    let raw: Buffer;
    try {
      const opened = await file.stat();
      if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || ![0o600, 0o640].includes(opened.mode & 0o7777) || opened.size > 4096) throw invalid();
      raw = await file.readFile();
    } finally { await file.close(); }
    if (raw.length === 32) return raw;
    const text = raw.toString('ascii').trim();
    if (/^[a-fA-F0-9]{64}$/.test(text)) return Buffer.from(text, 'hex');
    const decoded = /^[A-Za-z0-9+/_-]{43}=?$/.test(text) ? Buffer.from(text, 'base64') : Buffer.alloc(0);
    if (decoded.length === 32) return decoded;
    throw invalid();
  } catch { throw invalid(); }
}

const AAD = Buffer.from('muse-data-adx-credential-v1');
type CredentialRow = { iv: Uint8Array; tag: Uint8Array; sealed: Uint8Array };
/** Stores a single encrypted company credential; callers never return it to a human viewer. */
export class AdxCredentials {
  constructor(private readonly database: PGlite, private readonly key: Buffer | undefined, private readonly collectorConfigured: boolean) {}

  /** Create the source-owned credential table. */
  async initialize(): Promise<void> {
    await this.database.exec(`CREATE TABLE IF NOT EXISTS adx_credentials (
      id integer PRIMARY KEY CHECK (id=1), iv bytea NOT NULL, tag bytea NOT NULL, sealed bytea NOT NULL, updated_at timestamptz NOT NULL
    ); ALTER TABLE adx_credentials ADD COLUMN IF NOT EXISTS cookie_expires_at timestamptz;`);
  }

  /** Return secret-free configuration and save state, with when the login Cookies end when the last Cookie export said so. */
  async status(): Promise<{ manageable: boolean; saved: boolean; updatedAt: string | null; cookieExpiresAt: string | null }> {
    const row = (await this.database.query<{ updated_at: Date; cookie_expires_at: Date | null }>('SELECT updated_at,cookie_expires_at FROM adx_credentials WHERE id=1')).rows[0];
    return { manageable: Boolean(this.key) && this.collectorConfigured, saved: Boolean(row), updatedAt: row?.updated_at.toISOString() ?? null,
      cookieExpiresAt: row?.cookie_expires_at?.toISOString() ?? null };
  }

  private decrypt(row: CredentialRow): AdxCredentialsValue {
    const decipher = createDecipheriv('aes-256-gcm', this.key!, Buffer.from(row.iv));
    decipher.setAAD(AAD); decipher.setAuthTag(Buffer.from(row.tag));
    return storedCredentials.parse(JSON.parse(Buffer.concat([decipher.update(Buffer.from(row.sealed)), decipher.final()]).toString('utf8')));
  }

  /** Encrypt an update while keeping omitted credentials under the same database transaction. */
  async update(input: z.infer<typeof adxCredentialsInput>): Promise<void> {
    if (!this.key || !this.collectorConfigured) throw new Error('ADX credential storage is not configured');
    const key = this.key;
    await this.database.transaction(async transaction => {
      const old = (await transaction.query<CredentialRow & { cookie_expires_at: Date | null }>('SELECT iv,tag,sealed,cookie_expires_at FROM adx_credentials WHERE id=1 FOR UPDATE')).rows[0];
      const value = parseAdxCredentials(input, old ? this.decrypt(old) : undefined);
      // New Cookies bring their own end date; an update of the VPN part keeps the date of the Cookies it leaves alone.
      const expires = input.cookieJson.trim().length > 0 ? cookieExpiry(input.cookieJson) : old?.cookie_expires_at ?? null;
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(AAD);
      const sealed = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      await transaction.query(`INSERT INTO adx_credentials (id,iv,tag,sealed,updated_at,cookie_expires_at) VALUES (1,$1,$2,$3,now(),$4)
        ON CONFLICT (id) DO UPDATE SET iv=excluded.iv,tag=excluded.tag,sealed=excluded.sealed,updated_at=excluded.updated_at,cookie_expires_at=excluded.cookie_expires_at`,
      [iv, cipher.getAuthTag(), sealed, expires]);
    });
  }

  /** Decrypt for the authenticated collector only; an unreadable record fails closed. */
  async forCollector(): Promise<AdxCredentialsValue | null> {
    if (!this.key || !this.collectorConfigured) throw new Error('ADX credential storage is not configured');
    const row = (await this.database.query<CredentialRow>('SELECT iv,tag,sealed FROM adx_credentials WHERE id=1')).rows[0];
    if (!row) return null;
    return this.decrypt(row);
  }
}
