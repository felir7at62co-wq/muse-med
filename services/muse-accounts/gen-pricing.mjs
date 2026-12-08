/** Generation prices: 剧变's public `/api/pricing` (cached, keyless) evaluated in fen, plus Jingliu's MediaKit rules. Unknown prices stay `null`, never 0. */

const TOKEN_VARIABLES=new Set(['p','c','cr','cc','cc1h','img','img_cr','img_c','audio','audio_c']);
const MAX_EXPRESSION=4000,MAX_DEPTH=64;
/** Volcengine AI MediaKit list prices (owner, 12-01): standard upscale 元/分钟 before the resolution × fps coefficient, and the pro subtitle-erase tool (精细化版) 元/分钟 of erased length. */
export const MEDIAKIT_PRICES=Object.freeze({upscaleStandardPerMinute:0.75,erasePerMinute:1});
const UPSCALE_ROWS={'240p':1,'360p':1,'480p':1,'540p':1,'720p':1,'1080p':2,'2k':4,'4k':8,'6k':16,'8k':32};
/** MediaKit upscale coefficient: output resolution row (by short edge) times the frame-rate column (≤30, ≤60, ≤120 fps).
 * @param {string} resolution Output resolution such as `1080p`.
 * @param {number|null} [fps] Output frame rate; unknown counts as ≤30.
 * @returns {number|null} Coefficient, or null for an unknown resolution.
 */
export function mediakitUpscaleCoefficient(resolution,fps=null){
 const row=UPSCALE_ROWS[String(resolution).toLowerCase()];if(!row)return null;
 return row*(Number.isFinite(fps)&&fps>60?4:Number.isFinite(fps)&&fps>30?2:1);
}
// Volcengine's resolution rows end at these short edges ("720P 及以下" … "8K 及以下"); 2K, 4K, 6K and 8K are taken at 16:9 (2560×1440,
// 3840×2160, 6144×3456, 7680×4320), since the price list names the rows without pixel sizes.
const SHORT_EDGE_ROWS=[[720,'720p'],[1080,'1080p'],[1440,'2k'],[2160,'4k'],[3456,'6k'],[4320,'8k']];
/** The MediaKit price row of an output frame by its short edge, as Volcengine charges it (a 1920×800 frame is in the 1080p row).
 * @param {number} width Output width in pixels.
 * @param {number} height Output height in pixels.
 * @returns {string|null} Row such as `1080p`, or null for an unusable size or one past 8K.
 */
export function mediakitResolutionOf(width,height){
 const edge=Math.min(width,height);
 if(!Number.isFinite(edge)||edge<=0)return null;
 return SHORT_EDGE_ROWS.find(([limit])=>edge<=limit)?.[1]??null;
}
// Seedance billing tokens = frames × width × height / 1024 (Volcengine formula), with seconds × 24 + 1 frames (a 5-second clip is 121).
// Output sizes per resolution and aspect ratio follow Volcengine's create-task API table (ModelArk, read 12-05); Seedance 2.0 and 2.5 differ only
// at 480p 16:9 and 9:16. Measured 12-05: Seedance 2.0 480p 9:16 reported 50,638 tokens (496×864); 2.5 and 2.5-flash 480p 9:16 clips are 480×854.
const SIZES_480P={'4:3':[752,560],'1:1':[640,640],'3:4':[560,752],'21:9':[992,432]};
const SIZES_720P={'16:9':[1280,720],'4:3':[1112,834],'1:1':[960,960],'3:4':[834,1112],'9:16':[720,1280],'21:9':[1470,630]};
const SIZES_1080P={'16:9':[1920,1080],'4:3':[1664,1248],'1:1':[1440,1440],'3:4':[1248,1664],'9:16':[1080,1920],'21:9':[2206,946]};
const SEEDANCE_SIZES={
 '2.0':{'480p':{...SIZES_480P,'16:9':[864,496],'9:16':[496,864]},'720p':SIZES_720P,'1080p':SIZES_1080P,
  '4k':{'16:9':[3840,2160],'4:3':[3326,2494],'1:1':[2880,2880],'3:4':[2494,3326],'9:16':[2160,3840],'21:9':[4398,1886]}},
 '2.5':{'480p':{...SIZES_480P,'16:9':[854,480],'9:16':[480,854]},'720p':SIZES_720P,'1080p':SIZES_1080P},
};
const seedanceFamily=model=>/seedance-2-5/.test(String(model))?'2.5':/seedance-2-0/.test(String(model))?'2.0':null;
// Model and resolution pairs whose output was measured: their quote is the most a clip can cost; others carry `videoCapMarginPercent`.
const MEASURED_VIDEO=new Set(['doubao-seedance-2-0-260128 480p','doubao-seedance-2-5-260628 480p','doubao-seedance-2-5-flash-261115 480p']);
const fenOf=yuan=>Number.isFinite(yuan)&&yuan>=0?Math.ceil(yuan*100-1e-9):null;
const money=fen=>'¥'+(fen/100).toFixed(2);
// The ledger's `price_version` for prices that are not from 剧变's list: the price itself, so a changed price reads as a new version.
const measuredVersion=fenPerImage=>`measured ${fenPerImage} fen/image`;
const upscaleVersion=()=>`volc-mediakit upscale ${MEDIAKIT_PRICES.upscaleStandardPerMinute} yuan/min`;
const eraseVersion=()=>`volc-mediakit erase ${MEDIAKIT_PRICES.erasePerMinute} yuan/min`;

/** Estimated Seedance billing tokens for one clip.
 * @param {string} resolution Output resolution such as `720p`.
 * @param {number} seconds Output length.
 * @param {{model?:string, ratio?:string}} [output] Model id and aspect ratio; without a known model or ratio the largest documented size at that resolution counts.
 * @returns {number|null} Token estimate, or null for a resolution without documented sizes.
 */
export function videoTokenEstimate(resolution,seconds,{model,ratio}={}){
 const res=String(resolution).toLowerCase(),family=seedanceFamily(model);
 const tables=family&&SEEDANCE_SIZES[family][res]?[SEEDANCE_SIZES[family][res]]:Object.values(SEEDANCE_SIZES).map(sizes=>sizes[res]).filter(Boolean);
 const sizes=tables.flatMap(table=>ratio!==undefined&&table[ratio]?[table[ratio]]:Object.values(table));
 if(!sizes.length||!Number.isFinite(seconds)||seconds<=0)return null;
 return Math.ceil((Math.round(seconds*24)+1)*Math.max(...sizes.map(([width,height])=>width*height))/1024);
}

function tokenize(text){
 const pattern=/\s*(?:(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|("(?:[^"\\]|\\.)*")|([A-Za-z_][A-Za-z0-9_]*)|(==|!=|>=|<=|&&|\|\||[-+*/()?:,<>!]))/y;
 const tokens=[];pattern.lastIndex=0;
 while(pattern.lastIndex<text.length){
  if(/^\s*$/.test(text.slice(pattern.lastIndex)))break;
  const match=pattern.exec(text);if(!match)throw Error('expression syntax');
  if(match[1])tokens.push({type:'number',value:Number(match[1])});
  else if(match[2])tokens.push({type:'string',value:JSON.parse(match[2])});
  else if(match[3])tokens.push({type:'name',value:match[3]});
  else tokens.push({type:'op',value:match[4]});
  if(tokens.length>2000)throw Error('expression too long');
 }
 return tokens;
}

function parse(text){
 if(typeof text!=='string'||!text.trim()||text.length>MAX_EXPRESSION)throw Error('expression length');
 const tokens=tokenize(text);let at=0;
 const op=value=>tokens[at]?.type==='op'&&tokens[at].value===value;
 const expect=value=>{if(!op(value))throw Error('expression syntax');at++;};
 const binary=(next,ops)=>depth=>{let left=next(depth);while(tokens[at]?.type==='op'&&ops.includes(tokens[at].value)){const operator=tokens[at++].value;left={type:'binary',operator,left,right:next(depth)};}return left;};
 function primary(depth){
  if(depth>MAX_DEPTH)throw Error('expression depth');
  const token=tokens[at++];if(!token)throw Error('expression syntax');
  if(token.type==='number'||token.type==='string')return {type:'literal',value:token.value};
  if(token.type==='name'){
   if(!op('('))return {type:'name',name:token.value};
   at++;const args=[];
   if(!op(')'))for(;;){args.push(ternary(depth+1));if(op(')'))break;expect(',');}
   expect(')');return {type:'call',name:token.value,args};
  }
  if(token.value==='('){const inner=ternary(depth+1);expect(')');return inner;}
  if(token.value==='-'||token.value==='!')return {type:'unary',operator:token.value,operand:primary(depth+1)};
  throw Error('expression syntax');
 }
 const multiply=binary(primary,['*','/']),add=binary(multiply,['+','-']),compare=binary(add,['<','<=','>','>=']),equal=binary(compare,['==','!=']),and=binary(equal,['&&']),or=binary(and,['||']);
 function ternary(depth){
  if(depth>MAX_DEPTH)throw Error('expression depth');
  const test=or(depth);if(!op('?'))return test;
  at++;const yes=ternary(depth+1);expect(':');return {type:'if',test,yes,no:ternary(depth+1)};
 }
 const tree=ternary(0);if(at!==tokens.length)throw Error('expression syntax');return tree;
}

const beijing=at=>new Date(at+8*3600000);
/** Evaluate one 剧变 `billing_expr` safely (no `eval`): numbers, strings, `+ - * /`, comparisons, `&& || !`, `?:`, `u("fact")`, `tier(name, value)`, `hour/weekday("Asia/Shanghai")`.
 * Token variables (`p` prompt, `c` completion, `cr` cache read, `img` image input, …) are counted in millions, so coefficients are 元 per million tokens; `u()` facts are used as given.
 * @param {string} text Expression from the price list.
 * @param {object} input `{tokens, facts, at}`: token counts by variable, `u()` facts, evaluation time in ms.
 * @returns {number} Price in 元.
 * @throws {Error} Unsupported syntax, function, variable or missing fact, or a non-finite or negative result.
 */
export function evaluateBillingExpr(text,{tokens={},facts={},at=Date.now()}={}){
 const tree=parse(text);
 function run(node){
  switch(node.type){
   case 'literal':return node.value;
   case 'name':
    if(TOKEN_VARIABLES.has(node.name)){const count=tokens[node.name]??0;if(!Number.isFinite(count)||count<0)throw Error('token count');return count/1e6;}
    if(node.name==='len'){const count=tokens.len??tokens.p??0;if(!Number.isFinite(count)||count<0)throw Error('token count');return count;}
    throw Error('unknown variable');
   case 'unary':{const value=run(node.operand);if(node.operator==='-'){if(typeof value!=='number')throw Error('type');return -value;}return !value;}
   case 'binary':{
    if(node.operator==='&&')return run(node.left)&&run(node.right);
    if(node.operator==='||')return run(node.left)||run(node.right);
    const left=run(node.left),right=run(node.right);
    if(node.operator==='==')return left===right;
    if(node.operator==='!=')return left!==right;
    if(typeof left!=='number'||typeof right!=='number')throw Error('type');
    switch(node.operator){
     case '+':return left+right;case '-':return left-right;case '*':return left*right;
     case '/':if(right===0)throw Error('division');return left/right;
     case '<':return left<right;case '<=':return left<=right;case '>':return left>right;case '>=':return left>=right;
    }
    throw Error('operator');
   }
   case 'if':return run(node.test)?run(node.yes):run(node.no);
   case 'call':{
    const args=node.args;
    if(node.name==='u'){if(args.length!==1||args[0].type!=='literal'||typeof args[0].value!=='string'||!Object.hasOwn(facts,args[0].value))throw Error('missing fact');return facts[args[0].value];}
    if(node.name==='tier'){if(args.length!==2)throw Error('tier');return run(args[1]);}
    if(node.name==='hour'||node.name==='weekday'){
     if(args.length!==1||args[0].type!=='literal'||args[0].value!=='Asia/Shanghai')throw Error('time zone');
     const local=beijing(at);return node.name==='hour'?local.getUTCHours():local.getUTCDay();
    }
    throw Error('unknown function');
   }
  }
  throw Error('expression node');
 }
 const value=run(tree);
 if(typeof value!=='number'||!Number.isFinite(value)||value<0)throw Error('expression result');
 return value;
}

function parsePriceList(document){
 if(!document||typeof document!=='object'||document.success===false||!Array.isArray(document.data)||document.data.length>5000)throw Error('price list');
 const group=Number(document.group_ratio?.default);
 const rows=new Map();
 for(const row of document.data){
  if(!row||typeof row!=='object'||typeof row.model_name!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(row.model_name))continue;
  const entry={quotaType:row.quota_type,modelRatio:Number(row.model_ratio),modelPrice:Number(row.model_price),completionRatio:Number(row.completion_ratio??1),cacheRatio:Number(row.cache_ratio??1)};
  if(typeof row.billing_expr==='string'&&row.billing_expr.length<=MAX_EXPRESSION){try{parse(row.billing_expr);entry.expr=row.billing_expr;}catch(error){void error;/* An unreadable formula leaves the model unpriced rather than guessed. */entry.badExpr=true;}}
  rows.set(row.model_name,entry);
 }
 return {rows,group:Number.isFinite(group)&&group>0?group:1,version:typeof document.pricing_version==='string'?document.pricing_version.slice(0,64):null};
}

async function readCapped(response,maxBytes,signal){
 const length=Number(response.headers.get('content-length'));
 if(Number.isFinite(length)&&length>maxBytes){await response.body?.cancel();throw Error('price list too large');}
 if(!response.body)throw Error('price list empty');
 const reader=response.body.getReader(),chunks=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();signal.throwIfAborted();if(done)break;size+=value.byteLength;if(size>maxBytes){await reader.cancel();throw Error('price list too large');}chunks.push(Buffer.from(value));}}
 finally{reader.releaseLock();}
 return Buffer.concat(chunks).toString('utf8');
}

/** Keep 剧变's public price list in memory and price generation jobs from it.
 * The list is fetched without a key, refreshed in the background after `ttlMs`, and the last good list stays when a refresh fails.
 * @param {object} [options] `{url, fetchImpl, now, ttlMs, timeoutMs, maxBytes, quotaPerYuan, onWarn, videoCapMarginPercent}`; `quotaPerYuan` converts ratio-only rows (new-api `model_ratio`) to 元;
 *  `videoCapMarginPercent` is added to a video quote's cap unless the model's output at that resolution was measured.
 * @returns {object} `ready`, `refresh`, quote and cost functions (`image`, `imageCost`, `video`, `videoCost`, `upscale`, `upscaleCost`, `erase`) and `status`.
 */
export function createGenPricing({url='https://gw.jubianai.net/api/pricing',fetchImpl=globalThis.fetch,now=Date.now,ttlMs=3600000,timeoutMs=10000,maxBytes=4*1024*1024,quotaPerYuan=500000,onWarn=()=>console.error('[muse-gen] 剧变 price list refresh failed; the last good list stays'),videoCapMarginPercent=10}={}){
 let list,loadedAt=-Infinity,attemptAt=-Infinity,pending;
 async function refresh(){
  attemptAt=now();
  try{
   const signal=AbortSignal.timeout(timeoutMs);
   const response=await fetchImpl(url,{method:'GET',redirect:'error',credentials:'omit',headers:{accept:'application/json'},signal});
   if(response.status!==200){await response.body?.cancel();throw Error('price list status');}
   list=parsePriceList(JSON.parse(await readCapped(response,maxBytes,signal)));loadedAt=now();
  }catch(error){void error;onWarn();}
 }
 function current(){
  // Requests never wait on the network: refreshes run in the background, at most once a minute after a failure; `ready()` awaits the first attempt at startup.
  if(!pending&&now()-loadedAt>=ttlMs&&now()-attemptAt>=60000)pending=refresh().finally(()=>{pending=undefined;});
  return list;
 }
 const row=model=>current()?.rows.get(model);
 /** Price token usage for one model row in 元, not rounded (chat calls cost fractions of a fen). */
 function tokenYuan(model,{input=0,output=0,image=0,cached=0}){
  const entry=row(model);
  if(!list)return {yuan:null,state:'unpriced',why:'剧变价目表暂时取不到'};
  if(!entry||entry.badExpr)return {yuan:null,state:'unpriced',why:'剧变价目表里没有这个模型的价格'};
  if(entry.expr){
   const text=Math.max(0,input-image-cached);
   try{return {yuan:evaluateBillingExpr(entry.expr,{tokens:{p:text,cr:cached,img:image,c:output,len:input},at:now()})*list.group,state:'exact'};}
   catch(error){void error;return {yuan:null,state:'unpriced',why:'剧变价目表里这个模型的价格算不出来'};}
  }
  if(entry.quotaType===0&&entry.modelRatio>0&&Number.isFinite(entry.completionRatio)&&entry.completionRatio>=0)
   return {yuan:(input+output*entry.completionRatio)*entry.modelRatio*list.group/quotaPerYuan,state:'estimated'};
  return {yuan:null,state:'unpriced',why:'剧变价目表里没有这个模型的价格'};
 }
 /** Price token usage for one model row in fen. */
 function tokenPrice(model,usage){
  const price=tokenYuan(model,usage);
  return price.yuan===null?{fen:null,state:price.state,why:price.why}:{fen:fenOf(price.yuan),state:price.state};
 }
 function factsPrice(model,facts){
  const entry=row(model);
  if(!list)return {fen:null,state:'unpriced',why:'剧变价目表暂时取不到'};
  if(!entry?.expr)return {fen:null,state:'unpriced',why:'剧变价目表里没有这个模型的价格'};
  try{return {fen:fenOf(evaluateBillingExpr(entry.expr,{facts,at:now()})*list.group),state:'exact'};}
  catch(error){void error;return {fen:null,state:'unpriced',why:'剧变价目表里这个模型的价格算不出来'};}
 }
 return {
  /** Wait for the first price-list attempt; never rejects. */
  async ready(){current();await pending;},
  refresh,
  /** Quote images: per-image token estimate from the model table, or its measured `fenPerImage`.
   * @param {object} input `{model, priceAs?, fenPerImage?, quoteTokens?:{input,output,perRef}, count, refs, ratio?, pixels?}`; `quoteTokens.output`
   *   is one count or a count per aspect ratio, and without the ratio in it the largest count is quoted. `pixels` (width × height) is set for a
   *   size outside the table's own ratios, such as 2K or 4K: its output count is the 1:1 count (the one count, or the largest without a 1:1
   *   entry) scaled from 1024×1024 by the pixel count, as GPT image output tokens grow with the area.
   * @returns {{fen:number|null, basis:string, state:string, version:string|null}} Quote in fen and the version of the price it used
   *  (剧变's `pricing_version`, or `measured <fen> fen/image`); null when unpriced or 剧变's list names no version.
   */
  image({model,priceAs,fenPerImage,quoteTokens,count,refs=0,ratio,pixels}){
   if(Number.isSafeInteger(fenPerImage))return {fen:fenPerImage*count,state:'estimated',version:measuredVersion(fenPerImage),basis:`按剧变实际扣费估算：每张约 ${money(fenPerImage)}`};
   if(!quoteTokens)return {fen:null,state:'unpriced',version:null,basis:'这个模型还没有估价用量'};
   const outputs=quoteTokens.output,square=typeof outputs==='number'?outputs:outputs['1:1']??Math.max(...Object.values(outputs));
   const output=pixels!==undefined?Math.ceil(square*pixels/(1024*1024)):typeof outputs==='number'?outputs:outputs[ratio]??Math.max(...Object.values(outputs));
   const one=tokenPrice(priceAs??model,{input:quoteTokens.input+refs*(quoteTokens.perRef??0),image:refs*(quoteTokens.perRef??0),output});
   if(one.fen===null)return {fen:null,state:'unpriced',version:null,basis:one.why};
   return {fen:one.fen*count,state:'estimated',version:list?.version??null,basis:`按剧变价目估算：每张约 ${money(one.fen)}，出图后按实际用量结算`};
  },
  /** Settle images from the provider's `usage`; without usage the quote stands as an estimate.
   * @param {object} input `{model, priceAs?, fenPerImage?, usage?, images, quoteFen}`.
   * @returns {{fen:number|null, state:string, version:string|null}} Cost in fen and the version of the price it used; null when the
   *  quote stands (the quote's version applies) or when unpriced.
   */
  imageCost({model,priceAs,fenPerImage,usage,images,quoteFen}){
   if(Number.isSafeInteger(fenPerImage))return {fen:fenPerImage*images,state:'estimated',version:measuredVersion(fenPerImage)};
   if(usage){const price=tokenPrice(priceAs??model,usage);if(price.fen!==null)return {fen:price.fen,state:price.state,version:list?.version??null};}
   return quoteFen===null||quoteFen===undefined?{fen:null,state:'unpriced',version:null}:{fen:quoteFen,state:'estimated',version:null};
  },
  /** Quote one Seedance clip from the formula tokens.
   * @param {object} input `{model, seconds, resolution, ratio?}`; the ratio picks the output size, and without it the largest size at that resolution counts.
   * @returns {{fen:number|null, capFen:number|null, basis:string, state:string, version:string|null}} Quote in fen, the most the clip
   *  can be charged (the quote for a measured model and resolution, the quote plus `videoCapMarginPercent` otherwise), and 剧变's
   *  `pricing_version` (null when unpriced or the list names none).
   */
  video({model,seconds,resolution,ratio}){
   const tokens=videoTokenEstimate(resolution,seconds,{model,ratio});if(tokens===null)return {fen:null,capFen:null,state:'unpriced',version:null,basis:'这个分辨率没有估价公式'};
   const price=factsPrice(model,{tokens,resolution:String(resolution).toLowerCase(),video_input:'none'});
   if(price.fen===null)return {fen:null,capFen:null,state:'unpriced',version:null,basis:price.why};
   const capFen=MEASURED_VIDEO.has(`${model} ${String(resolution).toLowerCase()}`)?price.fen:Math.ceil(price.fen*(100+videoCapMarginPercent)/100);
   return {fen:price.fen,capFen,state:'estimated',version:list?.version??null,basis:`按剧变价目估算：${resolution} ${seconds} 秒约 ${money(price.fen)}，出片后按实际用量结算`};
  },
  /** Settle a clip from the provider's reported tokens.
   * @param {object} input `{model, tokens?, resolution, quoteFen}`.
   * @returns {{fen:number|null, state:string, version:string|null}} Cost in fen and 剧变's `pricing_version`; null when the quote
   *  stands (the quote's version applies) or when unpriced.
   */
  videoCost({model,tokens,resolution,quoteFen}){
   if(Number.isSafeInteger(tokens)&&tokens>=0){const price=factsPrice(model,{tokens,resolution:String(resolution).toLowerCase(),video_input:'none'});if(price.fen!==null)return {fen:price.fen,state:price.state,version:list?.version??null};}
   return quoteFen===null||quoteFen===undefined?{fen:null,state:'unpriced',version:null}:{fen:quoteFen,state:'estimated',version:null};
  },
  /** Price chat token usage in 元 without rounding, for the money ledger.
   * @param {string} model 剧变 model id.
   * @param {object} usage `{input, cached, output}` token counts.
   * @returns {{yuan:number|null, state:string, why?:string, version:string|null}} Price; `exact` from a price expression, `estimated` from a ratio only.
   */
  tokenYuan(model,usage){return {...tokenYuan(model,usage),version:list?.version??null};},
  /** Quote a MediaKit standard upscale by source length, resolution and frame rate.
   * @param {number|null} seconds Source (= output) length; unknown stays unpriced.
   * @param {string} [resolution] Output resolution (default 720p).
   * @param {{fps?:number|null}} [source] Source frame rate (unknown counts as ≤30).
   * @returns {{fen:number|null, basis:string, state:string, version:string|null}} Quote in fen and the version of the MediaKit price
   *  (`volc-mediakit upscale <元> yuan/min`); null when unpriced.
   */
  upscale(seconds,resolution='720p',{fps=null}={}){
   const coefficient=mediakitUpscaleCoefficient(resolution,fps);
   if(coefficient===null)return {fen:null,state:'unpriced',version:null,basis:'这个分辨率没有画质提升的价'};
   const rate=`每分钟 ¥${MEDIAKIT_PRICES.upscaleStandardPerMinute} × 系数 ${coefficient}（${resolution}${Number.isFinite(fps)&&fps>30?` ${Math.round(fps)}fps`:''}）`;
   if(!Number.isFinite(seconds)||seconds<=0)return {fen:null,state:'unpriced',version:null,basis:`标准版${rate}；源视频时长未知`};
   return {fen:fenOf(seconds/60*coefficient*MEDIAKIT_PRICES.upscaleStandardPerMinute),state:'estimated',version:upscaleVersion(),basis:`标准版 ${Math.round(seconds*10)/10} 秒 × ${rate}`};
  },
  /** Settle an upscale at the output length, resolution row and frame rate it is charged for; without a length the quote stands.
   * @param {number|undefined} seconds Output length to charge.
   * @param {number|null} quoteFen Reserved quote.
   * @param {string} [resolution] Output resolution row (default 720p).
   * @param {number|null} [fps] Output frame rate to charge.
   * @returns {{fen:number|null, state:string, version:string|null}} Cost in fen and the version of the MediaKit price; null when the
   *  quote stands (the quote's version applies) or when unpriced.
   */
  upscaleCost(seconds,quoteFen,resolution='720p',fps=null){
   const coefficient=mediakitUpscaleCoefficient(resolution,fps);
   if(coefficient!==null&&Number.isFinite(seconds)&&seconds>=0)return {fen:fenOf(seconds/60*coefficient*MEDIAKIT_PRICES.upscaleStandardPerMinute),state:'exact',version:upscaleVersion()};
   return quoteFen===null||quoteFen===undefined?{fen:null,state:'unpriced',version:null}:{fen:quoteFen,state:'estimated',version:null};
  },
  /** Quote a subtitle erase (pro tool, 精细化版) by the video length, since our calls give no time ranges.
   * @param {number|null} [seconds] Source length; unknown stays unpriced.
   * @returns {{fen:number|null, basis:string, state:string, version:string|null}} Quote in fen and the version of the MediaKit price
   *  (`volc-mediakit erase <元> yuan/min`); null when unpriced.
   */
  erase(seconds=null){
   if(!Number.isFinite(seconds)||seconds<=0)return {fen:null,state:'unpriced',version:null,basis:`精细化版每分钟 ¥${MEDIAKIT_PRICES.erasePerMinute}；源视频时长未知`};
   return {fen:fenOf(seconds/60*MEDIAKIT_PRICES.erasePerMinute),state:'estimated',version:eraseVersion(),basis:`精细化版 ${Math.round(seconds*10)/10} 秒 × 每分钟 ¥${MEDIAKIT_PRICES.erasePerMinute}`};
  },
  /** Settle an erase at the output length it is charged for; without a length the quote stands.
   * @param {number|undefined} seconds Output length to charge.
   * @param {number|null} quoteFen Reserved quote.
   * @returns {{fen:number|null, state:string, version:string|null}} Cost in fen and the version of the MediaKit price; null when the
   *  quote stands (the quote's version applies) or when unpriced.
   */
  eraseCost(seconds,quoteFen){
   if(Number.isFinite(seconds)&&seconds>=0)return {fen:fenOf(seconds/60*MEDIAKIT_PRICES.erasePerMinute),state:'exact',version:eraseVersion()};
   return quoteFen===null||quoteFen===undefined?{fen:null,state:'unpriced',version:null}:{fen:quoteFen,state:'estimated',version:null};
  },
  /** Health view without prices. @returns {object} Load state. */
  status(){return {loaded:!!list,loadedAt:Number.isFinite(loadedAt)?loadedAt:null,version:list?.version??null,models:list?.rows.size??0};},
 };
}
