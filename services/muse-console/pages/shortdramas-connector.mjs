/** The 短剧创作者中心 source settings: company-wide, administrators only. It states what the station's last reads did and holds the write-only Cookie form, the pause switch and the trial read. No script; every dynamic value passes through `escape`. */
import {escape,number,time,pill} from '../html.mjs';
import {SHORTDRAMAS_BOARDS} from '../shortdramas.mjs';

/** Why the station says a read failed, in the words this card shows. */
export const SHORTDRAMAS_REASONS=Object.freeze({'login-expired':'短剧创作者中心登录已过期','access-denied':'创作者中心拒绝访问','risk-control':'创作者中心要求检查账号安全',
 'rate-limited':'创作者中心限制了访问频率',network:'数据站连不上创作者中心','site-changed':'创作者中心页面变了，要开发处理',incomplete:'榜单没有读完整',
 'budget-exhausted':'今天的读取次数用完了',paused:'读取已暂停','not-configured':'数据站还没有配置凭证存储',unknown:'读取未完成'});
const DONE={'shortdramas-saved':'短剧创作者中心凭证已加密保存','shortdramas-paused':'已暂停读取','shortdramas-resumed':'已恢复读取','shortdramas-probed':'试读完成，结果在下面',
 'shortdramas-nochange':'没有改动：Cookie 留空表示不更新'};
const BAD_COOKIE='Cookie 格式不对（要整行 Cookie 请求头，或 Cookie-Editor 导出的 JSON），没有保存';
/** The category sentences the station gives with a 400 (it never echoes what was sent); only these reach the notice, so the address cannot make the page say anything else. */
export const SHORTDRAMAS_WHY=Object.freeze(['Cookie 是空的','Cookie 太长','Cookie 里有换行或控制字符','Cookie JSON 的格式不对','Cookie 里有格式不对的一段','Cookie 里没有可用的一段','请求内容不对']);
const FAILED={400:BAD_COOKIE,invalid:BAD_COOKIE,403:'只有管理员可以改短剧创作者中心的设置',503:'短剧创作者中心凭证存储尚未配置'};

/**
 * The notice the source settings show after one of their forms.
 * @param {URLSearchParams} params Query of the 连接器 page.
 * @returns {{text:string,bad:boolean}|null} Notice, or null.
 */
export function shortdramasNotice(params){
 const done=DONE[params.get('n')];
 if(done)return {text:done,bad:false};
 const error=params.get('e'),why=params.get('w');
 if(error==='400'&&SHORTDRAMAS_WHY.includes(why))return {text:why==='请求内容不对'?'没有生效：请求内容不对':`Cookie 没有保存：${why}`,bad:true};
 return error?{text:FAILED[error]??(['unavailable','timeout','unreachable','bad_response','504'].includes(error)?'数据站太久没回，没有确认是否生效，过一会儿刷新看看':'没成功，稍后再试'),bad:true}:null;
}

/** What an expired login adds: the station stops reading until the Cookie is saved again. */
const STOPPED='已停止读取。重新复制 Cookie，在下面更新凭证后恢复';

/**
 * What the card says about the connection. A login that the last read found expired stays 已过期 until the Cookie is saved again; a Cookie
 * saved after the last read waits for the next one. When the Cookie says when it ends, that date counts too: past it 已过期, and within
 * `warnMs` of it (never with `warnMs` 0) 快到期 in place of 已连接.
 * @param {{status:{manageable?:boolean,saved?:boolean,updatedAt?:string|null,cookieExpiresAt?:string|null,paused?:boolean,lastRead?:{status:string,reason:string|null,finishedAt:string,returned?:number}|null,budget?:{usedToday:number,limit:number},error?:string}|null,now?:number,warnMs?:number}} data The station's status object and the time and warning lead time.
 * @returns {{dot:'ok'|'warn'|'bad'|'off',label:string,lines:string[]}} The status pill, its word and the lines under it.
 */
export function shortdramasConnectorState({status,now=Date.now(),warnMs=0}){
 if(!status||status.error){
  const reason=({incompatible:'数据站版本不兼容，请核对管理台与数据站的版本',forbidden:'没有管理权限',
   signin:'请重新登录 Muse 后查看',rate_limited:'读取过于频繁，请稍后再试'})[status?.error];
  return {dot:'off',label:'暂不可用',lines:[reason??'数据站没给出短剧创作者中心的连接状态，稍后刷新']};
 }
 if(!status.saved)return {dot:'off',label:'没填',lines:[]};
 const ends=Date.parse(status.cookieExpiresAt??''),read=status.lastRead??null,tried=read?Date.parse(read.finishedAt):NaN,saved=Date.parse(status.updatedAt??'');
 const lines=[];
 if(Number.isFinite(ends))lines.push(`Cookie ${ends<=now?'已在':'将在'} ${time(ends)} 到期`);
 if(read&&Number.isFinite(tried)){
  const when=time(tried);
  lines.push(read.status==='ok'?`最近一次读取：成功${Number.isSafeInteger(read.returned)?`，${number(read.returned)} 条`:''}（${when}）`
   :`最近一次读取失败：${SHORTDRAMAS_REASONS[read.reason]??SHORTDRAMAS_REASONS.unknown}（${when}）`);
 }
 if(status.budget&&Number.isSafeInteger(status.budget.usedToday)&&Number.isSafeInteger(status.budget.limit))lines.push(`今天已读取 ${number(status.budget.usedToday)} 次，上限 ${number(status.budget.limit)} 次`);
 if(ends<=now)return {dot:'warn',label:'已过期',lines:[...lines,STOPPED]};
 if(status.paused)return {dot:'off',label:'已暂停',lines};
 if(!read)return {dot:'off',label:'已保存，还没读过',lines};
 // A Cookie saved after the last read, or a read that only found the pause (lifted since), has not been tried yet.
 if(Number.isFinite(saved)&&Number.isFinite(tried)&&saved>tried||read.status!=='ok'&&read.reason==='paused')return {dot:'off',label:'已更新，等下一次读取',lines};
 if(read.status==='ok')return warnMs>0&&ends-now<warnMs?{dot:'warn',label:'快到期',lines}:{dot:'ok',label:'已连接',lines};
 if(read.reason==='login-expired')return {dot:'warn',label:'已过期',lines:[...lines,STOPPED]};
 return {dot:'bad',label:'读取失败',lines};
}

/** Extra classes for the source settings. */
export const SHORTDRAMAS_CSS=`.cc{display:flex;flex-direction:column;gap:10px;padding:14px 16px}.cc.on{outline:2px solid var(--accent);outline-offset:-2px}.cc h2{margin:0;font-size:15px;display:flex;align-items:center;gap:8px}.cc .st2{display:flex;align-items:center;gap:6px;font-size:13px;margin:0}.cc .bad{color:var(--danger);font-size:12px}.cc details.sdform>summary{display:inline-flex;cursor:pointer;list-style:none}.cc details.sdform>summary::-webkit-details-marker{display:none}
.cc form.sdcred{display:grid;gap:12px;margin:12px 0 0}.sdcred label{display:grid;gap:6px;font-size:13px}.sdcred textarea{box-sizing:border-box;width:100%;min-height:110px;resize:vertical;padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--main);color:var(--ink);font:inherit}
.sdcred .btn{justify-self:start}.sdacts{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 0}.sdacts form{margin:0}.sdsync{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.sdsync select{max-width:100%;height:32px}`;

function probeLine(probe){
 if(!probe)return '';
 const when=Number.isFinite(Date.parse(probe.finishedAt))?`（${time(Date.parse(probe.finishedAt))}）`:'';
 if(!probe.ok)return `<span class="bad" role="status">试读失败：${escape(SHORTDRAMAS_REASONS[probe.reason]??SHORTDRAMAS_REASONS.unknown)}${escape(when)}</span>`;
 const top=(probe.sample??[]).slice(0,3).map(item=>`第 ${number(item.rank)} 名 ${escape(String(item.title??''))}`).join('；');
 return `<span class="good" role="status">试读成功：读到 ${number(probe.returned)} 条${escape(when)}${top?'。'+top:''}</span>`;
}

/**
 * The 短剧创作者中心 section: its heading over a card with the connection status, what the last read did, the credential form (administrators; never filled back in), the pause switch and the trial read.
 * @param {{base:string,csrf:string,status:object|null,probe?:{ok:boolean,reason:string|null,finishedAt:string,returned:number,sample:{rank:number,title:string}[]}|null,notice?:{text:string,bad:boolean}|null,focused?:boolean,now?:number,warnMs?:number}} data Base path, form token, the station's status object, the last trial read, the notice after a form, whether the page was opened on this card, the time and the warning lead time.
 * @returns {string} Section markup.
 */
export function shortdramasConnectorCard({base,csrf,status,probe=null,notice=null,syncNotice=null,focused=false,now=Date.now(),warnMs=0}){
 const {dot,label,lines}=shortdramasConnectorState({status,now,warnMs}),usable=!!status&&!status.error,saved=usable&&status.saved;
 const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${escape(value)}">`;
 const form=usable&&status.manageable?`<details class="sdform"${saved&&!notice?.bad?'':' open'}><summary class="btn">${saved?'更新凭证':'填写凭证'}</summary>
<form class="sdcred" method="post" action="${escape(base+'/data/shortdramas')}">${hidden('csrf',csrf)}
<label>Cookie<textarea name="cookie" autocomplete="off" spellcheck="false" maxlength="16384"${saved?'':' required'} placeholder="粘贴浏览器里复制的整行 Cookie，或 Cookie-Editor 导出的 JSON"></textarea></label>
<p class="note">提交后加密保存，不再显示。整行 Cookie 每段写成 名字=值，用分号隔开，值里不能有空白或分号。已保存后要更新，必须重新粘贴整段；留空表示不更新。</p><button class="btn" type="submit">保存凭证</button></form></details>`
  :usable?'<span class="note">凭证存储未配置，请联系管理员</span>':'';
 const acts=saved?`<div class="sdacts"><form method="post" action="${escape(base+'/data/shortdramas/settings')}">${hidden('csrf',csrf)}${hidden('paused',status.paused?'0':'1')}<button class="btn" type="submit">${status.paused?'恢复读取':'暂停读取'}</button></form>
<form method="post" action="${escape(base+'/data/shortdramas/probe')}">${hidden('csrf',csrf)}<button class="btn" type="submit">试读一次</button></form></div>`:'';
 const sync=saved?`<form class="sdsync" method="post" action="${escape(base+'/data/shortdramas/sync')}">${hidden('csrf',csrf)}
<label for="shortdramas-board">同步榜单</label><select id="shortdramas-board" name="board">${SHORTDRAMAS_BOARDS.map(item=>`<option value="${item.id}">${escape(item.label)}</option>`).join('')}</select>
<button class="btn sm" type="submit"${status.paused?' disabled':''}>同步一次</button></form>`:'';
 const savedAt=saved&&status.updatedAt&&Number.isFinite(Date.parse(status.updatedAt))?`<span class="note">凭证保存于 ${escape(time(Date.parse(status.updatedAt)))}</span>`:'';
 return `<h2 class="st2" id="shortdramas">短剧创作者中心</h2><div class="card cc${focused?' on':''}">
<span class="st2">${pill(dot,dot==='ok'?'上次读取成功':label)}${savedAt}</span>
${lines.map(line=>`<span class="note">${escape(line)}</span>`).join('')}
<span class="note">公司数据，凭证由管理员维护。同步只更新所选榜单。试读只检查红果热榜，不更新榜单。查看每张榜的采集时间可确认新旧。</span>
${notice?`<span class="${notice.bad?'bad':'good'}" role="status">${escape(notice.text)}</span>`:''}${syncNotice?`<span class="${syncNotice.bad?'bad':'good'}" role="status">${escape(syncNotice.text)}</span>`:''}${probeLine(probe)}
${sync}${acts}${form}</div>`;
}
