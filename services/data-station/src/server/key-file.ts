/** Loading of a 32-byte sealing key from a private file. */
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, resolve, sep } from 'node:path';

/**
 * Reads a 32-byte key (raw, 64 hex digits or base64) from a private file that is neither a symlink nor under `.muse` or `.dsh`.
 * @param path - Absolute, normalized path named by the environment variable.
 * @param variable - The variable's name, used in the failure message so the operator knows what to fix.
 * @returns The key bytes.
 * @throws When the path or the file does not meet those rules; the message never includes the file's content.
 */
export async function loadKeyFile(path: string, variable: string): Promise<Buffer> {
  const invalid = () => new Error(`${variable} must be a private 32-byte key file`);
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
