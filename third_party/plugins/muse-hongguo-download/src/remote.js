/**
 * Download through the Muse source service. The server has already downloaded, fully decoded and stored each episode;
 * this module places each fetched file where a local download would, as soon as it arrives, and writes the same receipt
 * and recovery journal, so tasks, merge and later local requests treat the episodes alike.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DownloadCheckpoint } from './checkpoint.js';
import { DownloadError, safeError } from './errors.js';
import { slug } from './names.js';

const PAD = 4;
const CST_OFFSET_MS = 8 * 3600 * 1000;
const FINAL_CODES = new Set(['quality_unavailable', 'invalid_arguments', 'invalid_cli_identity']);

/** Service failures as tool results: code, sentence, and whether asking again later can succeed. */
const SERVICE_FAILURES = {
  'sign-in-required': ['source_service_sign_in', 'Muse 下载服务需要登录 Muse；请登录后重试', true],
  'invalid-input': ['invalid_arguments', 'Muse 下载服务拒绝了这个请求', false],
  'catalog-unavailable': ['source_catalog_unavailable', 'Muse 下载服务暂时取不到这部剧的目录；请稍后重试', true],
  'service-unavailable': ['source_service_unavailable', 'Muse 下载服务暂时不可用；请稍后重试', true],
  unavailable: ['source_service_unavailable', 'Muse 下载服务暂时不可用；请稍后重试', true],
  timeout: ['source_service_timeout', 'Muse 下载服务没有及时回答；请稍后重试', true],
  'invalid-response': ['source_service_invalid', 'Muse 下载服务的回答不符合约定；请稍后重试', true],
  unconfirmed: ['source_service_unconfirmed', '不确定 Muse 下载服务是否收到了请求；重新提交同一请求不会重复计入额度', true],
  'account-changed': ['account_changed', '下载过程中 Muse 账号变了；已放好的集保留，请用当前账号重新提交', true],
  'download-failed': ['source_file_failed', '从存储取片失败；已放好的集保留，重新提交同一请求即可续上', true],
  'file-too-large': ['source_file_too_large', '存储里的这一集超过本机允许的文件大小', false],
  'checksum-mismatch': ['checksum_mismatch', '从存储取到的文件与下载服务记录的大小或 SHA-256 不一致；文件已丢弃，重新提交同一请求即可续上', true],
  cancelled: ['source_service_stopped', 'Muse 下载服务的连接已关闭（账号设置正在重新加载）；已放好的集保留，请稍后重新提交同一请求', true],
};

async function sha256Of(path, signal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

/** Whether `path` is a regular file holding exactly these bytes. */
async function holds(path, facts, signal) {
  let existing;
  try { existing = await lstat(path); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  return existing.isFile() && existing.size === facts.bytes && await sha256Of(path, signal) === facts.sha256;
}

/** The episode record a local download would have saved, marked as validated by the service. */
function episodeRecord(path, facts) {
  const width = Number.isSafeInteger(facts.width) ? facts.width : null;
  const height = Number.isSafeInteger(facts.height) ? facts.height : null;
  return { index: facts.index, title: `第${facts.index}集`, path, bytes: facts.bytes, sha256: facts.sha256,
    durationSeconds: Number.isFinite(facts.durationSeconds) ? facts.durationSeconds : null, width, height,
    quality: width !== null && height !== null ? `${Math.min(width, height)}p` : null,
    videoCodec: typeof facts.videoCodec === 'string' ? facts.videoCodec : null,
    format: 'mp4', validationLevel: 'ffprobe-full-decode-sha256', fullDecodeChecked: true, validatedBy: 'muse-source' };
}

/** Put a fetched file at its final name; an identical file already there is kept. @returns {Promise<'placed'|'reused'>} */
async function place(temporary, final, facts, signal) {
  if (await holds(final, facts, signal)) { await rm(temporary); return 'reused'; }
  try { await lstat(final); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await link(temporary, final);
    await rm(temporary);
    return 'placed';
  }
  await rm(temporary);
  throw new DownloadError('output_exists', '视频目标已存在且内容不同；已有文件已保留，请检查输出目录');
}

const numbers = list => list.map(item => item.episode).join('、');
const beijing = at => new Date(at + CST_OFFSET_MS).toISOString().slice(11, 16);

/** One failure for the episodes the service did not deliver; the first kind found decides the code. */
function shortfallError(shortfalls) {
  const skipped = shortfalls.filter(item => item.kind === 'skipped'), failed = shortfalls.filter(item => item.kind === 'failed');
  const missing = shortfalls.filter(item => item.kind === 'missing'), retry = shortfalls.filter(item => item.kind === 'retry');
  const parts = [];
  if (failed.length) parts.push(`第 ${numbers(failed)} 集下载服务没有取到（${failed[0].reason ?? failed[0].code ?? '原因未知'}）`);
  if (retry.length) {
    const at = retry.map(item => item.retryAt).filter(Number.isFinite).sort((a, b) => a - b)[0];
    parts.push(`第 ${numbers(retry)} 集暂时失败，服务器${at === undefined ? '稍后' : `在北京时间 ${beijing(at)} 起`}自动重试，之后重新提交同一请求即可续上`);
  }
  if (missing.length) parts.push(`第 ${numbers(missing)} 集下载服务没有记录，请重新提交同一请求`);
  if (skipped.length) parts.push(`今天的统一下载额度已用完，第 ${numbers(skipped)} 集没有下载；明天再下，或请管理员在管理台调高额度`);
  const first = failed[0] ?? retry[0] ?? missing[0];
  const code = first === undefined ? 'daily_limit' : first.kind === 'missing' ? 'source_missing' : String(first.code ?? 'source_unavailable');
  const retryable = skipped.length === 0 && failed.every(item => !FINAL_CODES.has(item.code));
  return new DownloadError(code, `${parts.join('；')}；已放好的集保留`, { retryable });
}

/** A service failure as a download error; other errors pass through unchanged. */
function serviceError(error) {
  const known = typeof error?.code === 'string' ? SERVICE_FAILURES[error.code] : undefined;
  if (!known || error instanceof DownloadError) return error;
  const [code, message, retryable] = known;
  return new DownloadError(code, typeof error.reason === 'string' && error.reason ? `${message}：${error.reason}` : message, { retryable });
}

/**
 * Run a download request through the service.
 * @param {object} client Hongguo client owning configuration, request resolution and call lifetime.
 * @param {{fetch:Function}} remote Source service: `fetch(job, {signal,tempDir,onStart,have,onEpisode,onProgress})`.
 * @param {object} args Tool arguments.
 * @param {AbortSignal} signal Caller cancellation.
 * @param {string} workspace Session workspace.
 * @param {object} filePolicy Session file policy.
 * @param {{onProgress?:Function}} observer Progress sink.
 * @returns {Promise<object>} The same result object a local download returns.
 */
export function downloadRemote(client, remote, args, signal, workspace, filePolicy, observer) {
  return client.run(signal, async active => {
    const { options, output, sourceIdentity } = await client.requestSpec(args, workspace, filePolicy);
    const checkpoint = new DownloadCheckpoint(output.path, { ...options, sourceIdentity }, client.config);
    await output.create(); active.throwIfAborted();
    return checkpoint.locked(async () => {
      const parts = await checkpoint.folder('remote-parts');
      const plans = [], completed = [], items = [];
      let reused = 0, downloaded = 0, remaining = 0, failure = null;
      const progress = () => ({ path: checkpoint.directory, checkpoint: checkpoint.file, requestedQuality: options.quality,
        retainedEpisodeCount: completed.length, reusedEpisodeCount: reused, remainingEpisodeCount: remaining, discoveryTruncated: false });
      try {
        for (const id of options.seriesIds) {
          const work = { title: id, known: null, folder: null }, saved = new Map();
          const start = async (title, episodeCount) => {
            if (work.folder !== null) return;
            work.title = typeof title === 'string' && title ? title : id;
            work.known = Number.isSafeInteger(episodeCount) && episodeCount > 0 ? episodeCount : null;
            work.folder = await checkpoint.folder(`${slug(work.title)}-${slug(id)}`);
          };
          const target = index => join(work.folder, `${String(index).padStart(PAD, '0')}.mp4`);
          const result = await remote.fetch({ platform: 'hongguo', workId: id, ...(options.episodes ? { episodes: options.episodes } : {}),
            quality: options.quality, purpose: client.config.remotePurpose }, {
            signal: active, tempDir: parts,
            onStart: value => start(value.title, value.episodeCount),
            have: async facts => {
              const path = target(facts.index);
              if (!await holds(path, facts, active)) return false;
              saved.set(facts.index, episodeRecord(path, facts)); reused++;
              return true;
            },
            onEpisode: async episode => {
              if (!await holds(episode.tempPath, episode, active)) {
                await rm(episode.tempPath, { force: true });
                throw new DownloadError('checksum_mismatch', '下载服务给出的文件与它报告的大小或 SHA-256 不一致；文件已丢弃');
              }
              const path = target(episode.index);
              if (await place(episode.tempPath, path, episode, active) === 'reused') reused++; else downloaded++;
              saved.set(episode.index, episodeRecord(path, episode));
              await observer.onProgress?.({ ...progress(), retainedEpisodeCount: completed.length + saved.size });
            },
            onProgress: async info => { await observer.onProgress?.({ ...progress(), retainedEpisodeCount: completed.length + saved.size, service: info }); },
          });
          await start(result.title, result.episodeCount);
          const episodes = [...saved.values()].sort((a, b) => a.index - b.index);
          for (const episode of episodes) completed.push({ seriesId: id, vid: `remote:${episode.index}`, episode });
          remaining += Math.max(0, (options.episodes?.length ?? work.known ?? episodes.length) - episodes.length);
          if (work.known !== null) {
            plans.push({ seriesId: id, title: work.title, source: 'muse-source', episodeCount: work.known,
              episodes: Array.from({ length: work.known }, (_, i) => ({ index: i + 1, vid: `remote:${i + 1}`, title: `第${i + 1}集`, durationSeconds: null })) });
          }
          items.push({ seriesId: id, title: work.title, source: 'muse-source', episodeCount: work.known, downloadedEpisodeCount: episodes.length,
            complete: work.known !== null && episodes.length === work.known && episodes.every((episode, index) => episode.index === index + 1),
            path: work.folder, episodes });
          if (result.shortfalls.length && !failure) failure = shortfallError(result.shortfalls);
        }
        // The journal is valid only with every series' catalog; without one, a later local request discovers the files instead.
        if (plans.length === options.seriesIds.length) await checkpoint.save({ version: 1, request: checkpoint.request, plans, completed });
        await observer.onProgress?.(progress());
      } catch (error) {
        active.throwIfAborted();
        throw serviceError(error);
      } finally { await checkpoint.clearParts(); }
      if (failure) {
        return { ok: false, complete: false, ...safeError(failure), ...progress(),
          resume: { seriesIds: options.seriesIds, ...(options.episodes ? { episodes: options.episodes } : {}), sourceMode: options.mode, outputDir: output.path, quality: options.quality } };
      }
      const value = { ok: true, sourceMode: options.mode, sourceIdentity, complete: items.every(item => item.complete), items,
        ...progress(), newlyDownloadedEpisodeCount: downloaded,
        validatedBytes: items.reduce((sum, item) => sum + item.episodes.reduce((total, episode) => total + episode.bytes, 0), 0),
        validationLevel: 'ffprobe-full-decode-sha256', fullDecodeChecked: true,
        note: '由 Muse 下载服务取得并经完整解码核对；本机重新核对了每个文件的大小和 SHA-256。' };
      await checkpoint.publish(value);
      return value;
    });
  });
}
