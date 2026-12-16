/** Private novel jobs with account-scoped idempotency, separate from the Hongguo database. */
import {chmodSync, mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
const SCHEMA_VERSION = 1;

/** Open the private novel database; recovery never restarts source work implicitly.
 * @param {string} path SQLite file, or :memory: for a test.
 * @returns {object} Synchronous job and refusal storage, owned until close.
 */
export function openNovelStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), {recursive: true, mode: 0o700});
  const db = new DatabaseSync(path);
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > SCHEMA_VERSION) throw new TypeError('Unsupported novel database version');
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS novel_jobs(id TEXT PRIMARY KEY, account TEXT NOT NULL, request TEXT NOT NULL,
        value TEXT NOT NULL, UNIQUE(account,request)) STRICT;
      CREATE TABLE IF NOT EXISTS novel_blocks(name TEXT PRIMARY KEY, until_ms INTEGER NOT NULL) STRICT;
      PRAGMA user_version=${SCHEMA_VERSION};`);
    if (path !== ':memory:') chmodSync(path, 0o600);
  } catch (error) { db.close(); throw error; }
  const parse = row => row ? JSON.parse(row.value) : null;
  return {
    get: id => parse(db.prepare('SELECT value FROM novel_jobs WHERE id=?').get(id)),
    request: (account, request) => parse(db.prepare('SELECT value FROM novel_jobs WHERE account=? AND request=?').get(account, request)),
    all: () => db.prepare('SELECT value FROM novel_jobs').all().map(parse),
    save(job) { db.prepare('INSERT INTO novel_jobs(id,account,request,value) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value')
      .run(job.job_id, job.account, job.request_id, JSON.stringify(job)); },
    drop: id => db.prepare('DELETE FROM novel_jobs WHERE id=?').run(id),
    blocked: (name, at) => (db.prepare('SELECT until_ms FROM novel_blocks WHERE name=?').get(name)?.until_ms ?? 0) > at,
    block: (name, until) => db.prepare('INSERT INTO novel_blocks(name,until_ms) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET until_ms=excluded.until_ms').run(name, until),
    close: () => db.close(),
  };
}
