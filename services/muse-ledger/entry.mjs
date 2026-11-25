/**
 * Field list, validation and canonical form of one ledger row.
 *
 * A row is one fact about one supplier call. Money and usage that are not known stay null and are
 * never written as 0. The ledger stores no conversation text, prompts, file names or credentials,
 * so any field outside this list is refused.
 */
import {createHash} from 'node:crypto';

export const WRITERS=['gateway','jingliu','workshop','desktop','studio','ops'];
export const KINDS=['call','result'];
export const CATEGORIES=['chat','asr','image','video','upscale','erase','tts','search','storage','other'];
export const OUTCOMES=['ok','not_sent','rejected','failed_billed','unknown','interrupted'];
export const ACT_STATES=['verified','login','absent','invalid','system'];
export const ASKER_KINDS=['person','external','system'];
export const PAYER_RULES=['executor','asker','public'];
export const AUTHORITIES=['own','order','actfor','message','duty'];
export const CHANNELS=['muse','feishu_dm','feishu_group','muse_group','schedule','bot','subagent','station'];
export const UNITS_STATES=['measured','partial','unknown'];
export const COST_BASES=['list','contract','measured','bill','allocated','none'];
export const COST_STATES=['priced','unpriced','units_unknown','outcome_unknown','free'];
export const CREDIT_STATES=['none','pending','charged','waived','refunded'];

const CONTROL=/[\u0000-\u001f\u007f]/;
const text=(max=200)=>({sql:'TEXT',check:v=>typeof v==='string'&&v.length>0&&v.length<=max&&!CONTROL.test(v)});
const oneOf=list=>({sql:'TEXT',check:v=>list.includes(v)});
const int=({min=0,max=Number.MAX_SAFE_INTEGER}={})=>({sql:'INTEGER',check:v=>Number.isSafeInteger(v)&&v>=min&&v<=max});
const num=()=>({sql:'REAL',check:v=>typeof v==='number'&&Number.isFinite(v)&&v>=0});
const bool=()=>({sql:'INTEGER',check:v=>v===true||v===false||v===0||v===1,store:v=>(v===true?1:v===false?0:v)});
const decimal=()=>({sql:'TEXT',check:v=>typeof v==='string'&&/^\d{1,15}(\.\d{1,12})?$/.test(v)});
const list=()=>({sql:'TEXT',check:v=>Array.isArray(v)&&v.length<=32&&v.every(x=>typeof x==='string'&&x.length>0&&x.length<=100&&!CONTROL.test(x)),store:v=>JSON.stringify(v)});
const req=f=>({...f,required:true});
const input=f=>({...f,input:true});

/** Writer-supplied fields in column order. `input` fields are used to resolve a row and are not stored. */
export const FIELDS={
 kind:req(oneOf(KINDS)),
 writer:req(oneOf(WRITERS)),
 source_key:req(text(200)),
 ref_source_key:input(text(200)),
 act_state:req(oneOf(ACT_STATES)),
 act_id:text(),act_root:text(),act_parent:text(),
 asker_id:text(),asker_kind:oneOf(ASKER_KINDS),asker_ref:text(),
 agent_id:text(),bot_target:text(),
 payer_id:text(),payer_rule:oneOf(PAYER_RULES),
 authority:oneOf(AUTHORITIES),because:text(100),confirmed_by:text(),
 channel:oneOf(CHANNELS),
 login_id:text(),device_id:text(),
 asker_dept_path_ids:list(),asker_dept_path_names:list(),asker_dept_lead_id:text(),asker_dept_lead_chain:list(),
 payer_dept_path_ids:list(),payer_dept_path_names:list(),payer_dept_lead_id:text(),payer_dept_lead_chain:list(),
 roles_version:text(),
 project_system:text(),project_id:text(),bot_id:text(),bot_name:text(),root_session:text(),session:text(),
 turn:text(),tool_call:text(),task:text(),job:text(),call_id:text(),context_verified:bool(),
 category:req(oneOf(CATEGORIES)),supplier:req(text(60)),supplier_account:text(60),
 model_requested:text(),model_served:text(),route:text(),
 units_state:req(oneOf(UNITS_STATES)),
 input_tokens:int(),cache_read_tokens:int(),cache_write_tokens:int(),output_tokens:int(),reasoning_tokens:int(),
 seconds:num(),images:int(),requests:int(),bytes:int(),resolution:text(30),video_input:bool(),
 outcome:req(oneOf(OUTCOMES)),http_status:int({min:100,max:599}),supplier_code:text(100),
 started_at:req(int()),finished_at:int(),supplier_ref:text(),supplier_ref2:text(),
 cost_state:req(oneOf(COST_STATES)),cost_micros:int(),currency:text(3),original_amount:decimal(),fx_rate:decimal(),
 cost_basis:oneOf(COST_BASES),cost_price_version:text(),
 credit_state:req(oneOf(CREDIT_STATES)),credit_micros:int(),credit_price_version:text(),credit_batch:text(),credit_reason:text(100),
};

/** Stored columns of a writer row, in order. */
export const DATA_COLUMNS=Object.entries(FIELDS).filter(([,f])=>!f.input).map(([name])=>name);
/** Columns that hold a JSON array of strings. */
export const LIST_COLUMNS=Object.entries(FIELDS).filter(([,f])=>f.store&&f.sql==='TEXT'&&f.check([])).map(([name])=>name);

export const UNIT_COLUMNS=['input_tokens','cache_read_tokens','cache_write_tokens','output_tokens','reasoning_tokens','seconds','images','requests','bytes','resolution','video_input'];
/** Columns a `result` row replaces as a group on its call; who, what and context stay as the call wrote them. */
export const RESULT_GROUP=[
 'units_state',...UNIT_COLUMNS,'model_served',
 'outcome','http_status','supplier_code','finished_at','supplier_ref','supplier_ref2',
 'cost_state','cost_micros','currency','original_amount','fx_rate','cost_basis','cost_price_version',
 'credit_state','credit_micros','credit_price_version','credit_batch','credit_reason',
];

/**
 * Sorted-key JSON, the same for the same data on every machine.
 * @param {unknown} value Null, string, number, array or plain object.
 * @returns {string} Canonical JSON text.
 */
export function canonical(value){
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
}

/**
 * @param {string} s Text to hash.
 * @returns {string} Lowercase hex SHA-256.
 */
export const sha256=s=>createHash('sha256').update(s).digest('hex');

const PUBLIC_PAYER=/^public:\S{1,90}$/;

function checkPublic(r){
 const e=[];
 if(r.payer_id===null||!PUBLIC_PAYER.test(r.payer_id))e.push('a public cost names its cost center as payer_id = public:<cost center>');
 if(r.act_state==='system'){
  if(r.because!=='none')e.push('a system act has because none');
 }else if(!(r.because||'').startsWith('standing:'))e.push('a public cost needs because = standing:<duty order>');
 return e;
}

function checkWho(r){
 const e=[],s=r.act_state;
 if(s!=='verified'){
  for(const k of ['act_id','act_root','act_parent','channel'])if(r[k]!==null)e.push(`${k} comes only from a verified act and is empty otherwise`);
 }
 if(s==='absent'||s==='invalid'){
  if(r.payer_id!==null)e.push('a refused act cannot name a payer');
  if(r.outcome!=='not_sent')e.push('a call under an absent or invalid act was never sent; outcome must be not_sent');
  return e;
 }
 if(s==='system'){
  if(r.asker_kind!=='system')e.push('a system act has asker_kind system');
  if(r.asker_id!==null)e.push('a system act has no asker_id');
  if(r.authority!==null)e.push('a system act has no authority');
  if(r.payer_rule!=='public')e.push('a system act is paid as public');
  return [...e,...checkPublic(r)];
 }
 if(r.agent_id===null)e.push('agent_id is required');
 if(r.payer_rule===null)e.push('payer_rule is required');
 if(s==='login'){
  if(r.asker_kind!=='person')e.push('a login act has asker_kind person');
  if(r.asker_id===null||r.asker_id!==r.agent_id)e.push('a login act has asker = agent');
  if(r.payer_rule!=='executor')e.push('a login act is paid by the executor');
  if(r.authority!==null&&r.authority!=='own')e.push('a login act has no authority, or own');
  if(r.because!==null)e.push('a login act has no because');
 }else{
  for(const k of ['act_id','asker_kind','authority','because','channel'])if(r[k]===null)e.push(`${k} is required for a verified act`);
  if(r.asker_kind==='person'&&r.asker_id===null)e.push('asker_id is required for a person');
  if(r.asker_kind!==null&&r.asker_kind!=='person'){
   if(r.asker_id!==null)e.push('only a person has an asker_id');
   if(r.asker_kind==='external'&&r.asker_ref===null)e.push('an external asker needs asker_ref');
  }
 }
 if(r.payer_rule==='public')e.push(...checkPublic(r));
 else if(r.payer_rule!==null){
  if(r.payer_id===null)e.push('payer_id is required');
  else if(r.payer_rule==='executor'&&r.payer_id!==r.agent_id)e.push('payer_id must be the executor');
  else if(r.payer_rule==='asker'&&(r.asker_kind!=='person'||r.payer_id!==r.asker_id))e.push('payer_id must be the asker, and only a person can pay as asker');
 }
 return e;
}

function checkMoney(r){
 const e=[],{outcome:o,cost_state:s,cost_micros:c,cost_basis:b}=r;
 const absent=['unpriced','units_unknown','outcome_unknown'];
 if(absent.includes(s)){
  if(c!==null)e.push(`cost_micros must be empty while cost_state is ${s}`);
  if(b!==null)e.push(`cost_basis must be empty while cost_state is ${s}`);
  if(r.original_amount!==null)e.push(`original_amount must be empty while cost_state is ${s}`);
 }else if(c===null)e.push(`cost_micros is required when cost_state is ${s}`);
 if(s==='priced'){
  if(!['list','contract','measured','bill','allocated'].includes(b))e.push('a priced cost needs cost_basis list, contract, measured, bill or allocated');
  if(['list','contract','allocated'].includes(b)){
   if(r.cost_price_version===null)e.push('cost_price_version is required for list, contract and allocated costs');
   if(r.units_state==='unknown')e.push('a price times unknown usage is units_unknown, not priced');
  }
 }
 if(s==='free'){
  if(c!==0)e.push('a free cost is exactly 0');
  if(!['none','list','contract'].includes(b))e.push('a free cost needs cost_basis none, list or contract');
  if(b==='none'&&!['not_sent','rejected'].includes(o))e.push('cost_basis none only fits a call that was not sent or was rejected');
 }
 if(o==='unknown'||o==='interrupted'){
  if(s!=='outcome_unknown')e.push('an unknown or interrupted call has cost_state outcome_unknown');
 }else if(s==='outcome_unknown')e.push('cost_state outcome_unknown only fits outcome unknown or interrupted');
 if(o==='not_sent'&&!(s==='free'&&b==='none'))e.push('a call that was not sent costs exactly 0 with cost_basis none');
 if(o==='rejected'){
  if(!(s==='free'&&b==='none'))e.push('a rejected call costs exactly 0 with cost_basis none');
  if(r.http_status===null&&r.supplier_code===null)e.push('a rejected call needs http_status or supplier_code as its evidence');
 }
 if(o==='failed_billed'&&s==='free')e.push('a call the supplier billed cannot be free');
 if(c!==null&&c>0&&r.currency===null)e.push('currency is required for a positive cost');
 if(r.currency!==null&&!/^[A-Z]{3}$/.test(r.currency))e.push('currency is a three-letter code');
 if(r.currency!==null&&r.currency!=='CNY'&&(r.original_amount===null||r.fx_rate===null))e.push('a foreign-currency cost needs original_amount and fx_rate');
 return e;
}

function checkUnits(r){
 const set=UNIT_COLUMNS.filter(k=>r[k]!==null);
 if(r.units_state==='unknown'&&set.length)return ['units_state unknown cannot carry usage numbers'];
 if(r.units_state!=='unknown'&&!set.length)return [`units_state ${r.units_state} needs at least one usage number`];
 return [];
}

function checkCredit(r){
 const e=[],s=r.credit_state;
 if(['charged','pending','refunded'].includes(s)){
  if(r.credit_micros===null)e.push(`credit_micros is required when credit_state is ${s}`);
 }else if(r.credit_micros!==null)e.push(`credit_micros must be empty when credit_state is ${s}`);
 if(s==='charged'&&r.credit_price_version===null)e.push('credit_price_version is required for a charged credit');
 if((s==='waived'||s==='refunded')&&r.credit_reason===null)e.push(`credit_reason is required when credit_state is ${s}`);
 return e;
}

function crossChecks(r){
 const e=[];
 if(r.kind==='result'&&r.ref_source_key===null)e.push('a result row needs ref_source_key');
 if(r.kind==='call'&&r.ref_source_key!==null)e.push('only a result row carries ref_source_key');
 if(r.finished_at!==null&&r.finished_at<r.started_at)e.push('finished_at is before started_at');
 return [...e,...checkWho(r),...checkMoney(r),...checkUnits(r),...checkCredit(r)];
}

/**
 * Check one writer row and put it in stored form.
 * Error messages name fields and rules, never the values, so a bad row cannot echo a secret.
 * @param {unknown} entry The row as the writer sends it.
 * @returns {{ok:true,row:Record<string,unknown>,contentHash:string}|{ok:false,errors:string[]}} Stored form with a hash of what the writer said, or the reasons it was refused.
 */
export function normalize(entry){
 if(entry===null||typeof entry!=='object'||Array.isArray(entry))return {ok:false,errors:['entry must be an object']};
 const errors=[],row={};
 for(const key of Object.keys(entry))if(!Object.hasOwn(FIELDS,key))errors.push(`unknown field: ${key}`);
 for(const [name,f] of Object.entries(FIELDS)){
  const v=entry[name]===undefined?null:entry[name];
  if(v===null){
   if(f.required)errors.push(`${name} is required`);
   row[name]=null;
  }else if(!f.check(v)){
   errors.push(`${name} is not valid`);
   row[name]=null;
  }else row[name]=f.store?f.store(v):v;
 }
 if(errors.length)return {ok:false,errors};
 const rules=crossChecks(row);
 if(rules.length)return {ok:false,errors:rules};
 return {ok:true,row,contentHash:sha256(canonical(row))};
}
