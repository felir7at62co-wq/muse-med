/** Reads the small private JSON settings files that override built-in defaults (hit rules, 数据榜 settings). */
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

const MAX_SETTINGS_FILE_BYTES = 262_144;

/**
 * Reads a settings file: an absolute regular file, not a symbolic link, at most 256 KiB of UTF-8 text.
 * @param path Absolute path from the named environment variable.
 * @param variable Environment variable naming the file, used in error messages.
 * @returns The file's text, for the caller to parse and validate.
 * @throws When the path is relative, names a link or another kind of file, is too large, or is not UTF-8.
 */
export async function readSettingsFile(path: string, variable: string): Promise<string> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error(`${variable} must be an absolute path`);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > MAX_SETTINGS_FILE_BYTES || await realpath(path) !== path) throw new Error(`${variable} must be a regular file of at most 256 KiB without symbolic links`);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(await handle.readFile()); }
  finally { await handle.close(); }
}
