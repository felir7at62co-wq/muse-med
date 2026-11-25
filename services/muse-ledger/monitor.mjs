/**
 * Watches ledger rows for two things that need no price: a supplier line that refuses calls
 * (402 or an out-of-balance code, 401/403, a flood of 429) and a line that normally has traffic and
 * suddenly has none.
 *
 * The monitor only produces notices as data. It never pays, never switches a supplier and never
 * holds a credential; the text that reaches the owner is built from fixed templates in `notice.mjs`
 * without a model, because the model that is down may be the one Muse itself uses.
 * All times are epoch milliseconds taken from the rows or passed in; nothing reads the clock.
 */

/** Defaults; every number can be replaced through `createMonitor({config})`. */
export const DEFAULTS={
 money:{windowMs:2*60e3,min:3},
 run:{attempts:3},
 rate:{windowMs:5*60e3,min:30},
 recover:{quietMs:5*60e3},
 silence:{gapMs:5*60e3,baselineMs:60*60e3,minActiveMinutes:12},
 worse:{factor:10},
};

/** Supplier codes (lower case, spaces and dashes as `_`) that mean the account is out of money. */
export const MONEY_CODES=new Set(['insufficient_balance','balance_insufficient','insufficient_quota','insufficient_user_quota','quota_exhausted','arrearage']);

const PRIORITY={rate_limited:1,refused:2,no_balance:3};
const MINUTE=60e3;
const minuteOf=t=>Math.floor(t/MINUTE);
const code=s=>String(s??'').toLowerCase().replace(/[\s-]+/g,'_');

/**
 * Put one finished call in a class.
 * @param {{outcome:string,http_status:number|null,supplier_code:string|null}} row Ledger row.
 * @returns {'ok'|'money'|'auth'|'rate'|'other'|null} `money` = 402 or an out-of-balance code, `auth` = 401/403, `rate` = 429, `other` = any other failure; null = never reached the supplier.
 */
export function classify(row){
 if(row.outcome==='not_sent')return null;
 if(row.outcome==='ok')return 'ok';
 if(row.http_status===402||MONEY_CODES.has(code(row.supplier_code)))return 'money';
 if(row.http_status===401||row.http_status===403)return 'auth';
 if(row.http_status===429)return 'rate';
 return 'other';
}

/**
 * @param {{supplier:string,supplier_account?:string|null,route?:string|null}} row Ledger row (aliases only, never a key).
 * @returns {string} Stable key of the supplier line a row belongs to.
 */
export const lineKey=row=>[row.supplier,row.supplier_account??'',row.route??''].join('|');

const describe=l=>({key:l.key,supplier:l.supplier,supplier_account:l.account,route:l.route});

/**
 * Create a monitor.
 * @param {{config?:Partial<typeof DEFAULTS>,ignore?:string[]}} [options] `config` replaces default numbers per group; `ignore` lists line keys that are retired and must not raise a no-data alert.
 * @returns {{observe:(row:Record<string,unknown>)=>void,check:(now:number)=>Array<Record<string,unknown>>,retire:(key:string)=>void,open:()=>Array<Record<string,unknown>>}} `observe` takes every stored call or result row; `check` returns notices that became due at `now`, each one once.
 */
export function createMonitor({config={},ignore=[]}={}){
 const c={};
 for(const name of Object.keys(DEFAULTS))c[name]={...DEFAULTS[name],...config[name]};
 const lines=new Map(),retired=new Set(ignore);
 let group=null;

 function lineOf(row){
  const key=lineKey(row);
  let l=lines.get(key);
  if(!l){
   l={key,supplier:row.supplier,account:row.supplier_account??null,route:row.route??null,touches:new Map(),lastTouch:null,lastOk:null,lastFail:null,refusals:[],rates:[],last:[],incident:null,silent:null};
   lines.set(key,l);
  }
  return l;
 }

 function observe(row){
  if(row.kind!=='call'&&row.kind!=='result')return;
  if(row.outcome==='not_sent'||retired.has(lineKey(row)))return;
  const l=lineOf(row),t=row.finished_at??row.started_at;
  l.touches.set(minuteOf(t),(l.touches.get(minuteOf(t))??0)+1);
  if(l.lastTouch===null||t>l.lastTouch)l.lastTouch=t;
  if(row.kind==='call'&&row.outcome==='unknown')return;
  const k=classify(row);
  if(k===null)return;
  l.last.push({k,t});
  if(l.last.length>c.run.attempts)l.last.shift();
  if(k==='ok'){
   if(l.lastOk===null||t>l.lastOk)l.lastOk=t;
   return;
  }
  if(l.lastFail===null||t>l.lastFail)l.lastFail=t;
  if(k==='money'||k==='auth')l.refusals.push({t,k});
  if(k==='rate')l.rates.push(t);
  if(l.incident&&(k==='money'||k==='auth'||(k==='rate'&&l.incident.reason==='rate_limited')))l.incident.refusals++;
 }

 function prune(l,now){
  const keep=Math.max(c.silence.baselineMs,c.money.windowMs)+MINUTE;
  l.refusals=l.refusals.filter(r=>r.t>=now-keep);
  l.rates=l.rates.filter(t=>t>=now-Math.max(c.rate.windowMs,c.recover.quietMs));
  for(const m of l.touches.keys())if(m<minuteOf(now)-24*60)l.touches.delete(m);
 }

 function activeMinutes(l){
  if(l.lastTouch===null)return 0;
  const end=minuteOf(l.lastTouch),start=end-Math.floor(c.silence.baselineMs/MINUTE);
  let n=0;
  for(const [m,count] of l.touches)if(count>0&&m>=start&&m<=end)n++;
  return n;
 }

 function detectReason(l,now){
  const since=now-c.money.windowMs;
  const money=l.refusals.filter(r=>r.k==='money'&&r.t>=since);
  if(money.length>=c.money.min&&(l.lastOk===null||l.lastOk<since))return 'no_balance';
  if(l.last.length>=c.run.attempts&&l.last.every(x=>x.k==='money'||x.k==='auth'))return l.last.some(x=>x.k==='money')?'no_balance':'refused';
  if(l.rates.filter(t=>t>=now-c.rate.windowMs).length>=c.rate.min)return 'rate_limited';
  return null;
 }

 function runOf(l,reason,now){
  if(reason==='rate_limited'){
   const rates=l.rates.filter(t=>t>=now-c.rate.windowMs);
   return {startedAt:Math.min(...rates),refusals:rates.length};
  }
  const sinceSuccess=l.refusals.filter(r=>l.lastOk===null||r.t>l.lastOk);
  const tail=l.last.filter(x=>x.k==='money'||x.k==='auth');
  const run=sinceSuccess.length?sinceSuccess:tail;
  return run.length?{startedAt:Math.min(...run.map(r=>r.t)),refusals:run.length}:{startedAt:now,refusals:1};
 }

 function quiet(l,now){
  const inc=l.incident;
  if(inc.reason==='rate_limited')return !l.rates.some(t=>t>=now-c.recover.quietMs);
  return l.lastFail!==null&&now-l.lastFail>=c.recover.quietMs&&l.lastOk!==null&&l.lastOk>=now-c.recover.quietMs;
 }

 function detectRefusals(l,now,out){
  const reason=detectReason(l,now),inc=l.incident;
  if(reason&&!inc){
   const {startedAt,refusals}=runOf(l,reason,now);
   l.incident={reason,startedAt,refusals,notified:Math.max(refusals,1)};
   out.push({type:'open',reason,line:describe(l),startedAt,openedAt:now,refusals,lastSuccessAt:l.lastOk});
  }else if(reason&&inc&&reason!==inc.reason&&PRIORITY[reason]>PRIORITY[inc.reason]){
   const from=inc.reason;
   inc.reason=reason;
   inc.refusals=Math.max(inc.refusals,runOf(l,reason,now).refusals);
   inc.notified=Math.max(inc.refusals,1);
   out.push({type:'changed',reason,from,line:describe(l),startedAt:inc.startedAt,at:now,refusals:inc.refusals,lastSuccessAt:l.lastOk});
  }else if(reason&&inc&&inc.refusals>inc.notified&&inc.refusals>=inc.notified*c.worse.factor){
   inc.notified=inc.refusals;
   out.push({type:'worse',reason:inc.reason,line:describe(l),startedAt:inc.startedAt,at:now,refusals:inc.refusals,lastSuccessAt:l.lastOk});
  }else if(!reason&&inc&&quiet(l,now)){
   out.push({type:'recovered',reason:inc.reason,line:describe(l),startedAt:inc.startedAt,recoveredAt:now,refusals:inc.refusals});
   l.incident=null;
  }
 }

 const silentNow=(l,now)=>l.lastTouch!==null&&now-l.lastTouch>=c.silence.gapMs&&activeMinutes(l)>=c.silence.minActiveMinutes;

 function detectSilence(now,out){
  if(group){
   const back=group.keys.some(k=>{const l=lines.get(k);return l&&l.silent&&l.lastTouch>l.silent.since;});
   if(back){
    out.push({type:'no_data_all_recovered',lines:group.lines,since:group.since,recoveredAt:now});
    for(const k of group.keys){const l=lines.get(k);if(l)l.silent=null;}
    group=null;
   }
  }
  for(const l of lines.values()){
   if(l.silent&&!l.silent.grouped&&l.lastTouch>l.silent.since){
    out.push({type:'no_data_recovered',line:describe(l),since:l.silent.since,recoveredAt:now});
    l.silent=null;
   }
  }
  const fresh=[...lines.values()].filter(l=>!l.silent&&silentNow(l,now));
  if(!fresh.length)return;
  const usual=[...lines.values()].filter(l=>activeMinutes(l)>=c.silence.minActiveMinutes);
  if(!group&&usual.length>=2&&usual.every(l=>l.silent||silentNow(l,now))){
   const since=Math.max(...usual.map(l=>l.lastTouch));
   for(const l of usual)l.silent={since:l.lastTouch,grouped:true};
   group={keys:usual.map(l=>l.key),lines:usual.map(describe),since};
   out.push({type:'no_data_all',lines:group.lines,since,at:now,gapMs:now-since});
   return;
  }
  for(const l of fresh){
   l.silent={since:l.lastTouch,grouped:false};
   out.push({type:'no_data',line:describe(l),since:l.lastTouch,at:now,gapMs:now-l.lastTouch});
  }
 }

 return {
  observe,
  /**
   * @param {number} now Epoch milliseconds.
   * @returns {Array<Record<string,unknown>>} Notices due now. A notice is returned once; repeats need a new reason, a tenfold worse count or a recovery.
   */
  check(now){
   const out=[];
   for(const l of lines.values()){prune(l,now);detectRefusals(l,now,out);}
   detectSilence(now,out);
   return out;
  },
  /**
   * Stop watching a line that was retired on purpose (for example a route replaced by another supplier).
   * @param {string} key Value of `lineKey` for that line.
   */
  retire(key){retired.add(key);lines.delete(key);},
  /** @returns {Array<Record<string,unknown>>} Incidents open now, for the AI to read. */
  open(){
   const out=[];
   for(const l of lines.values()){
    if(l.incident)out.push({type:'refusal',reason:l.incident.reason,line:describe(l),startedAt:l.incident.startedAt,refusals:l.incident.refusals});
    if(l.silent)out.push({type:'no_data',line:describe(l),since:l.silent.since});
   }
   return out;
  },
 };
}
