/**
 * The download service's own database.
 *
 * It holds one row per stored episode (a drama, a quality and an episode number exist once for the whole server),
 * one row per job (one person's request), the refusals Hongguo returned, and the drama names already searched.
 * Usage is read from the job rows. Nothing here is shared with the gateway's ledger, and no credential is stored.
 */
import {chmodSync, mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS series(
  series_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  episode_count INTEGER,
  accessible_count INTEGER,
  seen_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS episodes(
  series_id TEXT NOT NULL,
  quality TEXT NOT NULL,
  idx INTEGER NOT NULL,
  key TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  seconds REAL,
  expected_seconds REAL,
  width INTEGER,
  height INTEGER,
  codec TEXT,
  web_available INTEGER,
  engine TEXT NOT NULL,
  stored_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(series_id, quality, idx)
) STRICT;
CREATE INDEX IF NOT EXISTS episodes_expiry ON episodes(expires_at);
CREATE INDEX IF NOT EXISTS episodes_stored ON episodes(stored_at);
CREATE TABLE IF NOT EXISTS jobs(
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  account_name TEXT,
  agent TEXT,
  client TEXT NOT NULL,
  tier INTEGER NOT NULL,
  series_id TEXT NOT NULL,
  title TEXT NOT NULL,
  quality TEXT NOT NULL,
  episodes TEXT,
  found TEXT,
  state TEXT NOT NULL,
  code TEXT,
  message TEXT,
  reused INTEGER NOT NULL DEFAULT 0,
  fetched INTEGER NOT NULL DEFAULT 0,
  bytes_fetched INTEGER NOT NULL DEFAULT 0,
  failed TEXT,
  refusals INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS jobs_account ON jobs(account_id, created_at);
CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state);
CREATE TABLE IF NOT EXISTS refusals(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  stage TEXT NOT NULL,
  code TEXT NOT NULL,
  status INTEGER,
  job_id TEXT,
  account_id TEXT,
  message TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS titles(
  name TEXT NOT NULL,
  page INTEGER NOT NULL,
  found TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY(name, page)
) STRICT;
`;

/** Job states that can still change by themselves. */
export const OPEN_STATES = ['queued', 'running'];
/** Every job state. `interrupted` is a job the service was restarted under; nothing restarts it by itself. */
export const STATES = [...OPEN_STATES, 'done', 'partial', 'refused', 'failed', 'stopped', 'interrupted'];

const JOB_JSON = ['episodes', 'found', 'failed'];
const JOB_FIELDS = ['account_id', 'account_name', 'agent', 'client', 'tier', 'series_id', 'title', 'quality', 'episodes', 'found', 'state', 'code', 'message',
  'reused', 'fetched', 'bytes_fetched', 'failed', 'refusals', 'created_at', 'started_at', 'ended_at'];

function jobRow(row) {
  if (!row) return null;
  const job = {...row};
  for (const key of JOB_JSON) job[key] = row[key] === null ? null : JSON.parse(row[key]);
  return job;
}

function episodeRow(row) {
  return {...row, web_available: row.web_available === null ? null : row.web_available === 1};
}

/**
 * Open the database, creating its file (0600, in a 0700 directory) and tables when missing.
 * @param {string} path Database file, or `:memory:`.
 * @param {{now?: () => number}} [options] Clock in milliseconds.
 * @returns The store; every method is synchronous.
 */
export function openStore(path, {now = Date.now} = {}) {
  if (path !== ':memory:') mkdirSync(dirname(path), {recursive: true, mode: 0o700});
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  db.exec(SCHEMA);
  if (path !== ':memory:') chmodSync(path, 0o600);
  const one = (sql, ...values) => db.prepare(sql).get(...values);
  const all = (sql, ...values) => db.prepare(sql).all(...values);
  const run = (sql, ...values) => db.prepare(sql).run(...values);

  return {
    close() { db.close(); },

    /** Remember what a catalog or a search said about a drama. Unknown counts keep the earlier value. */
    saveSeries({seriesId, title, episodeCount = null, accessibleEpisodeCount = null}) {
      run(`INSERT INTO series(series_id,title,episode_count,accessible_count,seen_at) VALUES(?,?,?,?,?)
        ON CONFLICT(series_id) DO UPDATE SET title=excluded.title, seen_at=excluded.seen_at,
          episode_count=coalesce(excluded.episode_count, episode_count),
          accessible_count=coalesce(excluded.accessible_count, accessible_count)`,
      seriesId, title, episodeCount, accessibleEpisodeCount, now());
    },
    series(seriesId) { return one('SELECT * FROM series WHERE series_id=?', seriesId) ?? null; },

    /** Only this member's exact, confirmed titles with at least one of their requested episodes still available. */
    ownCatalogTitles(accountId, name) {
      return all(`SELECT DISTINCT s.series_id, s.title, s.episode_count AS episodes
        FROM jobs j JOIN series s ON s.series_id=j.series_id
        WHERE j.account_id=? AND j.title=? AND s.title=j.title AND j.state IN ('done','partial')
          AND j.fetched+j.reused>0 AND s.accessible_count>0 AND s.episode_count>=s.accessible_count
          AND EXISTS (SELECT 1 FROM episodes e WHERE e.series_id=j.series_id AND e.quality=j.quality
            AND e.expires_at>? AND e.idx<=s.accessible_count AND e.idx IN (SELECT value FROM json_each(j.episodes)))
        ORDER BY s.series_id LIMIT 10`, accountId, name, now());
    },

    /** Record a stored episode; a second copy of the same drama, quality and number replaces the first. */
    putEpisode(episode) {
      run(`INSERT OR REPLACE INTO episodes(series_id,quality,idx,key,bytes,sha256,seconds,expected_seconds,width,height,codec,web_available,engine,stored_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      episode.seriesId, episode.quality, episode.index, episode.key, episode.bytes, episode.sha256, episode.seconds ?? null,
      episode.expectedSeconds ?? null, episode.width ?? null, episode.height ?? null, episode.codec ?? null,
      episode.webAvailable === null || episode.webAvailable === undefined ? null : Number(episode.webAvailable),
      episode.engine, episode.storedAt ?? now(), episode.expiresAt);
    },
    /** Stored, unexpired episodes of one drama and quality, in episode order. */
    episodes(seriesId, quality) {
      return all('SELECT * FROM episodes WHERE series_id=? AND quality=? AND expires_at>? ORDER BY idx', seriesId, quality, now()).map(episodeRow);
    },
    /** Episodes whose keeping time is over. */
    expiredEpisodes(limit = 500) { return all('SELECT * FROM episodes WHERE expires_at<=? ORDER BY expires_at LIMIT ?', now(), limit).map(episodeRow); },
    /** One stored, unexpired episode, for the check that storage is not readable without a link. */
    anyEpisode() { return one('SELECT * FROM episodes WHERE expires_at>? LIMIT 1', now()) ?? null; },
    dropEpisode(seriesId, quality, index) { run('DELETE FROM episodes WHERE series_id=? AND quality=? AND idx=?', seriesId, quality, index); },
    /** How many episodes were stored since a moment; the daily limit counts with it. */
    storedSince(since) { return one('SELECT count(*) AS n FROM episodes WHERE stored_at>=?', since).n; },
    storedTotals() { return one('SELECT count(*) AS episodes, coalesce(sum(bytes),0) AS bytes, count(DISTINCT series_id) AS series FROM episodes WHERE expires_at>?', now()); },

    createJob(job) {
      const row = {account_name: null, agent: null, episodes: null, found: null, code: null, message: null, reused: 0, fetched: 0, bytes_fetched: 0,
        failed: null, refusals: 0, created_at: now(), started_at: null, ended_at: null, ...job};
      run(`INSERT INTO jobs(id,${JOB_FIELDS.join(',')}) VALUES(?${',?'.repeat(JOB_FIELDS.length)})`, job.id,
        ...JOB_FIELDS.map(key => (JOB_JSON.includes(key) && row[key] !== null ? JSON.stringify(row[key]) : row[key])));
      return this.job(job.id);
    },
    job(id) { return jobRow(one('SELECT * FROM jobs WHERE id=?', id)); },
    updateJob(id, patch) {
      const keys = Object.keys(patch).filter(key => JOB_FIELDS.includes(key));
      if (!keys.length) return this.job(id);
      run(`UPDATE jobs SET ${keys.map(key => `${key}=?`).join(',')} WHERE id=?`,
        ...keys.map(key => (JOB_JSON.includes(key) && patch[key] !== null ? JSON.stringify(patch[key]) : patch[key])), id);
      return this.job(id);
    },
    /** One person's jobs, newest first; `before` is the `created_at` of the last row of the page before. */
    jobs({accountId, state, limit = 20, before = Number.MAX_SAFE_INTEGER} = {}) {
      return all(`SELECT * FROM jobs WHERE account_id=? AND created_at<? ${state ? 'AND state=?' : ''} ORDER BY created_at DESC LIMIT ?`,
        ...[accountId, before, ...(state ? [state] : []), limit]).map(jobRow);
    },
    /** Jobs that were queued or running, whoever they belong to. */
    openJobs() { return all(`SELECT * FROM jobs WHERE state IN ('queued','running') ORDER BY created_at`).map(jobRow); },

    addRefusal({stage, code, status = null, jobId = null, accountId = null, message}) {
      run('INSERT INTO refusals(at,stage,code,status,job_id,account_id,message) VALUES(?,?,?,?,?,?,?)', now(), stage, code, status, jobId, accountId, message);
    },
    refusals({since = 0, limit = 50} = {}) { return all('SELECT * FROM refusals WHERE at>=? ORDER BY at DESC LIMIT ?', since, limit); },

    /** One result page of a searched name with its age in milliseconds, when it was read within `maxAgeMs`. */
    title(name, page, maxAgeMs) {
      const row = one('SELECT found, at FROM titles WHERE name=? AND page=?', name, page);
      return row && now() - row.at < maxAgeMs ? {...JSON.parse(row.found), ageMs: now() - row.at} : null;
    },
    saveTitle(name, page, found) { run('INSERT OR REPLACE INTO titles(name,page,found,at) VALUES(?,?,?,?)', name, page, JSON.stringify(found), now()); },
    dropOldTitles(maxAgeMs) { run('DELETE FROM titles WHERE at<?', now() - maxAgeMs); },

    /**
     * Usage per person between two moments: jobs, distinct dramas, episodes downloaded for them, episodes they got from
     * what was already stored, bytes downloaded, and how many times Hongguo refused during their jobs.
     */
    usage({from = 0, to = Number.MAX_SAFE_INTEGER, accountId} = {}) {
      const scope = [from, to, ...(accountId ? [accountId] : [])];
      const people = all(`SELECT account_id, max(account_name) AS account_name, count(*) AS jobs, count(DISTINCT series_id) AS series,
          sum(fetched) AS episodes_fetched, sum(reused) AS episodes_reused, sum(bytes_fetched) AS bytes_fetched, sum(refusals) AS refusals
        FROM jobs WHERE created_at>=? AND created_at<? ${accountId ? 'AND account_id=?' : ''} GROUP BY account_id ORDER BY bytes_fetched DESC`, ...scope);
      // A refused name search opens no job; it is counted for the person who searched.
      const searches = all(`SELECT account_id, count(*) AS n FROM refusals WHERE job_id IS NULL AND account_id IS NOT NULL AND at>=? AND at<?
        ${accountId ? 'AND account_id=?' : ''} GROUP BY account_id`, ...scope);
      for (const {account_id: id, n} of searches) {
        const person = people.find(row => row.account_id === id);
        if (person) person.refusals += n;
        else people.push({account_id: id, account_name: null, jobs: 0, series: 0, episodes_fetched: 0, episodes_reused: 0, bytes_fetched: 0, refusals: n});
      }
      return people;
    },
    /** The dramas one person asked for between two moments, newest first. */
    usageJobs({from = 0, to = Number.MAX_SAFE_INTEGER, accountId, limit = 200} = {}) {
      return all(`SELECT id, account_id, account_name, agent, series_id, title, quality, state, reused, fetched, bytes_fetched, refusals, created_at, ended_at
        FROM jobs WHERE created_at>=? AND created_at<? ${accountId ? 'AND account_id=?' : ''} ORDER BY created_at DESC LIMIT ?`,
      ...[from, to, ...(accountId ? [accountId] : []), limit]);
    },
  };
}
