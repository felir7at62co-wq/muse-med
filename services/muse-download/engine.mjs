/**
 * The Openhongguo download engine.
 *
 * One long-lived anonymous device (`OHG_CONFIG_DIR`) serves every lookup and download. The CLI is the only
 * network worker; this module adds what a shared server needs around it: the engine contract used by the
 * job manager, per-episode metadata from ffprobe, and cancellation of the whole CLI process group.
 */
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir, readdir, stat} from 'node:fs/promises';
import {dirname, join, resolve, sep} from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';

const ID = /^\d{1,30}$/u;
const TITLE_MAX_CHARS = 100;
const CANDIDATE_LIMIT = 10;
const EPISODE_FILE = /^第(\d+)集\.mp4$/u;
const QUALITY = {auto: 'best', '720p': '720p', '1080p': '1080p'};
const REFUSED_STATUS = new Set([401, 403, 429, 444]);
const CACHE_MS = 10 * 60 * 1000;
const METADATA_TIMEOUT_MS = 120_000;
const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;
const OUTPUT_LIMIT = 8 * 1024 * 1024;

/** Fold width, case, spaces and title punctuation so 《好一个 乖乖女》 equals 好一个乖乖女. */
export const folded = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

/** Episode numbers written as ranges, such as `1–12、15`. */
function episodeRanges(numbers) {
  const ranges = [];
  for (const number of numbers) {
    const last = ranges.at(-1);
    if (last && number === last[1] + 1) last[1] = number;
    else if (!last || number !== last[1]) ranges.push([number, number]);
  }
  return ranges.map(([from, to]) => from === to ? String(from) : `${from}–${to}`).join('、');
}

/**
 * Mark episodes clearly shorter than the series' stated length. The verdict is informational; a short
 * episode is still stored and shown in the job with `preview_suspected`.
 * @param {{title?: string}} series Series description.
 * @param {Array<{index: number, durationSeconds?: number|null, expectedDurationSeconds?: number|null}>} episodes
 * @returns {{episodes: object[], notice: string|null}}
 */
export function previewFacts({title}, episodes) {
  const GAP_SECONDS = 3, GAP_SHARE = 0.05;
  const marked = episodes.map(episode => {
    const length = episode.durationSeconds, expected = episode.expectedDurationSeconds;
    const short = Number.isFinite(length) && length > 0 && Number.isFinite(expected) && expected > 0
      && expected - length >= GAP_SECONDS && expected - length > expected * GAP_SHARE;
    return {...episode, previewSuspected: short};
  });
  const suspected = marked.filter(episode => episode.previewSuspected);
  if (!suspected.length) return {episodes: marked, notice: null};
  const [first] = suspected;
  return {episodes: marked, notice: `「${title ?? ''}」第 ${episodeRanges(suspected.map(episode => episode.index))} 集（共 ${suspected.length} 集）`
    + `实际下到的比红果标的时长短很多（如第 ${first.index} 集红果标 ${Math.round(first.expectedDurationSeconds)} 秒，下到 ${Math.round(first.durationSeconds)} 秒），`
    + '很可能只拿到每集开头一段，不是整集。转写、写稿前先告诉用户，怎么办由用户决定。'};
}

/** Safe text for a model-visible error: no media URL, no control character and a bounded length. */
function safeText(text, fallback = '下载引擎没有完成。') {
  const value = String(text ?? '').replace(/https?:\/\/\S+/gu, '[地址]').replace(/[\x00-\x1f\x7f]/gu, ' ')
    .replace(/\s+/gu, ' ').trim();
  return value ? value.slice(0, 500) : fallback;
}

/** HTTP refusal status printed by the CLI, when it names one. */
function statusOf(text) {
  const match = /(?:HTTP|http|status|Status|code|错误|异常|返回)[^\d\n]{0,30}\b(401|403|429|444)\b/u.exec(text);
  return match ? Number(match[1]) : null;
}

/** Whether the CLI text describes a network failure rather than a refusal or a missing series. */
function networkOf(text) {
  return /timeout|timed out|i\/o timeout|connection reset|connection refused|no such host|network is unreachable|tls handshake|temporary failure|EOF/iu.test(text);
}

/** A failed download/info result the job manager's refusal and retry logic understands. */
function failureFrom(result, stage) {
  const text = `${result.stderr ?? ''}\n${result.stdout ?? ''}`;
  const status = statusOf(text);
  if (status) {
    return {ok: false, code: 'http_error', httpStatus: status, sourceStage: stage,
      message: `红果拒绝了这台服务器的请求（HTTP ${status}）。`};
  }
  if (/content_gone|not[ _-]?found|not_found|不存在|下架/iu.test(text)) {
    return {ok: false, code: 'series_unavailable', message: '红果上现在找不到这部剧，可能已下架；这不是网络问题。'};
  }
  if (networkOf(text)) {
    return {ok: false, code: 'operation_failed', cause: '网络错误', message: '连接红果的网络暂时不通，稍后再试。'};
  }
  if (result.timedOut) return {ok: false, code: 'operation_failed', message: '红果请求超时，稍后再试。'};
  return {ok: false, code: 'operation_failed', message: safeText(text)};
}

/** A failed name-search answer in the shape `titles.mjs` and `refusal.mjs` expect. */
function searchFailure(result) {
  const text = `${result.stderr ?? ''}\n${result.stdout ?? ''}`;
  const status = statusOf(text);
  if (status) return {state: 'failed', code: 'search_refused', status,
    message: `红果拒绝了本次剧名搜索（HTTP ${status}），已暂停请求。`};
  if (networkOf(text)) return {state: 'failed', code: 'search_failed', message: '红果搜索的网络暂时不通。'};
  return {state: 'failed', code: 'search_failed', message: safeText(text, '红果搜索没有完成。')};
}

function killGroup(child) {
  if (!child?.pid) return;
  try { process.kill(-child.pid, 'SIGTERM'); }
  catch { try { child.kill('SIGTERM'); } catch { /* already gone */ } }
  setTimeout(() => {
    try { process.kill(-child.pid, 'SIGKILL'); }
    catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  }, 5000).unref();
}

/** Run one CLI invocation in its own process group, so cancellation also reaches ffmpeg. */
function runCli({binary, args, signal, env, timeoutMs, children}) {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) {
      const error = new Error('aborted'); error.name = 'AbortError'; reject(error); return;
    }
    let child;
    try { child = spawn(binary, args, {env, stdio: ['ignore', 'pipe', 'pipe'], detached: true}); }
    catch (error) { reject(error); return; }
    children?.add(child);
    let stdout = '', stderr = '', settled = false, timedOut = false, aborted = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      children?.delete(child);
      fn(value);
    };
    const onAbort = () => { aborted = true; killGroup(child); };
    signal?.addEventListener('abort', onAbort, {once: true});
    const timer = setTimeout(() => { timedOut = true; killGroup(child); }, timeoutMs);
    timer.unref();
    const append = (current, chunk) => {
      const next = current + chunk;
      if (next.length > OUTPUT_LIMIT) { killGroup(child); return next.slice(0, OUTPUT_LIMIT); }
      return next;
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout = append(stdout, chunk); });
    child.stderr.on('data', chunk => { stderr = append(stderr, chunk); });
    child.on('error', error => settle(reject, error));
    child.on('close', (code, signalName) => {
      if (aborted || signal?.aborted) {
        const error = new Error('aborted'); error.name = 'AbortError'; settle(reject, error); return;
      }
      settle(resolvePromise, {code, signal: signalName, stdout, stderr, timedOut});
    });
  });
}

function hashFile(path) {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256');
    const input = createReadStream(path);
    input.on('data', chunk => hash.update(chunk));
    input.on('end', () => resolvePromise(hash.digest('hex')));
    input.on('error', reject);
  });
}

function probeFile(ffprobe, path, children) {
  return new Promise(resolvePromise => {
    let child;
    try {
      child = spawn(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height:format=duration', '-of', 'json', path],
        {stdio: ['ignore', 'pipe', 'pipe'], detached: true});
    } catch { resolvePromise(null); return; }
    children?.add(child);
    let stdout = '', stderr = '';
    const done = value => { children?.delete(child); resolvePromise(value); };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(0, 256 * 1024); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(0, 64 * 1024); });
    child.on('error', () => done(null));
    child.on('close', code => {
      if (code !== 0) { done(null); return; }
      try {
        const value = JSON.parse(stdout);
        const stream = Array.isArray(value.streams) ? value.streams[0] : null;
        const duration = Number(value.format?.duration);
        const width = Number(stream?.width);
        const height = Number(stream?.height);
        done({
          duration: Number.isFinite(duration) && duration > 0 ? duration : null,
          width: Number.isSafeInteger(width) && width > 0 ? width : null,
          height: Number.isSafeInteger(height) && height > 0 ? height : null,
          codec: typeof stream?.codec_name === 'string' ? stream.codec_name.slice(0, 40) : null,
        });
      } catch { done(null); }
    });
  });
}

/** Resolve a drama name to exactly one series, using the service's cached App search pages. */
export async function resolveTitle({title, ...rest} = {}, {appSearch} = {}, signal = new AbortController().signal) {
  if (title === undefined) {
    if (rest.seriesIds === undefined) return {result: {ok: false, code: 'invalid_request', message: '填 seriesIds（红果剧集编号）或 title（剧名）其中一个。'}};
    return {args: rest};
  }
  if (rest.seriesIds !== undefined) return {result: {ok: false, code: 'invalid_request', message: 'seriesIds 和 title 只填一个。'}};
  const name = typeof title === 'string' ? title.trim() : '';
  if (!name || name.length > TITLE_MAX_CHARS) return {result: {ok: false, code: 'invalid_request', message: `title 是剧名，1–${TITLE_MAX_CHARS} 个字。`}};
  if (!appSearch || typeof appSearch.find !== 'function') return {result: {ok: false, code: 'search_unavailable', message: '这里没有接红果搜索，没法按剧名找编号，没有下载。'}};
  const found = [];
  let pages = 0;
  for (let page = 1; page <= appSearch.pages; page++) {
    const answer = await appSearch.find(name, signal, {page});
    if (answer.state !== 'ok') return {result: {ok: false, code: answer.code ?? 'search_failed', title: name,
      ...(answer.status === undefined ? {} : {status: answer.status}), message: answer.message ?? '红果搜索没有完成。'}};
    pages = page;
    for (const item of answer.found) if (!found.some(seen => seen.seriesId === item.seriesId)) found.push(item);
    const exact = found.filter(item => folded(item.title) === folded(name));
    const ids = [...new Set(exact.map(item => item.seriesId))];
    if (ids.length === 1) {
      const [match] = exact;
      return {args: rest, match: {requested: name, source: 'hongguo_app_search', ...match}};
    }
    if (ids.length > 1) return {result: {ok: false, code: 'title_ambiguous', title: name,
      candidates: exact.slice(0, CANDIDATE_LIMIT).map(({seriesId, title: itemTitle, episodes}) => ({seriesId, title: itemTitle, ...(episodes === undefined ? {} : {episodes})})),
      message: '红果上有几部同名的剧，没有下载。按集数挑一部，用它的 seriesId 再调用；分不清就把候选给用户选。'}};
    if (!answer.hasMore) break;
  }
  if (!found.length) return {result: {ok: false, code: 'title_not_found', title: name,
    message: '红果上现在搜不到叫这个名字的剧，没有下载；可能剧名有出入，也可能已经下架。先和用户核对剧名。'}};
  const shown = found.slice(0, CANDIDATE_LIMIT);
  return {result: {ok: false, code: 'title_not_exact', title: name,
    candidates: shown.map(({seriesId, title: itemTitle, episodes}) => ({seriesId, title: itemTitle, ...(episodes === undefined ? {} : {episodes})})),
    message: `红果搜索前 ${pages} 页里没有剧名完全一样的剧，没有下载；下面是搜到的前 ${shown.length} 部，按红果给的顺序。确认是其中一部就用它的 seriesId 再调用。`}};
}

/**
 * Load the Openhongguo engine.
 * @param {object} options `directory` holds `ohg`; `gate` supplies `request`; `workRoot` bounds outputs;
 *   `plugin.ffmpegExecutable`/`ffprobeExecutable` are absolute paths when configured.
 * @returns {Promise<object>} The engine adapter: `revision`, `sourceMode`, `plainFilesOnly`, `folded`,
 *   `search`, `resolveTitle`, `info`, `download`, `preview` and `dispose`.
 */
export async function loadEngine({directory, gate, workRoot, plugin: settings = {}}) {
  const binary = join(directory, 'ohg');
  const info = await stat(binary).catch(() => null);
  if (!info?.isFile()) throw new Error(`Openhongguo engine binary is missing: ${binary}`);
  const ffmpeg = settings.ffmpegExecutable || '/usr/bin/ffmpeg';
  const ffprobe = settings.ffprobeExecutable || '/usr/bin/ffprobe';
  const configDir = process.env.OHG_CONFIG_DIR || join(dirname(workRoot), 'openhongguo');
  await mkdir(configDir, {recursive: true, mode: 0o700});
  const env = {...process.env, OHG_CONFIG_DIR: configDir,
    PATH: `${dirname(ffmpeg)}:${process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin'}`};
  const children = new Set();
  const infoCache = new Map();
  const episodesCache = new Map();
  const request = async (args, signal, timeoutMs) => runCli({binary, args, signal, env, timeoutMs, children});
  const gateRequest = async signal => { if (typeof gate?.request === 'function') await gate.request(signal); };
  const cached = (map, key) => {
    const hit = map.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    map.delete(key);
    return null;
  };

  async function seriesInfo(seriesId, signal) {
    if (!ID.test(seriesId)) return {ok: false, code: 'invalid_request', message: 'series_id 是红果剧集编号，一串数字。'};
    const hit = cached(infoCache, seriesId);
    if (hit) return hit;
    await gateRequest(signal);
    const result = await request(['info', seriesId, '--json'], signal, METADATA_TIMEOUT_MS);
    if (result.code !== 0) return failureFrom(result, 'catalog');
    let value;
    try { value = JSON.parse(result.stdout); } catch { return {ok: false, code: 'operation_failed', message: '红果剧集目录的返回格式变了。'}; }
    const total = Number(value?.episode_count);
    if (!Number.isSafeInteger(total) || total < 1) return {ok: false, code: 'series_unavailable', message: '红果上没有这部剧的集数信息。'};
    const answer = {ok: true, seriesId, title: typeof value.title === 'string' && value.title ? value.title : seriesId,
      episodeCount: total, accessibleEpisodeCount: total};
    infoCache.set(seriesId, {at: Date.now(), value: answer});
    return answer;
  }

  async function episodeMeta(seriesId, signal) {
    const hit = cached(episodesCache, seriesId);
    if (hit) return hit;
    await gateRequest(signal);
    const result = await request(['episodes', seriesId, '--json'], signal, METADATA_TIMEOUT_MS);
    if (result.code !== 0) return failureFrom(result, 'catalog');
    let value;
    try { value = JSON.parse(result.stdout); } catch { return {ok: false, code: 'operation_failed', message: '红果分集目录的返回格式变了。'}; }
    const map = new Map();
    for (const item of Array.isArray(value?.items) ? value.items : []) {
      const number = Number(item?.number);
      if (!Number.isSafeInteger(number) || number < 1) continue;
      map.set(number, {durationSeconds: Number.isFinite(Number(item?.duration_seconds)) && Number(item.duration_seconds) > 0
        ? Number(item.duration_seconds) : null, playable: item?.playable !== false});
    }
    const answer = {ok: true, map};
    episodesCache.set(seriesId, {at: Date.now(), value: answer});
    return answer;
  }

  return {
    revision: 'openhongguo-0.4.1',
    sourceMode: 'legacy',
    plainFilesOnly: false,
    folded,
    resolveTitle,

    /** One page of Hongguo search results in the shape the service's title cache expects. */
    async search(name, page, signal) {
      if (typeof name !== 'string' || !name.trim()) return {state: 'failed', code: 'search_failed', message: '剧名不能为空。'};
      if (!Number.isSafeInteger(page) || page < 1) return {state: 'failed', code: 'search_failed', message: '页码不正确。'};
      const offset = (page - 1) * 20;
      const args = ['search', name.trim(), '--page-size', '20', '--json', ...(offset ? ['--cursor', String(offset)] : [])];
      const result = await request(args, signal, METADATA_TIMEOUT_MS);
      if (result.code !== 0) return searchFailure(result);
      let value;
      try { value = JSON.parse(result.stdout); } catch { return {state: 'failed', code: 'search_failed', message: '红果搜索的返回格式变了。'}; }
      const found = (Array.isArray(value?.items) ? value.items : []).slice(0, 200).flatMap(item => {
        if (typeof item?.id !== 'string' || !ID.test(item.id) || typeof item?.title !== 'string' || !item.title) return [];
        return [{seriesId: item.id, title: item.title, ...(Number.isSafeInteger(item?.episode_count) && item.episode_count > 0
          ? {episodes: item.episode_count} : {})}];
      });
      return {state: 'ok', page, found, hasMore: value?.has_more === true, cached: false};
    },

    /** A drama's title and total episodes. In this full-series engine every episode is accessible. */
    async info(seriesId, signal) { return seriesInfo(seriesId, signal); },

    /** Download and inspect the requested episodes; the job manager stores what comes back. */
    async download({seriesId, quality, episodes, outputDir}, signal) {
      if (!ID.test(seriesId)) return {ok: false, code: 'invalid_request', message: 'series_id 是红果剧集编号，一串数字。'};
      if (!QUALITY[quality]) return {ok: false, code: 'invalid_request', message: 'quality 只能是 auto、720p 或 1080p。'};
      if (!Array.isArray(episodes) || !episodes.length || episodes.some(number => !Number.isSafeInteger(number) || number < 1)) {
        return {ok: false, code: 'invalid_request', message: 'episodes 是不重复的正整数集号列表。'};
      }
      const root = resolve(workRoot);
      const dir = resolve(root, outputDir);
      if (dir !== root && !dir.startsWith(root + sep)) return {ok: false, code: 'invalid_request', message: '输出目录不在下载工作区里。'};
      const series = await seriesInfo(seriesId, signal);
      if (!series.ok) return series;
      const meta = await episodeMeta(seriesId, signal);
      if (!meta.ok) return meta;
      await mkdir(dir, {recursive: true, mode: 0o700});
      await gateRequest(signal);
      const result = await request(['download', seriesId, '--episodes', episodes.join(','), '--dir', dir, '--jobs', '1',
        '--quality', QUALITY[quality]], signal, DOWNLOAD_TIMEOUT_MS);
      const refused = statusOf(`${result.stderr ?? ''}\n${result.stdout ?? ''}`);
      if (refused) {
        return {ok: false, code: 'http_error', httpStatus: refused, sourceStage: 'media',
          message: `红果拒绝了这台服务器的下载请求（HTTP ${refused}）。`, failedEpisodes: episodes.map(episode => ({seriesId, episode, code: 'HTTP_' + refused}))};
      }
      if (/content_gone|not[ _-]?found|not_found|不存在|下架/iu.test(`${result.stderr ?? ''}\n${result.stdout ?? ''}`)) {
        return {ok: false, code: 'series_unavailable', message: '红果上现在找不到这部剧，可能已下架；这不是网络问题。'};
      }
      const names = await readdir(dir).catch(() => []);
      const files = new Map();
      for (const name of names) {
        const match = EPISODE_FILE.exec(name);
        if (match) files.set(Number(match[1]), join(dir, name));
      }
      const entries = [], failedEpisodes = [];
      for (const number of episodes) {
        const path = files.get(number);
        if (!path) continue;
        const info = await stat(path).catch(() => null);
        if (!info?.isFile() || info.size <= 0) continue;
        const probe = await probeFile(ffprobe, path, children);
        if (!probe) { failedEpisodes.push({seriesId, episode: number, code: 'invalid_media', reason: '这一集没有通过 ffprobe 检查。'}); continue; }
        let sha256;
        try { sha256 = await hashFile(path); } catch { failedEpisodes.push({seriesId, episode: number, code: 'operation_failed', reason: '读取这一集失败。'}); continue; }
        const expected = meta.map.get(number)?.durationSeconds ?? null;
        entries.push({index: number, path, bytes: info.size, sha256,
          durationSeconds: probe.duration, expectedDurationSeconds: expected, width: probe.width, height: probe.height,
          videoCodec: probe.codec, webAvailable: null});
      }
      const missing = episodes.filter(number => !entries.some(entry => entry.index === number));
      if (result.code !== 0 && networkOf(`${result.stderr ?? ''}\n${result.stdout ?? ''}`)) {
        return {ok: false, code: 'operation_failed', cause: '网络错误', message: '连接红果的网络暂时不通，稍后再试。',
          failedEpisodes: missing.map(episode => ({seriesId, episode, code: 'operation_failed'}))};
      }
      if (!entries.length) {
        if (result.timedOut) return {ok: false, code: 'operation_failed', message: '红果下载超时，稍后再试。'};
        return {ok: false, code: 'operation_failed', message: safeText(`${result.stderr ?? ''}\n${result.stdout ?? ''}`, '下载引擎没有完成。'),
          failedEpisodes: missing.map(episode => ({seriesId, episode, code: 'operation_failed'}))};
      }
      for (const episode of missing) if (!failedEpisodes.some(item => item.episode === episode)) {
        failedEpisodes.push({seriesId, episode, code: 'not_returned', reason: '这一集没有拿到完整文件。'});
      }
      return {ok: true, sourceMode: 'legacy', complete: missing.length === 0, path: dir,
        items: [{seriesId, title: series.title, episodeCount: series.episodeCount, accessibleEpisodeCount: series.accessibleEpisodeCount,
          source: 'openhongguo', path: dir, episodes: entries, complete: missing.length === 0}],
        newlyDownloadedEpisodeCount: entries.length, reusedEpisodeCount: 0, failedEpisodes,
        validationLevel: 'ffprobe-sha256', fullDecodeChecked: false};
    },

    preview: previewFacts,

    async dispose() {
      for (const child of children) killGroup(child);
      if (children.size) await sleep(200);
      infoCache.clear(); episodesCache.clear();
    },
  };
}
