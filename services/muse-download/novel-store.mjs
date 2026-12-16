/** Private novel jobs with account-scoped idempotency, separate from the Hongguo database. */
import {chmodSync, mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
const SCHEMA_VERSION = 2;
const DAY = 86400000, BEIJING = 28800000;
const midnight = at => Math.floor((at + BEIJING) / DAY) * DAY - BEIJING;
const counters = ['search', 'info', 'submit', 'job', 'links', 'stop', 'jobs', 'requested', 'chapters', 'bytes', 'refusals'];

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
      CREATE TABLE IF NOT EXISTS novel_denials(account TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS novel_usage(day INTEGER NOT NULL, account TEXT NOT NULL, source TEXT NOT NULL,
        ${counters.map(name => name + ' INTEGER NOT NULL DEFAULT 0').join(',')},
        PRIMARY KEY(day,account,source)) STRICT;
      PRAGMA user_version=${SCHEMA_VERSION};`);
    if (path !== ':memory:') chmodSync(path, 0o600);
  } catch (error) { db.close(); throw error; }
  const increments = new Map(counters.map(key => [key, db.prepare(
    'INSERT INTO novel_usage(day,account,source,' + key + ') VALUES(?,?,?,?) ON CONFLICT(day,account,source) DO UPDATE SET ' + key + '=' + key + '+excluded.' + key)]));
  const daily = db.prepare('SELECT coalesce(sum(requested),0) AS total, coalesce(sum(requested) FILTER (WHERE account=?),0) AS person FROM novel_usage WHERE day=?');
  const range = db.prepare('SELECT * FROM novel_usage WHERE day>=? AND day<? AND (? IS NULL OR account=?) ORDER BY day DESC,account,source');
  const parse = row => row ? JSON.parse(row.value) : null;
  return {
    count(at, account, source, key, amount = 1) { increments.get(key).run(midnight(at), account, source, amount); },
    allowance(at, account, amount, config) {
      const {total, person} = daily.get(account, midnight(at));
      return total + amount <= config.totalDaily && person + amount <= config.userDaily;
    },
    usage({from = 0, to = Number.MAX_SAFE_INTEGER, accountId = null} = {}) {
      return range.all(midnight(from), to, accountId, accountId).map(row => ({
        ...row, date: new Date(row.day + BEIJING).toISOString().slice(0,10),
        calls: row.search + row.info + row.submit + row.job + row.links + row.stop,
      }));
    },
    allowed: account => !db.prepare('SELECT 1 FROM novel_denials WHERE account=?').get(account),
    denied: () => db.prepare('SELECT account FROM novel_denials ORDER BY account').all().map(row => row.account),
    setAllowed(account, yes) {
      db.prepare(yes ? 'DELETE FROM novel_denials WHERE account=?' : 'INSERT OR IGNORE INTO novel_denials(account) VALUES(?)').run(account);
    },
    until: name => db.prepare('SELECT until_ms FROM novel_blocks WHERE name=?').get(name)?.until_ms ?? 0,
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
