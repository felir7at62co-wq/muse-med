/** Cordis tools retain session permissions, recovery and source-free download receipts. */
import { HongguoDownloadClient } from './client.js';
import { resolveConfig } from './config.js';
import { HongguoTasks } from './tasks.js';
import { HongguoMerger } from './merger.js';
export const name = 'muse-hongguo-download';
export const inject = ['tools', 'agents', 'subprocess'];
export { HongguoDownloadClient, resolveConfig } from './client.js';

/** Register the pinned open-source engine in the initiating session's scope. */
export function apply(ctx, config = {}) {
  // The Muse account plugin provides the source service when it is mounted; `remoteMode` decides what happens without it.
  const remote = {
    available: signal => ctx.get('museSource')?.available(signal) ?? false,
    fetch: (job, control) => {
      const source = ctx.get('museSource');
      if (source === undefined) throw Object.assign(new Error('Muse source service is not mounted'), { code: 'unavailable' });
      return source.fetch(job, control);
    },
  };
  const client = new HongguoDownloadClient(resolveConfig(config), { subprocess: ctx.subprocess, remote });
  const tasks = new HongguoTasks(config, { client, jobs: ctx.get('jobs'), agents: ctx.agents,
    resolvePolicy: agent => ctx.get('sandboxPolicy')?.resolve({ session: agent.session }) });
  const merger = new HongguoMerger({ tasks, subprocess: ctx.subprocess, config });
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
        ? '通过 jackotom/hongguo-drama 开源引擎读取红果系列的真实分集目录。不返回签名地址或密钥；目录完整不表示视频已下载。'
        : '使用 jackotom/hongguo-drama 引擎下载红果短剧。抖音上有的完整短剧也用本工具下载：按剧名用 hongguo_search 取得 seriesId 后下载全集或指定集，不逐条下载抖音视频。quality 可选1080p、720p、auto；省略时按部署默认画质（现已为 auto，按来源兼容优先选源），明确指定固定画质时不可用就停止，不自动降级；auto沿来源兼容优先规则选源。回执分别记录requestedQuality和实际尺寸、画质；更高分辨率保留原样，不放大冒充高清。seriesIds 为十进制字符串；省略 episodes 下载全集，指定则仅下这些集。下载经过容器、尺寸、完整解码和SHA256校验。已验证文件及进度保留，重复同一请求及画质可续下。只读权限拒绝写入，工作区权限仅写工作区，完全权限可写显式外部绝对目录。遇到来源拒绝停止，不盲目重试；ByteVC2 通过内置组件转换为 H.264/AAC 后完整校验；缺少解码组件时停止。不返回媒体直链、签名、设备信息或解密密钥。部分完成不可称为全集。',
      parameters: { type: 'object', additionalProperties: false, required: ['seriesIds'], properties: {
        seriesIds: { type: 'array', items: { type: 'string', pattern: '^[0-9]+$' }, minItems: 1, maxItems: client.config.maxSeries },
        ...(method === 'download' ? { episodes: { type: 'array', items: { type: 'integer', minimum: 1 }, uniqueItems: true, minItems: 1 },
          quality: { type: 'string', enum: ['1080p', '720p', 'auto'], description: '本次下载画质；省略采用插件默认值。固定画质不自动降级，auto兼容优先' },
          mode: { type: 'string', enum: ['wait', 'background'], description: 'wait等待验证完成（默认）；background返回持久taskId，通过hongguo_download_task管理' },
          outputDir: { type: 'string', description: '默认当前会话 downloads；完全权限可指定外部绝对路径' } } : {}),
      } },
      output: { schema: { type: 'object', additionalProperties: true, required: ['ok'], properties: { ok: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
      timeoutMs: client.config.callTimeoutMs,
      async execute(args, exec) {
        if (method === 'info') return client.info(args, exec.signal);
        const agent = ctx.agents.requireInitiator();
        return tasks.download(args, { kind: 'session', agent }, exec);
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
  // Danmaku come from the server's source service: the tool exists only while the account plugin provides `museSource`.
  if (client.config.remoteMode !== 'off') ctx.inject(['museSource', 'tools'], scope => {
    scope.effect(() => scope.tools.register({
      name: 'hongguo_danmaku', deferLoading: true,
      description: '读取红果短剧指定分集的弹幕（观众在播放时发的短评），用于了解观众对剧情、人物和节奏的反应。弹幕由 Muse 服务器统一读取并缓存，'
        + '只返回平台下发的一部分精选弹幕（total 为平台统计的总数，通常远大于能取到的条数），每条有出现位置（毫秒）、文本、点赞和+1数，不含发送者。'
        + 'seriesId 为十进制字符串（可先用 hongguo_search 取得），episodes 为集号，一次最多 20 集。单集失败会在该集写明原因，不影响其他集；'
        + '整次读取失败时稍后再试，不要反复重试。弹幕不是评论区，引用时注明来源和读取时间。',
      parameters: { type: 'object', additionalProperties: false, required: ['seriesId', 'episodes'], properties: {
        seriesId: { type: 'string', pattern: '^[0-9]+$' },
        episodes: { type: 'array', items: { type: 'integer', minimum: 1 }, uniqueItems: true, minItems: 1, maxItems: 20 },
      } },
      output: { schema: { type: 'object', additionalProperties: true, required: ['ok'], properties: { ok: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      timeoutMs: client.config.requestTimeoutMs * 10,
      async execute(args, exec) {
        try {
          const episodes = await scope.museSource.danmaku({ platform: 'hongguo', workId: args.seriesId, episodes: args.episodes }, exec.signal);
          return { ok: true, seriesId: args.seriesId, readAt: new Date().toISOString(), source: '红果短剧弹幕（Muse 服务器读取）', episodes };
        } catch (error) {
          exec.signal.throwIfAborted();
          const code = typeof error?.code === 'string' ? error.code : 'unavailable';
          return { ok: false, code, message: code === 'sign-in-required' ? '需要登录 Muse 后再读弹幕' : 'Muse 服务器暂时读不到弹幕，请稍后再试',
            ...(typeof error?.reason === 'string' && error.reason ? { reason: error.reason } : {}) };
        }
      },
      presentCall() { return { card: 'generic', title: '读取红果弹幕', kind: 'read' }; },
      presentResult(_args, result) { return { card: 'generic', title: '读取红果弹幕', content: result.content }; },
    }), 'hongguo-download: danmaku');
  });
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
