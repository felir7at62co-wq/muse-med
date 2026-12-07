/** The 服务器状态 page body: tiles, services, upstream errors, health events and the transcription chart. Carries no script. */
import {escape,number,percent,time,clock} from '../html.mjs';

const WORD={ok:'正常',warn:'留意',bad:'不对',off:'读不到'};
const HOUR=3600000;
const hourLabel=ms=>new Date(ms+8*HOUR).getUTCHours()+'时';
const empty='<div class="row" style="grid-template-columns:1fr"><span class="note">没有记录</span></div>';
const anchorOf=value=>/^#[\w-]{1,40}$/.test(String(value))?value:'#top';

/** Styles this page needs beyond the shared console stylesheet. */
export const SERVER_CSS=`.ban{display:flex;gap:10px;align-items:flex-start;padding:14px 16px}
.ban ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px}
.ban .dot{margin-top:5px;justify-self:auto;flex:none}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:1px;background:var(--line);border:1px solid var(--line);border-radius:16px;overflow:hidden}
.tl{display:flex;align-items:center;gap:6px}.tl .dot{justify-self:auto;flex:none}
.hl{grid-template-columns:16px 110px 150px minmax(200px,1fr);min-width:560px}
.fl{grid-template-columns:16px minmax(180px,1fr) 80px;min-width:320px}
.pair .col{gap:2px}.pair .bv{width:44%;max-width:12px}.bv.b{background:var(--green)}
.leg{display:flex;gap:14px;font-size:12px;color:var(--ink2)}.leg i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px;background:var(--accent)}.leg i.b{background:var(--green)}`;

const dot=state=>`<span class="dot ${escape(state)}" role="img" aria-label="${escape(WORD[state]??state)}"></span>`;

function chart(hours){
 const max=Math.max(...hours.map(h=>Math.max(h.claimed,h.published)),0);
 const top=max>0?Math.max(4,Math.ceil(max/4)*4):4;
 const bars=hours.map(h=>{
  const label=`${hourLabel(h.hourStart)} 领 ${h.claimed} · 上架 ${h.published}`;
  return `<span class="col" title="${escape(label)}" role="img" aria-label="${escape(label)}"><span class="bv" style="height:${(h.claimed/top*100).toFixed(1)}%"></span><span class="bv b" style="height:${(h.published/top*100).toFixed(1)}%"></span></span>`;
 }).join('');
 const xs=hours.map((h,index)=>`<span>${index%4===0||index===hours.length-1?escape(hourLabel(h.hourStart)):''}</span>`).join('');
 return `<div class="card chart pair"><div class="leg"><span><i></i>领剧</span><span><i class="b"></i>上架</span></div><div class="plot"><div class="yax" aria-hidden="true"><span style="bottom:0%">0</span><span style="bottom:50%">${top/2}</span><span style="bottom:100%">${top}</span></div>
<div class="area"><span class="grid base" style="bottom:0%"></span><span class="grid" style="bottom:50%"></span><span class="grid" style="bottom:100%"></span><div class="bars">${bars}</div></div></div>
<div class="xax" aria-hidden="true">${xs}</div></div>`;
}

/**
 * Render the server status body.
 * @param {ReturnType<typeof import('../patrol.mjs').evaluate>} data Evaluator result; `data.at` is the read time in milliseconds.
 * @returns {string} Page body HTML with every dynamic value escaped.
 */
export function serverBody(data){
 const problems=data.problems??[];
 const banner=problems.length
  ?`<div class="card ban" role="status">${dot('bad')}<div><b>${problems.length} 处要看</b><ul>${problems.map(p=>`<li><a href="${escape(anchorOf(p.anchor))}">${escape(p.text)}</a></li>`).join('')}</ul></div></div>`
  :`<div class="card ban" role="status">${dot('ok')}<b>全部正常</b></div>`;
 const tiles=(data.tiles??[]).map(tile=>`<a class="stat" href="${escape(anchorOf(tile.anchor))}"><span class="sl tl">${dot(tile.state)}${escape(tile.label)} · ${escape(WORD[tile.state]??tile.state)}</span><span class="sv">${escape(tile.value)}</span>${tile.sub?`<span class="sl">${escape(tile.sub)}</span>`:''}</a>`).join('');
 const services=(data.services??[]).map(item=>`<div class="row svc">${dot(item.level)}<span class="two"><b>${escape(item.unit)}</b><span>${escape(item.note||item.state)}</span></span><span class="tm">${escape(item.since??'—')}</span><span class="num off">${number(item.restarts)}</span><span class="num off">${item.memoryMB===null||item.memoryMB===undefined?'—':escape(Math.round(item.memoryMB)+' MB')}</span></div>`);
 const failed=(data.failed??[]).map(item=>`<div class="row fl">${dot(item.old?'off':'bad')}<span class="mono">${escape(item.unit)}</span><span class="num off">${item.old?'旧的':'起不来'}</span></div>`);
 const upstream=(data.upstream??[]).map(item=>`<div class="row rt">${dot(item.state)}<span class="two"><b>${escape(item.name)}</b><span>${item.kind==='route'?'最近两小时':'24 小时 · '+number(item.requests)+' 次'}</span></span><span class="num${item.s402?' bad':' off'}">${number(item.s402)}</span><span class="num off">${number(item.s429)}</span><span class="num off">${number(item.s5xx)}</span><span class="num${item.state==='ok'?' off':' '+escape(item.state)}">${item.rate===null?'—':percent(item.failed,item.requests)}</span></div>`);
 const health=(data.health??[]).slice().reverse().map(item=>{
  const state=item.level==='info'?'off':item.level;
  return `<div class="row hl">${dot(state)}<span class="tm">${item.at?escape(time(item.at)):'—'}</span><span class="mono">${escape(item.event||'—')}</span><span>${escape(item.text)}</span></div>`;
 });
 const hours=data.transcription?.hours??[];
 return `<div class="head" id="top"><h1>服务器状态</h1><span class="tag">更新于 ${escape(data.at?clock(data.at):'—')}</span></div>
${banner}
<div class="tiles">${tiles}</div>
<div id="services"><p class="st">服务</p><div class="card"><div class="tw"><div class="row svc th"><span></span><span>服务</span><span>启动于</span><span style="text-align:right" title="systemd 在服务退出后自动拉起的次数；发版和手动重启不算">自动重启</span><span style="text-align:right">内存</span></div>${services.length?services.join(''):empty}</div>${failed.length?`<div class="tw">${failed.join('')}</div>`:''}</div></div>
<div id="upstream"><p class="st">上游出错</p><div class="card"><div class="tw"><div class="row rt th"><span></span><span>线路</span><span style="text-align:right">402</span><span style="text-align:right">429</span><span style="text-align:right">5xx</span><span style="text-align:right">失败率</span></div>${upstream.length?upstream.join(''):empty}</div></div></div>
<div id="health"><p class="st">中央 Muse 体检</p><div class="card"><div class="tw"><div class="row hl th"><span></span><span>时间</span><span>事件</span><span>说明</span></div>${health.length?health.join(''):empty}</div></div></div>
<div id="transcription"><p class="st">转写</p>${chart(hours)}</div>`;
}
