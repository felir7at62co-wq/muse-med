/**
 * The data board (数据榜, mockup 第九版 data.html) read from the data station with the viewer's own sign-in: 榜单 by
 * platform, board and day, week or month, with the 7-day rank trend and an opened row's last 30 days; 储备, the
 * automatic picks and their transcription, without any 「转写」 button (owner 11-27: tell Muse instead); 设置 for
 * administrators. No script: views, filters and the open row are links (the title's link covers its row, so the row
 * can hold the link to our script); settings are forms.
 */
import {escape,number,time,seg,icon,ICONS} from '../html.mjs';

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
.res{grid-template-columns:minmax(200px,1.6fr) 96px minmax(120px,.8fr) minmax(140px,1fr) 96px 110px;min-width:860px}
.col5{grid-template-columns:16px minmax(160px,1.4fr) 140px 130px 110px;min-width:640px}.col5 form{display:inline}
.sd.failed i{background:var(--danger)}.sd.failed{color:var(--danger)}.sd.queued i{background:var(--amber)}
.hov:hover{background:var(--hover)}.row.hov{position:relative}.row.hov a.open{color:inherit;text-decoration:none}.row.hov a.open::after{content:'';position:absolute;inset:0}.row.hov a.open:focus-visible{outline:none}.row.hov:has(a.open:focus-visible){outline:2px solid var(--accent);outline-offset:-2px}.row.hov a.t{position:relative;z-index:1}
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
@media (max-width:760px){.xp{grid-template-columns:1fr}.stats.s3{grid-template-columns:1fr 1fr}.dirs{grid-template-columns:1fr 1fr}.af{grid-template-columns:1fr}}`;

const PLATFORMS=[['hongguo','红果'],['lvpaopao','绿泡泡'],['fanqie','番茄'],['qimao','七猫'],['douyin','抖音']];
const PERIODS=[['day','日榜'],['week','周榜'],['month','月榜']];
const dot=(state,label)=>`<span class="sd ${escape(state)}"><i></i>${escape(label)}</span>`;
const big=value=>value===null||value===undefined?'—':value>=1e8?(value/1e8).toFixed(1)+'亿':value>=1e4?(value/1e4).toLocaleString('zh-CN',{maximumFractionDigits:value>=1e7?0:1})+'万':number(Math.round(value));
const query=params=>{const search=new URLSearchParams();for(const [key,value] of Object.entries(params))if(value!==null&&value!==undefined&&value!=='')search.set(key,String(value));const text=search.toString();return text?'?'+text:'';};
const md=date=>date?Number(date.slice(5,7))+'-'+date.slice(8,10):'';

/** The views of the data board; 设置 only for administrators. */
const viewsSeg=(base,view,admin)=>seg([['board','榜单'],['topics','题材'],['reserve','储备'],...admin?[['settings','设置']]:[]].map(([id,label])=>({label,on:view===id,href:base+'/data'+query({view:id==='board'?null:id})})),'看法');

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
 * 「我们」: the script library's copy of a drama, linked when the viewer may read the library.
 * @param {{id:number,state:string,episodes:number,total:number|null}|null} script Matching script.
 * @param {{base:string}} ctx Links.
 * @returns {string} HTML.
 */
function oursCell(script,{base}){
 if(!script)return dot('none','没有');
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

/**
 * 榜单.
 * @param {object} data `base`, `admin`, the filters (`platform`, `boards`, `board`, `period`, `date`, `older`, `newer`, `q`, `open`), `rows` (each with `id`, `rank`, `title`, `meta`, `metrics`, `change`, `isNew`, `ranks`, `script`, and for week and month `daysOnBoard`, `averageRank`, `bestRank`), the opened row's `detail`, `updatedAt` and `notice`.
 * @returns {string} Page body.
 */
export function dataBoardBody({base,admin,platform,boards,board,period,date,start,end,older,newer,q,rows,open,detail,updatedAt,notice}){
 const link=changes=>base+'/data'+query({platform,board,period,date,q,...changes});
 const daily=period==='day',labels=[...new Set(rows.flatMap(row=>row.metrics.map(metric=>metric.label)))].slice(0,3);
 const columns=daily?`44px minmax(200px,1.8fr) 116px repeat(${labels.length},92px) 70px 90px`:`52px minmax(200px,1.8fr) 116px 64px 64px 64px repeat(${labels.length},92px)`;
 const minWidth=(daily?44+220+116+70+90:52+220+116+192)+labels.length*92+16*(labels.length+6)+32;
 const shown=q?rows.filter(row=>row.title.includes(q)):rows;
 const have=shown.filter(row=>row.script?.state==='final').length,running=shown.filter(row=>row.script&&row.script.state!=='final').length;
 const head=`<div class="row th" style="grid-template-columns:${columns};min-width:${minWidth}px"><span style="text-align:right">${daily?'名次':'排名'}</span><span>作品</span><span>我们</span>${daily?'':'<span style="text-align:right">上榜天数</span><span style="text-align:right">平均</span><span style="text-align:right">最高</span>'}${labels.map(label=>`<span style="text-align:right">${escape(label)}</span>`).join('')}${daily?'<span>变化</span><span>7 天</span>':''}</div>`;
 const lines=shown.map(row=>{
  const opened=open===row.id,value=label=>row.metrics.find(metric=>metric.label===label)?.value;
  const cells=`<span class="num ${row.rank!==null&&row.rank<4?'rk1':'off'}">${row.rank===null?'—':number(row.rank)}</span><span class="two"><b><a class="open" href="${escape(link({open:opened?null:row.id})+'#w-'+encodeURIComponent(row.id))}" aria-expanded="${opened}">${escape(row.title)}</a></b><span>${escape(row.meta)}</span></span><span>${oursCell(row.script,{base})}</span>${daily?'':`<span class="num off">${number(row.daysOnBoard)}</span><span class="num off">${row.averageRank===null?'—':row.averageRank.toFixed(1)}</span><span class="num off">${row.bestRank===null?'—':number(row.bestRank)}</span>`}${labels.map(label=>`<span class="num">${big(value(label))}</span>`).join('')}${daily?`<span>${move(row)}</span>${spark(row.ranks)}`:''}`;
  const facts=opened&&detail?`<div class="xpw"><div class="xp">${detail.days.length?chart(detail.days):'<p class="note">这段时间没有名次</p>'}${detail.douyin?douyinChart(detail.douyin):''}<div class="kv">${detail.metrics.slice(3).map(metric=>`<span>${escape(metric.label)}</span><span>${big(metric.value)}</span>`).join('')}<span>首次上榜</span><span>${escape(detail.first??'—')}</span><span>近 30 天上榜</span><span>${number(detail.onBoard)} 天</span><span>最高名次</span><span>${detail.best===null?'—':'#'+number(detail.best)}</span>${detail.topics?`<span>题材</span><span>${escape(detail.topics)}</span>`:''}${row.script?`<span>我们</span><span><a class="t" href="${escape(base+'/scripts/'+row.script.id)}">剧本 v${number(row.script.version)}</a></span>`:''}${detail.sourceUrl?`<span>原剧</span><span><a class="t" href="${escape(detail.sourceUrl)}" target="_blank" rel="noopener noreferrer">打开</a></span>`:''}</div></div>${detail.clips?clipsPanel(detail.clips):''}</div>`:'';
  return `<div class="row hov" id="w-${escape(row.id)}" style="grid-template-columns:${columns};min-width:${minWidth}px">${cells}</div>${facts}`;
 }).join('');
 const dateText=daily?md(date):period==='week'?`${md(start)}–${md(end)}`:`${Number(date.slice(5,7))}月`;
 return `<style>${DATA_CSS}</style><div class="head"><h1>数据榜</h1>${viewsSeg(base,'board',admin)}<span class="sp"></span>${seg(PERIODS.map(([id,label])=>({label,on:period===id,href:link({period:id,date:null,open:null})})),'周期')}
${date?`<span class="date"><a class="ib${older?'':' off'}" href="${escape(older?link({date:older,open:null}):'#')}" aria-label="往前">${icon('<path d="M10 3.5 5.5 8l4.5 4.5"></path>')}</a>${escape(dateText)}<a class="ib${newer?'':' off'}" href="${escape(newer?link({date:newer,open:null}):'#')}" aria-label="往后">${icon('<path d="M6 3.5l4.5 4.5L6 12.5"></path>')}</a></span>`:''}</div>
${notice?`<p class="notice" role="status">${escape(notice)}</p>`:''}
<div class="bar">${seg(PLATFORMS.map(([id,label])=>({label,on:platform===id,href:base+'/data'+query({platform:id,period})})),'平台')}<div class="chips" role="group" aria-label="榜单">${boards.map(name=>`<a href="${escape(link({board:name,open:null,date:null}))}"${name===board?' aria-current="page"':''}>${escape(name)}</a>`).join('')}</div>
<form class="sf" method="get" action="${escape(base+'/data')}">${['platform','board','period','date'].map(key=>({platform,board,period,date})[key]?`<input type="hidden" name="${key}" value="${escape(({platform,board,period,date})[key])}">`:'').join('')}<input type="search" name="q" value="${escape(q)}" placeholder="搜索" aria-label="搜索"></form></div>
<div class="stats s3"><div class="stat"><span class="sl">上榜</span><span class="sv big">${number(shown.length)}</span></div>
<div class="stat"><span class="sl">我们有剧本</span><span class="sv">${number(have)}<span class="note"> / ${number(shown.length)}</span></span><span class="meter" role="img" aria-label="${escape(`有剧本 ${have} / ${shown.length}`)}"><i style="width:${shown.length?(100*have/shown.length).toFixed(1):0}%"></i></span></div>
<div class="stat"><span class="sl">正在转写</span><span class="sv">${number(running)}</span></div></div>
<div class="card cq"><div class="tw">${head}${lines||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有作品</span></div>'}</div></div>
<p class="note">数据更新于 ${escape(updatedAt?time(updatedAt):'—')}</p>`;
}

const JOB_STATES={queued:['queued','排队'],downloading:['running','下载中'],transcribing:['running','转写中'],checking:['running','检查中'],published:['have','可下载'],failed:['failed','失败'],'needs-attention':['failed','待处理'],rejected:['none','复核淘汰']};
/**
 * 储备: the automatic picks with collection, Douyin topic views, transcription progress and the script; no 转写 button.
 * @param {{base:string,admin:boolean,board:object,filter:string,total:number,scripts:Map<string,object>}} data Station `HitBoard` for the filter, the reserve's size over every filter, and the library's scripts by station work id.
 * @returns {string} Page body.
 */
export function reserveBody({base,admin,board,filter,total,scripts}){
 const filters=[['all','全部'],['script','有剧本'],['active','转写中'],['queued','排队中'],['failed','失败']];
 const lines=board.items.map(item=>{
  const job=item.job,[state,word]=job?JOB_STATES[job.state]??['running',String(job.state)]:[null,null];
  const episodes=Number(job?.progress?.totalEpisodes??item.work.episodeCount??0),done=job?.state==='published'?episodes:Math.min(episodes,Number(job?.progress?.episode??0));
  const why=job?.state==='rejected'?job.review?.reason:job?.lastError?.reason;
  const progress=!job?'<span class="note">—</span>':(state==='running'||state==='have')&&episodes>0
   ?`<span class="rbody" title="${escape(word)}"><span class="track"><i style="width:${(100*done/episodes).toFixed(1)}%"></i></span><span class="note">${number(done)}/${number(episodes)}</span></span>`
   :`<span${why?` title="${escape(why)}"`:''}>${dot(state,word)}</span>`;
  const script=scripts.get(item.work.id)??null;
  const ours=script?oursCell(script,{base}):item.script?dot('have','有剧本'):'<span class="note">—</span>';
  return `<div class="row res"><span class="two"><b>${escape(item.work.title??'（无标题）')}</b><span>${escape(item.work.tags.slice(0,3).join(' · '))}</span></span>
<span class="num">${big(item.evaluation?.collection?.value??null)}</span><span class="num">${big(item.evaluation?.douyin?.viewCount??null)}</span>${progress}
<span class="tm">${escape(job?.qualifiedAt?md(new Date(Date.parse(job.qualifiedAt)+8*3_600_000).toISOString().slice(0,10)):'—')}</span><span>${ours}</span></div>`;
 }).join('');
 const s=board.summary,listed=Number.isSafeInteger(board.total)?board.total:board.items.length;
 return `<style>${DATA_CSS}</style><div class="head"><h1>数据榜</h1>${viewsSeg(base,'reserve',admin)}</div>
<div class="stats"><div class="stat"><span class="sl">储备</span><span class="sv big">${number(total)}</span></div><div class="stat"><span class="sl">有剧本</span><span class="sv">${number(s.stock)}</span></div><div class="stat"><span class="sl">转写中</span><span class="sv">${number(s.active)}</span></div><div class="stat"><span class="sl">排队</span><span class="sv">${number(s.queued)}</span></div></div>
<div class="bar">${seg(filters.map(([id,label])=>({label,on:filter===id,href:base+'/data'+query({view:'reserve',filter:id==='all'?null:id})})),'状态')}</div>
<div class="card"><div class="tw"><div class="row res th"><span>作品</span><span style="text-align:right">收藏</span><span style="text-align:right">抖音话题</span><span>进度</span><span>入选</span><span>剧本</span></div>${lines||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有作品</span></div>'}</div></div>
<p class="note">${listed>board.items.length?`列出前 ${number(board.items.length)} 部，共 ${number(listed)} 部 · `:''}数据更新于 ${escape(time(Date.parse(board.generatedAt)))}</p>`;
}

const COLLECTOR_STATES={idle:['off','等着'],running:['run','在采'],success:['ok','正常'],failed:['bad','失败'],not_configured:['off','没配']};
/**
 * 设置 (administrators): the collection interval, each platform's collector with 「立刻采一次」, the Douyin accounts and the
 * 绿泡泡 collector on the Mac.
 * @param {{base:string,csrf:string,settings:{intervalHours:number},collectors:object[],notice:string|null,bad?:boolean,douyin:object|null,lvpaopao:object|null,loginRequested?:boolean}} data Station settings, collectors, the Douyin account list and the 绿泡泡 collector status (`{error}` when one could not be read; 绿泡泡 null when the station has none), whether a login was just requested, and a notice (`bad` for a failure).
 * @returns {string} Page body.
 */
export function dataSettingsBody({base,csrf,settings,collectors,notice,bad=false,douyin,lvpaopao,loginRequested=false}){
 const name=Object.fromEntries(PLATFORMS);
 const hidden=`<input type="hidden" name="csrf" value="${escape(csrf)}">`;
 const lines=collectors.map(item=>{const [state,word]=COLLECTOR_STATES[item.state]??['off',item.state];return `<div class="row col5"><span class="dot ${state}"></span><span class="two"><b>${escape(name[item.platform]??item.platform)}</b><span${state==='bad'?' class="err"':''}>${escape([word,item.message].filter(Boolean).join(' · '))}</span></span>
<span class="tm">${number(item.count)} 部</span><span class="tm">${escape(item.lastSuccessAt?time(Date.parse(item.lastSuccessAt)):'—')}</span>
<span style="text-align:right"><form method="post" action="${escape(base+'/data/collect')}">${hidden}<input type="hidden" name="platform" value="${escape(item.platform)}"><button class="btn ghost sm" type="submit">立刻采一次</button></form></span></div>`;}).join('');
 const hours=[1,2,6,12,24];
 return `<style>${DATA_CSS}</style><div class="head"><h1>数据榜</h1>${viewsSeg(base,'settings',true)}</div>
${notice?`<p class="notice${bad?' bad':''}" role="status">${escape(notice)}</p>`:''}
<div class="card"><form class="qf2" method="post" action="${escape(base+'/data/settings')}">${hidden}<b style="font-weight:500">采集间隔</b><select name="hours" aria-label="采集间隔">${[...new Set([...hours,settings.intervalHours])].sort((a,b)=>a-b).map(value=>`<option value="${value}"${value===settings.intervalHours?' selected':''}>${value===24?'每天':value+' 小时'}</option>`).join('')}</select><button class="btn dark sm" type="submit">保存</button></form></div>
<div class="card"><div class="tw"><div class="row col5 th"><span></span><span>采集</span><span>作品</span><span>上次成功</span><span></span></div>${lines||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有采集</span></div>'}</div></div>
${douyinCard({base,hidden,douyin})}
${lvpaopaoCard({base,hidden,lvpaopao,loginRequested})}`;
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
 const capturedAt=status.loginScreen?.capturedAt;
 const watch=status.state!=='not_configured'&&(waiting||status.state==='waiting-login'||(loginRequested&&status.wechat?.loggedIn!==true));
 const screenUrl=base+'/data/lvpaopao/screen';
 const source=capturedAt?`src="${escape(screenUrl+'?at='+encodeURIComponent(capturedAt))}" `:'';
 const caption=capturedAt?`<figcaption class="note">${escape(at(capturedAt))}</figcaption>`:'';
 const screen=capturedAt||watch?`<figure class="qr"${capturedAt?'':' hidden'}><img ${source}data-source="${escape(screenUrl)}" alt="Mac 上微信的登录窗口" data-refresh="20">${caption}</figure>
<script src="${escape(base+'/assets/lvpaopao.js?v=2')}" defer></script>`:'';
 return `${head}<div class="card"><div class="tw"><div class="row lvp th"><span></span><span>状态</span><span>心跳</span><span>上次成功</span><span>微信</span></div>
<div class="row lvp"><span class="dot ${state}"></span><span class="two"><b>${escape(status.label??status.state)}</b>${status.message?`<span class="note${state==='bad'?' bad':''}">${escape(status.message)}</span>`:''}</span>
<span class="tm">${escape(at(status.lastHeartbeatAt))}</span><span class="tm">${escape(at(status.lastSuccessAt))}</span><span>${escape(WECHAT(status.wechat))}</span></div></div>${button}${screen}</div>`;
}

// Whether a topic rose or fell over the window: a fraction of its first day with heat.
const upDown=change=>change===null||change===undefined?'<span class="note">—</span>':Math.abs(change)<0.005?'<span class="note">—</span>':change>0?`<span class="up">▲ ${(100*change).toFixed(0)}%</span>`:`<span class="down">▼ ${(-100*change).toFixed(0)}%</span>`;
// A heat line with the area under it; a day without a value breaks the line.
function sparkArea(values,width=120,height=28){
 const known=values.filter(value=>value!==null&&value!==undefined);
 if(known.length<2)return `<svg class="sp2" width="${width}" height="${height}" aria-hidden="true"></svg>`;
 const low=Math.min(...known),high=Math.max(...known),span=high-low||1,x=index=>2+index*(width-6)/(values.length-1),y=value=>3+(1-(value-low)/span)*(height-6);
 const runs=[];let run=[];
 values.forEach((value,index)=>{if(value===null||value===undefined){if(run.length)runs.push(run);run=[];return;}run.push(`${x(index).toFixed(1)},${y(value).toFixed(1)}`);});
 if(run.length)runs.push(run);
 return `<svg class="sp2" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">${runs.filter(run=>run.length>1).map(run=>`<polygon points="2,${height} ${run.join(' ')} ${run.at(-1).split(',')[0]},${height}" fill="currentColor" opacity=".1"></polygon><polyline points="${run.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"></polyline>`).join('')}</svg>`;
}
// The opened topic's heat over the window, with the first, middle and last date under it.
function heatChart(series,label){
 const values=series.map(day=>day.heat),known=values.filter(value=>value!==null);
 if(known.length<2)return '<p class="note">这段时间热度不够画</p>';
 const low=Math.min(...known),high=Math.max(...known),span=high-low||1,w=300,h=100,x=index=>series.length>1?index*w/(series.length-1):w/2,y=value=>4+(1-(value-low)/span)*(h-8);
 const runs=[];let run=[];
 values.forEach((value,index)=>{if(value===null){if(run.length)runs.push(run);run=[];return;}run.push(`${x(index).toFixed(1)},${y(value).toFixed(1)}`);});
 if(run.length)runs.push(run);
 return `<div class="ch"><span class="y0">${big(high)}</span><span class="y1">${big(low)}</span><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${escape(label)}走势"><line x1="0" x2="${w}" y1="${h-0.5}" y2="${h-0.5}" stroke="var(--line2)" vector-effect="non-scaling-stroke"/>${runs.map(run=>run.length>1?`<polygon points="0,${h} ${run.join(' ')} ${w},${h}" fill="currentColor" opacity=".08"></polygon><polyline points="${run.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`:`<circle cx="${run[0].split(',')[0]}" cy="${run[0].split(',')[1]}" r="2.5" fill="currentColor"/>`).join('')}</svg><span class="xs"><span>${md(series[0].date)}</span><span>${md(series[Math.floor(series.length/2)].date)}</span><span>${md(series.at(-1).date)}</span></span></div>`;
}
// Heat against change: to the right is hotter, above the line is rising. Only the hottest and the biggest movers are named.
function scatter(themes){
 const list=themes.filter(topic=>topic.heat>0&&topic.change!==null),width=640,height=220,pad={l:48,r:16,t:16,b:26};
 if(list.length<2)return '';
 const lows=Math.log10(Math.min(...list.map(topic=>topic.heat))*0.8),highs=Math.log10(Math.max(...list.map(topic=>topic.heat))*1.25);
 const reach=Math.max(0.1,...list.map(topic=>Math.abs(topic.change)))*1.15;
 const x=value=>pad.l+(Math.log10(value)-lows)/(highs-lows)*(width-pad.l-pad.r),y=value=>pad.t+(1-(value+reach)/(2*reach))*(height-pad.t-pad.b);
 const wanted=new Set([...list].sort((a,b)=>Math.abs(b.change)-Math.abs(a.change)).slice(0,6).concat([...list].sort((a,b)=>b.heat-a.heat).slice(0,5)).map(topic=>topic.id)),placed=[];
 const dots=[...list].sort((a,b)=>b.heat-a.heat).map(topic=>{
  const cx=x(topic.heat),cy=y(topic.change);let label='';
  if(wanted.has(topic.id)&&!placed.some(([px,py])=>Math.abs(px-cx)<56&&Math.abs(py-cy)<13)){
   placed.push([cx,cy]);const left=cx>width-90;
   label=`<text x="${(cx+(left?-9:9)).toFixed(1)}" y="${(cy+4).toFixed(1)}" font-size="11" fill="var(--ink2)"${left?' text-anchor="end"':''}>${escape(topic.label)}</text>`;
  }
  return `<g><title>${escape(topic.label)}：在榜 ${number(topic.count)} 部，热度 ${big(topic.heat)}，${topic.since?md(topic.since)+' 起 ':''}${topic.change>0?'+':''}${(100*topic.change).toFixed(0)}%</title><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="currentColor" stroke="var(--card)" stroke-width="2"></circle>${label}</g>`;
 }).join('');
 const pct=value=>(value>0?'+':'')+(100*value).toFixed(0)+'%';
 return `<div class="card sc" style="color:var(--accent)"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="每个题材的热度和涨跌"><line x1="${pad.l}" x2="${width-pad.r}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="var(--line2)"/><text x="${pad.l-6}" y="${(y(reach*0.87)+4).toFixed(1)}" font-size="10" fill="var(--ink2)" text-anchor="end">${pct(reach*0.87)}</text><text x="${pad.l-6}" y="${(y(0)+4).toFixed(1)}" font-size="10" fill="var(--ink2)" text-anchor="end">0</text><text x="${pad.l-6}" y="${(y(-reach*0.87)+4).toFixed(1)}" font-size="10" fill="var(--ink2)" text-anchor="end">${pct(-reach*0.87)}</text><text x="${pad.l+4}" y="${pad.t+2}" font-size="10" fill="var(--ink2)">在涨</text><text x="${pad.l+4}" y="${height-pad.b-6}" font-size="10" fill="var(--ink2)">在跌</text><text x="${width-pad.r}" y="${height-8}" font-size="10" fill="var(--ink2)" text-anchor="end">热度</text>${dots}</svg></div>`;
}

const TOPIC_SORTS=[['heat','按热度'],['change','按涨幅'],['count','按部数']];
/**
 * 题材: how many works carry each topic, their summed heat, and whether that is rising.
 * @param {{base:string,admin:boolean,platform:string,win:number,sort:string,open:string|null,board:object|null,notice:string|null}} data The filters and the station's `ThemeBoard` (with each topic's works carrying their script).
 * @returns {string} Page body.
 */
export function topicsBody({base,admin,platform,win,sort,open,board,notice}){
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
${opened?`<div class="xpw"><div class="xp">${heatChart(everyDay(topic),metric)}<div class="wl2">${topic.works.slice(0,20).map(work=>`<span><i>${work.rank===null?'—':number(work.rank)}</i><b>${escape(work.title??'（无标题）')}</b>${oursCell(work.script,{base})}</span>`).join('')||'<span class="note">这段时间没有在榜的剧</span>'}</div></div></div>`:''}`;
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
