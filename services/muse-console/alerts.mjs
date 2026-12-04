/**
 * The line at the top of every console page when something is stopping work (owner 11-29): a connector of the viewer's
 * that expired or failed, and, for the owner and administrators, a model line whose latest call in the last 30 minutes
 * was refused for an unpaid balance. Each item says where to fix it. Nothing is shown while all is well.
 *
 * Connector states come from the gateway with the viewer's own sign-in and are kept a minute per viewer, so a page view
 * costs at most one short gateway call a minute; a slow gateway never holds the page longer than `waitMs`. The line
 * check is one bounded query over the console's own copy of the request log, kept a minute for everyone.
 */
import {escape} from './html.mjs';
import {CONNECTORS} from './connectors.mjs';

/** How long an answer is reused, and the longest a page waits for the gateway. */
export const ALERT_TTL_MS=60_000,ALERT_WAIT_MS=1500;
/** The window a refused line is looked for in. */
export const LINE_WINDOW_MS=30*60_000;

/**
 * Model lines whose latest call in the window was refused with HTTP 402 (the supplier's balance ran out).
 * @param {import('node:sqlite').DatabaseSync} db Console export database.
 * @param {{now:number,windowMs?:number}} options Time and window.
 * @returns {{provider:string,at:number}[]} Lines and the time of that call, newest first.
 */
export function unpaidLines(db,{now,windowMs=LINE_WINDOW_MS}){
 const rows=db.prepare(`SELECT provider,MAX(started_at) at FROM requests WHERE started_at>=? GROUP BY provider`).all(now-windowMs);
 const latest=db.prepare('SELECT http_status FROM requests WHERE provider=? AND started_at=? ORDER BY id DESC LIMIT 1');
 return rows.filter(row=>Number(latest.get(row.provider,row.at)?.http_status)===402).map(row=>({provider:row.provider,at:Number(row.at)})).sort((a,b)=>b.at-a.at);
}

/**
 * Alerts kept per viewer and refreshed in the background of page views.
 * @param {{connectors?:{list(session:string):Promise<{id:string,state:string}[]>}|null,records:()=>import('node:sqlite').DatabaseSync,now?:()=>number,ttlMs?:number,waitMs?:number}} deps Connector source (absent when the console has none), the export database and a clock.
 * @returns {{warm(viewer:{session:string},admin:boolean):Promise<void>,of(viewer:{session:string},admin:boolean):{connectors:{id:string,name:string,state:string}[],lines:{provider:string,at:number}[]}}} Alerts.
 */
export function createAlerts({connectors=null,records,now=Date.now,ttlMs=ALERT_TTL_MS,waitMs=ALERT_WAIT_MS}){
 const byViewer=new Map(),pending=new Map();
 let lines={at:0,value:[]};
 const names=new Map(CONNECTORS.map(item=>[item.id,item.name]));
 function readLines(){
  if(now()-lines.at<ttlMs)return lines.value;
  let value=[];
  try{value=unpaidLines(records(),{now:now()});}catch(error){console.warn(JSON.stringify({level:'warn',code:'alert_lines_failed',reason:String(error?.message??'').slice(0,60)}));}
  lines={at:now(),value};
  return value;
 }
 return {
  async warm(viewer){
   if(!connectors)return;
   const hit=byViewer.get(viewer.session);
   if(hit&&now()-hit.at<ttlMs)return;
   let read=pending.get(viewer.session);
   if(!read){
    read=connectors.list(viewer.session).then(states=>{
     byViewer.set(viewer.session,{at:now(),value:states.filter(item=>item.state==='expired'||item.state==='failed').map(item=>({id:item.id,name:names.get(item.id)??item.id,state:item.state}))});
     if(byViewer.size>1000)byViewer.delete(byViewer.keys().next().value);
    }).catch(()=>{byViewer.set(viewer.session,{at:now(),value:hit?.value??[]});}).finally(()=>pending.delete(viewer.session));
    pending.set(viewer.session,read);
   }
   let timer;
   await Promise.race([read,new Promise(resolve=>{timer=setTimeout(resolve,waitMs);})]);
   clearTimeout(timer);
  },
  of(viewer,admin){
   return {connectors:byViewer.get(viewer.session)?.value??[],lines:admin?readLines():[]};
  },
 };
}

const clock=at=>new Date(at+8*3_600_000).toISOString().slice(11,16);

// What each connector's token reads. None of them carries generation: 出图, 出片 and 转写 use the model lines and the
// script folders, so the line names the data that stops and says generation is unaffected.
const STOPS={
 jubian:'剧变项目的分镜、任务和剧变导入停在最后一次同步',
 nexus:'按天读原剧消耗会停，数字停在最后一次读到的结果',
 'drama-shell':'剧壳查剧会停',
 // The owner's 剧变 access token: refused, the gateway goes back to the call log; unreachable at save, it keeps trying the token.
 'jubian-billing':{expired:'扣费改回读剧变调用日志，调用多时会漏读，漏读的扣费待对账',failed:'网关会再用它读剧变，读通之前的扣费待对账'},
};

/**
 * The top line, or nothing when there is no alert. Several alerts fold into one summary that opens on click.
 * @param {string} base Console base path.
 * @param {{connectors:{id:string,name:string,state:string}[],lines:{provider:string,at:number}[]}} alerts From `of`.
 * @returns {string} HTML.
 */
export function alertBanner(base,{connectors,lines}){
 const items=[
  ...connectors.map(item=>{
   const state=item.state==='expired'?'过期了':'连不上',stop=STOPS[item.id];
   return `<a class="alert-i" href="${escape(base+'/connectors?c='+encodeURIComponent(item.id))}"><b>${escape(item.name)}连接器${state}</b><span>${escape((typeof stop==='object'?stop[item.state]:stop)??'用到它的读数会停')}；出图、出片和转写照常</span><span class="alert-go">去连接器</span></a>`;
  }),
  ...lines.map(item=>`<a class="alert-i" href="${escape(base+'/server')}"><b>线路 ${escape(item.provider)} 余额不足</b><span>${escape(clock(item.at))} 起调用被拒，找主人充值</span><span class="alert-go">去服务器状态</span></a>`),
 ];
 if(!items.length)return '';
 if(items.length===1)return `<div class="alert" role="alert">${items[0]}</div>`;
 const names=[...connectors.map(item=>item.name+'连接器'),...lines.map(item=>'线路 '+item.provider)].join('、');
 return `<div class="alert" role="alert"><details><summary><b>${items.length} 条告警</b><span>${escape(names)}需要处理</span></summary>${items.join('')}</details></div>`;
}

/** Classes for the line; added to the console's stylesheet. */
export const ALERT_CSS=`.alert{display:flex;flex-direction:column;gap:1px;border-radius:12px;overflow:hidden;border:.5px solid color-mix(in srgb,var(--danger) 40%,transparent)}
.alert summary{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;padding:10px 14px;background:color-mix(in srgb,var(--danger) 12%,var(--card));color:var(--ink);cursor:pointer;list-style:none}
.alert summary::-webkit-details-marker{display:none}.alert summary b{font-weight:500;color:var(--danger)}.alert summary span{font-size:12px;color:var(--ink2)}
.alert summary::after{content:'展开';margin-left:auto;font-size:12px;color:var(--ink2)}.alert details[open] summary::after{content:'收起'}
.alert-i{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;padding:10px 14px;background:color-mix(in srgb,var(--danger) 12%,var(--card));color:var(--ink);text-decoration:none}
.alert-i:hover{background:color-mix(in srgb,var(--danger) 18%,var(--card))}.alert-i b{font-weight:600;color:var(--danger)}.alert-i span{font-size:12px;color:var(--ink2)}
.alert details .alert-i+.alert-i{border-top:.5px solid color-mix(in srgb,var(--danger) 22%,transparent)}
.alert-i .alert-go{margin-left:auto;color:var(--danger);font-weight:500;white-space:nowrap}`;
