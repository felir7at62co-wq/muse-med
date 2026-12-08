import { createAdaptorServer } from '@hono/node-server';
import { chmod, lstat, unlink } from 'node:fs/promises';
import { Hono } from 'hono';

/** The part of PGlite the backup pause uses: one transaction that holds every other query back, and a plain query. */
export interface PausableDatabase {
  transaction<T>(callback: (transaction: { query(sql: string): Promise<unknown> }) => Promise<T>): Promise<T>;
  query(sql: string): Promise<unknown>;
}

/** One finished pause, kept for the status report. */
export interface PauseRecord { startedAt: string; heldMs: number; checkpointMs: number; end: 'resumed' | 'expired' }

/** What a caller learns when the database is held. */
export interface PausedInfo { heldSince: string; expiresAt: string; checkpointMs: number }

/** The pause as the control socket reports it. */
export type PauseStatus =
  | { state: 'idle'; last: PauseRecord | null }
  | { state: 'waiting'; since: string }
  | ({ state: 'paused' } & PausedInfo);

/** Why a pause could not start: another one is in progress, or the database stayed busy too long. */
export class BackupPauseError extends Error {
  constructor(readonly code: 'already-paused' | 'busy', message: string) { super(message); this.name = 'BackupPauseError'; }
}

/** Limits of the pause; the clock is injectable so tests need no real waiting. */
export interface BackupPauseOptions {
  /** The longest a pause may last; it lets go by itself after this, so a lost resume never leaves the station stuck. */
  maxHoldMs: number;
  /** How long a pause request may wait for running work to finish before it gives up. */
  maxWaitMs: number;
  now?: () => number;
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Holds the station's database still for a backup: every other query waits (it is not refused) from the moment the
 * checkpoint has finished until `resume` or the time limit. The held transaction writes nothing, so the files on disk
 * stay as the checkpoint left them for as long as the pause lasts.
 */
export class BackupPause {
  private readonly now: () => number;
  private phase: 'idle' | 'waiting' | 'paused' = 'idle';
  private waitingSince = 0;
  private info: PausedInfo | null = null;
  private last: PauseRecord | null = null;
  private release: ((end: 'resumed' | 'expired') => void) | null = null;
  private finished: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly database: PausableDatabase, private readonly options: BackupPauseOptions) {
    this.now = options.now ?? Date.now;
  }

  /**
   * Waits for the running work to finish, takes the database, runs a checkpoint and returns; the database stays held.
   * @param holdMs - How long to hold at most; capped by `maxHoldMs`.
   * @throws BackupPauseError - `already-paused` while a pause exists, `busy` when the database stayed in use for `maxWaitMs`.
   */
  async pause(holdMs: number = this.options.maxHoldMs): Promise<PausedInfo> {
    if (this.disposed) throw new BackupPauseError('busy', 'The station is stopping');
    if (this.phase !== 'idle') throw new BackupPauseError('already-paused', this.phase === 'paused' ? 'The database is already paused' : 'A pause is already waiting for the database');
    const hold = Math.max(1, Math.min(holdMs, this.options.maxHoldMs));
    this.phase = 'waiting';
    this.waitingSince = this.now();
    let cancelled = false;
    let ready!: (info: PausedInfo) => void;
    let fail!: (error: unknown) => void;
    const readied = new Promise<PausedInfo>((resolve, reject) => { ready = resolve; fail = reject; });
    const released = new Promise<'resumed' | 'expired'>(resolve => { this.release = resolve; });
    this.finished = this.database.transaction(async transaction => {
      // A request that gave up while it waited still reaches this point once the database frees up; it must not hold anything.
      if (cancelled || this.disposed) return;
      const started = this.now();
      await transaction.query('CHECKPOINT');
      const heldSince = this.now();
      const info: PausedInfo = { heldSince: iso(heldSince), expiresAt: iso(heldSince + hold), checkpointMs: heldSince - started };
      const timer = setTimeout(() => this.release?.('expired'), hold);
      timer.unref();
      this.info = info;
      this.phase = 'paused';
      ready(info);
      const end = await released;
      clearTimeout(timer);
      this.last = { startedAt: info.heldSince, heldMs: this.now() - heldSince, checkpointMs: info.checkpointMs, end };
    }).then(() => undefined, error => { fail(error); }).finally(() => { this.phase = 'idle'; this.info = null; this.release = null; });
    const waiting = setTimeout(() => {
      if (this.phase !== 'waiting') return;
      cancelled = true;
      fail(new BackupPauseError('busy', `The database stayed busy for ${Math.round(this.options.maxWaitMs / 1000)} seconds`));
    }, this.options.maxWaitMs);
    waiting.unref();
    try { return await readied; } finally { clearTimeout(waiting); }
  }

  /** Lets the database go and returns once other queries can run again; false when nothing was paused. */
  async resume(): Promise<boolean> {
    if (this.phase !== 'paused' || !this.release) return false;
    const finished = this.finished;
    this.release('resumed');
    await finished;
    return true;
  }

  /** Called on shutdown: releases a held database so the station can close it. */
  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.phase === 'paused') await this.resume();
  }

  /** The state a caller can act on. */
  status(): PauseStatus {
    if (this.phase === 'paused' && this.info) return { state: 'paused', ...this.info };
    if (this.phase === 'waiting') return { state: 'waiting', since: iso(this.waitingSince) };
    return { state: 'idle', last: this.last };
  }
}

/** Runs a checkpoint on a timer. The station runs one PostgreSQL process without a checkpointer, so without this nothing ever trims the log. */
export class CheckpointSchedule {
  private timer: NodeJS.Timeout | undefined;
  private current: Promise<void> = Promise.resolve();
  private running = false;
  private stopped = false;
  private lastRun: { at: string; ms: number } | null = null;
  private lastError: string | null = null;

  constructor(private readonly database: Pick<PausableDatabase, 'query'>, private readonly options: {
    everyMs: number; now?: () => number; log?: (message: string) => void; warn?: (message: string) => void;
  }) {}

  /** Starts the timer; an interval of 0 leaves checkpoints off. */
  start(): void {
    if (this.options.everyMs > 0 && !this.timer && !this.stopped) this.arm();
  }

  /** Waits for a checkpoint in progress and stops the timer for good. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.current;
  }

  /** The last finished run and the last failure, for the status report. */
  report(): { everyMs: number; last: { at: string; ms: number } | null; error: string | null } {
    return { everyMs: this.options.everyMs, last: this.lastRun, error: this.lastError };
  }

  /** Runs one checkpoint now unless one is running; waits behind a backup pause like any other query. */
  tick(): Promise<void> {
    if (this.running || this.stopped) return this.current;
    this.running = true;
    const now = this.options.now ?? Date.now;
    const started = now();
    this.current = this.database.query('CHECKPOINT').then(() => {
      this.lastRun = { at: iso(now()), ms: now() - started };
      this.lastError = null;
      this.options.log?.(`checkpoint finished in ${this.lastRun.ms} ms`);
    }, (error: unknown) => {
      this.lastError = error instanceof Error ? error.message.slice(0, 200) : 'Error';
      this.options.warn?.(`checkpoint failed: ${this.lastError}`);
    }).finally(() => { this.running = false; });
    return this.current;
  }

  private arm(): void {
    this.timer = setTimeout(() => {
      void this.tick().finally(() => { if (!this.stopped) this.arm(); });
    }, this.options.everyMs);
    this.timer.unref();
  }
}

/**
 * Opens `app` on a unix socket that only its owner and root can use. A socket left by a stopped process is replaced;
 * any other file at the path stops the start.
 * @param socketPath - Absolute socket path inside a directory the service user can write.
 * @returns The listening server; closing it removes the socket file.
 */
export async function listenOnPrivateSocket(app: Hono, socketPath: string): Promise<ReturnType<typeof createAdaptorServer>> {
  const left = await lstat(socketPath).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (left && !left.isSocket()) throw new Error('The backup socket path names a file that is not a socket');
  if (left) await unlink(socketPath);
  const server = createAdaptorServer({ fetch: app.fetch });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => { server.off('error', reject); resolve(); });
  });
  await chmod(socketPath, 0o600);
  return server;
}

/** The routes of the backup control socket; the socket's file mode is the only access control. */
export function createBackupControlApp(pause: BackupPause, options: { maxHoldMs: number; checkpoints?: CheckpointSchedule }): Hono {
  const app = new Hono();
  const report = () => ({ ...pause.status(), maxHoldSeconds: Math.round(options.maxHoldMs / 1000),
    ...(options.checkpoints ? { checkpoints: options.checkpoints.report() } : {}) });
  app.get('/backup/status', c => c.json(report()));
  app.post('/backup/pause', async c => {
    const requested = c.req.query('seconds');
    const seconds = requested === undefined ? undefined : Number(requested);
    if (seconds !== undefined && (!Number.isInteger(seconds) || seconds < 1)) return c.json({ error: 'seconds must be a whole number of at least 1' }, 400);
    try {
      const info = await pause.pause(seconds === undefined ? undefined : seconds * 1000);
      return c.json({ state: 'paused', ...info, expiresInSeconds: Math.max(0, Math.round((Date.parse(info.expiresAt) - Date.now()) / 1000)) });
    } catch (error) {
      if (error instanceof BackupPauseError) return c.json({ error: error.message, code: error.code, ...pause.status() }, error.code === 'busy' ? 503 : 409);
      return c.json({ error: error instanceof Error ? error.message.slice(0, 200) : 'Error' }, 500);
    }
  });
  app.post('/backup/resume', async c => {
    if (!await pause.resume()) return c.json({ error: 'The database is not paused', ...pause.status() }, 409);
    return c.json(pause.status());
  });
  return app;
}
