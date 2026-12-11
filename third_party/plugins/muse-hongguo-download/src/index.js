/** Cordis tools retain session permissions, recovery and source-free download receipts. */
import { HongguoDownloadClient } from './client.js';
import { resolveConfig } from './config.js';
import { HongguoTasks } from './tasks.js';
import { HongguoMerger } from './merger.js';
import { resolveTitle, TITLE_MAX_CHARS } from './title.js';
import { HongguoAppSearch } from './app-search.js';
export const name = 'muse-hongguo-download';
export const inject = ['tools', 'agents', 'subprocess'];
export { HongguoDownloadClient, resolveConfig } from './client.js';
export { HongguoAppSearch } from './app-search.js';
export { resolveTitle, TITLE_MAX_CHARS } from './title.js';
export { previewFacts } from './preview.js';

/** Register the pinned open-source engine in the initiating session's scope. */
export function apply(ctx, config = {}) {
  const client = new HongguoDownloadClient(resolveConfig(config), { subprocess: ctx.subprocess });
  const tasks = new HongguoTasks(config, { client, jobs: ctx.get('jobs'), agents: ctx.agents,
    resolvePolicy: agent => ctx.get('sandboxPolicy')?.resolve({ session: agent.session }) });
  const merger = new HongguoMerger({ tasks, subprocess: ctx.subprocess, config });
  // The App search exists only where the deployment uses the open engine, whose anonymous App device it shares.
  const appSearch = client.config.sourceMode === 'legacy' && typeof client.source.load === 'function'
    ? new HongguoAppSearch(client.config, () => client.source.load()) : undefined;
  if (appSearch) ctx.effect(() => ctx.provide('hongguoAppSearch', appSearch), 'hongguo-download: App title search for hongguo_search');
  ctx.effect(() => async () => {
    const outcomes = await Promise.allSettled([merger.dispose(), tasks.dispose(), client.dispose()]);
    const errors = outcomes.filter(outcome => outcome.status === 'rejected').map(outcome => outcome.reason);
    if (errors.length) throw new AggregateError(errors, 'Hongguo plugin cleanup failed');
  }, 'hongguo-download: abort and await cleanup');
  for (const method of ['info', 'download']) {
    const title = method === 'info' ? '检查红果剧集目录' : '下载红果短剧';
    ctx.effect(() => ctx.tools.register({
      name: method === 'info' ? 'hongguo_download_info' : 'hongguo_download',
      description: method === 'info'
        ? '读取一部红果短剧的真实分集目录（共几集、各集信息），不下载视频。给 seriesIds（红果剧集编号）或 title（剧名）其中一个；给剧名时用红果搜索按剧名找编号，规则和 hongguo_download 一样。'
          + '不返回签名地址或密钥；目录完整不表示视频已下载。使用 jackotom/hongguo-drama 开源引擎。'
        : '下载红果短剧视频：用户要下载红果上的剧，给的是剧名、红果链接还是编号都直接用本工具；抖音上有的整部短剧也用本工具下载，不逐条下载抖音视频。'
          + '给 seriesIds 或 title 其中一个。seriesIds 是红果剧集编号，十进制字符串，红果剧集页链接里的那串数字就是。'
          + 'title 是剧名：工具用下载引擎自带的红果 App 搜索按剧名找编号，搜的是红果 App 自己的搜索，和下载用同一个匿名身份，不登录；搜索出错时改查团队数据站（只收上过红果榜单的剧）。只有剧名完全一样的一部才下载；第 1 页没有完全同名的才往后翻，最多 3 页。同名的几部或只有相近的，不下载，返回候选（剧名、集数、编号）让你挑，都不是就请用户给更准的剧名；都没找到就照实说，给出下一步，不去猜。'
          + '结果里的 titleMatch 写明按剧名找到的是哪一部、在哪里找到的。省略 episodes 下载全集，指定则只下这些集；长剧用 mode: background，返回任务号，用 hongguo_download_task 查进度。'
          + '下到什么就照实交什么，回执按集写实际时长；有的剧每集本来只有三四十秒，属正常。红果标的时长明显长于实际下到的集，写在 previewNotice 里，点名第几集；有 previewNotice 时，转写、写稿前先告诉用户，由用户决定。不绕过解锁、不付费、不用任何账号。'
          + 'quality 可选1080p、720p、auto；省略时按部署默认画质（现已为 auto，按来源兼容优先选源），明确指定固定画质时不可用就停止，不自动降级。回执分别记录requestedQuality和实际尺寸、画质；更高分辨率保留原样，不放大冒充高清。'
          + '下载经过容器、尺寸、完整解码和SHA256校验。已验证文件及进度保留，重复同一请求及画质可续下。只读权限拒绝写入，工作区权限仅写工作区，完全权限可写显式外部绝对目录。'
          + '遇到来源拒绝停止，不盲目重试；ByteVC2 通过内置组件转换为 H.264/AAC 后完整校验；缺少解码组件时停止。不返回媒体直链、签名、设备信息或解密密钥。使用 jackotom/hongguo-drama 开源引擎。',
      parameters: { type: 'object', additionalProperties: false, properties: {
        seriesIds: { type: 'array', items: { type: 'string', pattern: '^[0-9]+$' }, minItems: 1, maxItems: client.config.maxSeries,
          description: '红果剧集编号，十进制字符串（剧集页链接里的那串数字）；和 title 只填一个' },
        title: { type: 'string', minLength: 1, maxLength: TITLE_MAX_CHARS, description: '剧名；没有编号时填它，和 seriesIds 只填一个。工具用红果搜索按剧名找编号' },
        ...(method === 'download' ? { episodes: { type: 'array', items: { type: 'integer', minimum: 1 }, uniqueItems: true, minItems: 1 },
          quality: { type: 'string', enum: ['1080p', '720p', 'auto'], description: '本次下载画质；省略采用插件默认值。固定画质不自动降级，auto兼容优先' },
          mode: { type: 'string', enum: ['wait', 'background'], description: 'wait等待验证完成（默认）；background返回持久taskId，通过hongguo_download_task管理' },
          outputDir: { type: 'string', description: '默认当前会话 downloads；完全权限可指定外部绝对路径' } } : {}),
      } },
      output: { schema: { type: 'object', additionalProperties: true, required: ['ok'], properties: { ok: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
      timeoutMs: client.config.callTimeoutMs,
      async execute(args, exec) {
        const resolved = await resolveTitle(args, args.title === undefined ? {} : { appSearch, titles: ctx.get('museHongguoTitles') }, exec.signal);
        if (resolved.result) return resolved.result;
        const result = method === 'info' ? await client.info(resolved.args, exec.signal)
          : await tasks.download(resolved.args, { kind: 'session', agent: ctx.agents.requireInitiator() }, exec);
        return resolved.match ? { ...result, titleMatch: resolved.match } : result;
      },
      presentCall() { return { card: 'generic', title, kind: method === 'info' ? 'read' : 'write' }; },
      presentResult(_args, result) { return { card: 'generic', title, content: result.content }; },
    }), `hongguo-download: ${method}`);
  }
  ctx.effect(() => ctx.tools.register({
    name: 'hongguo_download_task',
    description: '管理当前会话和工作区中的红果下载任务。list/status查询；pause暂停，resume继续，cancel取消，retry按原清晰度重试；remove仅移除已结束的任务记录，保留视频和原下载进度。暂停/取消须带status返回的expectedRunId，只有控制确认acknowledged才表示已停止。重启不自动下载；清理未知的任务保持blocked，不得强行恢复。taskId不同于Jobs的jobId。',
    parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: ['list', 'status', 'pause', 'resume', 'cancel', 'retry', 'remove'] },
      taskId: { type: 'string', pattern: '^hgt-[a-f0-9]{32}$' },
      expectedRunId: { type: 'string', pattern: '^hgr-[a-f0-9]{32}$' },
      requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,160}$' },
      mode: { type: 'string', enum: ['wait', 'background'] },
    } },
    output: { schema: { type: 'object', additionalProperties: true, required: ['ok'], properties: { ok: { type: 'boolean' } } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
    timeoutMs: client.config.callTimeoutMs,
    execute: (args, exec) => tasks.control(args, { kind: 'session', agent: ctx.agents.requireInitiator() }, exec.signal, exec),
    presentCall(args) { return { card: 'generic', title: '管理红果下载任务', kind: ['list', 'status'].includes(args.action) ? 'read' : 'write' }; },
    presentResult(_args, result) { return { card: 'generic', title: '管理红果下载任务', content: result.content }; },
  }), 'hongguo-download: task controls');
  ctx.effect(() => ctx.tools.register({
    name: 'hongguo_merge',
    description: '将当前会话和工作区中已有红果下载任务的分集合并为一个MP4。taskId使用下载工具返回的任务ID；多剧任务须选seriesId。episodes省略时合并原任务选集或该剧完整目录，缺集停止，不自动补下载；显式选集按数字顺序合并。每个输入重新检查原回执、路径、大小和SHA256。auto仅在流参数完全一致时直接拼接，否则统一为H.264/AAC；copy不兼容时拒绝；compatible统一格式。outputFile仅为.mp4文件名，保存在原任务下载目录；已有文件不覆盖，原始分集保留。只读权限拒绝，外部目录仍须当前完全权限。前台等待完整解码、时长和SHA256验证后返回，部分选集不可称为全集。',
    parameters: { type: 'object', additionalProperties: false, required: ['taskId'], properties: {
      taskId: { type: 'string', pattern: '^hgt-[a-f0-9]{32}$' },
      seriesId: { type: 'string', pattern: '^[0-9]+$' },
      episodes: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1,
        maxItems: client.config.maxMergeEpisodes, uniqueItems: true },
      mode: { type: 'string', enum: ['auto', 'copy', 'compatible'] },
      outputFile: { type: 'string', description: '原任务下载目录中的MP4文件名，不含路径；省略使用按剧和集号生成的名称' },
    } },
    output: { schema: { type: 'object', additionalProperties: true, required: ['ok'], properties: { ok: { type: 'boolean' } } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
    timeoutMs: client.config.mergeTimeoutMs,
    execute: (args, exec) => merger.merge(args, { kind: 'session', agent: ctx.agents.requireInitiator() }, exec.signal),
    presentCall() { return { card: 'generic', title: '合并红果分集', kind: 'write' }; },
    presentResult(_args, result) { return { card: 'generic', title: '合并红果分集', content: result.content }; },
  }), 'hongguo-download: merge');
}
