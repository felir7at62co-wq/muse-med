import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {createWebSearch,jubianModelWarnings,resolveWebSearchPolicy,resolveSearchKey} from './web-search.mjs';

const KEY='jubian-secret-key-1234';
// These cases exercise the Jubian sources, so they name them; the default order is DeepSeek's own search.
const jubian=(env={})=>resolveWebSearchPolicy({MUSE_WEB_SEARCH_ORDER:'gpt,claude',...env});
const credential=()=>({jubianSearchCredential:()=>({credentialClass:'jubian',baseURL:'https://gw.jubianai.net/v1',apiKey:KEY})});
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const gptReply=(urls=['https://a.example/x','https://b.example/y'])=>({output:[{type:'web_search_call',status:'completed'},{type:'message',content:[{type:'output_text',text:'Answer one. Answer two.',
 annotations:urls.map((url,index)=>({type:'url_citation',url,title:'Title '+index,start_index:0,end_index:10}))}]}]});
const claudeReply=()=>({content:[{type:'server_tool_use',name:'web_search'},{type:'web_search_tool_result',content:[
 {type:'web_search_result',url:'https://c.example/1',title:'C1',page_age:'April 30, 2025',encrypted_content:'zzz'},{type:'web_search_result',url:'https://d.example/2',title:'D2',page_age:null,encrypted_content:'zzz'}]},
 {type:'text',text:'Claude answer',citations:[{type:'web_search_result_location',url:'https://c.example/1',cited_text:'cited passage'}]}]});
function call(service,body={query:'hello'},session={id:'u',token:'t',expiry:Date.now()+60000}){
 const req=new PassThrough();req.method='POST';req.headers={'content-type':'application/json'};
 const res=new EventEmitter();res.writeHead=(status,headers)=>{res.statusCode=status;res.headers=headers;};res.end=value=>{res.raw=value;res.body=JSON.parse(value);res.writableEnded=true;};
 const task=service.handle(req,res,session).then(()=>res);req.end(JSON.stringify(body));return task;
}
const route=(handlers,seen=[])=>async(url,options)=>{seen.push({url,options,body:JSON.parse(options.body)});const handler=handlers[url];if(!handler)throw Error('unexpected '+url);return handler(options);};
const R='https://gw.jubianai.net/v1/responses',M='https://gw.jubianai.net/v1/messages';

test('GPT Responses search maps url citations into the unchanged result format',async()=>{
 const seen=[],service=createWebSearch({policy:jubian(),globalModels:credential(),fetcher:route({[R]:()=>json(gptReply())},seen)});
 const res=await call(service,{query:'hello',maxResults:1});
 assert.equal(res.statusCode,200);assert.equal(res.body.results.length,1);
 assert.deepEqual(Object.keys(res.body),['results']);assert.equal(res.body.results[0].url,'https://a.example/x');assert.equal(res.body.results[0].title,'Title 0');assert.equal(res.body.results[0].summary,'Answer one. Answer two.');
 assert.equal(seen.length,1);assert.equal(seen[0].body.model,'gpt-5.2');assert.deepEqual(seen[0].body.tools,[{type:'web_search'}]);assert.deepEqual(seen[0].body.reasoning,{effort:'low'});assert.equal(seen[0].body.max_output_tokens,1500);
 assert.equal(seen[0].options.headers.authorization,'Bearer '+KEY);assert.equal(seen[0].options.redirect,'error');
 assert.ok(!res.raw.includes(KEY));
});

test('GPT failures fall back to Claude: non-2xx, invalid body, no citations and timeout',async()=>{
 const cases={status:()=>json({error:'x'},500),invalid:()=>new Response('not json',{status:200,headers:{'content-type':'application/json'}}),
  empty:()=>json(gptReply([])),timeout:options=>new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason??Error('aborted'))))};
 for(const [name,gpt] of Object.entries(cases)){
  const seen=[],service=createWebSearch({policy:jubian({MUSE_WEB_SEARCH_ATTEMPT_TIMEOUT_MS:'30'}),globalModels:credential(),fetcher:route({[R]:gpt,[M]:()=>json(claudeReply())},seen)});
  const res=await call(service);await service.close();
  assert.equal(res.statusCode,200,name);assert.deepEqual(res.body.results.map(item=>item.url),['https://c.example/1','https://d.example/2'],name);
  assert.equal(res.body.results[0].snippet,'cited passage');assert.equal(res.body.results[0].date,'April 30, 2025');assert.equal(res.body.results[1].date,undefined);
  const claude=seen.at(-1);assert.equal(claude.url,M);assert.equal(claude.options.headers['anthropic-version'],'2023-06-01');assert.equal(claude.body.model,'claude-haiku-5-5');
  assert.deepEqual(claude.body.tools,[{type:'web_search_20250305',name:'web_search',max_uses:2}]);assert.ok(!res.raw.includes(KEY));
 }
});

test('both routes failing report the first route\'s error code',async()=>{
 const run=async(gpt,claude)=>{const service=createWebSearch({policy:jubian(),globalModels:credential(),fetcher:route({[R]:gpt,[M]:claude})});const res=await call(service);await service.close();return res;};
 let res=await run(()=>json({},500),()=>json({},502));assert.equal(res.statusCode,502);assert.equal(res.body.error_code,'web_search_upstream_failed');
 res=await run(()=>json({},429),()=>json({},500));assert.equal(res.statusCode,429);assert.equal(res.body.error_code,'web_search_rate_limited');
 res=await run(()=>new Response('x',{status:200,headers:{'content-type':'text/html'}}),()=>json({},500));assert.equal(res.statusCode,502);assert.equal(res.body.error_code,'web_search_invalid_response');
 res=await run(()=>{throw Error('network '+KEY);},()=>{throw Error('network');});assert.equal(res.statusCode,502);assert.ok(!res.raw.includes(KEY));
 res=await run(()=>json(gptReply([])),()=>json({content:[]}));assert.equal(res.statusCode,200);assert.deepEqual(res.body,{results:[]});
 res=await run(()=>json(gptReply([])),()=>json({},502));assert.equal(res.statusCode,200);assert.deepEqual(res.body,{results:[]});
 res=await run(()=>json({},500),()=>json({content:[]}));assert.equal(res.statusCode,200);assert.deepEqual(res.body,{results:[]});
 assert.throws(()=>resolveWebSearchPolicy({MUSE_WEB_SEARCH_TIMEOUT_MS:'60000'}),/Invalid Muse web search policy/);
});

test('without a Jubian credential search answers web_search_unavailable and calls nothing',async()=>{
 let calls=0;
 for(const globalModels of [undefined,{jubianSearchCredential:()=>undefined},{jubianSearchCredential:()=>({credentialClass:'jubian',baseURL:'https://evil.example/v1',apiKey:KEY})},{jubianSearchCredential:()=>({credentialClass:'deepseekOfficial',baseURL:'https://gw.jubianai.net/v1',apiKey:KEY})}]){
  const service=createWebSearch({policy:jubian(),globalModels,fetcher:()=>{calls++;return json({});}});const res=await call(service);await service.close();
  assert.equal(res.statusCode,503);assert.equal(res.body.error_code,'web_search_unavailable');
 }
 assert.equal(calls,0);assert.equal(resolveSearchKey({jubianSearchCredential:()=>({credentialClass:'jubian',baseURL:'https://gw.jubianai.net:8443/v1',apiKey:KEY})}),undefined);
});

test('order and models are configurable and validated; request validation is unchanged',async()=>{
 const seen=[],policy=resolveWebSearchPolicy({MUSE_WEB_SEARCH_ORDER:'claude',MUSE_WEB_SEARCH_CLAUDE_MODEL:'claude-sonnet-5-5'});
 const service=createWebSearch({policy,globalModels:credential(),fetcher:route({[M]:()=>json(claudeReply())},seen)});
 const res=await call(service);assert.equal(res.statusCode,200);assert.deepEqual(seen.map(item=>item.url),[M]);assert.equal(seen[0].body.model,'claude-sonnet-5-5');
 for(const env of [{MUSE_WEB_SEARCH_ORDER:'gemini'},{MUSE_WEB_SEARCH_ORDER:'gpt,gpt'},{MUSE_WEB_SEARCH_ORDER:'deepseek,gpt,claude,gpt'},{MUSE_WEB_SEARCH_ORDER:''},{MUSE_WEB_SEARCH_GPT_MODEL:'bad model'},{MUSE_WEB_SEARCH_ATTEMPT_TIMEOUT_MS:'0'}])assert.throws(()=>resolveWebSearchPolicy(env),/Invalid Muse web search policy/);
 assert.deepEqual(resolveWebSearchPolicy({}).order,['deepseek','gpt']);
 for(const body of [{query:''},{query:'x',extra:1},{query:'x',maxResults:0},{query:'x',maxResults:51}]){const bad=await call(service,body);assert.equal(bad.statusCode,400);assert.equal(bad.body.error_code,'web_search_invalid_request');}
 await service.close();
});

test('a revoked request is not retried on the fallback route',async()=>{
 const seen=[];let service;const first=new Promise(resolve=>{service=createWebSearch({policy:jubian(),globalModels:credential(),fetcher:route({[R]:options=>{resolve();return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(Error('aborted'))));},[M]:()=>json(claudeReply())},seen)});});
 const task=call(service);await first;service.revoke('t');const res=await task;await service.close();
 assert.equal(res.statusCode,401);assert.equal(seen.length,1);
});

test('a 剧变 search model the jubian route does not list is named at start, once per source in the order',async t=>{
 const directory=ids=>({...credential(),metadata:()=>({providers:{jubian:{models:ids.map(id=>({id}))}}})});
 const listed=['deepseek-v4.1-flash','gpt-6.1-sol','gpt-5.2','claude-opus-4-8'];
 assert.deepEqual(jubianModelWarnings(directory(listed),resolveWebSearchPolicy({})),[],'the default gpt-5.2 is listed');
 assert.deepEqual(jubianModelWarnings(directory(listed),resolveWebSearchPolicy({MUSE_WEB_SEARCH_GPT_MODEL:'gpt-5-mini'})),
  ['gpt search model gpt-5-mini is not on the jubian route, so 剧变 will answer model_not_found; the route lists gpt-6.1-sol, gpt-5.2']);
 assert.deepEqual(jubianModelWarnings(directory(['deepseek-v4.1-flash']),jubian()),[
  'gpt search model gpt-5.2 is not on the jubian route, so 剧变 will answer model_not_found; the route lists no gpt model',
  'claude search model claude-haiku-5-5 is not on the jubian route, so 剧变 will answer model_not_found; the route lists no claude model']);
 assert.deepEqual(jubianModelWarnings(directory([]),resolveWebSearchPolicy({MUSE_WEB_SEARCH_ORDER:'deepseek'})),[],'a source outside the order is not checked');
 assert.deepEqual(jubianModelWarnings(credential(),jubian()),[],'without a jubian route the 剧变 sources are skipped anyway');
 const warned=[];t.mock.method(console,'warn',line=>warned.push(line));
 const service=createWebSearch({policy:resolveWebSearchPolicy({MUSE_WEB_SEARCH_GPT_MODEL:'gpt-5-mini'}),globalModels:directory(listed),fetcher:route({})});await service.close();
 assert.deepEqual(warned,['[muse-web-search] gpt search model gpt-5-mini is not on the jubian route, so 剧变 will answer model_not_found; the route lists gpt-6.1-sol, gpt-5.2']);
 createWebSearch({policy:resolveWebSearchPolicy({MUSE_WEB_SEARCH_ENABLED:'false',MUSE_WEB_SEARCH_GPT_MODEL:'gpt-5-mini'}),globalModels:directory(listed),fetcher:route({})});
 assert.equal(warned.length,1,'disabled search warns about nothing');
});
