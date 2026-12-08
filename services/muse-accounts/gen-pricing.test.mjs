import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGenPricing,evaluateBillingExpr,mediakitResolutionOf,mediakitUpscaleCoefficient,videoTokenEstimate} from './gen-pricing.mjs';

// Rows copied in form from 剧变's public /api/pricing (2026-11-27).
const SEEDANCE='u("video_input") == "video" ? (u("resolution") == "4k" ? tier("video_4k", u("tokens") * 16 / 1000000) : (u("resolution") == "1080p" ? tier("video_1080p", u("tokens") * 31 / 1000000) : tier("video_480p_720p", u("tokens") * 28 / 1000000))) : (u("resolution") == "4k" ? tier("4k", u("tokens") * 26 / 1000000) : (u("resolution") == "1080p" ? tier("1080p", u("tokens") * 51 / 1000000) : tier("480p_720p", u("tokens") * 46 / 1000000)))';
const GPT='tier("standard", p * 5 + cr * 1.25 + img * 8 + img_cr * 2 + c * 30)';
const PEAK='hour("Asia/Shanghai") >= 22 || hour("Asia/Shanghai") < 8 ? tier("off_peak", p * 0.6 + c * 2.4 + cr * 0.012) : tier("peak", p * 1.2 + c * 4.8 + cr * 0.024)';
const PRICE_LIST={success:true,pricing_version:'test',group_ratio:{default:1},data:[
 {model_name:'gpt-image-2',quota_type:0,model_ratio:37.5,completion_ratio:2,billing_mode:'tiered_expr',billing_expr:GPT},
 {model_name:'gpt-image-2.5-sunburst',quota_type:0,model_ratio:37.5,completion_ratio:2,billing_mode:'tiered_expr',billing_expr:GPT},
 {model_name:'gpt-image-2.6-sunburst',quota_type:0,model_ratio:37.5,completion_ratio:2},
 {model_name:'doubao-seedance-2-0-260128',quota_type:0,model_ratio:37.5,completion_ratio:1,billing_mode:'tiered_expr',billing_expr:SEEDANCE},
 {model_name:'doubao-seedance-2-5-260628',quota_type:0,model_ratio:37.5,completion_ratio:1,billing_mode:'tiered_expr',billing_expr:SEEDANCE},
 {model_name:'broken',quota_type:0,model_ratio:0,billing_expr:'constructor("x")'},
]};
const respond=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

test('billing expressions evaluate in 元 with token variables per million and facts as given',()=>{
 assert.equal(evaluateBillingExpr(SEEDANCE,{facts:{tokens:108000,resolution:'720p',video_input:'none'}}).toFixed(3),'4.968');
 assert.equal(evaluateBillingExpr(SEEDANCE,{facts:{tokens:243000,resolution:'1080p',video_input:'none'}}).toFixed(3),'12.393');
 assert.equal(evaluateBillingExpr(GPT,{tokens:{p:100,c:6000}}).toFixed(4),'0.1805');
 const day=Date.UTC(2026,10,27,4),night=Date.UTC(2026,10,27,15);// 12:00 and 23:00 in Beijing
 assert.equal(evaluateBillingExpr(PEAK,{tokens:{p:1e6},at:day}),1.2);
 assert.equal(evaluateBillingExpr(PEAK,{tokens:{p:1e6},at:night}),0.6);
 assert.equal(evaluateBillingExpr('(1 + 2) * -3 + 10 == 1 ? 4 : 5',{}),4);
 assert.equal(evaluateBillingExpr('!(1 == 2) && 2 >= 2 ? 7 : 8',{}),7);
});

test('billing expressions refuse anything outside the small grammar',()=>{
 for(const bad of ['constructor("x")','process.exit(1)','u("missing")','p * q','1 / 0','hour("UTC")','tier("a")','1 +','"a" * 2','x'.repeat(5000),'1 ; 2','-5'])
  assert.throws(()=>evaluateBillingExpr(bad,{facts:{}}),undefined,bad);
 let deep='1';for(let i=0;i<100;i++)deep='('+deep+')';
 assert.throws(()=>evaluateBillingExpr(deep,{}));
});

test('a MediaKit output is priced in the row of its short edge, at its frame-rate column',()=>{
 assert.deepEqual([[1280,720],[1920,800],[1080,1920],[2560,1440],[1440,2560],[3840,2160],[4096,2304],[7680,4320]].map(([w,h])=>mediakitResolutionOf(w,h)),
  ['720p','1080p','1080p','2k','2k','4k','6k','8k'],'1920×800 is in the 1080p row (Volcengine\'s example)');
 assert.equal(mediakitResolutionOf(8000,4400),null,'past 8K is unpriced');
 assert.equal(mediakitResolutionOf(1080,0),null);
 assert.deepEqual([25,30,50,60,120].map(fps=>mediakitUpscaleCoefficient('1080p',fps)),[2,2,4,4,8]);
});

test('Seedance token estimate follows the provider formula',()=>{
 assert.equal(videoTokenEstimate('480p',5),50639);
 assert.equal(videoTokenEstimate('720p',5),109587,'without a model or ratio the largest 720p size counts (4:3, 1112×834)');
 assert.equal(videoTokenEstimate('720p',5,{model:'doubao-seedance-2-0-260128',ratio:'9:16'}),108900);
 assert.equal(videoTokenEstimate('480p',5,{model:'doubao-seedance-2-0-260128',ratio:'9:16'}),50639,'Seedance 2.0 480p 9:16 is 496×864');
 assert.equal(videoTokenEstimate('480p',5,{model:'doubao-seedance-2-5-260628',ratio:'9:16'}),48438,'Seedance 2.5 480p 9:16 is 480×854');
 assert.equal(videoTokenEstimate('480p',5,{model:'doubao-seedance-2-5-flash-261115',ratio:'21:9'}),50639,'21:9 is 992×432 in both series');
 assert.equal(videoTokenEstimate('4k',5,{model:'doubao-seedance-2-5-260628'}),Math.ceil(121*3326*2494/1024),'a resolution missing from a series takes the largest documented size');
 assert.equal(videoTokenEstimate('8k',5),null);
});

test('quotes and costs come from the cached list; unknown prices stay null and never 0',async()=>{
 let fetches=0;
 const pricing=createGenPricing({fetchImpl:async(url,init)=>{fetches++;assert.equal(url,'https://gw.jubianai.net/api/pricing');assert.equal(init.headers.authorization,undefined);return respond(PRICE_LIST);},onWarn:()=>{}});
 await pricing.ready();assert.equal(fetches,1);assert.equal(pricing.status().models,6);
 const expr=pricing.image({model:'gpt-image-2.5-sunburst',quoteTokens:{input:300,output:6300,perRef:1100},count:2,refs:1});
 assert.equal(expr.state,'estimated');assert.equal(expr.version,'test','a quote names the list\'s pricing_version');assert.equal(expr.fen,40,'(300×5 + 1100×8 + 6300×30)/1e6 = ¥0.1993 → 20 fen per image');
 assert.match(expr.basis,/按剧变价目估算/);
 const settled=pricing.imageCost({model:'gpt-image-2.5-sunburst',usage:{input:82,output:229,image:0,cached:0},images:1,quoteFen:20});
 assert.deepEqual(settled,{fen:1,state:'exact',version:'test'});
 const ratio=pricing.imageCost({model:'gpt-image-2.6-sunburst',usage:{input:100,output:1000,image:0,cached:0},images:1,quoteFen:50});
 assert.deepEqual(ratio,{fen:Math.ceil((100+1000*2)*37.5/500000*100),state:'estimated',version:'test'},'ratio-only rows are estimates');
 assert.deepEqual(pricing.imageCost({model:'gpt-image-2.5-sunburst',images:1,quoteFen:19}),{fen:19,state:'estimated',version:null},'without usage the quote stands, and so does its version');
 // A size outside the table's ratios scales the 1:1 output count by pixels: 2560×1440 is 3.52 times 1024×1024.
 const squareImage=pricing.image({model:'gpt-image-2.5-sunburst',quoteTokens:{input:300,output:{'1:1':1200,'2:3':1800},perRef:1100},count:1,ratio:'1:1'});
 const wideImage=pricing.image({model:'gpt-image-2.5-sunburst',quoteTokens:{input:300,output:{'1:1':1200,'2:3':1800},perRef:1100},count:1,ratio:'16:9',pixels:2560*1440});
 const scaledImage=pricing.image({model:'gpt-image-2.5-sunburst',quoteTokens:{input:300,output:Math.ceil(1200*2560*1440/1048576),perRef:1100},count:1});
 assert.equal(wideImage.fen,scaledImage.fen);assert.ok(wideImage.fen>squareImage.fen);
 assert.equal(pricing.image({model:'gemini-3.1-flash-image',fenPerImage:9,count:1,pixels:4096*4096}).fen,9,'a measured price per image does not scale');
 assert.equal(pricing.image({model:'gemini-3.1-flash-image',fenPerImage:9,count:1}).fen,9);
 assert.equal(pricing.image({model:'gemini-3.1-flash-image',fenPerImage:9,count:1}).version,'measured 9 fen/image');
 assert.deepEqual(pricing.imageCost({model:'gemini-3.1-flash-image',fenPerImage:9,images:2,quoteFen:18}),{fen:18,state:'estimated',version:'measured 9 fen/image'});
 assert.deepEqual([pricing.image({model:'nobody',quoteTokens:{input:1,output:1},count:1}).fen,pricing.image({model:'nobody',quoteTokens:{input:1,output:1},count:1}).version],[null,null]);
 assert.equal(pricing.image({model:'broken',quoteTokens:{input:1,output:1},count:1}).fen,null);
 const video=pricing.video({model:'doubao-seedance-2-0-260128',seconds:5,resolution:'720p',ratio:'9:16'});
 assert.equal(video.fen,501);assert.equal(video.version,'test');assert.match(video.basis,/720p 5 秒/);assert.equal(video.capFen,552,'720p is not measured: the quote plus 10%');
 assert.deepEqual([pricing.video({model:'doubao-seedance-2-0-260128',seconds:5,resolution:'480p'}).fen,pricing.video({model:'doubao-seedance-2-0-260128',seconds:5,resolution:'480p'}).capFen],[233,233],'480p is measured: the quote is the most');
 const later=pricing.video({model:'doubao-seedance-2-5-260628',seconds:5,resolution:'480p',ratio:'9:16'});
 assert.deepEqual([later.fen,later.capFen],[223,223],'2.5 at 480p 9:16 (480×854) is measured: the quote is the most');
 const wide=pricing.video({model:'doubao-seedance-2-5-260628',seconds:5,resolution:'480p',ratio:'21:9'});
 assert.deepEqual([wide.fen,wide.capFen],[233,233],'21:9 is the larger 992×432');
 assert.deepEqual(pricing.videoCost({model:'doubao-seedance-2-0-260128',tokens:48038,resolution:'480p',quoteFen:497}),{fen:221,state:'exact',version:'test'});
 assert.deepEqual(pricing.videoCost({model:'doubao-seedance-2-0-260128',resolution:'480p',quoteFen:497}),{fen:497,state:'estimated',version:null});
 assert.deepEqual(pricing.videoCost({model:'nobody',tokens:1,resolution:'480p',quoteFen:null}),{fen:null,state:'unpriced',version:null});
 assert.equal(pricing.upscale(12).fen,15);assert.equal(pricing.upscale(undefined).fen,null);
 assert.deepEqual(pricing.upscaleCost(12.4,null),{fen:16,state:'exact',version:'volc-mediakit upscale 0.75 yuan/min'});
 assert.deepEqual(pricing.eraseCost(12,null),{fen:20,state:'exact',version:'volc-mediakit erase 1 yuan/min'});
 assert.deepEqual(pricing.eraseCost(undefined,20),{fen:20,state:'estimated',version:null});
 assert.equal(pricing.erase().fen,null);
 // A measured frame rate above 30 doubles the coefficient; an unknown length has no price.
 assert.deepEqual(pricing.upscale(20,'1080p',{fps:50}),{fen:100,state:'estimated',version:'volc-mediakit upscale 0.75 yuan/min',basis:'标准版 20 秒 × 每分钟 ¥0.75 × 系数 4（1080p 50fps）'});
 assert.deepEqual(pricing.upscale(null,'1080p'),{fen:null,state:'unpriced',version:null,basis:'标准版每分钟 ¥0.75 × 系数 2（1080p）；源视频时长未知'});
 assert.deepEqual(pricing.erase(20),{fen:34,state:'estimated',version:'volc-mediakit erase 1 yuan/min',basis:'精细化版 20 秒 × 每分钟 ¥1'});
 assert.deepEqual(pricing.erase(null),{fen:null,state:'unpriced',version:null,basis:'精细化版每分钟 ¥1；源视频时长未知'});
});

test('a failed refresh keeps the last good list; no list means unpriced',async()=>{
 let clock=0,ok=true,warned=0;
 const pricing=createGenPricing({now:()=>clock,ttlMs:1000,fetchImpl:async()=>ok?respond(PRICE_LIST):respond({},500),onWarn:()=>{warned++;}});
 const empty=createGenPricing({fetchImpl:async()=>{throw Error('offline');},onWarn:()=>{}});await empty.ready();
 assert.equal(empty.video({model:'doubao-seedance-2-0-260128',seconds:5,resolution:'720p',ratio:'9:16'}).fen,null);
 await pricing.ready();ok=false;clock=70000;
 pricing.video({model:'doubao-seedance-2-0-260128',seconds:5,resolution:'720p'});await pricing.ready();
 assert.equal(warned,1);
 assert.equal(pricing.video({model:'doubao-seedance-2-0-260128',seconds:5,resolution:'720p',ratio:'9:16'}).fen,501);
 const huge=createGenPricing({maxBytes:10,fetchImpl:async()=>respond(PRICE_LIST),onWarn:()=>{}});await huge.ready();
 assert.equal(huge.status().loaded,false);
});
