import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {createWebSearch,resolveWebSearchPolicy,resolveOfficialSearchKey} from './web-search.mjs';

const KEY='deepseek-secret-key-1234',JUBIAN='jubian-secret-key-5678';
const official=()=>({credentialClass:'deepseekOfficial',baseURL:'https://api.deepseek.com',apiKey:KEY});
const jubian=()=>({credentialClass:'jubian',baseURL:'https://gw.jubianai.net/v1',apiKey:JUBIAN});
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
function call(service,body={query:'hello'},session={id:'u',token:'t',expiry:Date.now()+60000}){
 const req=new PassThrough();req.method='POST';req.headers={'content-type':'application/json'};
 const res=new EventEmitter();res.writeHead=(status,headers)=>{res.statusCode=status;res.headers=headers;};res.end=value=>{res.raw=value;res.body=JSON.parse(value);res.writableEnded=true;};
 const task=service.handle(req,res,session).then(()=>res);req.end(JSON.stringify(body));return task;
}
const route=(handlers,seen=[])=>async(url,options)=>{seen.push({url,options,body:JSON.parse(options.body)});const handler=handlers[url];if(!handler)throw Error('unexpected '+url);return handler(options);};
const D='https://api.deepseek.com/v1/tools/search',R='https://gw.jubianai.net/v1/responses';
const reply={results:[
 {url:'https://a.example/x',title:'A',snippet:'a snippet',summary:'a summary',date:'2026-11-20'},{url:'https://a.example/x',title:'repeated'},
 {url:'ftp://bad.example/file',title:'bad'},{url:'https://b.example/y?k='+KEY,title:'leaked address'},{url:'https://c.example/z',title:'C '+KEY,snippet:'c snippet'}]};
const gptReply={output:[{type:'message',content:[{type:'output_text',text:'Answer',annotations:[{type:'url_citation',url:'https://g.example/1',title:'G',start_index:0,end_index:3}]}]}]};

test('DeepSeek\'s own Search API is the default source, with its key, and keeps each result\'s title, snippet, summary and date',async()=>{
 const seen=[],service=createWebSearch({globalModels:{searchCredential:official,jubianSearchCredential:jubian},fetcher:route({[D]:()=>json(reply)},seen)});
 const res=await call(service,{query:'hello',maxResults:5});await service.close();
 assert.equal(res.statusCode,200);
 assert.deepEqual(res.body,{results:[{url:'https://a.example/x',title:'A',snippet:'a snippet',summary:'a summary',date:'2026-11-20'},{url:'https://c.example/z',snippet:'c snippet'}]});
 assert.deepEqual(resolveWebSearchPolicy({}).order,['deepseek','gpt']);
 assert.deepEqual(seen.map(item=>item.url),[D]);assert.deepEqual(seen[0].body,{query:'hello',count:5,need_content:false});
 assert.equal(seen[0].options.headers.authorization,'Bearer '+KEY);assert.equal(seen[0].options.redirect,'error');
 assert.ok(!res.raw.includes(KEY));
});

test('without a trusted official DeepSeek key search skips DeepSeek and uses 剧变, and without any key calls nothing',async()=>{
 for(const searchCredential of [undefined,()=>undefined,()=>({...official(),baseURL:'https://evil.example'}),()=>({...official(),credentialClass:'jubian'})]){
  const seen=[],service=createWebSearch({globalModels:{...searchCredential===undefined?{}:{searchCredential},jubianSearchCredential:jubian},fetcher:route({[R]:()=>json(gptReply)},seen)});
  const res=await call(service);await service.close();
  assert.equal(res.statusCode,200);assert.deepEqual(seen.map(item=>[item.url,item.options.headers.authorization]),[[R,'Bearer '+JUBIAN]]);
 }
 let calls=0;
 for(const globalModels of [undefined,{searchCredential:()=>undefined,jubianSearchCredential:()=>undefined}]){
  const service=createWebSearch({globalModels,fetcher:()=>{calls++;return json({});}});const res=await call(service);await service.close();
  assert.equal(res.statusCode,503);assert.equal(res.body.error_code,'web_search_unavailable');
 }
 assert.equal(calls,0);
 assert.equal(resolveOfficialSearchKey({searchCredential:()=>({...official(),baseURL:'https://api.deepseek.com:8443'})}),undefined);
 assert.equal(resolveOfficialSearchKey({searchCredential:official}),KEY);
});

test('MUSE_WEB_SEARCH_DEEPSEEK_CREDENTIAL names the credential DeepSeek search asks the model directory for',async()=>{
 const asked=[],seen=[];
 const policy=resolveWebSearchPolicy({MUSE_WEB_SEARCH_DEEPSEEK_CREDENTIAL:'MUSE_DEEPSEEK_RECOVERY_API_KEY'});
 const service=createWebSearch({policy,globalModels:{searchCredential:reference=>{asked.push(reference);return official();}},fetcher:route({[D]:()=>json(reply)},seen)});
 const res=await call(service);await service.close();
 assert.equal(res.statusCode,200);assert.deepEqual(asked,['MUSE_DEEPSEEK_RECOVERY_API_KEY']);assert.deepEqual(seen.map(item=>item.url),[D]);
 // By default the gateway's original official DeepSeek credential is asked for first, then an official route's key.
 assert.equal(resolveWebSearchPolicy({}).deepseekCredential,'MUSE_DEEPSEEK_RECOVERY_API_KEY');
 assert.equal(resolveWebSearchPolicy({MUSE_WEB_SEARCH_DEEPSEEK_CREDENTIAL:''}).deepseekCredential,'MUSE_DEEPSEEK_RECOVERY_API_KEY');
 assert.equal(resolveWebSearchPolicy({MUSE_WEB_SEARCH_DEEPSEEK_CREDENTIAL:'OTHER_KEY'}).deepseekCredential,'OTHER_KEY');
 const fallback=[];
 assert.equal(resolveOfficialSearchKey({searchCredential:reference=>{fallback.push(reference);return reference===undefined?official():undefined;}},'MUSE_DEEPSEEK_RECOVERY_API_KEY'),KEY);
 assert.deepEqual(fallback,['MUSE_DEEPSEEK_RECOVERY_API_KEY',undefined]);
 for(const value of ['bad name','1KEY','__proto__'])assert.throws(()=>resolveWebSearchPolicy({MUSE_WEB_SEARCH_DEEPSEEK_CREDENTIAL:value}),/Invalid Muse web search policy/);
});

test('a DeepSeek failure keeps its error code when DeepSeek is the only source, and otherwise 剧变 is tried with its own key',async()=>{
 let service=createWebSearch({policy:resolveWebSearchPolicy({MUSE_WEB_SEARCH_ORDER:'deepseek'}),globalModels:{searchCredential:official,jubianSearchCredential:jubian},
  fetcher:route({[D]:()=>json({error:{message:'Insufficient Balance'}},402)})});
 let res=await call(service);await service.close();
 assert.equal(res.statusCode,502);assert.equal(res.body.error_code,'web_search_upstream_failed');
 service=createWebSearch({globalModels:{searchCredential:official},fetcher:route({[D]:()=>json({},429)})});res=await call(service);await service.close();
 assert.equal(res.statusCode,429);assert.equal(res.body.error_code,'web_search_rate_limited');
 const seen=[];
 service=createWebSearch({globalModels:{searchCredential:official,jubianSearchCredential:jubian},
  fetcher:route({[D]:()=>json({error:{message:'Insufficient Balance'}},402),[R]:()=>json(gptReply)},seen)});
 res=await call(service);await service.close();
 assert.equal(res.statusCode,200);assert.deepEqual(res.body.results.map(item=>item.url),['https://g.example/1']);
 assert.deepEqual(seen.map(item=>[item.url,item.options.headers.authorization]),[[D,'Bearer '+KEY],[R,'Bearer '+JUBIAN]]);
 assert.ok(!res.raw.includes(KEY)&&!res.raw.includes(JUBIAN));
 const skipped=[];
 service=createWebSearch({policy:resolveWebSearchPolicy({MUSE_WEB_SEARCH_ORDER:'deepseek,gpt'}),globalModels:{jubianSearchCredential:jubian},fetcher:route({[R]:()=>json(gptReply)},skipped)});
 res=await call(service);await service.close();
 assert.equal(res.statusCode,200);assert.deepEqual(skipped.map(item=>item.url),[R]);
});

test('when every source fails, DeepSeek\'s own failure is reported, not the fallback\'s, and the log names each source\'s HTTP status and error code',async t=>{
 const logged=t.mock.method(console,'error',()=>{});
 const service=createWebSearch({globalModels:{searchCredential:official,jubianSearchCredential:jubian},
  fetcher:route({[D]:()=>json({},429),[R]:()=>json({error:{code:'model_not_found',message:'No available channel for model gpt-5-mini'}},503)})});
 const res=await call(service);await service.close();
 assert.equal(res.statusCode,429);assert.equal(res.body.error_code,'web_search_rate_limited');
 assert.deepEqual(logged.mock.calls.map(call=>call.arguments[0]),['[muse-web-search] every source failed: deepseek HTTP 429, gpt HTTP 503 model_not_found']);
});

test('an exhausted DeepSeek balance is named in the log; a source without an HTTP answer keeps its failure code',async t=>{
 const logged=t.mock.method(console,'error',()=>{});
 const service=createWebSearch({globalModels:{searchCredential:official,jubianSearchCredential:jubian},
  fetcher:route({[D]:()=>json({error:{message:'Insufficient Balance',type:'unknown_error',param:null,code:'invalid_request_error'}},402),[R]:()=>Promise.reject(new TypeError('fetch failed'))})});
 const res=await call(service);await service.close();
 assert.equal(res.statusCode,502);assert.equal(res.body.error_code,'web_search_upstream_failed');
 assert.deepEqual(logged.mock.calls.map(call=>call.arguments[0]),['[muse-web-search] every source failed: deepseek HTTP 402 余额不足 invalid_request_error, gpt web_search_upstream_failed']);
 const noisy=createWebSearch({globalModels:{searchCredential:official,jubianSearchCredential:jubian},
  fetcher:route({[D]:()=>new Response('<html>'+'x'.repeat(5000)+'</html>',{status:500,headers:{'content-type':'text/html'}}),[R]:()=>json({error:{code:'bad code with spaces'}},400)})});
 logged.mock.resetCalls();await call(noisy);await noisy.close();
 assert.deepEqual(logged.mock.calls.map(call=>call.arguments[0]),['[muse-web-search] every source failed: deepseek HTTP 500, gpt HTTP 400']);
});
