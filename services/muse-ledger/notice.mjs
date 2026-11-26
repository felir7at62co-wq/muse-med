/**
 * Fixed Chinese text for monitor notices. Nothing here calls a model: the text is filled from the
 * notice fields and a few counts, so it still reaches the owner when the model line is the thing
 * that is down. Only supplier aliases and counts appear; no credential and no conversation.
 */

const REASONS={
 no_balance:'供应商说账户没钱了（402 或「余额不足」）',
 refused:'供应商一直拒绝这条线（401 或 403，钥匙可能失效）',
 rate_limited:'供应商在限流（429），这条只提醒，不当没钱处理',
};

const CHANNEL_NAMES={muse:'Muse 里本人',feishu_dm:'飞书私聊',feishu_group:'飞书群',muse_group:'Muse 群',schedule:'定时',bot:'别的 Bot',subagent:'子任务',station:'数据站',none:'没有条子（旧版客户端）'};
const money=micros=>'¥'+(micros/1e6).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const whole=micros=>'¥'+(micros/1e6).toLocaleString('en-US',{maximumFractionDigits:0});
const dayText=day=>`${Number(day.slice(5,7))}月${Number(day.slice(8,10))}日`;
const pad=n=>String(n).padStart(2,'0');
const clean=s=>String(s??'').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,60);

/**
 * @param {number|null|undefined} t Epoch milliseconds.
 * @returns {string} Beijing time as `11月25日 13:45`, or `没有记录` when absent.
 */
export function beijing(t){
 if(typeof t!=='number')return '没有记录';
 const d=new Date(t+8*3600e3);
 return `${d.getUTCMonth()+1}月${d.getUTCDate()}日 ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/**
 * @param {{supplier:string,supplier_account?:string|null,route?:string|null}} line Supplier line (aliases only).
 * @returns {string} Short label such as `deepseek/official-a（deepseek-official）`.
 */
export function lineLabel(line){
 const account=line.supplier_account?`/${clean(line.supplier_account)}`:'';
 const route=line.route?`（${clean(line.route)}）`:'';
 return clean(line.supplier)+account+route;
}

function impactLine(impact){
 if(!impact)return '影响：这次没查到。';
 const models=impact.models.length?`；模型：${impact.models.map(clean).join('、')}`:'';
 return `影响（近 24 小时用过这条线）：${impact.calls} 次调用、${impact.payers} 人、${impact.bots} 个 Bot、${impact.tasks} 个任务${models}。`;
}

function actionLines(reason,{topupUrl,fallbacks}){
 if(reason==='rate_limited')return [];
 const fallback=fallbacks&&fallbacks.length?`备用线路：${fallbacks.map(clean).join('、')}。`:'备用线路：没有配置。';
 return [
  '还能撑多久：没有余额数据，算不出来。',
  `充值页面：${topupUrl?clean(topupUrl):'没有配置'}。`,
  `${fallback}要你点头才换；监控不会自己充值，也不会自己换线路。`,
 ];
}

function body(n,context){
 return [
  `线路：${lineLabel(n.line)}`,
  `原因：${REASONS[n.reason]}`,
  `开始：${beijing(n.startedAt)}；最近一次成功：${n.lastSuccessAt==null?'近期没有成功记录':beijing(n.lastSuccessAt)}；被拒 ${n.refusals} 次。`,
  impactLine(context.impact),
  ...actionLines(n.reason,context),
 ];
}

function spendText(n){
 const sources=n.channels.map(ch=>`${CHANNEL_NAMES[ch.channel]??clean(ch.channel)} ${money(ch.micros)}（${ch.calls} 次）`).join('；');
 return [
  `【花费监控】${dayText(n.day)}没弹审批卡就花掉的钱，合计已超过 ${whole(n.limitMicros*n.step)}`,
  `合计至少 ${money(n.totalMicros)}，共 ${n.calls} 次调用、${n.payers} 人；单笔都在 ${whole(n.cardMicros)} 以下，所以没有弹卡。`,
  `来源：${sources}。`,
  `最多的一位花了 ${money(n.topPayerMicros)}；最大一笔 ${money(n.maxMicros)}。`,
  ...(n.unknown>0?[`另有 ${n.unknown} 次调用没有价格或用量，没算进去，实际可能更多。`]:[]),
  '这只是提醒：监控不会停活，也不会拦截。要不要拦、怎么拦，等你说。',
 ].join('\n');
}

/**
 * Turn a monitor notice into the message the owner receives.
 * @param {Record<string,any>} notice A notice from `monitor.check`.
 * @param {{impact?:{calls:number,payers:number,bots:number,tasks:number,models:string[]}|null,topupUrl?:string|null,fallbacks?:string[]}} [context] Counts from the ledger and the owner's configured top-up page and fallback lines; missing means the text says so.
 * @returns {string} Message text.
 */
export function renderNotice(notice,context={}){
 const label=notice.line?lineLabel(notice.line):'';
 switch(notice.type){
  case 'open':
   return [notice.reason==='rate_limited'?`【花费监控】${label} 在限流`:`【花费监控】${label} 被拒`,...body(notice,context)].join('\n');
  case 'changed':
   return [`【花费监控】${label} 原因变了`,...body(notice,context)].join('\n');
  case 'worse':
   return [`【花费监控】${label} 变严重，已经被拒 ${notice.refusals} 次`,...body(notice,context)].join('\n');
  case 'recovered':
   return `【花费监控】${label} 恢复：连续 5 分钟全部成功。这次从 ${beijing(notice.startedAt)} 到 ${beijing(notice.recoveredAt)}，被拒 ${notice.refusals} 次。`;
  case 'no_data':
   return [
    `【花费监控】${label} 没有数据`,
    `平时有量，已经 ${Math.round(notice.gapMs/60e3)} 分钟一行都没有，最后一行在 ${beijing(notice.since)}。网关、推送或这条线可能断了。`,
   ].join('\n');
  case 'no_data_all':
   return [
    '【花费监控】整本账没有数据',
    `${notice.lines.length} 条平时有量的线路都停了 ${Math.round(notice.gapMs/60e3)} 分钟以上：${notice.lines.map(lineLabel).join('、')}。网关或推送可能断了。`,
   ].join('\n');
  case 'no_data_recovered':
   return `【花费监控】${label} 又有数据了（${beijing(notice.recoveredAt)}）。`;
  case 'spend_over':
   return spendText(notice);
  case 'no_data_all_recovered':
   return `【花费监控】账本又有数据了（${beijing(notice.recoveredAt)}）。`;
  default:
   return `【花费监控】未知通知类型 ${clean(notice.type)}`;
 }
}
