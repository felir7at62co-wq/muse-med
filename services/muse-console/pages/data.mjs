/**
 * The data board (数据榜, mockup 第九版 data.html) read from the data station with the viewer's own sign-in: 榜单 under
 * the shared filter bar (大类 · 平台 · 榜单 · 日期, from the station's options), with the 7-day rank trend and an opened
 * row's last 30 days, and 放进储备 on a drama we have no script of (the 储备栏 is a page of its own, pages/reserve.mjs);
 * 设置 for administrators. No script: views, filters and the open row are links (the title's link covers its row, so
 * the row can hold the link to our script); 放进储备, 自选 dates, search and settings are forms.
 */
import {escape,number,compactCount as big,pageQuery as query,time,seg,icon,pager} from '../html.mjs';
import {BOARD_PRESETS,COLLECTED_PRESETS,PRESET_LABELS,presetRange,shiftRange,rangeText} from '../rank-choice.mjs';
import {ADX_CSS,ADX_REASONS,adxConnectorCard} from './adx-connector.mjs';
import {adxTopicCells,adxTopicCoverage,adxTopicDetail,fanqieTopicDetail} from './adx-topics.mjs';
import {SHORTDRAMAS_BOARDS,creatorEntry,creatorRevision} from '../shortdramas.mjs';
import {SHORTDRAMAS_CSS,shortdramasConnectorCard} from './shortdramas-connector.mjs';

/** Extra classes for these pages. */
export const DATA_CSS=`.dy{display:flex;flex-direction:column;gap:4px;margin-top:10px}.dyh{display:flex;align-items:baseline;gap:8px;font-size:12px}.dyh b{font-weight:600}.dy svg{display:block;width:100%;height:56px;color:var(--accent)}.dy rect{fill:currentColor;opacity:.85}.dyx{display:flex;justify-content:space-between;font-size:11px;color:var(--ink2)}
.cq{container-type:inline-size}.xpw{position:sticky;left:0;width:100cqw;border-top:.5px solid var(--line)}
.xp{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:20px;padding:12px 16px 16px}
.ch{position:relative;padding-left:30px;color:var(--accent)}.ch svg{display:block;width:100%;height:100px}.ch .y0,.ch .y1{position:absolute;left:0;font-size:11px;color:var(--ink2);font-variant-numeric:tabular-nums}.ch .y0{top:-4px}.ch .y1{top:86px}
.ch .xs{display:flex;justify-content:space-between;font-size:11px;color:var(--ink2);margin-top:4px;font-variant-numeric:tabular-nums}
.kv{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;align-content:start;font-size:12px}.kv>span:nth-child(odd){color:var(--ink2)}.kv>span:nth-child(even){font-variant-numeric:tabular-nums;min-width:0;overflow-wrap:anywhere}
.rk1{color:var(--accent);font-weight:600}.date{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-variant-numeric:tabular-nums;white-space:nowrap}
.ib{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:50%;background:var(--hover);color:var(--ink);text-decoration:none}.ib.off{opacity:.35;pointer-events:none}
.chips{display:flex;gap:6px;flex-wrap:wrap}.chips a{display:inline-flex;align-items:center;height:30px;padding:0 12px;border-radius:999px;background:var(--hover);color:var(--ink2);font-size:12px;text-decoration:none;white-space:nowrap}
.chips a[aria-current=page]{background:var(--thumb);box-shadow:var(--thumb-shadow);color:var(--ink);font-weight:500}
.pgc{display:flex;flex-direction:column;gap:3px;min-width:0}.pgc .track{max-width:140px}.pgc .note{font-size:11px}.pgc a{color:inherit;text-decoration:none}.pgc a:hover .sd{text-decoration:underline}
.col5{grid-template-columns:16px minmax(160px,1.4fr) 140px 130px 110px;min-width:640px}.col5 form{display:inline}
.sd.failed i{background:var(--danger)}.sd.failed{color:var(--danger)}.sd.queued i{background:var(--amber)}
.hov:hover{background:var(--hover)}.row.hov{position:relative}.row.hov a.open{color:inherit;text-decoration:none}.row.hov a.open::after{content:'';position:absolute;inset:0}.row.hov a.open:focus-visible{outline:none}.row.hov:has(a.open:focus-visible){outline:2px solid var(--accent);outline-offset:-2px}.row.hov a.t,.row.hov form{position:relative;z-index:1}
.btn.sm{height:28px;padding:0 12px;font-size:12px}.btn.ghost{background:none;color:var(--ink2);padding:0 10px}.btn.dark{background:var(--ink);color:var(--main)}
.qf2{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:12px 16px}.qf2 select{height:32px}
.notice{margin:0;padding:8px 12px;border-radius:10px;background:color-mix(in srgb,var(--amber) 14%,transparent);color:var(--ink);font-size:12px}
.stats.s3{grid-template-columns:1.6fr 1fr 1fr}
.dirs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;background:var(--line);border:1px solid var(--line);border-radius:16px;overflow:hidden}
.dt{display:flex;flex-direction:column;gap:8px;padding:12px 14px 10px;background:var(--card);color:inherit;text-decoration:none;min-width:0}
.dt:hover{background:color-mix(in srgb,var(--card) 93%,var(--ink))}
.dt[aria-current=page]{background:color-mix(in srgb,var(--accent) 10%,var(--card))}
.dt .l1{display:flex;align-items:baseline;gap:8px;min-width:0}.dt b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dt .n{font-size:12px;color:var(--ink2);margin-left:auto;white-space:nowrap}
.dt .l2{display:flex;align-items:flex-end;gap:8px;min-width:0}
.dt .v{font-size:18px;line-height:22px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:-.01em;white-space:nowrap}
.dt .c{font-size:12px;font-variant-numeric:tabular-nums;padding-bottom:2px;white-space:nowrap}
.sp2{display:block;color:var(--accent);margin-left:auto;flex:0 1 auto;min-width:0}
.sc{position:relative;padding:12px 16px 8px}.sc svg{display:block;width:100%;height:auto;max-height:260px;overflow:visible}
.tp{grid-template-columns:minmax(120px,1fr) minmax(130px,.9fr) 90px 132px 76px 64px;min-width:700px;min-height:48px}
.wl2{display:flex;flex-direction:column;gap:6px;font-size:12px;min-width:0}.wl2 span{display:flex;align-items:center;gap:8px;min-width:0}.wl2 b{font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wl2 i{font-style:normal;color:var(--ink2);font-variant-numeric:tabular-nums;min-width:22px;text-align:right}
.clp{display:flex;flex-direction:column;gap:8px;padding:0 16px 16px}.clp .dyh{margin-top:6px}
.cl{display:grid;grid-template-columns:minmax(180px,1fr) 120px 84px 96px 40px;gap:12px;align-items:center;font-size:12px;padding:4px 0;border-top:.5px solid var(--line)}
.cl small.up{margin-left:6px}
.rd{display:flex;flex-direction:column;align-items:flex-end;gap:2px}.rd small{font-size:11px;font-weight:400;white-space:nowrap}.rd small.stale{color:var(--ink2)}
.hot{margin:0;padding:0 0 0 18px;display:flex;flex-direction:column;gap:6px;font-size:12px}.hot li{display:flex;gap:10px;justify-content:space-between}.hot li>span:first-child{min-width:0}.hot .note{white-space:nowrap}
.aud{margin:0;font-size:13px;line-height:20px}.old{font-size:11px;padding:0 6px;border-radius:4px;background:color-mix(in srgb,var(--amber) 16%,transparent);color:var(--amber)}
.st2{font-size:12px;color:var(--ink2);font-weight:500;margin:18px 0 6px 2px}
.acc{grid-template-columns:16px minmax(160px,1.4fr) 150px 130px minmax(190px,auto);min-width:720px}
.lvp{grid-template-columns:16px minmax(180px,1.6fr) 130px 130px 90px;min-width:600px}
.acc .bad,.lvp .bad,.bar2 .err{color:var(--danger)}.acts{display:flex;gap:6px;justify-content:flex-end;align-items:center;flex-wrap:wrap}.acts form{display:inline}
.acts details{position:relative}.acts summary{list-style:none}.acts summary::-webkit-details-marker{display:none}
.acts details[open]>form{position:absolute;right:0;top:32px;z-index:2;padding:6px;border-radius:12px;background:var(--card);box-shadow:var(--shadow);border:.5px solid var(--rim)}
.btn.danger{background:var(--danger);color:#fff}
.af{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1.4fr) minmax(0,1fr) auto;gap:8px;padding:12px 16px;border-top:.5px solid var(--line)}
.af input{min-width:0;height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.bar2{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 16px;border-top:.5px solid var(--line)}
.qr{margin:0;padding:0 16px 16px;display:flex;flex-direction:column;gap:6px;align-items:flex-start}
.qr[hidden]{display:none}.qr img{display:block;max-width:min(100%,360px);height:auto;border-radius:10px;border:.5px solid var(--line2);background:#fff}
.notice.bad{background:color-mix(in srgb,var(--danger) 12%,transparent)}
.rk{display:flex;flex-direction:column;gap:10px;padding:12px 16px}.rkr{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}.rkl{flex:none;width:32px;font-size:12px;color:var(--ink2)}
.seg span[aria-disabled]{display:inline-flex;align-items:center;height:28px;padding:0 12px;border-radius:999px;color:var(--ink2);font-size:12px;opacity:.45;white-space:nowrap}
.rkc{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-left:42px}.rkc input[type=date]{height:32px;padding:0 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}.rkc .err{color:var(--danger);font-size:12px}
.rks{display:flex;align-items:center;gap:8px;flex:1 1 240px;min-width:0;max-width:420px}.rks select{flex:1;min-width:0;padding:0 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.rke{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:24px 16px}.rke b{font-weight:500}.ttl{font-weight:600}
@media (max-width:760px){.rkl{width:100%}.rkc{padding-left:0}.xp{grid-template-columns:1fr}.stats.s3{grid-template-columns:1fr 1fr}.dirs{grid-template-columns:1fr 1fr}.af{grid-template-columns:1fr}}`;

const PLATFORMS=[['hongguo','红果'],['douyin','抖音'],['lvpaopao','绿泡泡'],['fanqie','番茄'],['qimao','七猫']];
/**
 * Script progress shared by the board and reserve pages.
 * @param {string} state Status class in DATA_CSS.
 * @param {string} label Progress text.
 * @returns {string} HTML with escaped state and label.
 */
export const dot=(state,label)=>`<span class="sd ${escape(state)}"><i></i>${escape(label)}</span>`;
const md=date=>date?Number(date.slice(5,7))+'-'+date.slice(8,10):'';

/** The views of the data board; 设置 only for administrators. */
const viewsSeg=(base,view,admin)=>seg([['board','榜单'],['topics','题材'],['shortdramas','创作者中心'],['adx','ADX 热力'],...admin?[['settings','设置']]:[]].map(([id,label])=>({label,on:view===id,href:id==='shortdramas'?creatorEntry(base):base+'/data'+query({view:id})})),'看法');

// Use only projected fields in the viewer's cached snapshot. No cross-source lookup or extra request.
function cachedWorkInfo(item){
 const id=typeof item.id==='string'&&/^[1-9]\d{0,39}$/.test(item.id)?'作品编号 '+item.id:'作品编号未提供';
 const firms=item.companies?.filter(Boolean).join('、');
 const summary=item.description?.trim();
 return `<details class="sdinfo"><summary>作品详情</summary><div class="note">${id}</div>${firms?`<div>出品方 · ${escape(firms)}</div>`:''}${summary?`<div>${escape(summary)}</div>`:''}</details>`;
}

/**
 * The creator centre's stored platform ranking, without contacting its source. When the station keeps the board's history,
 * a 采集日 can be chosen (`periods`, newest first; a new visit needs no `date`), and 变化 is each work's move since the
 * previous 采集日 (`previousRank`, null for a new or ambiguous work). A station without history keeps the source's own `changeAmount`.
 * @param {{base:string,admin:boolean,board:string,page:number,snapshot:object,periods?:{period:string}[]|null,date?:string|null}} data The
 * board, its page, the station's answer for it, the board's 采集日 and the one asked for.
 * @returns {string} The page body.
 */
export function shortdramasBoardBody({base,admin,board,page,snapshot,periods=null,date=null}){
 const source=SHORTDRAMAS_BOARDS.find(b=>b.id===board);
 const link=changes=>base+'/data'+query({view:'shortdramas',board,...changes});
 const tabs=seg(SHORTDRAMAS_BOARDS.map(item=>({label:item.label,on:item.id===board,href:link({board:item.id})})),'作品榜');
 const heading=`<div class="head"><h1>数据榜</h1>${viewsSeg(base,'shortdramas',admin)}</div><div class="bar">${tabs}</div>`;
 const shown=snapshot.state==='ok'&&typeof snapshot.period==='string'?snapshot.period:date;
 const latest=`<a class="btn sm" href="${escape(link({}))}">查看最新</a>`;
 const days=periods&&periods.length>1?`<form class="rks sdd" method="get" action="${escape(base+'/data')}"><input type="hidden" name="view" value="shortdramas"><input type="hidden" name="board" value="${escape(board)}"><span class="note">采集日</span><select name="date" aria-label="采集日">${periods.map((item,index)=>`<option value="${escape(item.period)}"${item.period===shown||!shown&&index===0?' selected':''}>${escape(md(item.period))}</option>`).join('')}</select><button class="btn dark sm" type="submit">看</button></form>`:'';
 if(snapshot.state!=='ok'){
  const text=({
   replaced:'这份榜单已更新，请从第一页重新查看。',
   'not-synced':date?'这个采集日没有这张榜':'该榜尚未同步',incompatible:'数据站版本不兼容，暂时无法查看',
   signin:'请重新登录 Muse 后查看',forbidden:'没有查看这张榜的权限',rate_limited:'读取过于频繁，请稍后再试',
   timeout:'数据站暂不可用，请稍后刷新',unavailable:'数据站暂不可用，请稍后刷新',unreachable:'数据站暂不可用，请稍后刷新',
  })[snapshot.state]??'数据站返回异常，请稍后刷新';
  return `<style>${DATA_CSS}.sdd{flex:none}</style>${heading}<div class="bar">${days}${latest}${snapshot.state==='replaced'&&date?`<a class="btn sm" href="${escape(link({date}))}">重新查看当天榜单</a>`:''}</div><div class="card">${noRow(text)}</div>`;
 }
 const observed=new Date(snapshot.observedAt).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
 const kept=typeof snapshot.period==='string',before=snapshot.previousPeriod??null;
 const change=item=>!kept?escape(item.changeAmount??'—'):before===null?'<span class="note">—</span>'
  :item.previousRankAmbiguous===true?'<span class="note">无法比较</span>'
  :move({isNew:item.previousRank===null,change:item.previousRank===null?0:item.previousRank-item.rank});
 const rows=snapshot.items.map(item=>`<div class="row sdrow"><span>${number(item.rank)}</span><span><b>${escape(item.title)}</b>${cachedWorkInfo(item)}</span><span class="two"><span>${escape(String(item.metricValue))}</span><span class="note">${escape(item.metricType||source.measure)}</span></span><span>${change(item)}</span></div>`).join('');
 const pages=Math.max(1,Math.ceil(snapshot.returned/25));
 return `<style>${DATA_CSS}.sdinfo{font-size:13px;line-height:1.6;overflow-wrap:anywhere;white-space:normal}.sdinfo summary{cursor:pointer;color:var(--ink2)}.sdrow:has(details[open]){height:auto;align-items:start}.sdrow{grid-template-columns:64px minmax(180px,1fr) 140px 120px;min-width:560px}.sdd{flex:none}</style>${heading}
<div class="bar">${days}${latest}<span class="note">短剧创作者中心 · ${escape(source.official)} · ${escape(source.measure)} · 共 ${number(snapshot.returned)} 条${kept?` · 采集日 ${escape(snapshot.period)}`:''} · 同步于 ${escape(observed)}（北京时间）</span>${snapshot.stale?'<span class="notice" role="status">快照已过期</span>':''}</div>
<p class="swipehint">左右滑动查看完整榜单</p><div class="card" id="list"><div class="tw" role="region" aria-label="创作者中心榜单，可左右滚动" tabindex="0"><div class="row sdrow th"><span>排名</span><span>作品</span><span>指标</span><span>变化${kept&&before?` <small class="note">比 ${escape(md(before))}</small>`:''}</span></div>${rows||noRow('这次同步没有作品')}</div>
${pager({page,pages,href:n=>link({page:n===1?null:n,date,...creatorRevision(snapshot)})})}</div>`;
}

/** ADX daily board, preserving its source, date and the two heat values as displayed by ADX. */
export function adxBoardBody({base,admin,board,rows,paging,q}){
 const latest=board.latest,reason=ADX_REASONS;
 const attempt=board.lastAttempt,shrunk=attempt?.status==='suspect'?`<p class="notice">最近一次采集疑似不全：只读到 ${number(attempt.detail?.total)} 条，上次完整榜单 ${number(attempt.detail?.previousTotal)} 条，没有替换，仍显示上次完整榜单</p>`:'';
 const state=shrunk||(attempt?.status==='failed'?`<p class="notice">最近一次采集失败：${escape(reason[attempt.reason]??'采集未完成')}，${latest?'显示上次完整数据':'尚无完整数据'}</p>`:'');
 const pending=!board.configured?'<p class="notice">采集端尚未配置；已有数据会保留显示</p>':'';
 const link=page=>base+'/data'+query({view:'adx',q,page:page>1?page:null});
 const list=rows.map(item=>`<div class="row adxrow"><span>${number(item.rank)}</span><span><strong>${escape(item.title)}</strong>${item.tags?.length?`<span class="note">${escape(item.tags.join(' · '))}</span>`:''}</span><span>${escape(item.sourceMetrics.consumeNum??'—')}</span><span>${escape(item.sourceMetrics.totalConsumeNum??'—')}</span></div>`).join('');
 const cards=rows.map(item=>`<article class="adxcard"><div><span class="note">${number(item.rank)}</span><strong>${escape(item.title)}</strong></div>${item.tags?.length?`<p class="note">${escape(item.tags.join(' · '))}</p>`:''}<dl><div><dt>热力值</dt><dd>${escape(item.sourceMetrics.consumeNum??'—')}</dd></div><div><dt>累计热力值</dt><dd>${escape(item.sourceMetrics.totalConsumeNum??'—')}</dd></div></dl></article>`).join('');
 return `<style>${DATA_CSS}.adxsearch input{min-width:0;height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}.adxrow{grid-template-columns:64px minmax(240px,1fr) 120px 140px;min-width:610px}.adxrow>span:nth-child(2){display:flex;flex-direction:column;gap:4px;white-space:normal;overflow-wrap:anywhere}.adxmobile{display:none}@media(max-width:600px){.adxdesktop{display:none}.adxmobile{display:block}.adxcard{padding:14px 16px;border-bottom:.5px solid var(--line)}.adxcard>div{display:flex;gap:12px;align-items:baseline}.adxcard strong{overflow-wrap:anywhere}.adxcard p{margin:4px 0 0 22px}.adxcard dl{display:flex;gap:28px;margin:12px 0 0 22px}.adxcard dt{color:var(--ink2);font-size:12px}.adxcard dd{margin:3px 0 0;font-variant-numeric:tabular-nums}}</style><div class="head"><h1>数据榜</h1>${viewsSeg(base,'adx',admin)}</div>
<div class="card"><div class="bar2"><div><b>ADX 短剧热力榜</b><div class="note">日榜 · 热力值来自 ADX，不代表播放量或金额</div></div><span class="sp"></span><a class="btn" href="https://adxray-app.dataeye.com/rank/playlet-popularity" target="_blank" rel="noopener noreferrer">查看来源</a></div>
${pending}${state}${latest?`<div class="bar2"><span class="note">榜单 ${escape(latest.boardDate)} · 更新于 ${escape(time(Date.parse(latest.observedAt)))} · 共 ${number(latest.coverage.total)} 部，读取 ${number(latest.coverage.pagesRead)} 页</span></div>
<form class="qf2 adxsearch" method="get" action="${escape(base+'/data')}"><input type="hidden" name="view" value="adx"><input name="q" value="${escape(q)}" maxlength="200" placeholder="搜索剧名或标签" aria-label="搜索 ADX 作品或标签"><button class="btn" type="submit">搜索</button></form>
<div class="adxdesktop tw" id="list"><div class="row adxrow th"><span>排名</span><span>剧名 / 标签</span><span>热力值</span><span>累计热力值</span></div>${list||'<div class="row">没有找到作品</div>'}</div><div class="adxmobile">${cards||'<div class="row">没有找到作品</div>'}</div>${pager({page:paging.number,pages:paging.pages,href:link,anchor:''})}`:'<div class="row">还没有 ADX 榜单，连接采集端后显示实际读取的数据。</div>'}</div>`;
}

// A rank line over the last collected days (up to 7, oldest first); a day without a rank breaks the line.
const spark=ranks=>{
 const label=`近 ${ranks.length} 天名次 `+ranks.map(rank=>rank??'无').join('、'),known=ranks.filter(rank=>rank!==null);
 if(known.length<2)return `<svg class="spark" width="84" height="24" role="img" aria-label="${escape(label)}"></svg>`;
 const low=Math.min(...known),high=Math.max(...known),span=Math.max(1,high-low),step=ranks.length>1?80/(ranks.length-1):0;
 const runs=[];let run=[];
 ranks.forEach((rank,index)=>{if(rank===null){if(run.length)runs.push(run);run=[];return;}run.push((2+index*step).toFixed(1)+','+(2+(rank-low)/span*20).toFixed(1));});
 if(run.length)runs.push(run);
 return `<svg class="spark" width="84" height="24" viewBox="0 0 84 24" role="img" aria-label="${escape(label)}">${runs.filter(points=>points.length>1).map(points=>`<polyline points="${points.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"></polyline>`).join('')}</svg>`;
};
// The opened row's ranks over its days (oldest first), with the first, middle and last date under it.
function chart(days){
 const ranks=days.map(day=>day.rank),known=ranks.filter(value=>value!==null);
 if(!known.length)return '<p class="note">这段时间没有名次</p>';
 const low=Math.min(...known),high=Math.max(low+4,...known),w=300,h=100,x=index=>days.length>1?index*w/(days.length-1):w/2,y=rank=>4+(rank-low)/(high-low)*(h-8);
 const runs=[];let run=[];ranks.forEach((rank,index)=>{if(rank===null){if(run.length)runs.push(run);run=[];return;}run.push(x(index).toFixed(1)+','+y(rank).toFixed(1));});if(run.length)runs.push(run);
 return `<div class="ch"><span class="y0">#${number(low)}</span><span class="y1">#${number(high)}</span><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="近 ${days.length} 天名次"><line x1="0" x2="${w}" y1="4" y2="4" stroke="var(--line)" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/><line x1="0" x2="${w}" y1="${h-4}" y2="${h-4}" stroke="var(--line2)" vector-effect="non-scaling-stroke"/>
${runs.map(points=>points.length>1?`<polyline points="${points.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`:`<circle cx="${points[0].split(',')[0]}" cy="${points[0].split(',')[1]}" r="2.5" fill="currentColor"/>`).join('')}</svg><span class="xs"><span>${md(days[0].date)}</span><span>${md(days[Math.floor(days.length/2)].date)}</span><span>${md(days.at(-1).date)}</span></span></div>`;
}
// 抖音逐日: each day's gain of the drama's Douyin topic as bars, with the latest total and the topic's name. A day without a
// reading is a gap, never a zero.
function douyinChart({topic,points}){
 const gains=points.map(point=>Number.isFinite(point.gain)?Math.max(0,point.gain):null),known=gains.filter(value=>value!==null);
 const last=[...points].reverse().find(point=>Number.isFinite(point.viewCount));
 const head=`<div class="dyh"><b>抖音</b>${topic?`<span class="note">#${escape(topic)}</span>`:''}<span class="sp"></span>${last?`<span>${big(last.viewCount)}</span>`:''}</div>`;
 if(!known.length)return `<div class="dy">${head}<p class="note">还没有逐日读数</p></div>`;
 const top=Math.max(...known)||1,w=300,h=56,bw=w/points.length;
 const bars=gains.map((gain,index)=>gain===null?'':`<rect x="${(index*bw+bw*.15).toFixed(1)}" y="${(h-gain/top*(h-2)).toFixed(1)}" width="${(bw*.7).toFixed(1)}" height="${(gain/top*(h-2)).toFixed(1)}" rx="1"><title>${escape(points[index].day)} +${number(gain)}</title></rect>`).join('');
 const lastGain=[...points].reverse().find(point=>Number.isFinite(point.gain));
 return `<div class="dy">${head}<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="近 ${points.length} 天抖音日增">${bars}</svg><div class="dyx"><span>${escape(points[0].day.slice(5))}</span>${lastGain?`<span class="up">最近一天 +${big(lastGain.gain)}</span>`:''}<span>${escape(points.at(-1).day.slice(5))}</span></div></div>`;
}
// Beijing month-day of an ISO time.
const mmdd=iso=>{const ms=Date.parse(iso??'');return Number.isFinite(ms)?new Date(ms+8*3_600_000).toISOString().slice(5,10):'';};
const CLIPS_SHOWN=10,COMMENTS_SHOWN=8;
/**
 * 抖音切片 under the drama's Douyin curve: its clips by likes (title, author, publish day, likes with what they gained since
 * the oldest reading, comments, shares, a link out), the hottest comments (text only, nobody's name) and 「观众在说」, the
 * note a Bot wrote, marked 已过期 when newer comments came in since.
 * @param {{collectedAt:string|null,note:string|null,clips:object[],comments:object[],audience:object|null}} clips The station's `DramaClips`.
 * @returns {string} HTML.
 */
function clipsPanel({collectedAt,note,clips,comments,audience}){
 const likes=clip=>clip.latest?.likes??-1;
 const sorted=[...clips].sort((a,b)=>likes(b)-likes(a));
 const gained=clip=>{const first=clip.history?.at(-1)?.likes,last=clip.latest?.likes;return Number.isFinite(first)&&Number.isFinite(last)&&(clip.history?.length??0)>1&&last>first?`<small class="up">+${big(last-first)}</small>`:'';};
 const count=(label,value)=>`<span class="tm">${label} ${value===null||value===undefined?'—':big(value)}</span>`;
 const rows=sorted.slice(0,CLIPS_SHOWN).map(clip=>`<div class="cl"><span class="two"><b title="${escape(clip.title)}">${escape(clip.title||'（无标题）')}</b><span class="note">${escape(['@'+clip.authorName,mmdd(clip.publishedAt)].filter(item=>item&&item!=='@').join(' · '))}</span></span>
<span class="tm">赞 ${clip.latest?.likes===null||clip.latest?.likes===undefined?'—':big(clip.latest.likes)}${gained(clip)}</span>${count('评',clip.latest?.comments)}${count('分享',clip.latest?.shares)}
<span>${/^https:\/\//.test(clip.url??'')?`<a class="t" href="${escape(clip.url)}" target="_blank" rel="noopener noreferrer">打开</a>`:''}</span></div>`).join('');
 const hot=comments.slice(0,COMMENTS_SHOWN).map(comment=>`<li><span>${escape(comment.text)}</span><span class="note">赞 ${comment.likes===null?'—':big(comment.likes)}${comment.postedAt?' · '+escape(mmdd(comment.postedAt)):''}</span></li>`).join('');
 const said=audience?`<div class="dyh"><b>观众在说</b>${audience.stale?'<span class="old">已过期</span>':''}<span class="note">${escape(audience.writtenBy??'')}${audience.writtenAt?' · '+escape(mmdd(audience.writtenAt)):''}</span></div><p class="aud">${escape(audience.text)}</p>`:'';
 return `<div class="clp"><div class="dyh"><b>抖音切片</b><span class="note">${number(clips.length)} 条${collectedAt?' · '+escape(time(Date.parse(collectedAt)).slice(0,11)):''}</span></div>
${rows||`<p class="note">${escape(note??'还没有认出切片')}</p>`}${clips.length>CLIPS_SHOWN?`<p class="note">只列点赞最多的 ${CLIPS_SHOWN} 条</p>`:''}
${hot?`<div class="dyh"><b>热评</b><span class="note">${number(comments.length)} 条</span></div><ol class="hot">${hot}</ol>`:''}${said}</div>`;
}
const move=row=>row.isNew?'<span class="fresh">新上榜</span>':row.change>0?`<span class="up">↑ ${number(row.change)}</span>`:row.change<0?`<span class="down">↓ ${number(-row.change)}</span>`:'<span class="note">—</span>';

/**
 * 「我们」: the script library's copy of a drama; without one, whether the drama is in the 储备栏, or the button that puts
 * it there.
 * @param {{id:string,workId:string|null,title:string,category:string|null,script:{id:number,state:string,episodes:number,total:number|null}|null}} row Table row.
 * @param {{base:string,platform:string,reserve:{has:(row:object)=>boolean,add:{csrf:string,back:string}|null}|null}} ctx Links, the 数据榜 platform and what the page knows of the 储备栏.
 * @returns {string} HTML.
 */
function oursCell(row,{base,platform,reserve}){
 const script=row.script;
 if(!script){
  if(reserve?.has(row))return `<a class="t" href="${escape(base+'/reserve'+query(row.workId?{work:row.workId}:{q:row.title.slice(0,50)}))}">${dot('queued','在储备')}</a>`;
  if(!reserve?.add)return dot('none','没有');
  const fields={csrf:reserve.add.csrf,work:row.workId??'',platform,title:row.title,category:row.category??'',back:reserve.add.back+'#w-'+encodeURIComponent(row.id)};
  return `<form method="post" action="${escape(base+'/reserve/add')}">${Object.entries(fields).map(([name,value])=>`<input type="hidden" name="${name}" value="${escape(value)}">`).join('')}<button class="btn sm" type="submit" aria-label="${escape(`把《${row.title}》放进储备`)}">放进储备</button></form>`;
 }
 const label=script.state==='final'?'有剧本':`转写中 ${number(script.episodes)}${script.total?'/'+number(script.total):''}`,cell=dot(script.state==='final'?'have':'running',label);
 return `<a class="t" href="${escape(base+'/scripts/'+script.id)}">${cell}</a>`;
}

/**
 * What every 数据榜 page shows while the data station does not answer (it runs as its own process and restarts on its own).
 * @returns {string} Page body.
 */
export function stationDownBody(){
 return `<style>${DATA_CSS}</style><div class="head"><h1>数据榜</h1></div>
<p class="notice" role="status">数据站后台在重启，稍后刷新</p>`;
}

// Past this many lists (番茄 has dozens), the lists are a menu, as on the station's page.
const LIST_CHIPS_MAX=16;

// The 数据榜 filter bar, drawn from the station's options like its web page and the desktop: 大类 · 平台 · 榜单 · 日期.
function rankBar({base,options,choice,shown,today,link}){
 const {platform,category,list,lists,board,preset,range,problem}=choice;
 const categories=[{id:null,label:'全部',hint:null},...options.categories].map(item=>platform.categories
  ?`<a href="${escape(link({category:item.id}))}"${category===item.id?' aria-current="page"':''}${item.hint?` title="${escape(item.hint)}"`:''}>${escape(item.label)}</a>`
  :`<span aria-disabled="true">${escape(item.label)}</span>`).join('');
 const platforms=seg(options.platforms.map(item=>({label:escape(item.label),on:item.id===platform.id,
  href:link({platform:item.id,category:item.categories?category:null,list:null,sort:null,q:null})})),'平台筛选');
 // The menu keeps what a chip's link keeps: everything but the list and its order.
 const listKeep=Object.entries({platform:platform.id,category,from:range?.from,to:range?.to,q:choice.q}).filter(([,value])=>value);
 const listPicker=lists.length>LIST_CHIPS_MAX
  ?`<form class="rks" method="get" action="${escape(base+'/data')}">${listKeep.map(([key,value])=>`<input type="hidden" name="${key}" value="${escape(value)}">`).join('')}<select name="list" aria-label="榜单筛选">${lists.map(item=>`<option value="${escape(item.id)}"${item.id===list.id?' selected':''}>${escape(item.label)}</option>`).join('')}</select><button class="btn dark sm" type="submit">看</button></form>`
  :`<div class="chips" role="group" aria-label="榜单筛选">${lists.map(item=>`<a href="${escape(link({list:item.id,sort:null}))}"${item.id===list.id?' aria-current="page"':''}>${escape(item.label)}</a>`).join('')}</div>`;
 const presets=(board?BOARD_PRESETS:COLLECTED_PRESETS).map(name=>{
  const href=name==='latest'||name==='all'?link({from:null,to:null}):name==='custom'?link({...shown??{from:today,to:today},custom:'1'}):link(presetRange(name,today));
  return `<a href="${escape(href)}"${preset===name?' aria-current="page"':''}>${PRESET_LABELS[name]}</a>`;
 }).join('');
 const earlier=shown?shiftRange(shown,-1):null,later=shown?shiftRange(shown,1):null,canLater=!!later&&later.to<=today;
 const arrow=(to,label,path)=>`<a class="ib${to?'':' off'}" href="${escape(to?link({from:to.from,to:to.to}):'#')}" aria-label="${label}"${to?'':' aria-disabled="true"'}>${icon(path)}</a>`;
 const label=shown?preset==='latest'?`最新采集日 ${shown.from}`:rangeText(shown):board?'—':'不限收录日期';
 const keep=Object.entries({platform:platform.id,category,list:list.id,sort:choice.sort==='heat'?null:choice.sort,q:choice.q}).filter(([,value])=>value);
 const custom=preset==='custom'?`<form class="rkc" method="get" action="${escape(base+'/data')}">${keep.map(([key,value])=>`<input type="hidden" name="${key}" value="${escape(value)}">`).join('')}<input type="hidden" name="custom" value="1">
<input type="date" name="from" value="${escape(range?.from??shown?.from??today)}" max="${escape(today)}" aria-label="开始日期" required><span class="note">至</span><input type="date" name="to" value="${escape(range?.to??shown?.to??today)}" max="${escape(today)}" aria-label="结束日期" required><button class="btn dark sm" type="submit">好</button>${problem?`<span class="err" role="alert">${escape(problem)}</span>`:''}</form>`:'';
 return `<div class="card rk" data-rank-bar><div class="rkr"><span class="rkl">大类</span><div class="seg" role="group" aria-label="大类筛选">${categories}</div>${platform.categories?'':'<span class="note">这个平台没有大类</span>'}</div>
<div class="rkr"><span class="rkl">平台</span>${platforms}</div>
<div class="rkr"><span class="rkl">榜单</span>${listPicker}</div>
<div class="rkr"><span class="rkl">日期</span><div class="chips" role="group" aria-label="日期筛选">${presets}</div><span class="date">${arrow(earlier,'往前','<path d="M10 3.5 5.5 8l4.5 4.5"></path>')}<span data-rank-range>${escape(label)}</span>${arrow(canLater?later:null,'往后','<path d="M6 3.5l4.5 4.5L6 12.5"></path>')}</span></div>
${custom}</div>`;
}

const PAGE_SIZE=50;
const firstDay=iso=>{const ms=Date.parse(iso??'');return Number.isFinite(ms)?new Date(ms+8*3_600_000).toISOString().slice(0,10):'—';};
// A row whose title opens it in place; the link keeps the filters.
const opener=(row,open,link)=>`<a class="open" href="${escape(link({open:open===row.id?null:row.id,page:null})+'#w-'+encodeURIComponent(row.id))}" aria-expanded="${open===row.id}">${escape(row.title)}</a>`;
const rowLine=(row,columns,minWidth,cells,facts='')=>`<div class="row hov" id="w-${escape(row.id)}" style="grid-template-columns:${columns};min-width:${minWidth}px">${cells}</div>${facts}`;
const header=(columns,minWidth,cells)=>`<div class="row th" style="grid-template-columns:${columns};min-width:${minWidth}px">${cells.map(([text,right])=>`<span${right?' style="text-align:right"':''}>${escape(text)}</span>`).join('')}</div>`;
const noWorks=text=>`<div class="row" style="grid-template-columns:1fr"><span class="note">${escape(text)}</span></div>`;

// A board's opened row: its ranks over 30 days, its Douyin topic, its clips and its facts.
function boardFacts(row,detail,base){
 return `<div class="xpw"><div class="xp">${detail.days.length?chart(detail.days):'<p class="note">这段时间没有名次</p>'}${detail.douyin?douyinChart(detail.douyin):''}<div class="kv">${detail.metrics.slice(3).map(metric=>`<span>${escape(metric.label)}</span><span>${big(metric.value)}</span>`).join('')}<span>首次上榜</span><span>${escape(detail.first??'—')}</span><span>近 30 天上榜</span><span>${number(detail.onBoard)} 天</span><span>最高名次</span><span>${detail.best===null?'—':'#'+number(detail.best)}</span>${detail.topics?`<span>题材</span><span>${escape(detail.topics)}</span>`:''}${row.script?`<span>我们</span><span><a class="t" href="${escape(base+'/scripts/'+row.script.id)}">剧本 v${number(row.script.version)}</a></span>`:''}${detail.sourceUrl?`<span>原剧</span><span><a class="t" href="${escape(detail.sourceUrl)}" target="_blank" rel="noopener noreferrer">打开</a></span>`:''}</div></div>${detail.clips?clipsPanel(detail.clips):''}</div>`;
}
// A Douyin row's opened days: the topic's daily gain, and the posts seen in search when there were any.
function douyinFacts(row,detail){
 const searched=detail.days.filter(day=>day.posts!==null).at(-1);
 return `<div class="xpw"><div class="xp">${douyinChart({topic:row.topicName,points:detail.days.map(day=>({day:day.day,viewCount:day.views,gain:day.gain}))})}<div class="kv"><span>收录于</span><span>${escape(firstDay(row.firstCollectedAt))}</span>${searched?`<span>搜索看到</span><span>${escape(searched.day)} · ${number(searched.posts)} 条${searched.likes===null?'':' · 赞 '+big(searched.likes)}</span>`:''}${row.mixes?`<span>合集</span><span>${escape(row.mixes)}</span>`:''}</div></div></div>`;
}

function boardTable({rows,daily,open,detail,link,base,ours}){
 const labels=[...new Set(rows.flatMap(row=>row.metrics.map(metric=>metric.label)))].slice(0,3);
 const columns=daily?`44px minmax(200px,1.8fr) 116px repeat(${labels.length},92px) 70px 90px`:`52px minmax(200px,1.8fr) 116px 64px 64px 64px repeat(${labels.length},92px)`;
 const minWidth=(daily?44+220+116+70+90:52+220+116+192)+labels.length*92+16*(labels.length+6)+32;
 const head=header(columns,minWidth,[[daily?'名次':'排名',true],['作品'],['我们'],...daily?[]:[['上榜天数',true],['平均',true],['最高',true]],...labels.map(label=>[label,true]),...daily?[['变化'],['7 天']]:[]]);
 const lines=rows.map(row=>{
  const value=label=>row.metrics.find(metric=>metric.label===label)?.value;
  const cells=`<span class="num ${row.rank!==null&&row.rank<4?'rk1':'off'}">${row.rank===null?'—':number(row.rank)}</span><span class="two"><b>${opener(row,open,link)}</b><span>${escape(row.meta)}</span></span><span>${oursCell(row,ours)}</span>${daily?'':`<span class="num off">${number(row.daysOnBoard)}</span><span class="num off">${row.averageRank===null?'—':row.averageRank.toFixed(1)}</span><span class="num off">${row.bestRank===null?'—':number(row.bestRank)}</span>`}${labels.map(label=>`<span class="num">${big(value(label))}</span>`).join('')}${daily?`<span>${move(row)}</span>${spark(row.ranks)}`:''}`;
  return rowLine(row,columns,minWidth,cells,open===row.id&&detail?boardFacts(row,detail,base):'');
 }).join('');
 return head+(lines||noWorks('没有作品'));
}
function gainTable({rows,daily,open,detail,link,ours}){
 const columns='44px minmax(200px,1.8fr) 116px 100px 100px 80px',minWidth=44+220+116+100+100+80+16*6+32;
 const head=header(columns,minWidth,[['名次',true],['作品'],['我们'],[daily?'日增':'日增合计',true],['话题播放',true],[daily?'变化':'有日增天数']]);
 const lines=rows.map(row=>rowLine(row,columns,minWidth,`<span class="num ${row.rank<4?'rk1':'off'}">${number(row.rank)}</span><span class="two"><b>${opener(row,open,link)}</b><span>${escape(row.meta)}${row.rising?' <span class="up">在涨</span>':''}</span></span><span>${oursCell(row,ours)}</span><span class="num up">+${big(row.gain)}</span><span class="num">${big(row.views)}</span><span>${daily?move(row):`<span class="note">${number(row.gainDays)} 天</span>`}</span>`,
  open===row.id&&detail?douyinFacts(row,detail):'')).join('');
 return head+(lines||noWorks('没有作品'));
}
function collectedTable({rows,ours}){
 const labels=[...new Set(rows.flatMap(row=>row.metrics.map(metric=>metric.label)))].slice(0,2);
 const columns=`minmax(220px,1.8fr) 116px repeat(${labels.length},92px) 96px`,minWidth=220+116+labels.length*92+96+16*(labels.length+3)+32;
 const head=header(columns,minWidth,[['作品'],['我们'],...labels.map(label=>[label,true]),['收录于']]);
 const lines=rows.map(row=>{const value=label=>row.metrics.find(metric=>metric.label===label)?.value;
  return rowLine(row,columns,minWidth,`<span class="two"><b>${escape(row.title)}</b><span>${escape(row.meta)}</span></span><span>${oursCell(row,ours)}</span>${labels.map(label=>`<span class="num">${big(value(label))}</span>`).join('')}<span class="tm" data-first-collected>${escape(firstDay(row.firstCollectedAt))}</span>`);}).join('');
 return head+(lines||noWorks('没有作品'));
}
// Which day a row's play count was read, such as 「读数 12-01 · 早 4 天」, grey when older than the newest reading.
function readingDay(day,latest){
 if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))return '';
 const behind=latest?Math.round((Date.parse(latest+'T00:00:00Z')-Date.parse(day+'T00:00:00Z'))/86_400_000):0;
 return behind>0?`<small class="stale">读数 ${day.slice(5)} · 早 ${behind} 天</small>`:`<small>读数 ${day.slice(5)}</small>`;
}

function douyinTable({rows,open,detail,link,ours,latestReadingDay=null}){
 const columns='minmax(220px,1.8fr) 116px 100px 100px 96px',minWidth=220+116+100+100+96+16*5+32;
 const head=header(columns,minWidth,[['作品'],['我们'],['话题播放',true],['最新日增',true],['收录于']]);
 const lines=rows.map(row=>rowLine(row,columns,minWidth,`<span class="two"><b>${opener(row,open,link)}</b><span>${escape(row.meta)}${row.rising?' <span class="up">在涨</span>':''}</span></span><span>${row.script||row.matched||ours.reserve?.add||ours.reserve?.has(row)?oursCell(row,ours):'<span class="note">—</span>'}</span><span class="num rd"><span>${big(row.views)}</span>${readingDay(row.readingDay,latestReadingDay)}</span><span class="num${row.gain>0?' up':''}">${row.gain===null?'—':'+'+big(row.gain)}</span><span class="tm" data-first-collected>${escape(firstDay(row.firstCollectedAt))}</span>`,
  open===row.id&&detail?douyinFacts(row,detail):'')).join('');
 return head+(lines||noWorks('没有作品'));
}

const SORTS={collected:[['heat','热度'],['recent','最近采集']],'douyin-collected':[['heat','话题播放'],['gain','日增'],['recent','最近收录']]};
/**
 * 榜单: the shared filter bar over one list. A board or the 抖音日增榜 shows one day with official ranks, or a range
 * merged from each day's last collection; 全部收录 pages through every collected work by heat or recency.
 * @param {object} data `base`, `admin`, the station `options`, `choice` (`rankChoice`), `today`, `shown` (the range on screen, or null for 不限), `daily`, `rows`, `total` (全部收录), `latestReadingDay` (抖音全部收录: the newest topic reading day), the opened row's `detail`, `updatedAt`, `notice`, and `empty` with `latest` (whether 查看最近采集日 applies).
 * @returns {string} Page body.
 */
export function dataBoardBody({base,admin,options,choice,today,shown,daily=true,rows,total=0,detail=null,updatedAt=null,notice=null,empty=null,latest=false,latestReadingDay=null,reserve=null}){
 const {platform,category,list}=choice,kind=list.kind,collects=kind==='collected'||kind==='douyin-collected';
 const params={platform:platform.id,category,list:list.id,from:choice.range?.from,to:choice.range?.to,sort:choice.sort==='heat'?null:choice.sort,q:choice.q};
 const link=changes=>base+'/data'+query({...params,...changes});
 const categoryLabel=options.categories.find(item=>item.id===category)?.label;
 const notes=[];
 if(kind==='board'&&!daily)notes.push('<span class="tag">本站按每天的榜合算，非平台官方</span>');
 if(categoryLabel&&kind==='board')notes.push(`<span class="note">${escape(daily?`只显示${categoryLabel}，名次沿用${list.label}全部大类的官方名次`:`只显示${categoryLabel}，按每天的榜合算后重新排名`)}</span>`);
 if(categoryLabel&&kind==='douyin-gain')notes.push(`<span class="note">${escape(`只显示${categoryLabel}`)}</span>`);
 const sorts=SORTS[kind]?seg(SORTS[kind].map(([id,label])=>({label,on:choice.sort===id,href:link({sort:id==='heat'?null:id,page:null})})),'排序'):'';
 const hidden=Object.entries({...params,q:null}).filter(([,value])=>value).map(([key,value])=>`<input type="hidden" name="${key}" value="${escape(value)}">`).join('');
 const search=`<form class="sf" method="get" action="${escape(base+'/data')}">${hidden}<input type="search" name="q" value="${escape(choice.q)}" placeholder="${collects?'搜剧名':'在榜里搜'}" aria-label="搜索"></form>`;
 const counted=collects?`<span class="note">共 ${number(total)} 部${choice.q?' · 搜「'+escape(choice.q)+'」':''}</span>`:'';
 const heading=`<div class="bar"><b class="ttl">${escape(platform.label)} · ${escape(list.label)}</b>${counted}${notes.join('')}<span class="sp"></span>${sorts}${search}</div>`;
 const have=rows.filter(row=>row.script?.state==='final').length,running=rows.filter(row=>row.script&&row.script.state!=='final').length;
 const stats=collects?'':`<div class="stats s3"><div class="stat"><span class="sl">上榜</span><span class="sv big">${number(rows.length)}</span></div>
<div class="stat"><span class="sl">我们有剧本</span><span class="sv">${number(have)}<span class="note"> / ${number(rows.length)}</span></span><span class="meter" role="img" aria-label="${escape(`有剧本 ${have} / ${rows.length}`)}"><i style="width:${rows.length?(100*have/rows.length).toFixed(1):0}%"></i></span></div>
<div class="stat"><span class="sl">正在转写</span><span class="sv">${number(running)}</span></div></div>`;
 const ours={base,platform:platform.id,reserve};
 const table=kind==='board'?boardTable({rows,daily,open:choice.open,detail,link,base,ours}):kind==='douyin-gain'?gainTable({rows,daily,open:choice.open,detail,link,ours})
  :kind==='collected'?collectedTable({rows,ours}):douyinTable({rows,open:choice.open,detail,link,ours,latestReadingDay});
 const pages=collects?Math.max(1,Math.ceil(total/PAGE_SIZE)):1;
 const body=empty?`<div class="card"><div class="rke"><b>${escape(empty)}</b>${latest?`<a class="btn sm" href="${escape(link({from:null,to:null}))}">查看最近采集日</a>`:''}</div></div>`
  :`${stats}<div class="card cq"><div class="tw">${table}</div>${collects?pager({page:choice.page,pages,href:page=>link({page:page>1?page:null}),anchor:''}):''}</div>`;
 const foot=collects?(kind==='collected'?'来自各平台公开页面 · 只含已采集的榜单和目录':'来自每天的抖音话题读数和成员搜索过的抖音页面'):kind==='board'?'来自平台公开榜单 · 当天最后一次采集':'来自每天的抖音话题读数 · 当天减前一天';
 return `<style>${DATA_CSS}</style><div class="head"><h1>数据榜</h1>${viewsSeg(base,'board',admin)}</div>
${rankBar({base,options,choice,shown,today,link})}
${notice?`<p class="notice" role="status">${escape(notice)}</p>`:''}
${heading}
${body}
<p class="note">${escape(foot)}${updatedAt?' · 数据更新于 '+escape(time(updatedAt)):''}</p>`;
}

const COLLECTOR_STATES={idle:['off','等着'],running:['run','在采'],success:['ok','正常'],failed:['bad','失败'],not_configured:['off','没配']};
/**
 * 设置 (administrators): the collection interval, each platform's collector with 「立刻采一次」, the Douyin accounts, the
 * 绿泡泡 collector on the Mac, and the company ADX and 短剧创作者中心 credentials when the station is read for them.
 * @param {{base:string,csrf:string,settings:{intervalHours:number}|null,collectors:object[]|null,notice:string|null,bad?:boolean,douyin:object|null,lvpaopao:object|null,adx?:object|null,shortdramas?:object|null,loginRequested?:boolean}} data Station settings, collectors, Douyin account status, 绿泡泡 status, the ADX and 短剧创作者中心 section data (`adxConnectorCard` and `shortdramasConnectorCard` arguments without the form token), login request and notice.
 * @returns {string} Page body.
 */
export function dataSettingsBody({base,csrf,settings,collectors,notice,bad=false,douyin,lvpaopao,adx=null,shortdramas=null,loginRequested=false}){
 const name=Object.fromEntries(PLATFORMS);
 const hidden=`<input type="hidden" name="csrf" value="${escape(csrf)}">`;
 const lines=collectors?.map(item=>{const [state,word]=COLLECTOR_STATES[item.state]??['off',item.state];return `<div class="row col5"><span class="dot ${state}"></span><span class="two"><b>${escape(name[item.platform]??item.platform)}</b><span${state==='bad'?' class="err"':''}>${escape([word,item.message].filter(Boolean).join(' · '))}</span></span>
<span class="tm">${number(item.count)} 部</span><span class="tm">${escape(item.lastSuccessAt?time(Date.parse(item.lastSuccessAt)):'—')}</span>
<span style="text-align:right"><form method="post" action="${escape(base+'/data/collect')}">${hidden}<input type="hidden" name="platform" value="${escape(item.platform)}"><button class="btn ghost sm" type="submit">立刻采一次</button></form></span></div>`;}).join('');
 const hours=[1,2,6,12,24];
 return `<style>${DATA_CSS}${SHORTDRAMAS_CSS}${ADX_CSS}</style><div class="head"><h1>数据榜</h1>${viewsSeg(base,'settings',true)}</div>
${notice?`<p class="notice${bad?' bad':''}" role="status">${escape(notice)}</p>`:''}
${settings?`<div class="card"><form class="qf2" method="post" action="${escape(base+'/data/settings')}">${hidden}<b style="font-weight:500">采集间隔</b><select name="hours" aria-label="采集间隔">${[...new Set([...hours,settings.intervalHours])].sort((a,b)=>a-b).map(value=>`<option value="${value}"${value===settings.intervalHours?' selected':''}>${value===24?'每天':value+' 小时'}</option>`).join('')}</select><button class="btn dark sm" type="submit">保存</button></form></div>`:'<p class="notice" role="status">采集间隔暂不可用，请稍后刷新</p>'}
<div class="card"><div class="tw"><div class="row col5 th"><span></span><span>采集</span><span>作品</span><span>上次成功</span><span></span></div>${lines||noRow(collectors?'没有采集':'采集记录暂不可用，请稍后刷新')}</div></div>
${douyinCard({base,hidden,douyin})}
${lvpaopaoCard({base,hidden,lvpaopao,loginRequested})}
${adx?adxConnectorCard({base,csrf,...adx}):''}
${shortdramas?shortdramasConnectorCard({base,csrf,...shortdramas}):''}`;
}

const DONE={added:'已登记',checking:'在查登录，过一会儿刷新',resumed:'已解除暂停',removed:'已删除',repaired:'记录已修复，请重新登记',
 unconfirmed:'数据站不再用这个号；DTK 没确认删掉，请运维在 DTK 控制台核对',login:'已通知 Mac，二维码出来后会显示在下面'};
const FAILED={add:{400:'cookie 不对，或这个号没登录抖音，没有登记',409:'没登记上：号满了或记录坏了'},remove:{404:'没有这个号'},resume:{404:'没有这个号'},
 repair:{409:'记录是好的，不用修'}};
/**
 * The notice 设置 shows after one of its forms: `done=1|2` for the interval and 「立刻采一次」, `n=<what>` for an
 * account or 绿泡泡 action that went through, `a=<action>&e=<status or code>` for one the station refused.
 * @param {URLSearchParams} params Query of the 设置 page.
 * @returns {{text:string,bad:boolean}|null} Notice, or null.
 */
export function settingsNotice(params){
 if(params.get('done')==='1')return {text:'已保存',bad:false};
 if(params.get('done')==='2')return {text:'已开始采集，过一会儿刷新',bad:false};
 const done=DONE[params.get('n')];
 if(done)return {text:params.get('n')==='added'&&params.get('until')?`${done}，登录到 ${at(params.get('until'))} 过期`:done,bad:false};
 const error=params.get('e');
 if(!error)return null;
 const text=FAILED[params.get('a')]?.[error]??(error==='503'||error==='unavailable'?'数据站没配好 DTK，现在做不了':['timeout','504','unreachable'].includes(error)?'数据站太久没回，过一会儿刷新看看':'没做成，稍后再试');
 return {text,bad:true};
}

// Beijing month-day and minute of an ISO time, for pauses and checks.
const at=iso=>{const ms=Date.parse(iso??'');return Number.isFinite(ms)?new Date(ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'—';};
const noRow=text=>`<div class="row" style="grid-template-columns:1fr"><span class="note">${escape(text)}</span></div>`;

const postButton=(action,hidden,fields,label,kind='ghost')=>`<form method="post" action="${escape(action)}">${hidden}${Object.entries(fields).map(([name,value])=>`<input type="hidden" name="${escape(name)}" value="${escape(value)}">`).join('')}<button class="btn ${kind} sm" type="submit">${escape(label)}</button></form>`;
/**
 * The Douyin accounts the station searches with: each one's state, last login check and actions, and the form that
 * registers one more. The cookie box is a password field that is never filled back in.
 * @param {{base:string,hidden:string,douyin:object|{error:string}|null}} data Form token and the station's account list (`{error}` when it could not be read).
 * @returns {string} Section.
 */
function douyinCard({base,hidden,douyin}){
 const action=base+'/data/douyin',head='<h2 class="st2" id="douyin">抖音账号</h2>';
 if(!douyin||douyin.error)return `${head}<div class="card">${noRow('数据站没给出账号状态，稍后刷新')}</div>`;
 const list=douyin.identities,full=list.length>=douyin.maxIdentities,canAdd=douyin.manageable&&!douyin.damaged&&!full;
 const rows=list.map(item=>{
  const [state,word]=item.pausedUntil?['warn','暂停到 '+at(item.pausedUntil)]:item.login==='expired'?['bad','登录过期']:item.login==='live'?['ok','正常']:['off','未检查'];
  const remove=`<details><summary class="btn ghost sm">删除</summary>${postButton(action,hidden,{action:'remove',id:item.id},'确认删除','danger')}</details>`;
  return `<div class="row acc" data-key="${escape(item.id)}"><span class="dot ${state}"></span><span class="two"><b>${escape(item.label||item.id)}</b>${item.label?`<span class="note">${escape(item.id)}</span>`:''}</span>
<span${state==='bad'?' class="bad"':''}>${escape(word)}</span><span class="tm"${item.lastCheckNote?` title="${escape(item.lastCheckNote)}"`:''}>${escape(item.lastCheckedAt?at(item.lastCheckedAt):'—')}</span>
<span class="acts">${item.pausedUntil?postButton(action,hidden,{action:'resume',id:item.id},'解除暂停'):''}${douyin.manageable&&!douyin.damaged?postButton(action,hidden,{action:'check',id:item.id},'检查登录'):''}${douyin.damaged?'':remove}</span></div>`;
 }).join('');
 // With no account registered, searches use DTK's own rotation, which can be paused too.
 const rotation=!list.length&&!douyin.damaged?`<div class="row acc"><span class="dot ${douyin.rotationPausedUntil?'warn':'off'}"></span><span class="two"><b>DTK 自带</b></span><span>${escape(douyin.rotationPausedUntil?'暂停到 '+at(douyin.rotationPausedUntil):'在用')}</span><span class="tm">—</span>
<span class="acts">${douyin.rotationPausedUntil?postButton(action,hidden,{action:'resume'},'解除暂停'):''}</span></div>`:'';
 const damaged=douyin.damaged?`<div class="bar2"><span class="err">账号记录坏了，搜索停着</span>${postButton(action,hidden,{action:'repair'},'修复记录','dark')}</div>`:'';
 const add=canAdd?`<form class="af" method="post" action="${escape(action)}">${hidden}<input type="hidden" name="action" value="add">
<input type="password" name="cookie" autocomplete="off" spellcheck="false" required maxlength="16384" placeholder="cookie" aria-label="cookie">
<input type="text" name="ua" autocomplete="off" spellcheck="false" maxlength="1024" placeholder="user-agent（可不填）" aria-label="user-agent">
<input type="text" name="label" autocomplete="off" maxlength="100" placeholder="备注（可不填）" aria-label="备注">
<button class="btn dark" type="submit">登记</button></form>`
  :!douyin.manageable?'<div class="bar2"><span class="note">数据站没配 DTK 管理凭据：能删，不能登记和检查</span></div>':'';
 return `${head}<div class="card">${damaged}<div class="tw"><div class="row acc th"><span></span><span>账号</span><span>状态</span><span>上次检查</span><span></span></div>${rows||rotation||noRow('没有账号')}</div>${add}</div>`;
}

const WECHAT=wechat=>!wechat?'—':!wechat.running?'没开':wechat.loggedIn===null?'开着':wechat.loggedIn?'已登录':'没登录';
/**
 * The 绿泡泡 collector on the Mac: its state, heartbeat, last success and WeChat, the button that opens WeChat's login
 * window there, and the login window screenshot it uploads while it waits for a scan.
 * @param {{base:string,hidden:string,lvpaopao:object|{error:string}|null,loginRequested:boolean}} data Form token, collector status (null when absent), and whether a login was just requested.
 * @returns {string} Section.
 */
function lvpaopaoCard({base,hidden,lvpaopao,loginRequested}){
 const head='<h2 class="st2" id="lvpaopao">绿泡泡采集</h2>';
 if(lvpaopao===null)return `${head}<div class="card">${noRow('数据站没有绿泡泡采集端')}</div>`;
 if(!lvpaopao||lvpaopao.error)return `${head}<div class="card">${noRow('数据站没给出采集端状态，稍后刷新')}</div>`;
 const status=lvpaopao,state=status.needsHuman?'bad':status.state==='collecting'?'run':status.state==='ok'?'ok':'off';
 const waiting=(status.commands??[]).some(command=>command?.action==='start-login');
 const button=status.state==='not_configured'?'':`<div class="bar2">${waiting?'<span class="note">等 Mac 接手</span>':postButton(base+'/data/lvpaopao/login',hidden,{},'发起登录',status.needsHuman?'dark':'ghost')}</div>`;
 // Without the station's Feishu webhook nobody hears of a silent Mac except here.
 const unheard=status.state!=='not_configured'&&status.alertsConfigured===false?'<div class="bar2"><span class="note">飞书告警没配置：采集端失联或要扫码时只在这里显示，不会通知人</span></div>':'';
 const capturedAt=status.loginScreen?.capturedAt;
 const watch=status.state!=='not_configured'&&(waiting||status.state==='waiting-login'||(loginRequested&&status.wechat?.loggedIn!==true));
 const screenUrl=base+'/data/lvpaopao/screen';
 const source=capturedAt?`src="${escape(screenUrl+'?at='+encodeURIComponent(capturedAt))}" `:'';
 const caption=capturedAt?`<figcaption class="note">${escape(at(capturedAt))}</figcaption>`:'';
 const screen=capturedAt||watch?`<figure class="qr"${capturedAt?'':' hidden'}><img ${source}data-source="${escape(screenUrl)}" alt="Mac 上微信的登录窗口" data-refresh="20">${caption}</figure>
<script src="${escape(base+'/assets/lvpaopao.js?v=2')}" defer></script>`:'';
 return `${head}<div class="card"><div class="tw"><div class="row lvp th"><span></span><span>状态</span><span>心跳</span><span>上次成功</span><span>微信</span></div>
<div class="row lvp"><span class="dot ${state}"></span><span class="two"><b>${escape(status.label??status.state)}</b>${status.message?`<span class="note${state==='bad'?' bad':''}">${escape(status.message)}</span>`:''}</span>
<span class="tm">${escape(at(status.lastHeartbeatAt))}</span><span class="tm">${escape(at(status.lastSuccessAt))}</span><span>${escape(WECHAT(status.wechat))}</span></div></div>${unheard}${button}${screen}</div>`;
}

// Whether a topic rose or fell over the window: a fraction of its first day with heat.
const upDown=change=>change===null||change===undefined?'<span class="note">—</span>':Math.abs(change)<0.005?'<span class="note">—</span>':change>0?`<span class="up">▲ ${(100*change).toFixed(0)}%</span>`:`<span class="down">▼ ${(-100*change).toFixed(0)}%</span>`;
// A heat line with the area under it; a day without a value breaks the line.
function sparkArea(values,width=120,height=28,gapSafe=false){
 const known=values.filter(value=>value!==null&&value!==undefined);
 if(known.length<2)return `<svg class="sp2" width="${width}" height="${height}" aria-hidden="true"></svg>`;
 const low=Math.min(...known),high=Math.max(...known),span=high-low||1,x=index=>2+index*(width-6)/(values.length-1),y=value=>3+(1-(value-low)/span)*(height-6);
 const runs=[];let run=[];
 values.forEach((value,index)=>{if(value===null||value===undefined){if(run.length)runs.push(run);run=[];return;}run.push(`${x(index).toFixed(1)},${y(value).toFixed(1)}`);});
 if(run.length)runs.push(run);
 return `<svg class="sp2" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">${runs.filter(run=>run.length>1).map(run=>`<polygon points="${gapSafe?run[0].split(',')[0]:'2'},${height} ${run.join(' ')} ${run.at(-1).split(',')[0]},${height}" fill="currentColor" opacity=".1"></polygon><polyline points="${run.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"></polyline>`).join('')}</svg>`;
}
// The opened topic's heat over the window, with the first, middle and last date under it.
function heatChart(series,label,gapSafe=false){
 const values=series.map(day=>day.heat),known=values.filter(value=>value!==null);
 if(known.length<2)return '<p class="note">这段时间热度不够画</p>';
 const low=Math.min(...known),high=Math.max(...known),span=high-low||1,w=300,h=100,x=index=>series.length>1?index*w/(series.length-1):w/2,y=value=>4+(1-(value-low)/span)*(h-8);
 const runs=[];let run=[];
 values.forEach((value,index)=>{if(value===null){if(run.length)runs.push(run);run=[];return;}run.push(`${x(index).toFixed(1)},${y(value).toFixed(1)}`);});
 if(run.length)runs.push(run);
 return `<div class="ch"><span class="y0">${big(high)}</span><span class="y1">${big(low)}</span><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${escape(label)}走势"><line x1="0" x2="${w}" y1="${h-0.5}" y2="${h-0.5}" stroke="var(--line2)" vector-effect="non-scaling-stroke"/>${runs.map(run=>run.length>1?`<polygon points="${gapSafe?run[0].split(',')[0]:'0'},${h} ${run.join(' ')} ${gapSafe?run.at(-1).split(',')[0]:w},${h}" fill="currentColor" opacity=".08"></polygon><polyline points="${run.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`:`<circle cx="${run[0].split(',')[0]}" cy="${run[0].split(',')[1]}" r="2.5" fill="currentColor"/>`).join('')}</svg><span class="xs"><span>${md(series[0].date)}</span><span>${md(series[Math.floor(series.length/2)].date)}</span><span>${md(series.at(-1).date)}</span></span></div>`;
}
// Heat against change: to the right is hotter, above the line is rising. Only the hottest and the biggest movers are named.
function scatter(themes,options=null){
 const usable=topic=>typeof topic.heat==='number'&&Number.isFinite(topic.heat)&&topic.heat>=0;
 const list=themes.filter(topic=>usable(topic)&&(options||topic.heat>0)&&typeof topic.change==='number'&&Number.isFinite(topic.change));
 const pending=options?themes.filter(topic=>usable(topic)&&(topic.change===null||topic.change===undefined||!Number.isFinite(topic.change))):[];
 if(!options&&list.length<2)return '';
 if(options&&!list.length&&!pending.length)return `<div class="card sc"><p class="note">${escape(options.scope)}</p><p class="note">暂无热度数据</p></div>`;
 const width=640,height=options&&!list.length?14:220,pad={l:48,r:16,t:16,b:26},all=[...list,...pending],positive=all.filter(topic=>topic.heat>0),hasZero=all.some(topic=>topic.heat===0);
 const lows=positive.length?Math.log10(Math.min(...positive.map(topic=>topic.heat))*0.8):0,highs=positive.length?Math.log10(Math.max(...positive.map(topic=>topic.heat))*1.25):1;
 const start=pad.l+(hasZero?30:0),reach=Math.max(0.1,...list.map(topic=>Math.abs(topic.change)))*1.15;
 const x=value=>value===0?pad.l:start+(Math.log10(value)-lows)/(highs-lows)*(width-pad.r-start),y=value=>pad.t+(1-(value+reach)/(2*reach))*(height-pad.t-pad.b);
 const title=topic=>`${topic.label}：${topic.count===null||topic.count===undefined?'在榜未知':`在榜 ${number(topic.count)} 部`}，热度 ${big(topic.heat)}，${Number.isFinite(topic.change)?`${topic.since?md(topic.since)+' 起 ':''}${topic.change>0?'+':''}${(100*topic.change).toFixed(0)}%`:'涨跌待补'}`;
 const mark=(topic,cx,cy)=>{
  const dot=`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="currentColor" stroke="var(--card)" stroke-width="2"></circle>`;
  if(!options)return `<g><title>${escape(title(topic))}</title>${dot}</g>`;
  return `<a href="${escape(options.href(topic.id))}" aria-label="${escape(title(topic))}"><title>${escape(title(topic))}</title><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10" fill="transparent"></circle>${dot}</a>`;
 };
 const wanted=new Set([...list].sort((a,b)=>Math.abs(b.change)-Math.abs(a.change)).slice(0,6).concat([...list].sort((a,b)=>b.heat-a.heat).slice(0,5)).map(topic=>topic.id)),placed=[];
 const dots=[...list].sort((a,b)=>b.heat-a.heat).map(topic=>{
  const cx=x(topic.heat),cy=y(topic.change);let label='';
  if(wanted.has(topic.id)&&!placed.some(([px,py])=>Math.abs(px-cx)<56&&Math.abs(py-cy)<13)){
   placed.push([cx,cy]);const left=cx>width-90;
   label=`<text x="${(cx+(left?-9:9)).toFixed(1)}" y="${(cy+4).toFixed(1)}" font-size="11" fill="var(--ink2)"${left?' text-anchor="end"':''}>${escape(topic.label)}</text>`;
  }
  return `<g>${mark(topic,cx,cy)}${label}</g>`;
 }).join('');
 const clusters=[];
 if(options){
  const remaining=new Set(list.map((_topic,index)=>index));
  while(remaining.size){
   const first=remaining.values().next().value,queue=[first],group=[];remaining.delete(first);
   while(queue.length){
    const index=queue.pop(),topic=list[index],cx=x(topic.heat),cy=y(topic.change);group.push({topic,cx,cy});
    for(const other of remaining){const candidate=list[other];if(Math.abs(x(candidate.heat)-cx)<20&&Math.abs(y(candidate.change)-cy)<20){remaining.delete(other);queue.push(other);}}
   }
   if(group.length>1)clusters.push(group);
  }
 }
 const overlays=clusters.map((group,index)=>{
  const minX=Math.min(...group.map(item=>item.cx)),maxX=Math.max(...group.map(item=>item.cx)),minY=Math.min(...group.map(item=>item.cy)),maxY=Math.max(...group.map(item=>item.cy));
  const description=`${number(group.length)} 个重叠题材：${group.map(item=>title(item.topic)).join('；')}`;
  return `<a href="#scatter-overlap-${index}" aria-label="${escape(description)}"><title>${escape(description)}</title><rect x="${(minX-10).toFixed(1)}" y="${(minY-10).toFixed(1)}" width="${(maxX-minX+20).toFixed(1)}" height="${(maxY-minY+20).toFixed(1)}" fill="transparent"></rect><text x="${(maxX+7).toFixed(1)}" y="${(minY-5).toFixed(1)}" font-size="10" fill="currentColor">${number(group.length)}</text></a>`;
 }).join('');
 const overlapLinks=clusters.map((group,index)=>`<div class="scatter-overlap" id="scatter-overlap-${index}"><span class="note">重叠：</span>${group.map(item=>`<a href="${escape(options.href(item.topic.id))}">${escape(item.topic.label)}</a>`).join('')}</div>`).join('');
 const occupied=[],waiting=[...pending].sort((a,b)=>b.heat-a.heat).map(topic=>{
  const cx=x(topic.heat);let lane=occupied.findIndex(row=>row.every(previous=>Math.abs(previous-cx)>=20));
  if(lane<0){lane=occupied.length;occupied.push([]);}occupied[lane].push(cx);
  return {topic,cx,lane};
 });
 const totalHeight=height+(waiting.length?38+18*occupied.length:0),names=[];
 const pendingNames=waiting.map(item=>{
  if(names.length>=5)return '';
  const label=Array.from(item.topic.label).slice(0,7).join('')+(Array.from(item.topic.label).length>7?'…':''),w=Array.from(label).reduce((sum,c)=>sum+(c.charCodeAt(0)>255?11:6),0);
  const left=item.cx>width-110,from=left?item.cx-9-w:item.cx+9,to=left?item.cx-9:item.cx+9+w,cy=height+33+18*item.lane;
  if(from<pad.l||to>width-pad.r||waiting.some(other=>other!==item&&Math.abs((height+33+18*other.lane)-cy)<12&&other.cx>from-8&&other.cx<to+8)
    ||names.some(box=>Math.abs(box.cy-cy)<12&&from<box.to+5&&to>box.from-5))return '';
  names.push({from,to,cy});const text=`<text x="${left?to:from}" y="${cy+4}" font-size="11" fill="var(--ink2)"${left?' text-anchor="end"':''}>${escape(label)}</text>`;
  return `<a href="${escape(options.href(item.topic.id))}" aria-label="${escape(title(item.topic))}">${text}</a>`;
 }).join('');
 const missing=waiting.length?`<line x1="${pad.l}" x2="${width-pad.r}" y1="${height+4}" y2="${height+4}" stroke="var(--line2)"/><text x="${pad.l+4}" y="${height+19}" font-size="11" fill="var(--ink2)">涨跌待补</text>${waiting.map(item=>mark(item.topic,item.cx,height+33+18*item.lane)).join('')}${pendingNames}`:'';
 const pct=value=>(value>0?'+':'')+(100*value).toFixed(0)+'%';
 const points=options?`<details class="scatter-links"><summary>查看题材</summary>${all.map(topic=>`<a href="${escape(options.href(topic.id))}">${escape(topic.label)}</a>`).join('')}</details>`:'';
 const svg=`<svg viewBox="0 0 ${width} ${totalHeight}" role="${options?'group':'img'}" aria-label="每个题材的热度和涨跌">${list.length||!options?`<line x1="${pad.l}" x2="${width-pad.r}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="var(--line2)"/><text x="${pad.l-6}" y="${(y(reach*0.87)+4).toFixed(1)}" font-size="10" fill="var(--ink2)" text-anchor="end">${pct(reach*0.87)}</text><text x="${pad.l-6}" y="${(y(0)+4).toFixed(1)}" font-size="10" fill="var(--ink2)" text-anchor="end">0</text><text x="${pad.l-6}" y="${(y(-reach*0.87)+4).toFixed(1)}" font-size="10" fill="var(--ink2)" text-anchor="end">${pct(-reach*0.87)}</text><text x="${pad.l+4}" y="${pad.t+2}" font-size="10" fill="var(--ink2)">在涨</text><text x="${pad.l+4}" y="${height-pad.b-6}" font-size="10" fill="var(--ink2)">在跌</text>`:''}<text x="${width-pad.r}" y="${list.length||!options?height-8:height}" font-size="10" fill="var(--ink2)" text-anchor="end">热度</text>${hasZero?`<text x="${pad.l}" y="${list.length||!options?height-8:height}" font-size="10" fill="var(--ink2)">0</text>`:''}${dots}${overlays}${missing}</svg>`;
 return `<div class="card sc" style="color:var(--accent)">${options?`<p class="note">${escape(options.scope)}</p><p class="swipehint" aria-hidden="true">左右滑动查看图表</p><div class="scatter-window" role="region" aria-label="题材散点图，可左右滚动" tabindex="0">${svg}</div>${overlapLinks}${points}`:svg}</div>`;
}

const TOPIC_SORTS=[['heat','按热度'],['change','按涨幅'],['count','按部数']];
/**
 * 题材: how many works carry each topic, their summed heat, and whether that is rising.
 * @param {{base:string,admin:boolean,platform:string,win:number,sort:string,open:string|null,board:object|null,notice:string|null,reserve?:object|null}} data The filters, the station's `ThemeBoard` (with each topic's works carrying their script) and what the page knows of the 储备栏.
 * @returns {string} Page body.
 */
export function topicsBody({base,admin,platform,win,sort,open,board,notice,reserve=null}){
 // A topic's series leaves out the collected days it was absent from; spread it over every collected day so a line
 // breaks there instead of joining across.
 const everyDay=topic=>{const byDate=new Map(topic.series.map(day=>[day.date,day]));return (board?.days??[]).filter(date=>date>=(topic.series[0]?.date??'')).map(date=>byDate.get(date)??{date,count:0,heat:null});};
 const link=changes=>base+'/data'+query({view:'topics',platform,win:win===7?null:win,sort:sort==='heat'&&!('sort' in changes)?null:sort,open:null,...changes});
 const metric=board?.metric?.label??'热度',themes=board?.themes??[];
 const order={heat:(a,b)=>(b.heat??-1)-(a.heat??-1),change:(a,b)=>(b.change??-Infinity)-(a.change??-Infinity),count:(a,b)=>b.count-a.count||(b.heat??-1)-(a.heat??-1)}[sort]??((a,b)=>(b.heat??-1)-(a.heat??-1));
 const rows=[...themes].sort(order),lead=Math.max(1,...themes.map(topic=>topic.count));
 const tiles=[...themes].sort((a,b)=>(b.heat??-1)-(a.heat??-1)).slice(0,8).map(topic=>`<a class="dt" href="${escape(link({open:topic.id}))}"${topic.id===open?' aria-current="page"':''}><span class="l1"><b>${escape(topic.label)}</b><span class="n">${number(topic.count)} 部</span></span><span class="l2"><span class="v">${big(topic.heat)}</span><span class="c">${upDown(topic.change)}</span>${sparkArea(everyDay(topic).map(day=>day.heat))}</span></a>`).join('');
 const lines=rows.map(topic=>{
  const opened=topic.id===open;
  return `<div class="row tp hov" style="grid-template-columns:minmax(120px,1fr) minmax(130px,.9fr) 90px 132px 76px 64px"><span class="two"><b><a class="open" href="${escape(link({open:opened?null:topic.id}))}" aria-expanded="${opened}">${escape(topic.label)}</a></b></span>
<span class="rbody"><span class="track"><i style="width:${(100*topic.count/lead).toFixed(1)}%"></i></span><span class="note">${number(topic.count)} 部</span></span><span class="num">${big(topic.heat)}</span>${sparkArea(everyDay(topic).map(day=>day.heat))}<span>${upDown(topic.change)}</span><span class="${topic.ours?'':'note'}">${topic.ours?number(topic.ours)+' 部':'—'}</span></div>
${opened?`<div class="xpw"><div class="xp">${heatChart(everyDay(topic),metric)}<div class="wl2">${topic.works.slice(0,20).map(work=>`<span><i>${work.rank===null?'—':number(work.rank)}</i><b>${escape(work.title??'（无标题）')}</b>${oursCell({id:work.id,workId:work.id,title:work.title??'（无标题）',category:null,script:work.script},{base,platform,reserve})}</span>`).join('')||'<span class="note">这段时间没有在榜的剧</span>'}</div></div></div>`:''}`;
 }).join('');
 return `<style>${DATA_CSS}</style><div class="head"><h1>数据榜</h1>${viewsSeg(base,'topics',admin)}<span class="sp"></span>${seg([['7','7 天'],['30','30 天']].map(([id,label])=>({label,on:String(win)===id,href:link({win:id==='7'?null:30})})),'看多久')}</div>
${notice?`<p class="notice" role="status">${escape(notice)}</p>`:''}
<div class="bar">${seg(PLATFORMS.map(([id,label])=>({label,on:platform===id,href:base+'/data'+query({view:'topics',platform:id,win:win===7?null:win})})),'平台')}${board?`<span class="note">${escape(board.board)} · 热度是每部剧的${escape(metric)}加总</span>`:''}</div>
${tiles?`<div class="dirs">${tiles}</div>`:''}
${scatter(themes)}
<div class="bar">${seg(TOPIC_SORTS.map(([id,label])=>({label,on:sort===id,href:link({sort:id==='heat'?null:id})})),'排序')}</div>
<div class="card cq"><div class="tw"><div class="row tp th" style="grid-template-columns:minmax(120px,1fr) minmax(130px,.9fr) 90px 132px 76px 64px"><span>题材</span><span>在榜</span><span style="text-align:right">热度</span><span>${win} 天走势</span><span>涨跌</span><span>我们</span></div>${lines||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有题材</span></div>'}</div></div>
${board?`<p class="note">${board.untagged?`${number(board.untagged)} 部没有题材，没算进来 · `:''}数据更新于 ${escape(board.updatedAt?time(Date.parse(board.updatedAt)):'—')}</p>`:''}`;
}

// The collected catalog has its own population; only same-board samples supply the trend and heat.
function catalogDays(topic,board){
 const end=board.days.at(-1);
 if(!end)return [];
 const last=Date.parse(end+'T00:00:00Z'),byDate=new Map(topic.series.map(day=>[day.date,day]));
 return Array.from({length:board.windowDays},(_,index)=>{
  const date=new Date(last-(board.windowDays-1-index)*86_400_000).toISOString().slice(0,10);
  return byDate.get(date)??{date,heat:null};
 });
}
function catalogChange(change){
 if(change===null)return '<span class="note">不可比较</span>';
 if(change===0)return '<span class="note">0%</span>';
 const magnitude=Math.abs(change)*100,shown=magnitude<0.1?'&lt;0.1':String(Number(magnitude.toFixed(1)));
 return change>0?`<span class="up">▲ ${shown}%</span>`:`<span class="down">▼ ${shown}%</span>`;
}

/**
 * 红果 collected-catalog topics, with separate catalog coverage and comparable board samples.
 * @param {{base:string,admin:boolean,win:number,sort:string,open:string|null,board:object|null,detail:object|null,notice:string|null,adx?:object|null,adxDetail?:object|null,topicBooks?:object|null,trendBoard?:object|null,direction?:string|null,endDate?:string|null,basis?:string,ours?:Map<string,number>|null}} data Page state; `ours` counts each topic's board works with a finished script.
 * @returns {string} Page body.
 */
export function catalogTopicsBody({base,admin,win,sort,open,board,detail,notice,adx=null,adxDetail=null,topicBooks=null,trendBoard=null,direction=null,endDate=null,basis='platform',ours=null}){
 // 「我们」 per topic, counted on the board as the board page does (no board works in the window: —); 待核 when it cannot be counted.
 const oursOf=topic=>{if(!ours)return '<span class="note">待核</span>';const have=ours.get(topic.id)??0;return have?`<span>${number(have)} 部</span>`:'<span class="note">—</span>';};
 const link=changes=>base+'/data'+query({view:'topics',platform:'hongguo',win:win===7?null:win,direction,endDate,basis:basis==='platform'?null:basis,adxTopicsPage:adx?.partial&&adx.summaryPage>1?adx.summaryPage:null,
  sort:sort==='heat'&&!('sort' in changes)?null:sort,open:null,topicPage:null,adxPage:null,bookPage:null,...changes});
 const rawThemes=board?.themes??[],allThemes=rawThemes.map(topic=>{
  if(basis==='all')return {...topic,mixedCount:topic.catalogCount,evidenceKnown:true};
  const evidence=topic.evidence?.[basis==='text'?'textOnly':'platform'];
  return evidence?{...topic,...evidence,mixedCount:topic.catalogCount,evidenceKnown:true,change:null,since:null}
   :{...topic,mixedCount:topic.catalogCount,evidenceKnown:false,catalogCount:null,catalogHeatSampleCount:null,catalogHeatSources:[],onBoardCount:null,heatSampleCount:null,heat:null,change:null,since:null,series:[]};
 }),adxById=new Map((adx?.themes??[]).filter(topic=>topic.kind==='dictionary').map(topic=>[topic.id,topic])),redIds=new Set(allThemes.map(topic=>topic.id));
 const themes=direction==='hit'&&adx&&!adx.partial?allThemes.filter(topic=>adxById.has(topic.id)):allThemes,order={heat:(a,b)=>(b.heat??-1)-(a.heat??-1),
  change:(a,b)=>(b.change??-Infinity)-(a.change??-Infinity),
  count:(a,b)=>(b.catalogCount??-1)-(a.catalogCount??-1)||(b.heat??-1)-(a.heat??-1)}[sort]??((a,b)=>(b.heat??-1)-(a.heat??-1));
 const lead=Math.max(1,...themes.map(topic=>topic.catalogCount??0));
 const countOf=value=>value===null||value===undefined?'—':`${number(value)} 部`;
 const tiles=[...themes].sort((a,b)=>(b.heat??-1)-(a.heat??-1)).slice(0,8).map(topic=>
  `<a class="dt" href="${escape(link({open:topic.id}))}"${topic.id===open?' aria-current="page"':''}><span class="l1"><b>${escape(topic.label)}</b><span class="n">${countOf(topic.catalogCount)}</span></span><span class="l2"><span class="v">${big(topic.heat)}</span><span class="c">${catalogChange(topic.change)}</span>${sparkArea(catalogDays(topic,board).map(day=>day.heat),120,28,true)}</span></a>`).join('');
 const stamp=value=>value?new Date(value).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}):'未知';
 const sourceText=sources=>(sources??[]).map(source=>`${source.board??'未标榜'} ${number(source.sampleCount)} 部（${stamp(source.oldestObservedAt)} 至 ${stamp(source.latestObservedAt)}）`).join(' · ');
 const workLine=work=>{
  const name=work.title??'作品资料暂不可用',rank=work.inBoard===null?'在榜未知':work.inBoard?`综合榜第 ${work.rank===null?'—':number(work.rank)} 名`:'未在综合榜';
  const boardHeat=work.inBoard===true?` · 综合榜热度 ${big(work.heat)}（${stamp(work.heatObservedAt)}）`:'';
  const source=work.catalogHeatSourceBoard??'来源未确认';
  const catalogHeat=work.catalogHeat===null?'目录热度未知':`目录热度 ${big(work.catalogHeat)}（${stamp(work.catalogHeatObservedAt)}，${source}）`;
  const ours=work.script?oursCell({id:work.id,workId:work.id,title:name,category:null,script:work.script},{base,platform:'hongguo',reserve:null}):'<span class="note">剧本待核</span>';
  const evidence=work.topicEvidence,hasEvidence=typeof evidence?.evidence==='string'&&!!evidence.evidence.trim();
  const evidenceLabel=hasEvidence&&evidence.source==='platform'?'平台标签':hasEvidence&&evidence.source==='text'?'标题／简介线索':'题材依据未知';
  const note=hasEvidence?' · '+evidence.evidence.slice(0,80):'';
  return `<div><span><b>${escape(name)}</b>${ours}</span><div class="note" style="overflow-wrap:anywhere">${escape(rank+boardHeat+' · '+catalogHeat)}</div><div class="note">${escape(evidenceLabel+note)}</div></div>`;
 };
 const worksBlock=(topicId,expected)=>{
  if(!detail)return '<p class="note">题材明细暂不可用</p>';
  const mismatch=detail.total!==expected||detail.boardUpdatedAt!==board.boardUpdatedAt
   ||detail.latestCatalogObservationAt!==undefined&&detail.latestCatalogObservationAt!==board.latestCatalogObservationAt;
  const wanted=basis==='platform'?'platform':'text',shown=topicId==='unclassified'||basis==='all'?detail.items:detail.items.filter(work=>work.topicEvidence?.source===wanted&&typeof work.topicEvidence.evidence==='string'&&work.topicEvidence.evidence.trim());
  const unknown=topicId!=='unclassified'&&basis!=='all'&&detail.items.some(work=>!work.topicEvidence||typeof work.topicEvidence.evidence!=='string'||!work.topicEvidence.evidence.trim());
  return `<div class="wl2">${shown.map(workLine).join('')||'<span class="note">本页没有当前依据的作品</span>'}</div>${pager({page:detail.page,pages:Math.max(1,Math.ceil(detail.total/detail.limit)),href:page=>link({open:topicId,topicPage:page>1?page:null}),anchor:''})}${basis==='all'||topicId==='unclassified'?'':'<p class="note">分页按全部依据，空页不代表该题材没有此类作品。</p>'}${unknown?'<p class="note">部分作品未返回依据，不能归入当前统计。</p>':''}${mismatch?'<p class="note">汇总与明细查询时数据有变化，请刷新后核对</p>':''}`;
 };
 const adxBlock=topic=>`<details class="topic-detail"${(adxDetail?.page??1)>1?' open':''}><summary>ADX 线索</summary>${topic?`<div class="bar"><span class="note">ADX 窗口去重 / 日热力</span>${adxTopicCells(adx,topic)}</div>`:''}${adxTopicDetail({adx,topic,detail:adxDetail,open:topic?.id??open,link})}</details>`;
 const booksBlock=topic=>`<details class="topic-detail"${(topicBooks?.page??1)>1?' open':''}><summary>番茄同题材候选${topicBooks?` · ${number(topicBooks.total)} 本`:''}</summary>${fanqieTopicDetail({books:topicBooks,open:topic.id,link,sourceTag:topic.kind==='source-tag'})}</details>`;
 const lines=[...themes].sort(order).map(topic=>{
  const opened=topic.id===open,days=catalogDays(topic,board),adxTopic=adxById.get(topic.id)??null;
  const count=topic.catalogCount,bar=count===null||count===undefined?'<span class="note">—</span>':`<span class="rbody"><span class="track"><i style="width:${(100*count/lead).toFixed(1)}%"></i></span><span class="note">${countOf(count)}</span></span>`;
  const sources=sourceText(topic.catalogHeatSources),topicInfo=`<p class="note">收录 ${countOf(count)} · 目录热度有值 ${countOf(topic.catalogHeatSampleCount)} · 综合榜在榜 ${countOf(topic.onBoardCount)} · 有热度样本 ${countOf(topic.heatSampleCount)}${topic.unsupportedHeatSamples?` · 不可比 ${number(topic.unsupportedHeatSamples)} 部`:''} · 精确榜单热度：${topic.heat==null?'未知':escape(String(topic.heat))}</p>`;
  return `<div class="row tp hov catalog-row"><span class="two"><b><a class="open" href="${escape(link({open:opened?null:topic.id}))}" aria-expanded="${opened}">${escape(topic.label)}</a></b></span>
${bar}<span class="num">${big(topic.heat)}</span>${sparkArea(days.map(day=>day.heat),120,28,true)}<span>${catalogChange(topic.change)}</span>${oursOf(topic)}</div>
${opened?`<div class="xpw"><div class="xp"><div>${heatChart(days,'综合热播榜样本热度',true)}${adxBlock(adxTopic)}</div><div>${topicInfo}${sources?`<p class="note">目录有值来源及读数时间：${escape(sources)}</p>`:''}${booksBlock(topic)}${worksBlock(topic.id,topic.mixedCount)}</div></div></div>`:''}`;
 }).join('');
 const adxOnly=(adx?.themes??[]).filter(topic=>topic.kind==='source-tag'||!redIds.has(topic.id)).map(topic=>{
  const opened=topic.id===open,why=topic.kind==='source-tag'?'ADX 原始标签（未匹配字典）':board?'仅 ADX 有线索':'红果数据未知';
  return `<div class="row tp hov catalog-row"><span title="${escape(why)}"><b><a class="open" href="${escape(link({open:opened?null:topic.id}))}" aria-expanded="${opened}">${escape(topic.label)}</a></b> <span class="note">ADX</span></span><span class="note">—</span><span class="num">—</span>${sparkArea([])}<span class="note">—</span><span class="note">待核</span></div>${opened?`<div class="xpw"><div class="xp"><div><p class="note">${escape(why)}</p>${adxBlock(topic)}</div><div>${booksBlock(topic)}</div></div></div>`:''}`;
 }).join('');
 const allowed=new Set(themes.map(topic=>topic.id));
 const nativeRows=trendBoard?.themes.filter(topic=>direction!=='hit'||!adx||adx.partial||allowed.has(topic.id))??[];
 const nativeTrend=nativeRows.some(topic=>typeof topic.heat==='number'&&Number.isFinite(topic.heat)&&topic.heat>=0)?trendBoard:null;
 const visual=nativeTrend?nativeRows:themes.map(topic=>({...topic,count:topic.onBoardCount}));
 const scatterScope=nativeTrend?`原榜 ${nativeTrend.board} · 更新 ${stamp(nativeTrend.updatedAt)} · 与下方依据筛选分开`
  :'综合榜样本热度 · 按当前依据';
 const allSources=basis==='all'?sourceText(board?.catalogHeatSources):'';
 const evidenceMissing=basis!=='all'&&allThemes.some(topic=>!topic.evidenceKnown);
 const basisLabel={platform:'平台标签',text:'标题／简介线索',all:'全部线索'}[basis]??'平台标签';
 const filterLabel=[basisLabel,direction==='hit'?'有方向线索':null,endDate?`ADX ${endDate}`:null].filter(Boolean).join(' · ');
 const scope=board?`<p class="note">本站红果全部收录 ${number(board.catalogCount)} 部 · 目录热度有值 ${number(board.catalogHeatSampleCount)} 部 · 未保证实时 · 不代表红果全网</p><p class="note">${basis==='all'?'热度、走势和涨跌只看综合热播榜样本':'红果热度、走势只看综合热播榜同批次样本'}；目录读数来源和时间不同，未相加。依据分组使用当前目录标签，不能倒推历史榜日标签。综合榜更新（北京时间）：${escape(stamp(board.boardUpdatedAt))} · 目录最近一条观测（不代表全库刷新）：${escape(stamp(board.latestCatalogObservationAt))} · <a href="${escape(link({open:open==='unclassified'?null:'unclassified'}))}" aria-expanded="${open==='unclassified'}">未分类 ${number(board.untagged)} 部</a>${board.evidenceCoverage?` · 平台标签缺失 ${number(board.evidenceCoverage.missingTagsWorks)} 部`:''}</p>${allSources?`<p class="note">目录有值来源及读数时间：${escape(allSources)}</p>`:''}${board.days.length<2?'<p class="note">榜单可用观察不足两天，趋势未知；7／30 天涨跌不可比较。</p>':''}`:'';
 return `<style>${DATA_CSS}
.topic-scope summary,.topic-options summary,.topic-detail summary{cursor:pointer;color:var(--ink2);font-size:12px}
.topic-options[open]{flex-basis:100%}.topic-options .bar{margin-top:8px}.topic-detail{margin:8px 0}.topic-detail[open]>summary{margin-bottom:8px}
.scatter-window{overflow-x:auto}.sc .scatter-window svg{width:100%;max-width:756px;max-height:none;margin:auto}.scatter-links,.scatter-overlap{font-size:12px;color:var(--ink2)}.scatter-links summary{cursor:pointer}.scatter-links a,.scatter-overlap a{display:inline-block;margin:5px 12px 2px 0;color:var(--ink2)}@media(max-width:760px){.sc .scatter-window svg{min-width:640px}}
</style><div class="head"><h1>数据榜</h1>${viewsSeg(base,'topics',admin)}<span class="sp"></span>${seg([['7','7 天'],['30','30 天']].map(([id,label])=>({label,on:String(win)===id,href:link({win:id==='7'?null:30})})),'看多久')}</div>
${notice?`<p class="notice" role="status">${escape(notice)}</p>`:''}
<div class="bar">${seg(PLATFORMS.map(([id,label])=>({label,on:id==='hongguo',href:base+'/data'+query({view:'topics',platform:id,win:win===7?null:win})})),'平台')}${board?`<span class="note">本站红果收录 ${number(board.catalogCount)} 部 · 综合榜样本热度</span>`:''}<details class="topic-scope"><summary>数据范围${adx?'':' · ADX 暂不可用'}</summary>${scope}${adxTopicCoverage(adx,win,direction)}</details></div>
${evidenceMissing?'<p class="notice" role="status">红果依据拆分尚未返回；当前依据的部数和热度显示未知，可选择全部线索查看原口径。</p>':''}
${direction==='hit'&&!adx?'<p class="notice" role="status">ADX 方向筛选暂未生效，题材保持全部显示。</p>':''}
${tiles?`<div class="dirs">${tiles}</div>`:''}${scatter(visual,{scope:scatterScope,href:id=>link({open:id})})}
<div class="bar">${seg(TOPIC_SORTS.map(([id,label])=>({label,on:sort===id,href:link({sort:id==='heat'?null:id})})),'排序')}<details class="topic-options"><summary>筛选 · ${escape(filterLabel)}</summary><div class="bar">${seg([{label:'平台标签',on:basis==='platform',href:link({basis:null})},{label:'标题／简介线索',on:basis==='text',href:link({basis:'text'})},{label:'全部线索',on:basis==='all',href:link({basis:'all'})}],'红果依据')}${seg([{label:'全部题材',on:direction!=='hit',href:link({direction:null})},{label:'有方向线索',on:direction==='hit',href:link({direction:'hit'})}],'方向')}
<form method="get" action="${escape(base+'/data')}" class="rkc"><input type="hidden" name="view" value="topics"><input type="hidden" name="platform" value="hongguo"><input type="hidden" name="win" value="${number(win)}">${direction?'<input type="hidden" name="direction" value="hit">':''}${basis!=='platform'?`<input type="hidden" name="basis" value="${escape(basis)}">`:''}${sort!=='heat'?`<input type="hidden" name="sort" value="${escape(sort)}">`:''}<label for="adx-end">ADX 截至</label><input id="adx-end" name="endDate" type="date" value="${escape(endDate??'')}"><button class="btn" type="submit">查看</button></form></div></details></div>
${direction==='hit'&&adx?`<p class="note">${adx.partial?'ADX 仅显示当前页，红果保留全部题材；':'只显示有 ADX 原标签方向线索的题材；'}其他题材未显示不等于不适合。</p>`:''}
<p class="swipehint">左右滑动表格可查看完整数字</p><div class="card cq"><div class="tw" role="region" aria-label="红果题材统计表，可左右滚动" tabindex="0"><div class="row tp th"><span>题材</span><span>收录</span><span style="text-align:right">热度</span><span>${win} 天走势</span><span>涨跌</span><span>我们</span></div>${lines}${adxOnly}${!lines&&!adxOnly?'<div class="row" style="grid-template-columns:1fr"><span class="note">暂无可核实的题材</span></div>':''}</div></div>
${adx?.partial?`<p class="note">ADX 题材当前第 ${number(adx.summaryPage)} / ${number(adx.totalPages)} 页；红果题材在其他页可能仍有 ADX 线索，未匹配不代表没有。</p>${pager({page:adx.summaryPage,pages:adx.totalPages,href:page=>link({adxTopicsPage:page>1?page:null}),anchor:''})}`:''}
${board&&open==='unclassified'?`<div class="card cq"><div class="xpw"><div class="xp" style="grid-template-columns:minmax(0,1fr)">${worksBlock('unclassified',board.untagged)}</div></div></div>`:''}
${board?'<p class="note">“我们”总数待核；题材可重复归属，不同题材的收录数不能相加当作总数。</p>':''}`;
}
