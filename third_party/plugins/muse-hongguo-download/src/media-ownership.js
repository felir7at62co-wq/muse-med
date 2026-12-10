/** Durable process leases prevent reuse and cleanup before native exit has been confirmed. */
import { lstat, mkdir, readdir, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DownloadError } from './errors.js';
const prefix = '.media-process-';

/**
 * Find unfinished process leases before reuse or cleanup.
 * @param {string} workspace Directory containing process leases.
 * @param {Set<string>} owned Optional directories registered by this live processor; omitted inspects every lease.
 * @returns {Promise<string|null>} First unowned lease path that still exists, or null.
 */
export async function pendingMediaProcess(workspace, owned) {
  let names;
  try { names = await readdir(workspace); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  for (const path of names.filter(name => name.startsWith(prefix)).map(name => join(workspace, name))) {
    if (owned?.has(path)) continue;
    // A sibling episode removes its lease directory before it leaves `owned`, so a lease released after the listing is already gone.
    try { await lstat(path); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    return path;
  }
  return null;
}

/** Why a processor or workspace refuses work until a person intervenes; each value selects its own recovery text. */
const CLEANUP_MESSAGES = Object.freeze({
  exit_unconfirmed: step => `无法确认视频进程${step ? `（${step}）` : ''}已退出；本进程内的红果视频处理已全部暂停，重启 Muse（云端为 muse-cloud 服务）后恢复。暂存文件已保留`,
  pending_lease: () => '这个下载目录留有此前没确认退出的视频进程记录；确认没有残留的视频进程后，删除 cleanupPendingPath 指向的目录再继续。其他下载不受影响',
});

/**
 * Report unconfirmed process exit without private native diagnostics.
 * @param {string} path Retained private stage or lease to inspect before recovery.
 * @param {{cause?: 'exit_unconfirmed'|'pending_lease', step?: string}} [reason] `exit_unconfirmed` (default) when a native
 *   process or worker of this Host did not confirm its exit, `pending_lease` when a lease left by an earlier run blocks one
 *   workspace; `step` names the processing stage that lost its exit confirmation.
 * @returns {DownloadError} Safe failure carrying the retained path, the cause and the step.
 */
export function mediaCleanupError(path, { cause = 'exit_unconfirmed', step } = {}) {
  return new DownloadError('cleanup_unconfirmed', CLEANUP_MESSAGES[cause](step),
    { cleanupPendingPath: path, cleanupCause: cause, ...(step === undefined ? {} : { cleanupStep: step }) });
}

/**
 * Write one diagnostic line when a processor stops all later work, so the Host log names the stage and retained path.
 * @param {string} path Retained lease or stage.
 * @param {string|undefined} step Processing stage that lost its exit confirmation.
 */
export function reportMediaQuarantine(path, step) {
  console.error(`[muse-hongguo-download] video processing paused until restart: exit of ${step ?? 'a media process'} was not confirmed; retained ${path}`);
}

/**
 * Register private ownership before making a durable process lease visible.
 * @param {string} workspace Canonical directory containing operation stages.
 * @param {string[]} paths Owned input and output paths; no source credentials.
 * @param {Set<string>} owned Live processor registry updated before directory creation.
 * @returns {Promise<string>} Private lease directory created before native work starts.
 */
export async function createMediaLease(workspace, paths, owned) {
  const directory = join(workspace, prefix + randomUUID());
  owned.add(directory);
  let created = false;
  try {
    await mkdir(directory, { mode: 0o700 });
    created = true;
    await writeFile(join(directory, 'lease.json'), JSON.stringify({ version: 1, state: 'process-exit-unconfirmed', paths }) + '\n', { flag: 'wx', mode: 0o600 });
    return directory;
  } catch (error) { if (created) await rm(directory, { recursive: true, force: true }); owned.delete(directory); throw error; }
}
