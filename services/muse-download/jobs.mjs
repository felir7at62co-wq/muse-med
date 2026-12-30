/**
 * Jobs and the downloads that serve them.
 *
 * A job is one person's request for episodes of one drama at one quality. An episode of a drama at a quality is stored
 * once for the whole server: a job counts what is already stored as its own and waits only for the rest, and all jobs
 * that want the same drama and quality share one download. Downloads run in batches through the gate. When Hongguo
 * refuses, the jobs of that download stop where they are and nothing is retried.
 */
import {randomBytes} from 'node:crypto';
import {rm, statfs} from 'node:fs/promises';
import {isAbsolute, relative, sep} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {networkFailure, refusalOf, refusalText} from './refusal.mjs';
import {interfaceWords} from './titles.mjs';
import {OPEN_STATES} from './store.mjs';

/** Who starts first when several dramas wait: cloud production, then members, then tests. */
export const TIERS = {cloud: 0, mcp: 1, console: 1, desktop: 1, cli: 1, test: 2};
export const QUALITIES = ['auto', '720p', '1080p'];
const JOB_ID = /^dl-[a-f0-9]{24}$/u;

const STATE_TEXT = {
  queued: '排队中', running: '正在下载', done: '下完了', partial: '只下完一部分', refused: '被红果拒绝，已停下', failed: '失败', stopped: '已停止',
  interrupted: '服务重启时中断了；再要一次，会从已有的集接着下',
};

/** Episode numbers written as ranges, such as `1–12、15`. */
export function ranges(numbers) {
  const out = [];
  for (const number of [...numbers].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && number === last[1] + 1) last[1] = number;
    else out.push([number, number]);
  }
  return out.map(([from, to]) => (from === to ? String(from) : `${from}–${to}`)).join('、');
}

const invalid = reason => ({ok: false, code: 'invalid_request', reason});
const tenth = seconds => Math.round(seconds * 10) / 10;

/**
 * What a job reports for one episode the engine named as failed.
 * @param {object} entry The engine's `failedEpisodes` entry: `episode`, `code`, and for an episode that came out shorter
 *   than Hongguo states, `expectedDurationSeconds` and `durationSeconds`.
 * @param {object} failure The failed result the entry came with; its message is about its first failed episode.
 * @returns {{episode: number, code: string, reason: string, expected_seconds?: number, seconds?: number}}
 */
function failedEpisode(entry, failure) {
  const code = entry.code ?? failure.code ?? 'operation_failed';
  if (Number.isFinite(entry.expectedDurationSeconds) && Number.isFinite(entry.durationSeconds)) {
    return {episode: entry.episode, code, expected_seconds: entry.expectedDurationSeconds, seconds: entry.durationSeconds,
      reason: `红果标 ${tenth(entry.expectedDurationSeconds)} 秒，实际只拿到 ${tenth(entry.durationSeconds)} 秒，比标的短，可能没下全，这一集没有交付。`};
  }
  return {episode: entry.episode, code, reason: code === failure.code ? interfaceWords(failure.message ?? '') : `这一集没下成（下载引擎报 ${code}）。`};
}
const notFound = () => ({ok: false, code: 'not_found', reason: '没有这条下载任务。'});
const startOfDay = at => { const day = new Date(at); day.setHours(0, 0, 0, 0); return day.getTime(); };

/**
 * Build the job manager.
 * @param {object} options
 * @param {object} options.store The service database.
 * @param {object} options.engine The engine adapter: `revision`, `info`, `download`, `preview`.
 * @param {object} options.gate The gate.
 * @param {object} options.storage Episode storage: `put`, `link`.
 * @param {object} options.titles The name resolver.
 * @param {object} options.config `dramaNetwork` (false blocks new jobs), `quality`, `batchSize`, `retainMs`, `dailyEpisodes` (0 for no limit), `pauseMs`, `workRoot`,
 *   `linkTtlSec`, `maxLinkTtlSec`, `maxEpisodes`, `resumeDelayMs`, `minFreeBytes` (0 for no check), `diskPollMs`, `searchWaitMs`.
 * @param {() => number} [options.now] Clock in milliseconds.
 * @param {(event: string, fields?: object) => void} [options.log] Operator log; it never receives a media address.
 * @returns The manager: `start`, `get`, `list`, `links`, `stop`, `status`, `downloading`, `recover`, `close`.
 */
export function createJobs({store, engine, gate, storage, titles, config, now = Date.now, log = () => {}}) {
  /** Downloads in flight or waiting for the gate, by drama and quality. */
  const fetches = new Map();
  const lifetime = new AbortController();
  /** Set when the engine can no longer confirm that its video processes exited; cleared only by a restart. */
  let halted = null;
  let lowDisk = false;

  const openJobs = fetch => [...fetch.jobs].map(id => store.job(id)).filter(job => job && OPEN_STATES.includes(job.state));
  const storedOf = job => {
    if (job.code === 'title_not_exact') return [];
    const stored = store.episodes(job.series_id, job.quality);
    return job.episodes ? stored.filter(episode => job.episodes.includes(episode.idx)) : stored;
  };

  function waitingText(job) {
    if (job.state !== 'queued') return null;
    if (lowDisk) return '服务器磁盘余量不够，先不开新的下载；腾出空间后自动开始。';
    const gateNow = gate.status();
    if (gateNow.closedUntil) return `红果刚拒绝过我们服务器的请求，服务器暂停向红果发请求到 ${new Date(gateNow.closedUntil).toTimeString().slice(0, 5)}，到点自动开始。`;
    if (gateNow.waitingFor === 'production') return '云上 Muse 正在下载红果，让它先下；它停下一分钟后自动开始。';
    return '前面还有别的剧在下，轮到就开始。';
  }

  function view(job) {
    const series = store.series(job.series_id);
    const mine = storedOf(job);
    const displayTitle = series?.title || job.title;
    const facts = engine.preview({title: displayTitle, accessibleEpisodeCount: series?.accessible_count ?? null},
      mine.map(episode => ({index: episode.idx, durationSeconds: episode.seconds, expectedDurationSeconds: episode.expected_seconds, webAvailable: episode.web_available})));
    const suspected = new Set(facts.episodes.filter(episode => episode.previewSuspected).map(episode => episode.index));
    const waiting = waitingText(job);
    return {
      ok: true, job_id: job.id, state: job.state, state_text: STATE_TEXT[job.state],
      ...(job.code ? {code: job.code} : {}), ...(job.message ? {reason: job.message} : {}),
      ...(waiting ? {waiting_for: waiting} : {}),
      series: {id: job.series_id, title: displayTitle, episode_count: series?.episode_count ?? null, accessible_episode_count: series?.accessible_count ?? null},
      quality: job.quality, found: job.found,
      requested: job.episodes ? job.episodes.length : null, requested_episodes: job.episodes ? ranges(job.episodes) : '全部（目录还没读到）',
      done: mine.length, done_episodes: ranges(mine.map(episode => episode.idx)),
      reused: job.reused, fetched: job.fetched, bytes: mine.reduce((sum, episode) => sum + episode.bytes, 0),
      failed: job.failed ?? [],
      preview_suspected_episodes: ranges([...suspected]), preview_notice: facts.notice,
      episodes: mine.map(episode => ({episode: episode.idx, seconds: episode.seconds, expected_seconds: episode.expected_seconds, bytes: episode.bytes,
        width: episode.width, height: episode.height, preview_suspected: suspected.has(episode.idx), expires_at: episode.expires_at})),
      created_at: job.created_at, started_at: job.started_at, ended_at: job.ended_at,
    };
  }

  const end = (job, state, fields = {}) => store.updateJob(job.id, {state, ended_at: now(), ...fields});

  /** Close every open job of a download whose wanted episodes are all stored. */
  function closeComplete(fetch) {
    for (const job of openJobs(fetch)) {
      if (job.episodes && storedOf(job).length === job.episodes.length) end(job, 'done');
    }
  }

  /** Count newly stored episodes for the open jobs that wanted them. */
  function credit(fetch, stored) {
    for (const job of openJobs(fetch)) {
      const got = stored.filter(episode => job.episodes?.includes(episode.index));
      if (got.length) store.updateJob(job.id, {fetched: job.fetched + got.length, bytes_fetched: job.bytes_fetched + got.reduce((sum, episode) => sum + episode.bytes, 0)});
    }
    closeComplete(fetch);
  }

  async function removeWork(path) {
    const inside = relative(config.workRoot, path);
    if (!path || !inside || inside.startsWith(`..${sep}`) || inside === '..' || isAbsolute(inside)) return;
    await rm(path, {recursive: true, force: true});
  }

  /** Refresh public availability for each download, even when a prior search or explicit selection supplied a count. */
  async function catalog(fetch, signal, availability) {
    if ((!availability || availability.open !== null) && openJobs(fetch).every(job => job.episodes)) return null;
    const info = await engine.info(fetch.seriesId, signal);
    if (!info.ok) return info;
    if (availability) {
      const {episodeCount: total, accessibleEpisodeCount: open} = info;
      if (info.seriesId !== fetch.seriesId || !Number.isSafeInteger(total) || total < 1 || total > 10000
        || !Number.isSafeInteger(open) || open < 0 || open > total) {
        return {ok: false, code: 'invalid_catalog', message: '未能核实官网开放的集数，没有请求视频。'};
      }
      Object.assign(availability, {total, open});
    }
    store.saveSeries({seriesId: fetch.seriesId, title: info.title, episodeCount: info.episodeCount, accessibleEpisodeCount: info.accessibleEpisodeCount});
    for (const job of openJobs(fetch)) {
      if (availability && job.found?.by === 'title' && engine.folded(info.title ?? '') !== engine.folded(job.found.requested)) {
        end(job, 'failed', {code: 'title_not_exact', message: '官网剧名与所填剧名不一致，没有下载。请核对剧号或剧集页链接。'});
        continue;
      }
      const episodes = job.episodes ?? Array.from({length: info.episodeCount}, (_, index) => index + 1);
      if (episodes.some(number => number > info.episodeCount)) {
        end(job, 'failed', {code: 'episode_not_found', message: `「${info.title}」一共 ${info.episodeCount} 集，要的集号超出了。`});
        continue;
      }
      const have = new Set(store.episodes(job.series_id, job.quality).map(episode => episode.idx));
      store.updateJob(job.id, {episodes, title: info.title, ...(job.episodes ? {} : {reused: episodes.filter(number => have.has(number)).length})});
    }
    closeComplete(fetch);
    return null;
  }

  function refused(fetch, refusal) {
    gate.trip(refusal);
    const message = refusalText(refusal, config.pauseMs);
    const jobs = openJobs(fetch);
    store.addRefusal({...refusal, jobId: jobs[0]?.id ?? null, accountId: jobs[0]?.account_id ?? null, message});
    for (const job of jobs) end(job, 'refused', {code: refusal.code, message, refusals: job.refusals + 1});
    log('refused', {seriesId: fetch.seriesId, stage: refusal.stage, code: refusal.code});
  }

  // Preserve actual failures if a later batch reaches a limit. Unattempted episodes remain in links.missing only.
  const failuresFor = (job, gaveUp) => (job.episodes ?? []).filter(number => gaveUp.has(number)).map(number => gaveUp.get(number));

  function failAll(fetch, code, message, gaveUp) {
    for (const job of openJobs(fetch)) end(job, storedOf(job).length ? 'partial' : 'failed', {code, message, ...(gaveUp ? {failed: failuresFor(job, gaveUp)} : {})});
  }

  async function diskLow() {
    if (!config.minFreeBytes) return false;
    const disk = await statfs(config.workRoot);
    return disk.bavail * disk.bsize < config.minFreeBytes;
  }

  /**
   * Download what the open jobs of one drama and quality still miss, batch by batch.
   * @returns {Promise<'finished' | 'wait'>} `wait` when the gate closed under this download because another one was
   *   refused; the caller queues again.
   */
  async function work(fetch, signal) {
    const tried = new Map(), gaveUp = new Map();
    const availability = engine.sourceMode === 'public' ? {open: null} : null;
    let resumed = false;
    const outputDir = `${fetch.seriesId}-${fetch.quality}`;
    for (;;) {
      if (!openJobs(fetch).length) return 'finished';
      if (halted) { failAll(fetch, 'cleanup_unconfirmed', halted); return 'finished'; }
      let failure = await catalog(fetch, signal, availability);
      let batch = [];
      if (!failure) {
        const have = new Set(store.episodes(fetch.seriesId, fetch.quality).map(episode => episode.idx));
        const missing = [...new Set(openJobs(fetch).flatMap(job => job.episodes ?? []))].filter(number => !have.has(number) && !gaveUp.has(number)
          && (!availability || number <= availability.open)).sort((a, b) => a - b);
        if (!missing.length) break;
        const left = config.dailyEpisodes ? config.dailyEpisodes - store.storedSince(startOfDay(now())) : Infinity;
        if (left <= 0) {
          failAll(fetch, 'daily_limit', `服务器今天的下载上限（${config.dailyEpisodes} 集）用完了。请先领取已有的集，次日用相同剧号和清晰度再次请求。仍在缓存的集会复用，任务不会自动续下。`, gaveUp);
          return 'finished';
        }
        while ((lowDisk = await diskLow())) await sleep(config.diskPollMs, undefined, {signal});
        await gate.quiet(signal);
        // Do not prepare another episode until the official player has accepted and delivered this one.
        batch = missing.slice(0, availability ? 1 : Math.min(config.batchSize, left));
        const result = await engine.download({seriesId: fetch.seriesId, quality: fetch.quality, episodes: batch, outputDir}, signal);
        if (result.ok) {
          const item = result.items[0];
          store.saveSeries({seriesId: fetch.seriesId, title: item.title, episodeCount: item.episodeCount, accessibleEpisodeCount: item.accessibleEpisodeCount});
          const stored = [];
          for (const episode of item.episodes.filter(entry => batch.includes(entry.index))) {
            const key = `hongguo/${fetch.seriesId}/${fetch.quality}/${String(episode.index).padStart(4, '0')}.mp4`;
            await storage.put(key, episode.path);
            store.putEpisode({seriesId: fetch.seriesId, quality: fetch.quality, index: episode.index, key, bytes: episode.bytes, sha256: episode.sha256,
              seconds: episode.durationSeconds ?? null, expectedSeconds: episode.expectedDurationSeconds ?? null, width: episode.width ?? null,
              height: episode.height ?? null, codec: episode.videoCodec ?? null, webAvailable: episode.webAvailable ?? null,
              engine: engine.revision, expiresAt: now() + config.retainMs});
            stored.push(episode);
          }
          await removeWork(result.path);
          for (const number of batch) {
            if (!stored.some(episode => episode.index === number)) gaveUp.set(number, {episode: number, code: 'not_returned', reason: '下载引擎报成功，但没有交回这一集。'});
          }
          if (stored.length) gate.confirm();
          credit(fetch, stored);
          log('stored', {seriesId: fetch.seriesId, quality: fetch.quality, episodes: ranges(stored.map(episode => episode.index))});
          continue;
        }
        failure = result;
      }
      if (signal.aborted) return 'finished';
      const refusal = refusalOf(failure);
      if (refusal) { refused(fetch, refusal); return 'finished'; }
      if (gate.status().closedUntil) return 'wait';
      if (failure.code === 'cleanup_unconfirmed' && failure.cleanupCause !== 'pending_lease') {
        halted = failure.message;
        log('halted', {step: failure.cleanupStep ?? null});
        failAll(fetch, failure.code, failure.message);
        return 'finished';
      }
      // Hongguo no longer offers the drama: nothing about it can be tried again, whichever step found out.
      if (failure.code === 'series_unavailable') { failAll(fetch, failure.code, interfaceWords(failure.message)); return 'finished'; }
      // Never repeat public requests after a failure. An unnamed, unexplained error cannot establish safe retry either.
      if (availability || (failure.code === 'operation_failed' && !networkFailure(failure))) {
        const code = failure.code ?? 'operation_failed';
        const message = interfaceWords(failure.message ?? '未能确认下载结果，任务已停止。');
        for (const number of batch) gaveUp.set(number, {episode: number, code, reason: message});
        failAll(fetch, code, message, gaveUp);
        return 'finished';
      }
      if (networkFailure(failure) && !resumed) {
        resumed = true;
        await sleep(config.resumeDelayMs, undefined, {signal});
        continue;
      }
      if (!batch.length) { failAll(fetch, failure.code ?? 'operation_failed', interfaceWords(failure.message ?? '读剧集目录失败。')); return 'finished'; }
      // Episodes the engine names are given up at once; an unnamed failure gives its batch one more try.
      const named = (failure.failedEpisodes ?? []).filter(entry => entry.seriesId === fetch.seriesId);
      for (const entry of named) gaveUp.set(entry.episode, failedEpisode(entry, failure));
      if (!named.length) {
        for (const number of batch) {
          tried.set(number, (tried.get(number) ?? 0) + 1);
          if (tried.get(number) >= 2) gaveUp.set(number, {episode: number, code: failure.code ?? 'operation_failed', reason: interfaceWords(failure.message ?? '')});
        }
      }
      log('batch_failed', {seriesId: fetch.seriesId, code: failure.code ?? null, episodes: ranges(named.length ? named.map(entry => entry.episode) : batch)});
    }
    for (const job of openJobs(fetch)) {
      const failed = failuresFor(job, gaveUp);
      if (availability && !failed.length) {
        const stored = new Set(storedOf(job).map(item => item.idx));
        const unavailable = job.episodes.filter(number => number > availability.open && !stored.has(number));
        if (unavailable.length) {
          const open = availability.open ? `仅开放前${availability.open}集` : '暂未开放视频';
          end(job, stored.size ? 'partial' : 'failed', {code: 'public_preview_only',
            message: `官网列出 ${availability.total} 集，${open}。第 ${ranges(unavailable)} 集未开放，未请求这些视频。`});
          continue;
        }
      }
      if (failed.length) end(job, 'partial', {failed, code: failed[0].code, message: `第 ${ranges(failed.map(entry => entry.episode))} 集没下成：${failed[0].reason}`});
    }
    closeComplete(fetch);
    return 'finished';
  }

  async function run(fetch) {
    const signal = fetch.signal;
    try {
      for (;;) {
        const release = await gate.enter(fetch.tier, signal);
        let outcome;
        try {
          for (const job of openJobs(fetch)) store.updateJob(job.id, {state: 'running', started_at: job.started_at ?? now()});
          outcome = await work(fetch, signal);
        } catch (error) {
          if (error?.code !== 'gate_closed') throw error;
          outcome = 'wait';
        } finally { release(); }
        if (outcome !== 'wait') break;
        for (const job of openJobs(fetch)) store.updateJob(job.id, {state: 'queued'});
      }
    } catch (error) {
      if (!signal.aborted) {
        log('download_error', {seriesId: fetch.seriesId, name: error?.name ?? 'Error', code: error?.code ?? null});
        failAll(fetch, 'operation_failed', '下载服务内部出错，这部剧没下完；已下好的集都在，可以再要一次。');
      }
    } finally {
      fetches.delete(fetch.key);
      // A job still open here was cut off, normally by a stop of the whole service.
      for (const job of openJobs(fetch)) end(job, 'interrupted', {message: STATE_TEXT.interrupted});
    }
  }

  function attach(job) {
    const key = `${job.series_id}:${job.quality}`;
    let fetch = fetches.get(key);
    if (!fetch) {
      const controller = new AbortController();
      fetch = {key, seriesId: job.series_id, quality: job.quality, tier: job.tier, jobs: new Set(), controller,
        signal: AbortSignal.any([lifetime.signal, controller.signal])};
      fetches.set(key, fetch);
      fetch.jobs.add(job.id);
      fetch.done = run(fetch);
    } else fetch.jobs.add(job.id);
  }

  const downloading = () => [...fetches.values()].map(fetch => ({series_id: fetch.seriesId, quality: fetch.quality, jobs: openJobs(fetch).length}));

  const owned = (accountId, id) => {
    const job = typeof id === 'string' && JOB_ID.test(id) ? store.job(id) : null;
    return job && job.account_id === accountId ? job : null;
  };

  return {
    /**
     * Open a job. Returns within `searchWaitMs`: with the job when the drama is known, with the candidates when a name
     * does not point at exactly one drama, or with `search_pending` when the name search has not answered yet. A pending
     * search goes on and its answer is kept, so the same request a little later is answered from the database.
     * @param {object} request `account` (`id`, optional `name`), one of `title`, `series_id` and `url`, optional `episodes`
     *   (episode numbers), `quality`, `client`, `pages`, and `agent` (the calling program's own name, kept as a remark).
     * @returns {Promise<object>} The job view, or `{ok: false, code, reason, candidates?}`.
     */
    async start(request) {
      const account = request?.account;
      if (typeof account?.id !== 'string' || !account.id || account.id.length > 120) return invalid('缺少 account.id（是谁要下载）。');
      // Isolated deployments still expose status and the owner's past jobs. Refuse before search or dispatch.
      if (config.dramaNetwork === false) return {ok: false, code: 'drama_offline', reason: '红果下载节点暂未开放联网。本次未提交任务，请勿重复提交。'};
      const quality = request.quality ?? config.quality;
      if (!QUALITIES.includes(quality)) return invalid('quality 只能是 auto、720p 或 1080p。');
      const client = request.client ?? 'mcp';
      if (!Object.hasOwn(TIERS, client)) return invalid(`client 只能是 ${Object.keys(TIERS).join('、')}。`);
      let wanted = null;
      if (request.episodes !== undefined && request.episodes !== null) {
        if (!Array.isArray(request.episodes) || !request.episodes.length || request.episodes.length > config.maxEpisodes
          || request.episodes.some(number => !Number.isSafeInteger(number) || number < 1) || new Set(request.episodes).size !== request.episodes.length) {
          return invalid(`episodes 是不重复的集号列表（正整数，最多 ${config.maxEpisodes} 个）；省略就是全部。`);
        }
        wanted = [...request.episodes].sort((a, b) => a - b);
      }
      const search = titles.resolve(request, lifetime.signal);
      let timer;
      const resolved = await Promise.race([search, new Promise(resolve => { timer = setTimeout(resolve, config.searchWaitMs, null); })]).finally(() => clearTimeout(timer));
      if (!resolved) {
        search.catch(error => { void error; /* the search was cut by a stop of the service; nobody waits for it */ });
        return {ok: false, code: 'search_pending', retry_after_sec: 15, reason: '红果搜索还没回来（前面有别的搜索在排队，或者红果回得慢）。结果回来后会记住，过十几秒用同样的参数再要一次。'};
      }
      if (resolved.error) return resolved.error;
      const prior = store.series(resolved.seriesId);
      const series = engine.sourceMode === 'public' && prior?.accessible_count == null ? null : prior;
      if (engine.sourceMode === 'public' && series && resolved.found.by === 'title'
        && engine.folded(series.title) !== engine.folded(resolved.found.requested)) {
        return {ok: false, code: 'title_not_exact', reason: '官网记录的剧名与所填剧名不一致，没有下载。请核对剧号或剧集页链接。'};
      }
      if (!wanted && series?.episode_count) wanted = Array.from({length: series.episode_count}, (_, index) => index + 1);
      if (wanted && series?.episode_count && wanted.at(-1) > series.episode_count) {
        return {ok: false, code: 'episode_not_found', reason: `「${series.title}」一共 ${series.episode_count} 集，要的集号超出了。`};
      }
      const have = new Set(store.episodes(resolved.seriesId, quality).map(episode => episode.idx));
      const reused = wanted ? wanted.filter(number => have.has(number)).length : 0;
      const complete = wanted !== null && reused === wanted.length;
      const job = store.createJob({id: `dl-${randomBytes(12).toString('hex')}`, account_id: account.id,
        account_name: typeof account.name === 'string' ? account.name.slice(0, 80) : null, agent: typeof request.agent === 'string' && request.agent ? request.agent.slice(0, 80) : null,
        client, tier: TIERS[client],
        series_id: resolved.seriesId, title: series?.title ?? resolved.found.title ?? resolved.seriesId, quality, episodes: wanted,
        found: resolved.found, state: complete ? 'done' : 'queued', reused, ...(complete ? {ended_at: now(), message: '要的集服务器上都有，没有再向红果请求。'} : {})});
      if (!complete) attach(job);
      return view(store.job(job.id));
    },

    /** One of the person's own jobs; someone else's job answers as if it did not exist. */
    get(accountId, id) {
      const job = owned(accountId, id);
      return job ? view(job) : notFound();
    },

    /** The person's own jobs, newest first. `cursor` is `next` of the page before. */
    list(accountId, {state, limit = 20, cursor} = {}) {
      const size = Math.min(50, Math.max(1, Number.isSafeInteger(limit) ? limit : 20));
      const rows = store.jobs({accountId, state, limit: size + 1, ...(Number.isSafeInteger(cursor) ? {before: cursor} : {})});
      return {ok: true, items: rows.slice(0, size).map(view), next: rows.length > size ? rows[size - 1].created_at : null};
    },

    /**
     * Time-limited links to the stored episodes of one of the person's own jobs.
     * @param {string} accountId The person.
     * @param {string} id The job.
     * @param {{episodes?: number[], ttl_sec?: number, loopback?: boolean}} [options] A subset of the job's episodes; how long
     *   the links work (default `linkTtlSec`, at most `maxLinkTtlSec`, never past an episode's keeping time); `loopback` for
     *   a program on this machine.
     * @returns {Promise<object>} `items` with one link per stored episode and `missing` with the episodes not stored.
     */
    async links(accountId, id, {episodes, ttl_sec: ttl = config.linkTtlSec, loopback = false} = {}) {
      const job = owned(accountId, id);
      if (!job) return notFound();
      if (!Number.isSafeInteger(ttl) || ttl < 60 || ttl > config.maxLinkTtlSec) return invalid(`ttl_sec 是 60 到 ${config.maxLinkTtlSec} 的整数（秒）。`);
      if (episodes !== undefined && (!Array.isArray(episodes) || !episodes.length || episodes.some(number => !Number.isSafeInteger(number) || number < 1)
        || job.episodes && episodes.some(number => !job.episodes.includes(number)))) return invalid('episodes 只能是这个任务里要过的集号。');
      const current = view(job);
      const stored = storedOf(job).filter(episode => !episodes || episodes.includes(episode.idx));
      const items = [];
      for (const episode of stored) {
        const link = await storage.link(episode.key, {expiresAt: Math.min(now() + ttl * 1000, episode.expires_at), loopback: loopback === true});
        const facts = current.episodes.find(entry => entry.episode === episode.idx);
        items.push({episode: episode.idx, url: link.url, expires_at: link.expiresAt, bytes: episode.bytes, sha256: episode.sha256,
          seconds: episode.seconds, width: episode.width, height: episode.height, preview_suspected: facts?.preview_suspected ?? false});
      }
      const wanted = episodes ?? job.episodes ?? [];
      return {ok: true, job_id: job.id, state: job.state, series: current.series, quality: job.quality, items,
        missing: ranges(wanted.filter(number => !stored.some(episode => episode.idx === number))), preview_notice: current.preview_notice};
    },

    /** Stop one of the person's own jobs. Stored episodes stay; the download goes on only while another job wants it. */
    stop(accountId, id) {
      const job = owned(accountId, id);
      if (!job) return notFound();
      if (OPEN_STATES.includes(job.state)) {
        end(job, 'stopped', {message: '已停止；已下好的集都留着。'});
        const fetch = fetches.get(`${job.series_id}:${job.quality}`);
        if (fetch && !openJobs(fetch).length) fetch.controller.abort(new Error('stopped'));
      }
      return view(store.job(job.id));
    },

    /** What the service is doing now, for the console page. */
    status() {
      return {ok: true, engine: engine.revision, source_mode: engine.sourceMode ?? 'legacy', drama_network: config.dramaNetwork !== false, gate: gate.status(), halted, low_disk: lowDisk, downloading: downloading(),
        stored: store.storedTotals(), stored_today: store.storedSince(startOfDay(now())), daily_limit: config.dailyEpisodes || null,
        refusals: store.refusals({since: now() - 7 * 86400000, limit: 20})};
    },

    /** The dramas being downloaded or waiting for the gate, with how many open jobs want each. */
    downloading,

    /** After a restart, mark the jobs the service was stopped under; nothing is requested from Hongguo for them. */
    recover() {
      for (const job of store.openJobs()) end(job, 'interrupted', {message: STATE_TEXT.interrupted});
    },

    /** Abort every download and wait until each has let go of its files. */
    async close() {
      lifetime.abort(new Error('service stopping'));
      await Promise.allSettled([...fetches.values()].map(fetch => fetch.done));
    },
  };
}
