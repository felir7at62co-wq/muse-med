/** Private administrator intake. A short-lived preview binds one exact operation to its initiating session. */
import {randomBytes} from 'node:crypto';
import {manages} from './access.mjs';
import {validIntake} from './fanqie-intake-input.mjs';
import {intakePage, observationTime} from './fanqie-intake-page.mjs';
import {formToken, MAX_FORM_BYTES, readForm} from './forms.mjs';
const SHORTDRAMAS_REASONS=Object.freeze({'login-expired':'短剧创作者中心登录已过期','access-denied':'创作者中心拒绝访问','risk-control':'创作者中心要求检查账号安全',
 'rate-limited':'创作者中心限制了访问频率',network:'数据站连不上创作者中心','site-changed':'创作者中心页面变了，要开发处理',incomplete:'榜单没有读完整',
 'budget-exhausted':'今天的读取次数用完了',paused:'读取已暂停','not-configured':'数据站还没有配置凭证存储',unknown:'读取未完成'});
import {dataViewer} from './sources.mjs';
import {recordChange} from './state.mjs';

const ttl = 5 * 60_000;
const denied = () => Object.assign(Error('当前账号不能更新来源。'), {code: 'forbidden', status: 403});
const invalid = {label: '未提交', text: '请按字段说明核对来源、编号、时间和数量。不要粘贴登录信息。', bad: true};
const stale = {label: '预览已失效', text: '请核对上次回执。若尚未提交，请重新预览。', bad: true};
const uncertain = {label: '结果待核', text: '未取得完整回执，请先查看数据站中的已有记录，避免重复提交。', bad: true};

function authorize(ctx) {
  if (!ctx?.me?.id || ctx.me.disabled || ctx.names?.isDisabled?.(ctx.me.id)
    || ctx.viewer?.state !== 'signed-in' || ctx.viewer.account?.disabled
    || ctx.viewer.account?.id !== ctx.me.id || typeof ctx.viewer.session !== 'string' || !ctx.viewer.session
    || !ctx.scope || !manages(ctx.scope) || (ctx.scope.id !== undefined && ctx.scope.id !== ctx.me.id)
    || ctx.config?.fanqieIP !== 'on' || typeof ctx.config.publicOrigin !== 'string' || !ctx.config.publicOrigin
    || !Number.isSafeInteger(ctx.now) || ctx.now < 1 || ctx.sources?.data?.socket !== true
    || typeof ctx.sources.data.saveFanqieFacts !== 'function') throw denied();
}

function exact(form, names) {
  return form.size === names.length && names.every(name => form.getAll(name).length === 1);
}

function prepare(form, now) {
  const kind = form.get('mode'), adaptation = form.get('adaptation');
  let operation = 'sync', input;
  if (kind === 'list' && exact(form, ['mode', 'action', 'adaptation', 'sortType', 'page'])
    && /^[1-9]\d?$/.test(form.get('page'))) {
    input = {kind, adaptation, sortType: form.get('sortType'), page: Number(form.get('page'))};
  } else if (kind === 'detail' && exact(form, ['mode', 'action', 'adaptation', 'bookId', 'ipId'])) {
    input = {kind, adaptation, bookId: form.get('bookId'), ipId: form.get('ipId')};
  } else if (kind === 'import' && exact(form, ['mode', 'action', 'facts'])) {
    const facts = form.get('facts');
    if (Buffer.byteLength(facts) > 32768) return null;
    try {
      input = JSON.parse(facts);
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
    operation = input?.source === 'shortdramas_ip' ? 'copyright' : 'hongguo';
  } else return null;
  return validIntake(operation, input, now) ? {operation, input} : null;
}

function failure(error) {
  if (error?.name !== 'SourceError') return uncertain;
  if (['signin', 'forbidden'].includes(error.code)) return {label: '无权限', text: '请核对当前登录账号和管理员权限。', bad: true};
  if (error.code === 'conflict') return {label: '未覆盖旧记录', text: '书号、剧号、观察时间或总数有冲突，请核对原件。', bad: true};
  if (Object.hasOwn(SHORTDRAMAS_REASONS, error.sourceReason)) {
    return {label: '未同步', text: SHORTDRAMAS_REASONS[error.sourceReason] + '。本次请求已停止。', bad: true};
  }
  if (error.code === 'rate_limited') return {label: '已停止', text: '数据站限制了读取频率，请先核对已保存的记录。', bad: true};
  if (error.upstream === 400 || error.upstream === 413 || error.code === 'invalid') return invalid;
  if (error.upstream === 404) return {label: '未开放', text: '当前数据站没有开放相应的来源接口。', bad: true};
  return uncertain;
}

async function submit(ctx, {operation, input}) {
  let receipt, notice;
  try {
    receipt = await ctx.sources.data.saveFanqieFacts(dataViewer(ctx), {operation, input});
    notice = {label: operation === 'sync' ? '已同步' : '已手工导入',
      text: `数据站已确认 ${receipt.returned} 条明细，来源时间 ${observationTime(receipt.observedAt)}。`, bad: false};
  } catch (error) {
    notice = failure(error);
  }
  try {
    recordChange(ctx.state, {at: ctx.now, actor: ctx.me.id, kind: 'fanqie_intake', subject: operation,
      after: {method: input.kind ?? input.source, result: notice.label, returned: receipt?.returned ?? null,
        observedAt: receipt?.observedAt ?? null}});
  } catch (error) {
    // A console audit error cannot roll back a station acknowledgement or authorize a second post.
    notice = {...notice, text: notice.text + ' 管理台未能记录本次操作，请联系管理员。', bad: true};
  }
  return notice;
}

/**
 * Create the console's web-only intake handler. GET and preview never call the station. The
 * confirmation is consumed before dispatch, including when the station result is unknown.
 * @param {{base:string,secret:Buffer,page:Function,redirect:Function}} options Existing console routes and form secret.
 * @returns {Function} Request handler for GET and POST /fanqie/intake.
 */
export function createFanqieIntake({base, secret, page, redirect}) {
  const drafts = new Map(), receipts = new Map(), busy = new Set();
  function keep(store, owner, now, value) {
    while (store.size >= 64) store.delete(store.keys().next().value);
    const key = randomBytes(24).toString('base64url');
    store.set(key, {owner, until: now + ttl, value});
    return key;
  }
  return async (req, res, ctx, path, params) => {
    authorize(ctx);
    if (path !== '/fanqie/intake') throw denied();
    const csrf = formToken(secret, ctx.viewer.session);
    const owner = JSON.stringify([ctx.me.id, ctx.scope.role, csrf]);
    const show = (notice = null, code = 200, pending) => page(res, ctx, {active: 'data', title: '番茄 IP 来源', code,
      body: intakePage({base, csrf, pending, notice})});
    for (const store of [drafts, receipts]) {
      for (const [key, value] of store) if (ctx.now >= value.until) store.delete(key);
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (!params.size) return show();
      if (!exact(params, ['receipt'])) return show(invalid, 400);
      const saved = receipts.get(params.get('receipt'));
      return show(saved?.owner === owner ? saved.value : {label: '回执不可用', text: '请在数据站核对已有记录。', bad: true});
    }
    if (req.method !== 'POST' || params.size) return show(invalid, 400);
    // A 32 KiB JSON value may expand threefold when encoded as form data.
    const form = await readForm(req, {secret, session: ctx.viewer.session, publicOrigin: ctx.config.publicOrigin, max: 7 * MAX_FORM_BYTES});
    if (typeof ctx.recheckFanqie !== 'function') throw denied();
    const current = await ctx.recheckFanqie();
    authorize(current);
    if (current.me.id !== ctx.me.id || current.scope.role !== ctx.scope.role
      || current.viewer.session !== ctx.viewer.session) throw denied();
    const action = form.get('action');
    if (action === 'preview') {
      const draft = prepare(form, current.now);
      if (!draft) return show(invalid, 400);
      return show(null, 200, {...draft, ticket: keep(drafts, owner, current.now, draft)});
    }
    if (!['confirm', 'cancel'].includes(action)
      || !exact(form, ['ticket', 'action', ...form.has('verified') ? ['verified'] : []])
      || (action === 'confirm' && form.get('verified') !== 'yes')) return show(invalid, 400);
    const key = form.get('ticket'), saved = drafts.get(key);
    if (saved?.owner !== owner || saved.until <= current.now) return show(stale, 409);
    drafts.delete(key);
    if (action === 'cancel') return redirect(res, base + path);
    const draft = saved.value;
    const lock = draft.operation === 'sync' ? JSON.stringify(draft.input) : draft.operation + ':'
      + (draft.input.bookId ?? draft.input.items.map(row => row.ip_book_id).sort().join(','));
    if (busy.has(lock)) return show({label: '正在处理', text: '已有同类操作在处理，请先核对上一次回执。', bad: true}, 409);
    busy.add(lock);
    try {
      const notice = await submit(current, draft);
      const token = keep(receipts, owner, current.now, notice);
      return redirect(res, base + path + '?receipt=' + token);
    } finally {
      busy.delete(lock);
    }
  };
}
