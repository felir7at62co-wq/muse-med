/**
 * Episode storage in a private directory of this machine, with time-limited links the service signs itself.
 *
 * The development site and a developer's machine use it, because production storage keys are not present there. A link
 * carries the object key and its expiry under an HMAC of a secret that never leaves the data directory; the file
 * listener serves a file only for a link whose signature matches and whose time has not passed.
 */
import {createHash, createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {copyFile, lstat, mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';

const KEY = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/u;
const b64 = value => Buffer.from(value).toString('base64url');

/** Read the link-signing secret, creating it (0600) on first use. */
async function linkSecret(path) {
  try { return await readFile(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  await writeFile(path, randomBytes(32), {mode: 0o600, flag: 'wx'}).catch(error => { if (error.code !== 'EEXIST') throw error; });
  return readFile(path);
}

/**
 * Open the directory store.
 * @param {object} options
 * @param {string} options.root Directory that holds the objects; created 0700.
 * @param {string|null} options.secretPath Signing file, or null for short links valid only during this process.
 * @param {string} options.publicBase Address prefix of links for people, without a trailing slash.
 * @param {string} options.loopbackBase Address prefix of links for programs on this machine.
 * @param {() => number} [options.now] Clock in milliseconds.
 * @returns The storage: `put`, `has`, `remove`, `link`, `open`, `selfCheck`.
 */
export async function openLocalStorage({root, secretPath, publicBase, loopbackBase, now = Date.now}) {
  await mkdir(root, {recursive: true, mode: 0o700});
  const secret = secretPath === null ? randomBytes(32) : await linkSecret(secretPath);
  const pathOf = key => {
    if (!KEY.test(key) || key.includes('..')) throw new TypeError('invalid storage key');
    return join(root, key);
  };
  const sign = body => createHmac('sha256', secret).update(body).digest();

  return {
    kind: 'local',

    /** Take a verified file into the store; the source file is moved away. */
    async put(key, sourcePath) {
      const target = pathOf(key);
      await mkdir(dirname(target), {recursive: true, mode: 0o700});
      try { await rename(sourcePath, target); } catch (error) {
        if (error.code !== 'EXDEV') throw error;
        await copyFile(sourcePath, `${target}.part`);
        await rename(`${target}.part`, target);
        await rm(sourcePath, {force: true});
      }
    },
    async has(key) {
      return stat(pathOf(key)).then(info => info.isFile(), error => { if (error.code === 'ENOENT') return false; throw error; });
    },
    /** Revalidate private TXT bytes before issuing or reusing a novel delivery. */
    async verify(key, {bytes, sha256}) {
      const path = pathOf(key);
      try {
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink() || info.size !== bytes) return false;
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(path)) hash.update(chunk);
        return hash.digest('hex') === sha256;
      } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    },
    async remove(key) { await rm(pathOf(key), {force: true}); },

    /**
     * A link that reads one object until `expiresAt`.
     * @param {string} key Object key.
     * @param {{expiresAt: number, loopback?: boolean}} options Expiry in milliseconds since the epoch; `loopback` for a
     *   program on this machine.
     * @returns {Promise<{url: string, expiresAt: number}>}
     */
    async link(key, {expiresAt, loopback = false}) {
      pathOf(key);
      const body = b64(JSON.stringify({k: key, e: Math.floor(expiresAt / 1000)}));
      return {url: `${loopback ? loopbackBase : publicBase}/f/${body}.${sign(body).toString('base64url')}`, expiresAt: Math.floor(expiresAt / 1000) * 1000};
    },

    /**
     * The file a link's token reads.
     * @param {string} token The part of the link after `/f/`.
     * @returns {{key: string, path: string} | null} Null when the signature does not match or the time has passed.
     */
    open(token) {
      const [body, mac, extra] = token.split('.');
      if (!body || !mac || extra !== undefined) return null;
      const given = Buffer.from(mac, 'base64url'), expected = sign(body);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      let claim;
      try { claim = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (error) { void error; return null; }
      if (typeof claim?.k !== 'string' || !Number.isSafeInteger(claim.e) || claim.e * 1000 <= now() || !KEY.test(claim.k) || claim.k.includes('..')) return null;
      return {key: claim.k, path: join(root, claim.k)};
    },

    /** A directory on this machine is never readable without a link; there is nothing to probe. */
    async selfCheck() { return {ok: true}; },
  };
}
