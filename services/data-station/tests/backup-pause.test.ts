import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { chmod, lstat, mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BackupPause, BackupPauseError, CheckpointSchedule, createBackupControlApp, listenOnPrivateSocket, type PausableDatabase } from '../src/server/backup-pause.ts';
import { resolveConfig } from '../src/server/config.ts';

const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

describe('backup pause', () => {
  let database: PGlite;
  beforeEach(async () => {
    database = new PGlite();
    await database.exec('CREATE TABLE t (n int)');
  });
  afterEach(async () => { await database.close(); });
  const limits = { maxHoldMs: 60_000, maxWaitMs: 5_000 };

  it('holds every other query until resume, then lets them run', async () => {
    const pause = new BackupPause(database, limits);
    const info = await pause.pause();
    expect(pause.status()).toMatchObject({ state: 'paused', heldSince: info.heldSince, expiresAt: info.expiresAt });
    expect(Date.parse(info.expiresAt) - Date.parse(info.heldSince)).toBe(60_000);
    expect(info.checkpointMs).toBeGreaterThanOrEqual(0);
    let finished = false;
    const other = database.query('INSERT INTO t VALUES (1)').then(() => { finished = true; });
    await sleep(150);
    expect(finished).toBe(false);
    expect(await pause.resume()).toBe(true);
    await other;
    expect(finished).toBe(true);
    expect(pause.status()).toMatchObject({ state: 'idle', last: { end: 'resumed' } });
    expect((await database.query<{ n: number }>('SELECT n FROM t')).rows).toEqual([{ n: 1 }]);
  });

  it('holds no longer than the caller asked, and never longer than the configured limit', async () => {
    const pause = new BackupPause(database, { maxHoldMs: 300, maxWaitMs: 5_000 });
    const info = await pause.pause(10_000);
    expect(Date.parse(info.expiresAt) - Date.parse(info.heldSince)).toBe(300);
    await pause.resume();
    const short = await pause.pause(50);
    expect(Date.parse(short.expiresAt) - Date.parse(short.heldSince)).toBe(50);
    await pause.resume();
  });

  it('lets go by itself when the time is up', async () => {
    const pause = new BackupPause(database, { maxHoldMs: 120, maxWaitMs: 5_000 });
    await pause.pause();
    await database.query('INSERT INTO t VALUES (2)');
    expect(pause.status()).toMatchObject({ state: 'idle', last: { end: 'expired' } });
    expect(await pause.resume()).toBe(false);
  });

  it('refuses a second pause while one exists, and a resume while none does', async () => {
    const pause = new BackupPause(database, limits);
    expect(await pause.resume()).toBe(false);
    await pause.pause();
    await expect(pause.pause()).rejects.toMatchObject({ name: 'BackupPauseError', code: 'already-paused' });
    await pause.resume();
  });

  it('gives up when running work keeps the database busy, and then holds nothing', async () => {
    const pause = new BackupPause(database, { maxHoldMs: 60_000, maxWaitMs: 100 });
    let finish!: () => void;
    const gate = new Promise<void>(done => { finish = done; });
    const running = database.transaction(async () => { await gate; });
    await sleep(20);
    const failure = await pause.pause().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BackupPauseError);
    expect(failure).toMatchObject({ code: 'busy' });
    expect(pause.status().state).toBe('waiting');
    await expect(pause.pause()).rejects.toMatchObject({ code: 'already-paused' });
    finish();
    await running;
    await database.query('INSERT INTO t VALUES (3)');
    expect(pause.status().state).toBe('idle');
  });

  it('reports a failed checkpoint and leaves the database free', async () => {
    let fail = true;
    const flaky: PausableDatabase = {
      query: sql => database.query(sql),
      transaction: callback => database.transaction(transaction => callback({
        query: async sql => { if (sql === 'CHECKPOINT' && fail) throw new Error('disk full'); return await transaction.query(sql); },
      })),
    };
    const pause = new BackupPause(flaky, limits);
    await expect(pause.pause()).rejects.toThrow('disk full');
    expect(pause.status().state).toBe('idle');
    await database.query('INSERT INTO t VALUES (4)');
    fail = false;
    await pause.pause();
    await pause.resume();
  });

  it('releases a held database on shutdown and starts no pause afterwards', async () => {
    const pause = new BackupPause(database, limits);
    await pause.pause();
    const other = database.query('INSERT INTO t VALUES (5)');
    await pause.dispose();
    await other;
    await expect(pause.pause()).rejects.toMatchObject({ code: 'busy' });
    await pause.dispose();
  });

  it('writes a checkpoint record before it returns', async () => {
    const before = (await database.query<{ checkpoint_time: string }>('SELECT checkpoint_time::text FROM pg_control_checkpoint()')).rows[0]!.checkpoint_time;
    await sleep(1_100);
    const pause = new BackupPause(database, limits);
    await pause.pause();
    await pause.resume();
    const after = (await database.query<{ checkpoint_time: string }>('SELECT checkpoint_time::text FROM pg_control_checkpoint()')).rows[0]!.checkpoint_time;
    expect(after > before).toBe(true);
  });
});

describe('checkpoint schedule', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const counting = (results: Array<Error | null> = []) => {
    const calls: string[] = [];
    const database = { query: async (sql: string) => { calls.push(sql); const next = results.shift(); if (next) throw next; return {}; } };
    return { calls, database };
  };

  it('runs one checkpoint per interval and reports the last one', async () => {
    const { calls, database } = counting();
    const log: string[] = [];
    const schedule = new CheckpointSchedule(database, { everyMs: 60_000, log: message => log.push(message) });
    schedule.start();
    schedule.start();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toEqual(['CHECKPOINT']);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(3);
    expect(log).toHaveLength(3);
    expect(schedule.report()).toMatchObject({ everyMs: 60_000, last: { ms: 0 }, error: null });
    await schedule.stop();
  });

  it('stays off with an interval of 0', async () => {
    const { calls, database } = counting();
    const schedule = new CheckpointSchedule(database, { everyMs: 0 });
    schedule.start();
    await vi.advanceTimersByTimeAsync(10 * 3_600_000);
    expect(calls).toEqual([]);
    await schedule.stop();
  });

  it('reports a failed checkpoint and keeps the schedule', async () => {
    const { calls, database } = counting([new Error('io error'), null]);
    const warned: string[] = [];
    const schedule = new CheckpointSchedule(database, { everyMs: 1_000, warn: message => warned.push(message) });
    schedule.start();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(warned).toEqual(['checkpoint failed: io error']);
    expect(schedule.report().error).toBe('io error');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    expect(schedule.report()).toMatchObject({ error: null });
    await schedule.stop();
  });

  it('does not overlap itself, and stop waits for the checkpoint in progress and ends the schedule', async () => {
    let finish!: () => void;
    const calls: string[] = [];
    const database = { query: (sql: string) => { calls.push(sql); return new Promise<void>(done => { finish = done; }); } };
    const schedule = new CheckpointSchedule(database, { everyMs: 1_000 });
    const first = schedule.tick();
    expect(schedule.tick()).toBe(first);
    expect(calls).toHaveLength(1);
    let stopped = false;
    const stopping = schedule.stop().then(() => { stopped = true; });
    await vi.advanceTimersByTimeAsync(10);
    expect(stopped).toBe(false);
    finish();
    await stopping;
    await first;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(1);
    await schedule.tick();
    expect(calls).toHaveLength(1);
  });
});

describe('backup control routes', () => {
  let database: PGlite;
  beforeEach(async () => { database = new PGlite(); });
  afterEach(async () => { await database.close(); });
  const post = (app: ReturnType<typeof createBackupControlApp>, path: string) => app.request(`http://localhost${path}`, { method: 'POST' });

  it('pauses, reports and resumes, and says what is wrong when asked at the wrong time', async () => {
    const pause = new BackupPause(database, { maxHoldMs: 60_000, maxWaitMs: 5_000 });
    const checkpoints = new CheckpointSchedule(database, { everyMs: 60_000 });
    const app = createBackupControlApp(pause, { maxHoldMs: 60_000, checkpoints });
    expect(await (await app.request('http://localhost/backup/status')).json()).toEqual({ state: 'idle', last: null, maxHoldSeconds: 60, checkpoints: { everyMs: 60_000, last: null, error: null } });
    expect((await post(app, '/backup/resume')).status).toBe(409);
    for (const bad of ['abc', '0', '1.5', '-3']) expect((await post(app, `/backup/pause?seconds=${bad}`)).status).toBe(400);
    const paused = await post(app, '/backup/pause?seconds=30');
    expect(paused.status).toBe(200);
    expect(await paused.json()).toMatchObject({ state: 'paused', expiresInSeconds: expect.any(Number) });
    const twice = await post(app, '/backup/pause');
    expect(twice.status).toBe(409);
    expect(await twice.json()).toMatchObject({ code: 'already-paused', state: 'paused' });
    expect((await (await app.request('http://localhost/backup/status')).json() as { state: string }).state).toBe('paused');
    const resumed = await post(app, '/backup/resume');
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ state: 'idle', last: { end: 'resumed' } });
  });

  it('answers 503 when the database stays busy', async () => {
    const pause = new BackupPause(database, { maxHoldMs: 60_000, maxWaitMs: 50 });
    const app = createBackupControlApp(pause, { maxHoldMs: 60_000 });
    let finish!: () => void;
    const gate = new Promise<void>(done => { finish = done; });
    const running = database.transaction(async () => { await gate; });
    await sleep(10);
    const busy = await post(app, '/backup/pause');
    expect(busy.status).toBe(503);
    expect(await busy.json()).toMatchObject({ code: 'busy' });
    finish();
    await running;
  });

  it('answers 500 with the reason when the checkpoint fails', async () => {
    const broken: PausableDatabase = { query: async () => ({}), transaction: async () => { throw new Error('wal write failed'); } };
    const app = createBackupControlApp(new BackupPause(broken, { maxHoldMs: 1_000, maxWaitMs: 1_000 }), { maxHoldMs: 1_000 });
    const response = await post(app, '/backup/pause');
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'wal write failed' });
  });
});

describe('private socket', () => {
  let directory: string;
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'bp-')); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });
  const get = (socketPath: string, path: string) => new Promise<{ status: number; body: string }>((done, fail) => {
    http.get({ socketPath, path }, response => {
      let body = '';
      response.on('data', chunk => { body += String(chunk); });
      response.on('end', () => done({ status: response.statusCode ?? 0, body }));
    }).on('error', fail);
  });

  it('serves the routes on a socket only its owner can open and removes the file when closed', async () => {
    const database = new PGlite();
    const socketPath = join(directory, 'backup.sock');
    const server = await listenOnPrivateSocket(createBackupControlApp(new BackupPause(database, { maxHoldMs: 1_000, maxWaitMs: 1_000 }), { maxHoldMs: 1_000 }), socketPath);
    try {
      expect((await stat(socketPath)).mode & 0o777).toBe(0o600);
      const answer = await get(socketPath, '/backup/status');
      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.body)).toMatchObject({ state: 'idle' });
    } finally {
      await new Promise<void>(done => server.close(() => done()));
      await database.close();
    }
    await expect(lstat(socketPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('replaces a socket left behind and refuses any other file at the path', async () => {
    const socketPath = join(directory, 'backup.sock');
    const database = new PGlite();
    const app = createBackupControlApp(new BackupPause(database, { maxHoldMs: 1_000, maxWaitMs: 1_000 }), { maxHoldMs: 1_000 });
    const left = await listenOnPrivateSocket(app, socketPath);
    const next = await listenOnPrivateSocket(app, socketPath);
    expect((await get(socketPath, '/backup/status')).status).toBe(200);
    await new Promise<void>(done => next.close(() => done()));
    await new Promise<void>(done => left.close(() => done()));
    await database.close();
    const file = join(directory, 'plain.file');
    await writeFile(file, 'x');
    await expect(listenOnPrivateSocket(app, file)).rejects.toThrow('not a socket');
  });
});

describe('backup configuration', () => {
  const identityRoot = resolve('.data');
  let directory: string;
  let identityFile: string;
  beforeEach(async () => {
    await mkdir(identityRoot, { recursive: true });
    directory = await realpath(await mkdtemp(resolve('.data/backup-config-')));
    identityFile = join(directory, 'identities.json');
    await writeFile(identityFile, JSON.stringify({ version: 1, proxySecret: 'c3'.repeat(32), users: [{ username: 'a', id: 'p1', name: '甲', role: 'admin' }] }), { mode: 0o600 });
    await chmod(identityFile, 0o600);
  });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  it('keeps the backup routes off by default and checkpoints every 30 minutes', () => {
    const config = resolveConfig({});
    expect(config).not.toHaveProperty('backupSocket');
    expect(config).toMatchObject({ checkpointEveryMs: 1_800_000, backupPauseMaxMs: 120_000, backupPauseWaitMs: 60_000 });
  });

  it('reads the socket path and the limits', () => {
    expect(resolveConfig({ MUSE_DATA_BACKUP_SOCKET: '/run/muse-data/backup.sock', MUSE_DATA_BACKUP_PAUSE_MAX_SECONDS: '90',
      MUSE_DATA_BACKUP_PAUSE_WAIT_SECONDS: '30', MUSE_DATA_CHECKPOINT_MINUTES: '0' }))
      .toMatchObject({ backupSocket: '/run/muse-data/backup.sock', backupPauseMaxMs: 90_000, backupPauseWaitMs: 30_000, checkpointEveryMs: 0 });
  });

  it('refuses a socket path that is not absolute and plain, a path equal to the console socket, and limits out of range', () => {
    for (const bad of ['run/backup.sock', '/run/../run/backup.sock', `/run/${'x'.repeat(100)}.sock`]) {
      expect(() => resolveConfig({ MUSE_DATA_BACKUP_SOCKET: bad })).toThrow('MUSE_DATA_BACKUP_SOCKET');
    }
    expect(() => resolveConfig({ MUSE_DATA_MODE: 'server', MUSE_DATA_PUBLIC_ORIGIN: 'https://muse.aigc-pipeline.cn', MUSE_DATA_IDENTITY_FILE: identityFile,
      MUSE_DATA_AUTHENTICATION: 'console', MUSE_DATA_CONSOLE_SOCKET: '/run/muse-data/station.sock', MUSE_DATA_BACKUP_SOCKET: '/run/muse-data/station.sock' }))
      .toThrow('must differ');
    for (const [name, value] of [['MUSE_DATA_CHECKPOINT_MINUTES', '1441'], ['MUSE_DATA_BACKUP_PAUSE_MAX_SECONDS', '4'], ['MUSE_DATA_BACKUP_PAUSE_WAIT_SECONDS', '0']] as const) {
      expect(() => resolveConfig({ [name]: value })).toThrow();
    }
  });
});
