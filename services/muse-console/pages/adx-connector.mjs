/** The ADX section of 数据 → 设置: company-wide, administrators only. It states what the last collections did and holds the write-only credential form. No script; every dynamic value passes through `escape`. */
import {escape,number,time,pill} from '../html.mjs';

/** What the collector reports when a read fails, in the words the board and this card show. */
export const ADX_REASONS=Object.freeze({'login-expired':'ADX 登录已过期','network':'网络连接失败','vpn-down':'ADX VPN 未连接','vpn-auth':'VPN 身份认证或配置未通过',
 'access-denied':'ADX 拒绝访问','risk-control':'ADX 要求检查账号安全','rate-limited':'ADX 限制了访问频率','site-changed':'ADX 页面发生变化',
 incomplete:'榜单没有读取完整',unknown:'采集未完成'});
/** A board older than this reads as stale even when the last collection went through. */
const STALE_MS=2*86_400_000;
const DONE={'adx-saved':'ADX 凭证已加密保存'};
const FAILED={400:'Cookie、VPN 账号或 VPN 配置填得不全或格式不对，没有保存',422:'VPN 配置或证书没有通过检查（要 TCP、AES-256-CBC 的客户端配置，加三份 PEM 文本），没有保存',
 403:'只有管理员可以保存 ADX 凭证',503:'ADX 凭证存储尚未配置',invalid:'Cookie、VPN 账号或 VPN 配置填得不全或格式不对，没有保存'};

/**
 * The notice the card shows after its form: `n=adx-saved` when the station kept the credentials, `e=<status or code>` when it refused.
 * @param {URLSearchParams} params Query of the 设置 page.
 * @returns {{text:string,bad:boolean}|null} Notice, or null.
 */
export function adxNotice(params){
 const done=DONE[params.get('n')];
 if(done)return {text:done,bad:false};
 const error=params.get('e');
 return error?{text:FAILED[error]??(['unavailable','timeout','unreachable','bad_response','504'].includes(error)?'数据站太久没回，没有确认是否保存，过一会儿刷新看看':'没存上，稍后再试'),bad:true}:null;
}

/**
 * What the card says about the connection. It reads the credential record and the board's last attempt, so it can tell a login that
 * expired (the last attempt failed with `login-expired` and the credentials have not been saved since) from one just replaced.
 * When the Cookie export said when the login ends, that date counts too: past it the card says 已过期, and within `warnMs` of it (never with
 * `warnMs` 0, as for the other connectors) 快到期 in place of 已连接.
 * A collection stopped by the VPN (`vpn-auth`, `vpn-down`) reads 等 VPN.
 * @param {{credentials:{saved?:boolean,updatedAt?:string|null,cookieExpiresAt?:string|null,error?:string}|null,board:{configured?:boolean,latest?:object|null,lastAttempt?:{status:string,reason:string|null,finishedAt:string,detail?:{total:number,previousTotal:number}|null}|null,error?:string}|null,now?:number,warnMs?:number}} data Station answers; `{error}` or null when one could not be read.
 * @returns {{dot:'ok'|'warn'|'bad'|'off',label:string,lines:string[]}} The status pill, its word and the lines under it.
 */
export function adxConnectorState({credentials,board,now=Date.now(),warnMs=0}){
 if(!credentials||credentials.error)return {dot:'off',label:'暂不可用',lines:['数据站没给出 ADX 连接状态，稍后刷新']};
 if(!credentials.saved)return {dot:'off',label:'没填',lines:[]};
 const ends=Date.parse(credentials.cookieExpiresAt??''),endLine=Number.isFinite(ends)?[`Cookie ${ends<=now?'已在':'将在'} ${time(ends)} 到期`]:[];
 const read=board&&!board.error?board:null,latest=read?.latest??null,attempt=read?.lastAttempt??null;
 const lines=[latest?`最近一次完整榜单：${latest.boardDate}，共 ${number(latest.coverage.total)} 部，采集于 ${time(Date.parse(latest.observedAt))}`:'还没有读到过完整榜单'];
 if(read&&read.configured===false)lines.push('采集端尚未配置，已有数据会保留');
 lines.unshift(...endLine);
 if(ends<=now)return {dot:'warn',label:'已过期',lines:[...lines,'重新导出 Cookie，在下面更新凭证']};
 if(!read)return {dot:'off',label:'已保存',lines:['数据站没给出榜单状态，稍后刷新',...lines]};
 const saved=Date.parse(credentials.updatedAt??''),tried=attempt?Date.parse(attempt.finishedAt):NaN;
 // Credentials saved after the last attempt have not been tried yet.
 const replaced=Number.isFinite(saved)&&Number.isFinite(tried)&&saved>tried;
 if(!attempt)return {dot:'off',label:'已保存，等第一次采集',lines};
 if(replaced)return {dot:'off',label:'已更新，等下一次采集',lines};
 if(attempt.status==='complete'){
  const seen=latest?Date.parse(latest.observedAt):NaN;
  if(Number.isFinite(seen)&&now-seen>STALE_MS)return {dot:'warn',label:'超过 2 天没有新榜单',lines};
  return warnMs>0&&ends-now<warnMs?{dot:'warn',label:'快到期',lines}:{dot:'ok',label:'已连接',lines};
 }
 if(attempt.status==='suspect'){
  lines.unshift(`最近一次采集只读到 ${number(attempt.detail?.total)} 部，上次完整榜单 ${number(attempt.detail?.previousTotal)} 部，没有替换`);
  return {dot:'warn',label:'待确认',lines};
 }
 const why=ADX_REASONS[attempt.reason]??ADX_REASONS.unknown;
 lines.unshift(`最近一次采集失败：${why}（${time(tried)}）`);
 if(attempt.reason==='login-expired')lines.push('重新导出 Cookie，在下面更新凭证');
 if(attempt.reason==='vpn-auth')lines.push('核对 VPN 账号、密码和配置后，在下面更新凭证');
 if(attempt.reason==='vpn-auth'||attempt.reason==='vpn-down')return {dot:'warn',label:'等 VPN',lines};
 return {dot:attempt.reason==='login-expired'?'warn':'bad',label:attempt.reason==='login-expired'?'已过期':'失败',lines};
}

/** Extra classes for the section; `dataSettingsBody` adds them to its style element. */
export const ADX_CSS=`.cc details.adxform>summary{display:inline-flex;cursor:pointer;list-style:none}.cc details.adxform>summary::-webkit-details-marker{display:none}
.cc form.adxcred{display:grid;gap:12px;margin:12px 0 0}.adxcred label{display:grid;gap:6px;font-size:13px}.adxcred textarea{box-sizing:border-box;width:100%;min-height:110px;resize:vertical;padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--main);color:var(--ink);font:inherit}
.cc .adxcred input{flex:none;box-sizing:border-box;width:100%;max-width:420px}.adxcred .btn{justify-self:start}.cc .good{color:var(--ink2);font-size:12px}`;

/**
 * The ADX section: its heading over a card with the connection status, what the last collection did, and the credential form
 * (administrators; never filled back in).
 * @param {{base:string,csrf:string,credentials:object|null,board:object|null,notice?:{text:string,bad:boolean}|null,focused?:boolean,now?:number,warnMs?:number}} data Base path, form token, station answers, the notice after the form, whether the page was opened on this card, the time and the warning lead time.
 * @returns {string} Section markup.
 */
export function adxConnectorCard({base,csrf,credentials,board,notice=null,focused=false,now=Date.now(),warnMs=0}){
 const {dot,label,lines}=adxConnectorState({credentials,board,now,warnMs}),usable=!!credentials&&!credentials.error,saved=usable&&credentials.saved;
 const required=saved?'':' required';
 const form=usable&&credentials.manageable?`<details class="adxform"${saved&&!notice?.bad?'':' open'}><summary class="btn">${saved?'更新凭证':'填写凭证'}</summary>
<form class="adxcred" method="post" action="${escape(base+'/data/adx')}"><input type="hidden" name="csrf" value="${escape(csrf)}">
<label>ADX Cookie JSON<textarea name="cookieJson" autocomplete="off" spellcheck="false" maxlength="16384"${required} placeholder="粘贴 Cookie-Editor 导出的 JSON"></textarea></label>
<label>VPN 账号<input name="vpnUsername" autocomplete="off" maxlength="512"${required}></label>
<label>VPN 密码<input type="password" name="vpnPassword" autocomplete="new-password" maxlength="512"${required}></label>
<label>VPN 配置（.ovpn 文本）<textarea name="vpnConfig" autocomplete="off" spellcheck="false" maxlength="32768"${required} placeholder="粘贴 client.ovpn 的全部文字"></textarea></label>
<label>VPN CA 证书（PEM）<textarea name="vpnCa" autocomplete="off" spellcheck="false" maxlength="16384"${required} placeholder="-----BEGIN CERTIFICATE-----"></textarea></label>
<label>VPN 客户端证书（PEM）<textarea name="vpnCert" autocomplete="off" spellcheck="false" maxlength="16384"${required} placeholder="-----BEGIN CERTIFICATE-----"></textarea></label>
<label>VPN 客户端私钥（PEM）<textarea name="vpnKey" autocomplete="off" spellcheck="false" maxlength="16384"${required} placeholder="-----BEGIN PRIVATE KEY-----"></textarea></label>
<p class="note">提交后加密保存，不再显示；私钥、证书和配置不会写成服务器上的文件。Cookie 和证书在粘贴时可见。${saved?'只更新 Cookie 时可留空 VPN；更新 VPN 账号时请同时填账号和密码；更新 VPN 配置时请把配置、CA、客户端证书、私钥四项一起填。':''}</p><button class="btn dark" type="submit">保存凭证</button></form></details>`
  :usable?'<span class="note">凭证存储或采集端令牌未配置，请联系管理员</span>':'';
 const savedAt=saved&&credentials.updatedAt?`<span class="note">凭证保存于 ${escape(time(Date.parse(credentials.updatedAt)))}</span>`:'';
 return `<h2 class="st2" id="adx">ADX 短剧热力榜</h2><div class="card cc${focused?' on':''}">
<span class="st2">${pill(dot,label)}${savedAt}</span>
${lines.map(line=>`<span class="note">${escape(line)}</span>`).join('')}
<span class="note">公司数据，一份凭证全员共用，只有管理员看得到这张卡。采集在服务器上隔离运行，凭证加密保存，Agent 读的是采到的榜单。</span>
${notice?`<span class="${notice.bad?'bad':'good'}" role="status">${escape(notice.text)}</span>`:''}
${form}</div>`;
}
