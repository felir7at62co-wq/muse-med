import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';

/** DTK administrator credentials the station keeps to manage its one Douyin search account. */
export interface DtkAdminCredentials {
  username: string;
  password: string;
}

const schema = z.object({ username: z.string().min(1).max(200), password: z.string().min(1).max(400) }).passthrough();

function invalid(reason: string): never {
  throw new Error(`MUSE_DATA_DTK_ADMIN_FILE ${reason}`);
}

/**
 * Reads the private DTK administrator file: absolute, a regular file that is not a symbolic link, mode 0600 or 0640.
 * Errors name the file, never its contents.
 * @param path - Configured file path.
 * @returns The username and password.
 */
export async function readDtkAdminCredentials(path: string): Promise<DtkAdminCredentials> {
  if (!isAbsolute(path) || resolve(path) !== path) invalid('must be an absolute path');
  const stat = await lstat(path).catch(() => null);
  if (!stat?.isFile()) invalid('must be a regular file');
  if (![0o600, 0o640].includes(stat!.mode & 0o7777)) invalid('must have mode 0600 or 0640');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const text = await handle.readFile('utf8');
    let body: unknown;
    try { body = JSON.parse(text); } catch { invalid('is not valid JSON'); }
    const parsed = schema.safeParse(body);
    if (!parsed.success) invalid('does not hold a DTK administrator username and password');
    return { username: parsed.data!.username, password: parsed.data!.password };
  } finally {
    await handle.close();
  }
}
