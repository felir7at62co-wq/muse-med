/**
 * Settings an administrator changes at run time. Defaults live here; the console writes overrides into the store.
 * Every value is validated on the way in, so a stored setting is always usable.
 */

export const DEFAULTS=Object.freeze({
 /** New episodes one person may bring in per day; cache hits do not count. */
 perPersonDaily:200,
 /** Same, for accounts listed in `botAccounts` (the transcription Bots' pool). */
 botDaily:2500,
 /** Account ids whose requests go first and use the Bot allowance. */
 botAccounts:[],
 /** Per-account overrides of the daily allowance, account id to episodes. */
 accountDaily:{},
 /** Downloads running at the same time across the whole service. */
 streams:6,
 /** Episodes one download run takes at most. */
 batchEpisodes:20,
 /** Days a stored episode stays available. */
 retentionDays:30,
 /** Most episodes one request may name. */
 maxEpisodesPerRequest:300,
 /** Failed runs in a row, all with a limit-type code, that stop new runs. */
 breakerRuns:5,
 /** Minutes new runs stay stopped after the breaker trips. */
 breakerMinutes:15,
 /** Wait in minutes before the first, second and third retry of an episode. */
 retryMinutes:[10,30,120],
});

const int=(min,max)=>value=>Number.isInteger(value)&&value>=min&&value<=max;
const ACCOUNT=/^[A-Za-z0-9._:@-]{1,200}$/;

const RULES={
 perPersonDaily:int(0,100000),
 botDaily:int(0,1000000),
 streams:int(1,32),
 batchEpisodes:int(1,100),
 retentionDays:int(1,365),
 maxEpisodesPerRequest:int(1,1000),
 breakerRuns:int(1,100),
 breakerMinutes:int(1,1440),
 botAccounts:value=>Array.isArray(value)&&value.length<=200&&value.every(item=>typeof item==='string'&&ACCOUNT.test(item))&&new Set(value).size===value.length,
 accountDaily:value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length<=1000
  &&Object.entries(value).every(([key,count])=>ACCOUNT.test(key)&&int(0,1000000)(count)),
 retryMinutes:value=>Array.isArray(value)&&value.length>=1&&value.length<=5&&value.every(int(1,10080)),
};

/**
 * Check a settings patch.
 * @param {unknown} patch Object of setting names to new values.
 * @returns {{ok:true,value:Record<string,unknown>}|{ok:false,error:string}} The patch when every entry is known and valid.
 */
export function validatePatch(patch){
 if(patch===null||typeof patch!=='object'||Array.isArray(patch))return {ok:false,error:'settings must be an object'};
 const entries=Object.entries(patch);
 if(entries.length===0||entries.length>20)return {ok:false,error:'send between one and twenty settings'};
 for(const [key,value] of entries){
  if(!Object.hasOwn(RULES,key))return {ok:false,error:`unknown setting ${key}`};
  if(!RULES[key](value))return {ok:false,error:`invalid value for ${key}`};
 }
 return {ok:true,value:Object.fromEntries(entries)};
}

/**
 * Defaults with stored overrides applied; an invalid stored value falls back to its default.
 * @param {Record<string,unknown>} stored Stored settings.
 * @returns {typeof DEFAULTS} Effective settings.
 */
export function effective(stored){
 const out={...DEFAULTS};
 for(const key of Object.keys(DEFAULTS))if(Object.hasOwn(stored,key)&&RULES[key](stored[key]))out[key]=stored[key];
 return out;
}

/**
 * The daily allowance for one account.
 * @param {typeof DEFAULTS} settings Effective settings.
 * @param {string} accountId Account id.
 * @returns {{cap:number,bot:boolean}} Episodes per day and whether the account counts as a Bot.
 */
export function allowanceFor(settings,accountId){
 const bot=settings.botAccounts.includes(accountId);
 if(Object.hasOwn(settings.accountDaily,accountId))return {cap:settings.accountDaily[accountId],bot};
 return {cap:bot?settings.botDaily:settings.perPersonDaily,bot};
}
