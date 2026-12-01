/** Report-only labels a Muse client attaches to paid calls, and the refusal answer the gateway writes when the money ledger refuses one. */

const ID=/^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * Read the labels a client sends with a paid call. They only label reports; the payer is always the session's account.
 * - `x-muse-bot-id`: the Bot's id (≤64 of `A–Z a–z 0–9 _ . : -`).
 * - `x-muse-bot-name`: the Bot's name, percent-encoded UTF-8, ≤40 characters after decoding, no control characters.
 * - `x-muse-session`: an opaque session key (same characters as the id); `x-muse-model-session` (64 hex) is used when it is absent.
 * - `x-muse-batch` and `x-muse-project`: a generation batch id and project name (same rules as the id and the name).
 * @param {Record<string,string|string[]|undefined>} headers Request headers.
 * @returns {{bot_id?:string,bot_name?:string,session_key?:string,batch_id?:string,project?:string}} Valid labels only.
 */
export function creditLabels(headers={}){
 const one=name=>typeof headers[name]==='string'?headers[name]:undefined;
 const id=name=>{const value=one(name);return value&&ID.test(value)?value:undefined;};
 const text=name=>{
  const value=one(name);if(!value||value.length>400)return undefined;
  let decoded;try{decoded=decodeURIComponent(value);}catch{return undefined;}
  return decoded&&Array.from(decoded).length<=40&&!/[\x00-\x1f\x7f]/.test(decoded)?decoded:undefined;
 };
 const session=id('x-muse-session')??(/^[0-9a-f]{64}$/.test(one('x-muse-model-session')??'')?one('x-muse-model-session'):undefined);
 const labels={bot_id:id('x-muse-bot-id'),bot_name:text('x-muse-bot-name'),session_key:session,batch_id:id('x-muse-batch'),project:text('x-muse-project')};
 return Object.fromEntries(Object.entries(labels).filter(([,value])=>value!==undefined));
}

/**
 * The OpenAI-style error body of a chat request the ledger refused. The client shows `message` as is and must not retry
 * the request or move to another model: every model is paid from the same money.
 * @param {{reason:string,quota_kind:string,left_fen:number,need_fen?:number,lead_name?:string}} refusal Refusal from the credit rules.
 * @returns {object} Error body for `{error}`.
 */
export function quotaErrorBody(refusal){
 return {message:refusal.reason,type:'quota_exhausted',code:'quota_exhausted',quota_kind:refusal.quota_kind,left_fen:refusal.left_fen,
  ...refusal.need_fen===undefined?{}:{need_fen:refusal.need_fen},...refusal.lead_name?{lead_name:refusal.lead_name}:{}};
}
