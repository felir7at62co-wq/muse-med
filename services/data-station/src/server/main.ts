import { createAdaptorServer, serve } from '@hono/node-server';
import { PGlite } from '@electric-sql/pglite';
import { chmod, lstat, mkdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { resolveConfig } from './config.ts';
import { FeishuDirectory } from './departments.ts';
import { createConsoleIdentity, createMuseAccountTokenIdentity, createMuseGatewayLookup, createMuseSessionIdentity, createTrustedProxyIdentity } from './identity.ts';
import { collectHongguo } from './collectors/hongguo.ts';
import { collectQimao } from './collectors/qimao.ts';
import { collectFanqie } from './collectors/fanqie.ts';
import { FanqieDetailCache } from './collectors/fanqie/cache.ts';
import { CollectionManager } from './collection-manager.ts';
import { DataRepository } from './repository.ts';
import { acquireDatabaseLock } from './lock.ts';
import { BackupPause, CheckpointSchedule, createBackupControlApp, listenOnPrivateSocket } from './backup-pause.ts';
import { ScriptLibrary } from './script-library.ts';
import { DiscoveryManager } from './discovery/manager.ts';
import { DATA_PLATFORMS } from '../shared/types.ts';
import { createHongguoDiscovery } from './discovery/hongguo.ts';
import { createFanqieDiscovery } from './discovery/fanqie.ts';
import { createQimaoDiscovery } from './discovery/qimao.ts';
import { MetricRefresher } from './metrics/refresher.ts';
import { DouyinTopicDaily } from './hits/topic-daily.ts';
import { DouyinClipCollector, type ClipArchive } from './hits/douyin-clips.ts';
import { tosClipArchive } from './hits/clip-archive.ts';
import { createFanqieMetricSource, createHongguoMetricSource, createQimaoMetricSource } from './metrics/sources.ts';
import { NovelLibrary } from './novels/library.ts';
import { NovelDownloadManager } from './novels/manager.ts';
import { createFanqieNovelSource } from './novels/fanqie.ts';
import { createQimaoNovelSource } from './novels/qimao.ts';
import { createQimaoApiNovelSource } from './novels/qimao-api.ts';
import { readHongguoDetail } from './collectors/hongguo-detail.ts';
import { loadHitRules } from './hits/rules.ts';
import { HitStore } from './hits/store.ts';
import { loadEventSecret, StationEventSender } from './hits/station-events.ts';
import { HitSelector } from './hits/selector.ts';
import { loadServiceIdentity } from './hits/service-auth.ts';
import { checkDouyinTopic } from './hits/douyin-topic.ts';
import { DouyinSearchCache, DouyinSearchService, DtkReader, dtkKey } from './douyin-search.ts';
import type { DouyinPost } from '../shared/douyin-search.ts';
import { managedDouyinSearch, DouyinIdentityStore, DtkAdminClient, legacyRotationPause } from './douyin-identities.ts';
import { readDtkAdminCredentials } from './douyin-identities-credentials.ts';
import { createTosObjectStore, DouyinDownloadManager, readTosCredentials } from './douyin-downloads.ts';
import { LvpaopaoStore } from './lvpaopao/store.ts';
import { AdxStore } from './adx/store.ts';
import { AdxCredentials, loadAdxKey } from './adx/credentials.ts';
import { DouyinSourceStore } from './douyin-source-store.ts';
import { feishuSender, loadFeishuWebhook, LvpaopaoWatchdog } from './lvpaopao/watchdog.ts';
import { loadKeyFile } from './key-file.ts';
import { RequestGate, ShortdramasClient } from './shortdramas/client.ts';
import { ShortdramasCredentials } from './shortdramas/credentials.ts';
import { ShortdramasService } from './shortdramas/service.ts';
import { ShortdramasStore } from './shortdramas/store.ts';
import { loadRankSettings } from './rank-settings.ts';
import { DouyinCollection } from './douyin-collection.ts';

const config = resolveConfig();
// Console mode: people reach the station only through the Muse console's socket; the TCP port keeps the machine routes
// and desktop Muse, which still sign in with their own tokens and the same member list as the website.
const museSignIn = config.mode === 'server' && config.authentication !== 'trusted-proxy';
const service = config.serviceTokenFile ? await loadServiceIdentity(config.serviceTokenFile) : undefined;
const hitRules = await loadHitRules(config.hitRulesFile);
const rank = await loadRankSettings(config.rankFile);
const lvpaopaoService = config.lvpaopaoTokenFile ? await loadServiceIdentity(config.lvpaopaoTokenFile, 'lvpaopao-collector', 'MUSE_DATA_LVPAOPAO_TOKEN_FILE') : undefined;
const adxService = config.adxTokenFile ? await loadServiceIdentity(config.adxTokenFile, 'adx-collector', 'MUSE_DATA_ADX_TOKEN_FILE') : undefined;
const adxKey = config.adxKeyFile ? await loadAdxKey(config.adxKeyFile) : undefined;
const lvpaopaoWebhook = config.lvpaopaoAlertWebhookFile ? await loadFeishuWebhook(config.lvpaopaoAlertWebhookFile) : undefined;
const shortdramasKey = config.shortdramasKeyFile ? await loadKeyFile(config.shortdramasKeyFile, 'MUSE_DATA_SHORTDRAMAS_KEY_FILE') : undefined;
// Feishu departments admit members beyond the private list and label everyone's department; the last good sync is kept on disk.
const directory = museSignIn && config.feishuDirectory
  ? new FeishuDirectory({ ...config.feishuDirectory, cacheFile: join(config.dataDirectory, 'feishu-directory.json') }) : undefined;
await mkdir(config.dataDirectory, { recursive: true });
await directory?.initialize();
const identity = config.mode !== 'server' ? undefined : config.authentication === 'console' ? async () => null
  : config.authentication === 'muse-session' ? await createMuseSessionIdentity(config.identityFile!, { cacheMs: config.museSessionCacheMs, directory,
    lookup: createMuseGatewayLookup(config.museGateway, new URL(config.publicOrigin!).host, 5_000) })
  : await createTrustedProxyIdentity(config.identityFile!);
// Desktop Muse signs in with the member's own Muse account token, checked by the same gateway and member list as the website.
const accountIdentity = museSignIn
  ? await createMuseAccountTokenIdentity(config.identityFile!, { cacheMs: config.museSessionCacheMs, directory,
    lookup: createMuseGatewayLookup(config.museGateway, new URL(config.publicOrigin!).host, 5_000, 'bearer') })
  : undefined;
await mkdir(config.dataDirectory, { recursive: true });
const releaseLock = await acquireDatabaseLock(config.dataDirectory);
const resources: { database?: PGlite } = {};
try {
  const database = new PGlite(config.dataDirectory);
  resources.database = database;
  const repository = new DataRepository(database);
  await repository.initialize({ seedDemo: config.seedDemo });
  // The embedded PostgreSQL has no checkpointer process, so the log is trimmed only by these timed checkpoints and at shutdown.
  const checkpoints = new CheckpointSchedule(database, { everyMs: config.checkpointEveryMs,
    log: message => console.log(`[muse-data-web] ${message}`), warn: message => console.error(`[muse-data-web] ${message}`) });
  const backupPause = new BackupPause(database, { maxHoldMs: config.backupPauseMaxMs, maxWaitMs: config.backupPauseWaitMs });
  const fanqieCache = new FanqieDetailCache(join(config.dataDirectory, 'fanqie-details.json'), { ttlHours: config.fanqieDetailCacheHours });
  const manager = new CollectionManager(repository, {
    hongguo: signal => collectHongguo({ maxPages: 5, signal }),
    qimao: signal => collectQimao({ signal }),
    fanqie: signal => collectFanqie({ signal, detailCache: fanqieCache,
      requestIntervalMs: config.fanqieRequestIntervalMs, maxDetailRequests: config.fanqieDetailBudget,
      onProgress: async message => {
        await repository.patchCollector('fanqie', { message });
        console.log(`[muse-data-web] ${message}`);
      },
    }),
  }, (await repository.collectionIntervalHours() ?? config.intervalMs / 3_600_000) * 3_600_000, Date.now, { retryDelayMs: config.collectionRetryMs });
  const scripts = new ScriptLibrary(database, join(config.dataDirectory, 'script-files'));
  const novelLibrary = new NovelLibrary(database, join(config.dataDirectory, 'novel-files'), {
    maxChapters: config.novelMaxChapters, maxFileBytes: config.novelMaxFileBytes, maxStorageBytes: config.novelMaxStorageBytes,
  });
  const novels = new NovelDownloadManager(repository, novelLibrary, config.novelEnabled ? {
    fanqie: createFanqieNovelSource({ pythonExecutable: config.novelPython,
      caFile: config.novelCaFile,
      sourceDirectory: join(process.cwd(), 'third_party/fanqie-original'), workerDirectory: join(config.dataDirectory, 'novel-worker'),
      requestTimeoutMs: config.novelRequestTimeoutMs, requestIntervalMs: config.novelRequestIntervalMs,
      maxResponseBytes: config.novelMaxResponseBytes, maxChapterBytes: config.novelMaxChapterBytes,
      callTimeoutMs: config.novelCallTimeoutMs, graceMs: config.novelGraceMs, networkMode: config.novelNetworkMode,
      fullMode: config.novelFullMode }),
    // Full mode reads the official app archive, which covers every published chapter including web-hidden ones.
    qimao: config.novelFullMode ? createQimaoApiNovelSource({ requestIntervalMs: config.qimaoNovelRequestIntervalMs,
      requestTimeoutMs: config.novelRequestTimeoutMs, maxResponseBytes: config.novelMaxResponseBytes,
      maxArchiveBytes: config.novelMaxArchiveBytes, maxUncompressedBytes: config.novelMaxArchiveBytes * 2,
      maxChapterBytes: config.novelMaxChapterBytes }) : createQimaoNovelSource({ requestIntervalMs: config.qimaoNovelRequestIntervalMs,
      requestTimeoutMs: config.novelRequestTimeoutMs, maxResponseBytes: config.novelMaxResponseBytes,
      maxChapterBytes: config.novelMaxChapterBytes, allowLegacyHeaders: config.qimaoNovelAllowLegacyHeaders }),
  } : {}, { maxQueued: config.novelMaxQueued });
  const discovery = new DiscoveryManager(repository, manager, {
    hongguo: createHongguoDiscovery(),
    fanqie: createFanqieDiscovery({ detailCache: fanqieCache, requestIntervalMs: config.fanqieRequestIntervalMs,
      latestCategoriesPerCycle: config.fanqieLatestCategoriesPerCycle }),
    qimao: createQimaoDiscovery({ latestCategoriesPerCycle: config.qimaoLatestCategoriesPerCycle }),
  }, {
    directory: join(config.dataDirectory, 'crawl-queues'), intervalMs: manager.intervalMs,
    pageBudget: config.discoveryPageBudget, requestsPerMinute: config.discoveryRequestsPerMinute,
    maxRetries: config.discoveryMaxRetries, resumeDelayMs: config.discoveryResumeDelayMs,
  });
  const metricRefresh = new MetricRefresher(repository, manager, {
    hongguo: createHongguoMetricSource({ requestTimeoutMs: 15_000, maxResponseBytes: 8_388_608 }),
    fanqie: createFanqieMetricSource({ requestTimeoutMs: 15_000, maxResponseBytes: 1_048_576 }),
    qimao: createQimaoMetricSource({ requestTimeoutMs: 15_000, maxResponseBytes: 5_242_880, allowLegacyResponseHeaders: config.qimaoNovelAllowLegacyHeaders }),
  }, { batchSize: config.metricRefreshBatch, intervalMs: config.metricRefreshIntervalMs, maxAgeMs: config.metricRefreshMaxAgeMs,
    retryMs: config.metricRefreshRetryMs, requestIntervalMs: config.metricRefreshRequestIntervalMs });
  // Every Douyin search goes through the managed account's pause and then the budget, so a search the pause refuses
  // spends no budget, members' searches and hit selection share one set of limits, and a page served from the cache
  // reaches neither. The DTK administrator file is read once here.
  const dtkReader = config.dtkOrigin && config.dtkKeyFile ? new DtkReader(config.dtkOrigin, dtkKey(await readFile(config.dtkKeyFile, 'utf8'))) : undefined;
  const savedSearch = await repository.douyinSearchSettings();
  // The first start with a managed account carries over a verification pause the station saved before it had one.
  const identityStore = new DouyinIdentityStore(database, { legacyPausedUntil: legacyRotationPause(savedSearch) });
  await identityStore.initialize();
  const dtkAdmin = config.dtkOrigin && config.dtkAdminFile ? new DtkAdminClient(config.dtkOrigin, await readDtkAdminCredentials(config.dtkAdminFile)) : undefined;
  const managed = dtkReader ? managedDouyinSearch(dtkReader, identityStore, { pauseMs: config.douyinIdentityPauseMs,
    budget: { ...config.douyinSearchBudget, save: settings => repository.saveDouyinSearchSettings(settings) } }) : undefined;
  const searchBudget = managed?.budget;
  const dtk = managed?.search;
  if (searchBudget && savedSearch) {
    try { searchBudget.restore(savedSearch); }
    catch (error) { console.error('[muse-data-web] saved Douyin search settings ignored:', error instanceof Error ? error.message : 'Error'); }
  }
  const hitStore = new HitStore(database, hitRules);
  const hitSelector = new HitSelector(repository, hitStore, manager, { rules: hitRules, intervalMs: config.hitIntervalMs,
    readDetail: (seriesId, signal) => readHongguoDetail(seriesId, { requestTimeoutMs: hitRules.detail.requestTimeoutMs, maxResponseBytes: 8_388_608 }, signal),
    ...(dtk ? { checkTopic: (title: string, known: { hashtagId: string | null; manual: boolean } | null) => checkDouyinTopic(dtk, title, { minPlays: hitRules.douyin.minPlays,
      searchCount: hitRules.douyin.searchCount, hashtagId: known?.hashtagId ?? null, manual: known?.manual ?? false, now: () => new Date().toISOString() }) } : {}),
    // The daily topic reading is built after the selector; a run reads it only once the station is up.
    douyinLatest: async () => await topicDaily?.latest() ?? [] });
  await manager.initialize();
  await discovery.initialize();
  await metricRefresh.initialize();
  await scripts.initialize();
  await novels.initialize();
  await hitStore.initialize();
  // Once a Beijing day, every known Douyin topic is read through the same accounts, pauses and topic budget as the searches.
  const topicDaily = dtk ? new DouyinTopicDaily(database, () => hitStore.topics(), dtk, config.douyinTopicDaily) : undefined;
  await topicDaily?.initialize();
  // The 抖音全部收录 and 抖音日增榜 read the topic readings and record pages members' searches fetch from Douyin.
  const douyinCollection = topicDaily ? new DouyinCollection(database, { topics: () => hitStore.topics(), latest: () => topicDaily.latest(),
    works: ids => repository.worksByIds(ids) }) : undefined;
  await douyinCollection?.initialize();
  // Clips and hot comments of the same dramas, through the same accounts and search budget, after the morning topic
  // reading; readings are archived to TOS as private objects and kept for good.
  let clipArchive: ClipArchive | undefined;
  if (dtk && config.douyinClips && config.tosEnvFile) {
    try {
      const store = await createTosObjectStore({ ...config.douyinDownload, access: 'private' }, await readTosCredentials(config.tosEnvFile));
      clipArchive = tosClipArchive(store, join(config.dataDirectory, 'douyin-clips-archive-work'));
    } catch (error) {
      console.error('[muse-data-web] douyin clips archive off:', error instanceof Error ? error.message.slice(0, 200) : 'Error');
    }
  }
  const clipCollector = dtk && config.douyinClips && topicDaily ? new DouyinClipCollector(database, () => hitStore.topics(), () => topicDaily.latest(), dtk,
    { ...config.douyinClips, gainLine: hitRules.selection.douyinGainLine }, clipArchive) : undefined;
  await clipCollector?.initialize();
  // 储备 changes wake the cloud Muse main Bot; a missing or unreadable secret leaves the push off instead of stopping the station.
  let stationEvents: StationEventSender | undefined;
  if (config.stationEvents) {
    try {
      stationEvents = new StationEventSender(database, { url: new URL(config.stationEvents.url), secret: await loadEventSecret(config.stationEvents.secretFile),
        batchMs: config.stationEvents.batchMs, pollMs: config.stationEvents.pollMs });
      await stationEvents.initialize();
    } catch (error) {
      stationEvents = undefined;
      console.error('[muse-data-web] 储备 push off:', error instanceof Error ? error.message.slice(0, 200) : 'Error');
    }
  } else {
    // Off on purpose on the live station (owner 11-30); say so, since an unconfigured push otherwise logs nothing.
    console.log('[muse-data-web] 储备推送：关（没有配置推送地址和密钥文件）');
  }
  const lvpaopao = new LvpaopaoStore(database, repository, { configured: Boolean(lvpaopaoService), offlineMs: config.lvpaopaoOfflineMs, alertsConfigured: Boolean(lvpaopaoWebhook) });
  await lvpaopao.initialize();
  const adx = new AdxStore(database, Boolean(adxService));
  await adx.initialize();
  const adxCredentials = new AdxCredentials(database, adxKey, Boolean(adxService));
  await adxCredentials.initialize();
  const shortdramasCredentials = new ShortdramasCredentials(database, shortdramasKey);
  await shortdramasCredentials.initialize();
  const shortdramasStore = new ShortdramasStore(database, config.shortdramasDailyLimit);
  await shortdramasStore.initialize();
  const shortdramas = new ShortdramasService(shortdramasCredentials, shortdramasStore, new ShortdramasClient(), new RequestGate(config.shortdramasGapMs), { cacheMs: config.shortdramasCacheMs });
  const lvpaopaoWatchdog = new LvpaopaoWatchdog(lvpaopao, lvpaopaoWebhook ? feishuSender(lvpaopaoWebhook) : null);
  const douyinSearch = managed ? new DouyinSearchService(managed.search, (keys, key) => repository.worksByTitle('hongguo', keys, key), {
    cache: new DouyinSearchCache(database, { ttlMs: config.douyinSearchCacheMs }),
    refuseSearch: managed.refuse,
    ...(douyinCollection ? { collect: (posts: DouyinPost[], observedAt: string) => douyinCollection.record(posts, observedAt) } : {}),
  }) : undefined;
  // Pages already in the search cache are recorded at the time Douyin answered them; a failure leaves them out and is logged.
  try { await douyinSearch?.collectCached(); }
  catch (error) { console.error('[muse-data-web] douyin collection skipped cached search pages:', error instanceof Error ? error.message.slice(0, 200) : 'Error'); }
  // Downloads need both the read-only DTK key and the TOS key file; the key values are never logged.
  // A missing or unreadable key file leaves downloads off with 「TOS 未配置」 instead of stopping the station.
  let douyinDownloads: DouyinDownloadManager | undefined;
  let douyinDownloadsUnavailable = !dtk ? '抖音服务未配置' : !config.tosEnvFile ? 'TOS 未配置' : undefined;
  if (dtk && config.tosEnvFile) {
    try {
      const credentials = await readTosCredentials(config.tosEnvFile);
      douyinDownloads = new DouyinDownloadManager(database, dtk, await createTosObjectStore(config.douyinDownload, credentials),
        { ...config.douyinDownload, workDirectory: join(config.dataDirectory, 'douyin-download-work') });
      await douyinDownloads.initialize();
    } catch (error) {
      douyinDownloads = undefined;
      douyinDownloadsUnavailable = 'TOS 未配置';
      console.error('[muse-data-web] Douyin downloads off (TOS 未配置):', error instanceof Error ? error.message.slice(0, 200) : 'Error');
    }
  }
  const shared = { repository, manager, discovery, metricRefresh, scripts, douyinSearch, douyinSearchAdmin: searchBudget,
    douyinIdentity: { store: identityStore, ...(dtkAdmin ? { admin: dtkAdmin } : {}), pauseMs: config.douyinIdentityPauseMs },
    douyinSources: new DouyinSourceStore(database), douyinDownloads, douyinDownloadsUnavailable, directory, mode: config.mode,
    authentication: config.authentication, publicOrigin: config.publicOrigin, novels: { library: novelLibrary, manager: novels },
    hits: { store: hitStore, selector: hitSelector }, ...(topicDaily ? { douyinTopicDaily: topicDaily } : {}), rank,
    ...(douyinCollection ? { douyinCollection } : {}),
    ...(clipCollector ? { douyinClips: clipCollector } : {}), enabledPlatforms: DATA_PLATFORMS, port: config.port };
  const consoleMode = config.authentication === 'console';
  const { app } = createApp({ ...shared, accountIdentity, identity, service, shortdramas: { service: shortdramas }, adx: { store: adx, credentials: adxCredentials, ...(adxService ? { service: adxService } : {}) }, lvpaopao: { store: lvpaopao, ...(lvpaopaoService ? { service: lvpaopaoService } : {}) },
    ...(consoleMode ? { surface: 'machine' as const } : { staticRoot: config.staticRoot }) });
  // The console socket: member and administrator API only, the viewer named by the console's headers.
  // People on the private list keep their station id over the socket (bookshelf, today's Douyin downloads).
  const fromConsole = consoleMode ? await createConsoleIdentity(config.identityFile!) : undefined;
  const consoleApp = fromConsole ? createApp({ ...shared, identity: async (request: Request) => fromConsole(request), shortdramas: { service: shortdramas }, adx: { store: adx, credentials: adxCredentials }, lvpaopao: { store: lvpaopao }, surface: 'console' }).app : undefined;
  if (!consoleMode && process.env.MUSE_DATA_CONSOLE_SOCKET) console.log(`[muse-data-web] console socket not opened (authentication ${config.authentication})`);
  let consoleServer: ReturnType<typeof createAdaptorServer> | undefined;
  if (consoleApp && config.consoleSocket) {
    const socketPath = config.consoleSocket;
    // A socket left by a stopped process is replaced; any other file at that path stops the start.
    const left = await lstat(socketPath).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
    if (left && !left.isSocket()) throw new Error('MUSE_DATA_CONSOLE_SOCKET names a file that is not a socket');
    if (left) await unlink(socketPath);
    consoleServer = createAdaptorServer({ fetch: consoleApp.fetch });
    await new Promise<void>((resolveListen, rejectListen) => {
      consoleServer!.once('error', rejectListen);
      consoleServer!.listen(socketPath, () => { consoleServer!.off('error', rejectListen); resolveListen(); });
    });
    // Opened before collection starts, so a socket that cannot open stops the start cleanly. The group comes from the
    // socket's directory (set-group-ID, group muse-console); only that group may connect.
    await chmod(socketPath, 0o660);
    console.log(`[muse-data-web] console socket ${socketPath}`);
    consoleServer.on('error', error => {
      console.error('[muse-data-web] console socket failed:', 'code' in error ? error.code : error.name);
      void stop().finally(() => { process.exitCode = 1; });
    });
  }
  // The backup routes stay off the console and web listeners: a socket of their own that only the service user and root can open.
  let backupServer: Awaited<ReturnType<typeof listenOnPrivateSocket>> | undefined;
  if (config.backupSocket) {
    try {
      backupServer = await listenOnPrivateSocket(createBackupControlApp(backupPause, { maxHoldMs: config.backupPauseMaxMs, checkpoints }), config.backupSocket);
      console.log(`[muse-data-web] backup socket ${config.backupSocket}`);
    } catch (error) {
      console.error('[muse-data-web] backup socket off:', error instanceof Error ? error.message.slice(0, 200) : 'Error');
    }
  }
  const server = serve({ fetch: app.fetch, hostname: config.hostname, port: config.port }, () => {
    console.log(`Muse 数据 Web · ${config.mode === 'server' ? '独立代理服务' : '本地预览'} http://${config.hostname}:${config.port}${consoleMode ? '（只给机器接口和桌面 Muse）' : ''}`);
    console.log(config.mode === 'server' ? '独立账号与独立数据存储；未接入现有 Muse 服务。' : '独立 PostgreSQL 开发库；未连接现有 Web、公司账号或 Muse 客户端。');
    novels.start();
    directory?.start();
    lvpaopaoWatchdog.start();
    douyinDownloads?.start();
    if (config.autoCollect) { manager.start(); discovery.start(); metricRefresh.start(); }
    if (config.autoCollect && config.hitEnabled) hitSelector.start();
    if (config.autoCollect && config.hitEnabled) topicDaily?.start();
    if (config.autoCollect && config.hitEnabled) clipCollector?.start();
    stationEvents?.start();
    checkpoints.start();
  });
  server.on('error', error => {
    console.error('[muse-data-web] listener failed:', 'code' in error ? error.code : error.name);
    void stop().finally(() => { process.exitCode = 1; });
  });
  let stopping = false;
  async function stop(): Promise<void> {
    if (stopping) return;
    stopping = true;
    await lvpaopaoWatchdog.stop();
    await discovery.stop();
    await metricRefresh.stop();
    await hitSelector.stop();
    await clipCollector?.dispose();
    await topicDaily?.dispose();
    await stationEvents?.stop();
    await novels.stop();
    await directory?.stop();
    await douyinDownloads?.stop();
    await manager.stop();
    if (consoleServer) await new Promise<void>(resolve => consoleServer!.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (backupServer) await new Promise<void>(resolve => backupServer!.close(() => resolve()));
    await backupPause.dispose();
    await checkpoints.stop();
    await database.close();
    await releaseLock();
  }
  process.once('SIGTERM', () => { void stop(); });
  process.once('SIGINT', () => { void stop(); });
} catch (error) {
  try { await resources.database?.close(); }
  finally { await releaseLock(); }
  throw error;
}
