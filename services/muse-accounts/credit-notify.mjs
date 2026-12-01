/**
 * Deliver money reminders as Feishu direct messages from the gateway's own custom Feishu app (the one used for sign-in
 * and the organization sync). The text is a fixed template from credit.mjs; nothing else is sent. The app needs the
 * permission to send messages as the app; without it every send fails and is logged, and the reminder stays in the ledger.
 */
const TOKEN_URL='https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal';
const SEND_URL='https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id';

/**
 * Feishu sender.
 * @param {object} options `{config:{appId, appSecret}, accounts, fetchImpl?, now?, timeoutMs?}`; `accounts.get(id)` returns `feishuIdentities`.
 * @returns {(message:{accounts:string[],text:string})=>Promise<void>} Sends to every listed account that has a Feishu identity of this app; rejects when none was delivered.
 */
export function createFeishuNotifier({config,accounts,fetchImpl=fetch,now=Date.now,timeoutMs=10000}){
 let cached;
 async function token(){
  if(cached&&cached.until>now())return cached.value;
  const response=await fetchImpl(TOKEN_URL,{method:'POST',headers:{'content-type':'application/json; charset=utf-8'},body:JSON.stringify({app_id:config.appId,app_secret:config.appSecret}),signal:AbortSignal.timeout(timeoutMs)});
  const body=await response.json();
  if(body?.code!==0||typeof body.tenant_access_token!=='string')throw Error('Feishu token unavailable');
  cached={value:body.tenant_access_token,until:now()+Math.max(0,(Number(body.expire)||0)-120)*1000};
  return cached.value;
 }
 return async function notify({accounts:ids,text}){
  let delivered=0;
  for(const id of ids){
   const openId=(accounts.get(id)?.feishuIdentities??[]).find(identity=>identity.appId===config.appId&&typeof identity.openId==='string')?.openId;
   if(!openId)continue;
   try{
    const response=await fetchImpl(SEND_URL,{method:'POST',headers:{'content-type':'application/json; charset=utf-8',authorization:'Bearer '+await token()},
     body:JSON.stringify({receive_id:openId,msg_type:'text',content:JSON.stringify({text})}),signal:AbortSignal.timeout(timeoutMs)});
    const body=await response.json().catch(()=>null);
    if(response.ok&&body?.code===0)delivered++;
    else console.error('[muse-credit] Feishu reminder refused (code '+String(body?.code??response.status).slice(0,12)+')');
   }catch(error){void error;console.error('[muse-credit] Feishu reminder failed');}
  }
  if(!delivered)throw Error('reminder not delivered');
 };
}
