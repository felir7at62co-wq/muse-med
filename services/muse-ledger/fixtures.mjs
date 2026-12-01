/** Shared test data. Not a test file: the name keeps `node --test` from running it. */

/** 2026-11-25 13:45:33 Beijing time, when both DeepSeek official lines began to answer 402. */
export const T0=Date.UTC(2026,10,25,5,45,33);

/**
 * A valid chat call written by the gateway for a verified person who pays for their own call.
 * @param {Record<string,unknown>} [over] Fields to replace.
 * @returns {Record<string,unknown>} Writer row.
 */
export const base=(over={})=>({
 kind:'call',writer:'gateway',source_key:'req-1#1',
 act_state:'verified',act_id:'act-1',asker_id:'u1',asker_kind:'person',agent_id:'u1',payer_id:'u1',payer_rule:'executor',
 authority:'own',because:'self',channel:'muse',
 category:'chat',supplier:'deepseek',supplier_account:'official-a',route:'deepseek-official',model_requested:'deepseek-v4.1-flash',
 started_at:T0,finished_at:T0+1500,outcome:'ok',http_status:200,
 units_state:'measured',input_tokens:1000,cache_read_tokens:0,output_tokens:200,
 cost_state:'priced',cost_basis:'list',cost_micros:1400,currency:'CNY',cost_price_version:'ds-2026-11-25',
 credit_state:'none',
 ...over,
});

/**
 * A finished call as the monitor sees it.
 * @param {Record<string,unknown>} [over] Fields to replace.
 * @returns {Record<string,unknown>} Row with the fields `observe` reads.
 */
export const obs=(over={})=>({
 kind:'call',outcome:'ok',http_status:200,supplier_code:null,
 supplier:'deepseek',supplier_account:'official-a',route:'deepseek-official',
 started_at:T0,finished_at:T0+200,
 ...over,
});

/** A call the supplier refused for lack of money. */
export const refused=(t,over={})=>obs({outcome:'rejected',http_status:402,started_at:t,finished_at:t+100,...over});

/** A successful call. */
export const fine=(t,over={})=>obs({started_at:t,finished_at:t+100,...over});

let spendSeq=0;
/**
 * A finished call as the spend watch sees it.
 * @param {number|null} micros Cost in millionths of a yuan.
 * @param {Record<string,unknown>} [over] Fields to replace.
 * @returns {Record<string,unknown>} Row with the fields `observe` reads.
 */
export const spend=(micros,over={})=>({
 kind:'call',entry_id:`e${++spendSeq}`,ref_entry_id:null,outcome:'ok',
 cost_state:'priced',cost_micros:micros,payer_id:'u1',channel:'muse',started_at:T0,
 ...over,
});
