/**
 * Watches the money that was spent without an approval card.
 *
 * A single call that costs less than the card threshold raises no approval card, so a day of many
 * small calls can add up to a lot without anyone being asked. This watch sums the supplier cost of
 * those calls per Beijing calendar day, across every channel (the owner's own Muse, Feishu people on
 * the allow list, schedules, other Bots, sub-tasks), and returns a notice when the day's total passes
 * the limit, and again at every further multiple of the limit. It only reminds: it never blocks a
 * call, stops work or changes a supplier.
 *
 * Cost that is not known (no price, unknown usage, unknown outcome) is never added as 0. It is
 * counted separately, so the total in a notice is a floor and the text says so.
 * A call may carry money on more than one row (a `call` row, then a `result` row, or a corrected
 * amount). The latest row of a call replaces the amount an earlier row of the same call added, so a
 * call is never counted twice.
 */

/** Defaults in millionths of a yuan. The limit and the card threshold are the owner's numbers and can be replaced. */
export const SPEND_DEFAULTS={dailyLimitMicros:4000*1e6,cardThresholdMicros:1000*1e6,keepDays:3,maxTracked:500000,notifiedSteps:{}};

/**
 * @param {number} amount Yuan.
 * @returns {number} Millionths of a yuan, rounded to a whole number.
 */
export const yuan=amount=>Math.round(amount*1e6);

const UNKNOWN_COSTS=['unpriced','units_unknown','outcome_unknown'];
const dayOf=t=>new Date(t+8*3600e3).toISOString().slice(0,10);
const take=(map,key,micros)=>{
 const entry=map.get(key);
 if(!entry)return;
 entry.micros-=micros;entry.calls--;
 if(entry.calls<=0)map.delete(key);
};
const add=(map,key,micros)=>{
 const entry=map.get(key)??{micros:0,calls:0};
 entry.micros+=micros;entry.calls++;
 map.set(key,entry);
};

/**
 * Create the watch.
 * @param {{config?:Partial<typeof SPEND_DEFAULTS>}} [options] `dailyLimitMicros` is the day total above which a notice is due, `cardThresholdMicros` the single-call cost from which an approval card is shown (calls at or above it are not counted here), `keepDays` how many Beijing days stay in memory, `maxTracked` how many counted calls are remembered so that a later row of the same call replaces the earlier amount (the oldest are forgotten first), `notifiedSteps` the `step` of each day already announced before a restart, as `{'2026-11-25': 1}`, so a restart does not announce it again.
 * @returns {{observe:(row:Record<string,unknown>)=>void,check:(now:number)=>Array<Record<string,unknown>>,snapshot:()=>Array<Record<string,unknown>>}} `observe` takes every stored call or result row; `check` returns notices that became due; `snapshot` lists the days kept, for the AI to read.
 */
export function createSpendWatch({config={}}={}){
 const c={...SPEND_DEFAULTS,...config};
 if(!Number.isInteger(c.maxTracked)||c.maxTracked<1)throw new Error('spend watch: maxTracked must be a whole number of at least 1');
 for(const key of ['dailyLimitMicros','cardThresholdMicros'])if(!Number.isFinite(c[key])||c[key]<=0)throw new Error(`spend watch: ${key} must be a positive number`);
 if(!Number.isInteger(c.keepDays)||c.keepDays<1)throw new Error('spend watch: keepDays must be a whole number of at least 1');
 const days=new Map(),pending=new Map(),counted=new Map();

 function dayState(day){
  let s=days.get(day);
  if(!s){
   s={day,total:0,calls:0,max:0,unknown:0,payers:new Map(),channels:new Map(),step:c.notifiedSteps[day]??0};
   days.set(day,s);
  }
  return s;
 }

 function settle(group){
  const day=pending.get(group);
  if(day===undefined)return;
  pending.delete(group);
  const s=days.get(day);
  if(s)s.unknown--;
 }

 function uncount(group){
  const prev=counted.get(group);
  if(!prev)return;
  counted.delete(group);
  const s=days.get(prev.day);
  if(!s)return;
  s.total-=prev.micros;s.calls--;
  take(s.payers,prev.payer,prev.micros);take(s.channels,prev.channel,prev.micros);
 }

 function prune(){
  if(days.size<=c.keepDays)return;
  const dropped=[...days.keys()].sort().slice(0,days.size-c.keepDays);
  for(const day of dropped)days.delete(day);
  for(const [group,day] of pending)if(dropped.includes(day))pending.delete(group);
  for(const [group,entry] of counted)if(dropped.includes(entry.day))counted.delete(group);
 }

 function observe(row){
  if(row.kind!=='call'&&row.kind!=='result')return;
  if(row.outcome==='not_sent'||row.outcome==='rejected')return;
  const group=row.ref_entry_id??row.entry_id;
  if(group===undefined||group===null)return;
  const day=dayOf(row.started_at);
  if(UNKNOWN_COSTS.includes(row.cost_state)){
   if(!pending.has(group)){
    pending.set(group,day);
    dayState(day).unknown++;
   }
   prune();
   return;
  }
  settle(group);
  if(row.cost_state==='priced'&&row.cost_micros>0&&row.cost_micros<c.cardThresholdMicros){
   uncount(group);
   const s=dayState(day),payer=row.payer_id??'-',channel=row.channel??'none';
   s.total+=row.cost_micros;s.calls++;
   s.max=Math.max(s.max,row.cost_micros);
   add(s.payers,payer,row.cost_micros);
   add(s.channels,channel,row.cost_micros);
   counted.set(group,{day,micros:row.cost_micros,payer,channel});
   if(counted.size>c.maxTracked)counted.delete(counted.keys().next().value);
  }else uncount(group);
  prune();
 }

 const summary=s=>({
  day:s.day,totalMicros:s.total,calls:s.calls,payers:s.payers.size,maxMicros:s.max,
  topPayerMicros:Math.max(0,...[...s.payers.values()].map(v=>v.micros)),
  channels:[...s.channels].map(([channel,v])=>({channel,...v})).sort((a,b)=>b.micros-a.micros),
  unknown:s.unknown,limitMicros:c.dailyLimitMicros,cardMicros:c.cardThresholdMicros,notifiedStep:s.step,
 });

 return {
  observe,
  check(now){
   const out=[];
   for(const s of days.values()){
    const steps=s.total>c.dailyLimitMicros?Math.floor(s.total/c.dailyLimitMicros):0;
    if(steps<=s.step)continue;
    s.step=steps;
    out.push({type:'spend_over',...summary(s),step:steps,at:now});
   }
   return out;
  },
  snapshot:()=>[...days.values()].map(summary),
 };
}
