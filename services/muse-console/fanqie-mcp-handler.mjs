/** A private, authenticated console endpoint for the unified gateway's Fanqie contributions. */
import {callFanqie, fanqieToolsFor, requireFanqieViewer} from './fanqie-service.mjs';
import {reject} from './fanqie-catalog-rules.mjs';

const LIMIT = 260 * 1024; // The 256 KiB public request plus the gateway's identity envelope.
const identityKeys = ['version', 'account', 'connection', 'username'];
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const invalid = () => reject('invalid_request', '请核对请求。');
const reasons = {
  400: '请核对参数和版本。',
  401: '请重新登录。',
  403: '当前账号或连接无权执行此操作。',
  404: '未找到可访问的记录。',
  405: '不支持此请求方式。',
  409: '记录或版本有变动，请先核对最新记录和原回执。',
  413: '提交内容过长，请保留原稿。',
  415: '不支持此提交格式。',
  429: '请求受限，请停止操作并核对已有回执。',
  503: '暂时无法核实结果，请先查原记录，勿重复提交。',
};

/**
 * Return only stable domain codes and fixed messages. Never forward credentials, upstream errors, or drafts.
 * @param {unknown} error Business or transport exception.
 * @returns {{status:number,body:object}} HTTP status and public error body.
 */
export function fanqieFailure(error) {
  const status = Number.isInteger(error?.status) && Object.hasOwn(reasons, error.status) ? error.status : 503;
  const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(error.code)
    ? error.code : status === 503 ? 'fanqie_unavailable' : 'invalid_request';
  const body = {code, reason: reasons[status]};
  if (status === 404 && code === 'selection_guide_unavailable') body.reason = '当前无法读取公司版番茄选材方法。';
  if (status === 409 && ['reserve_changed', 'already_claimed'].includes(code)) {
    const {revision, writtenThrough} = error.current ?? {};
    if (Number.isSafeInteger(revision) && revision > 0 && Number.isSafeInteger(writtenThrough) &&
        writtenThrough >= 0 && writtenThrough <= 2000) {
      body.current = {revision, writtenThrough};
      body.reason = '改编进度已有更新，当前写到第 ' + writtenThrough + ' 集，请先核对储备记录。';
    }
  }
  if (status === 409 && code === 'staged_delivery_conflict') {
    const {batchId, episode, chapterTo} = error.current ?? {};
    body.reason = '还有未核对的暂存稿，请先核对批次、集号和尾章，原稿已保留。';
    if (typeof batchId === 'string' && /^[\p{L}\p{N}_.-]{1,128}$/u.test(batchId) &&
        Number.isSafeInteger(episode) && episode > 0 && episode <= 2000 &&
        Number.isSafeInteger(chapterTo) && chapterTo > 0 && chapterTo <= 1000000) {
      body.current = {batchId, episode, chapterTo};
    }
  }
  return {status, body};
}

async function decode(req) {
  if (req.method !== 'POST') reject('method_not_allowed', '只支持 POST。', 405);
  if (['origin', 'authorization', 'cookie', 'content-encoding'].some(name => req.headers[name] !== undefined)) {
    reject('forbidden', '拒绝外部请求。', 403);
  }
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) invalid();
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > LIMIT) reject('request_too_large', '请求过大。', 413);
    parts.push(part);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(parts)));
  } catch {
    invalid();
  }
}

function identity(input, status, authorization) {
  const keys = authorization ? ['version', 'account', 'username', 'purpose'] : status ? identityKeys : [...identityKeys, 'tool', 'args'];
  if (!exact(input, keys) || input.version !== 1 ||
      typeof input.account !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(input.account) ||
      (!authorization && (typeof input.connection !== 'string' || !/^[a-f0-9]{12}$/.test(input.connection))) ||
      typeof input.username !== 'string' || !input.username || input.username.length > 64 ||
      input.username.trim() !== input.username || /[\p{Cc}]/u.test(input.username) ||
      (!status && (typeof input.tool !== 'string' || !plain(input.args)))) invalid();
}

/**
 * Mount only under /v1/fanqie/ on the existing, permission-restricted company socket.
 * @param {{mode?:string,resolveAuthorizedContext:Function}} options Console rollout mode and account resolver.
 * @returns {Function} JSON request handler with no browser login or HTTP proxy fallback.
 */
export function createFanqieMcpHandler({mode, resolveAuthorizedContext}) {
  const enabled = mode === 'on' || mode === 'read';
  return async (req, res) => {
    function send(status, value) {
      if (res.destroyed || res.writableEnded) return;
      const body = JSON.stringify(value);
      if (Buffer.byteLength(body) > 4 * 1024 * 1024) reject('response_too_large', '请缩小查询范围。', 413);
      res.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'});
      res.end(body);
    }
    try {
      const status = req.url === '/v1/fanqie/status';
      if (!status && req.url !== '/v1/fanqie/call') reject('not_found', '未找到入口。', 404);
      const input = await decode(req);
      if (status && exact(input, ['version']) && input.version === 1) return send(200, {version: 1, enabled, mode: enabled ? mode : 'off'});
      // Consent precedes a grant. This exact status-only shape cannot dispatch a tool or carry a role.
      const authorization = status && input?.purpose === 'authorization';
      identity(input, status, authorization);
      if (!enabled) reject('fanqie_disabled', '番茄服务未开启。', 404);
      const {account, username, connection, tool, args} = input;
      const recheckFanqie = async () => {
        const ctx = await resolveAuthorizedContext(account, username);
        requireFanqieViewer(ctx);
        if (ctx.readsScripts !== true || ctx.me.id !== account || (tool === 'fanqie_selection_guide' && ctx.viewer.account.name !== username) ||
            (!status && !fanqieToolsFor(ctx).includes(tool))) {
          reject('forbidden', '账号权限有变。', 403);
        }
        return ctx;
      };
      const context = await recheckFanqie();
      const envelope = authorization ? {version: 1, account, purpose: 'authorization'} : {version: 1, account, connection};
      if (status) return send(200, {...envelope, enabled, mode, tools: fanqieToolsFor(context)});
      if (req.aborted || res.destroyed) return;
      const result = await callFanqie({...context, connection, recheckFanqie}, tool, args);
      if (tool === 'fanqie_sources' || tool === 'fanqie_refresh_editions' || tool === 'fanqie_selection_guide') await recheckFanqie();
      if (!plain(result)) throw Error('Invalid operation result');
      send(200, {...envelope, result});
    } catch (error) {
      const failure = fanqieFailure(error);
      send(failure.status, failure.body);
    }
  };
}
