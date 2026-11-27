import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openGlobalModels,restrictModelSchema} from './global-models.mjs';
import {desktopModelCatalog} from './desktop-models.mjs';

const model={id:'glm-5.3-flash',contextWindow:200000,maxTokens:32768,input:['text'],reasoningEfforts:{low:'wire-low',high:'wire-high'},defaultReasoningEffort:'low'};
const provider={baseURL:'https://provider.example/v1',api:'openai-completions',apiKeyEnv:'GLM_KEY',models:[model]};

test('admin schema offers per-model enabled defaults in inline and referenced schemas',()=>{
 const inline={type:'object',dict:{providers:{type:'dict',inner:{type:'object',dict:{api:{type:'union',list:[{type:'const',value:'openai-completions'},{type:'const',value:'other'}]},models:{type:'array',inner:{type:'object',dict:{id:{type:'string'},compat:{type:'object'}}}}}}}}};
 const refs={},store=value=>{const id=Object.keys(refs).length+1;refs[id]=value;return id;};
 const convert=value=>{const copy={...value};if(value.dict)copy.dict=Object.fromEntries(Object.entries(value.dict).map(([key,child])=>[key,convert(child)]));if(value.inner)copy.inner=convert(value.inner);if(value.list)copy.list=value.list.map(convert);return store(copy);};
 const uid=convert(inline);
 for(const source of [inline,{uid,refs}]){
  const original=structuredClone(source),restricted=restrictModelSchema(source),node=value=>restricted.refs?restricted.refs[value]:value;
  const root=restricted.refs?node(restricted.uid):restricted,profile=node(node(root.dict.providers).inner),entry=node(node(profile.dict.models).inner);
  assert.deepEqual(node(entry.dict.defaultReasoningEffort).list.map(value=>node(value).value),['minimal','low','medium','high','xhigh','max']);assert.equal(entry.dict.compat,undefined);assert.deepEqual(source,original);
 }
});

test('per-model effort defaults survive private storage and public metadata without credentials',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-model-default-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'models');
 const directory=await openGlobalModels(file);
 await directory.mutate({ns:'llm-pi-ai',expectedRevision:0,ops:[{op:'set',path:['providers','studio'],value:provider}]});
 await directory.setCredential('GLM_KEY','synthetic-private-key');
 const reopened=await openGlobalModels(file),resolved=reopened.resolve('studio','glm-5.3-flash');
 assert.equal(resolved.defaultReasoningEffort,'low');assert.equal(resolved.maxTokens,32768);assert.equal(resolved.apiKey,'synthetic-private-key');
 const catalog=desktopModelCatalog(reopened,undefined,undefined,'all');assert.equal(catalog.providers[0].models[0].defaultReasoningEffort,'low');
 assert.doesNotMatch(JSON.stringify(catalog),/synthetic-private-key|GLM_KEY|provider.example/);
});

test('Zhipu official credential pools resolve round robin without changing scalar providers',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-model-zhipu-pool-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'models');
 const document={version:2,revision:1,metadataRevision:1,providers:{
  'zhipu-official':{...provider,apiKeyEnv:'MUSE_ZHIPU_API_KEY'},studio:provider,
 },credentials:{MUSE_ZHIPU_API_KEY:['zhipu-one','zhipu-two','zhipu-three'],GLM_KEY:'studio-key'}};
 await writeFile(file,JSON.stringify(document),{mode:0o600});const directory=await openGlobalModels(file);
 assert.deepEqual(Array.from({length:7},()=>directory.resolve('zhipu-official',model.id).apiKey),
  ['zhipu-one','zhipu-two','zhipu-three','zhipu-one','zhipu-two','zhipu-three','zhipu-one']);
 assert.equal(directory.resolve('studio',model.id).apiKey,'studio-key');
 assert.equal(directory.resolve('studio',model.id).apiKey,'studio-key');
});

test('model defaults require an offered enabled effort',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-model-default-invalid-'));t.after(()=>rm(dir,{recursive:true,force:true}));const directory=await openGlobalModels(join(dir,'models'));
 for(const entry of [
  {...model,defaultReasoningEffort:'medium'}, {...model,defaultReasoningEffort:'off',reasoningEfforts:{off:null,low:'low'}},
  {...model,reasoningEfforts:false}, {...model,reasoningEfforts:{low:'low'},defaultReasoningEffort:'wire-low'},
 ])await assert.rejects(directory.mutate({ns:'llm-pi-ai',expectedRevision:0,ops:[{op:'set',path:['providers','studio'],value:{...provider,models:[entry]}}]}),/默认思考档位/);
 assert.equal(directory.view().revision,0);
});

test('model discovery reads saved catalogs and uses stored credentials only for the requested endpoint',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-model-discovery-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const calls=[],discover=async(request,stored)=>{calls.push({request,key:await stored().resolveApiKey()});return [{id:'new-model'}];};
 const directory=await openGlobalModels(join(dir,'models'),{discover});
 await directory.mutate({ns:'llm-pi-ai',expectedRevision:0,ops:[{op:'set',path:['providers','studio'],value:provider}]});
 await directory.setCredential('GLM_KEY','synthetic-discovery-key');
 assert.deepEqual(await directory.discoverModels({settingsNs:'llm-pi-ai',request:{provider:'studio'}}),[
  {id:model.id,name:model.id,contextWindow:200000,maxTokens:32768,inputModalities:['text']},
 ]);assert.equal(calls.length,0);
 assert.deepEqual(await directory.discoverModels({settingsNs:'llm-pi-ai',request:{provider:'studio',baseURL:provider.baseURL}}),[{id:'new-model'}]);
 assert.equal(calls[0].key,'synthetic-discovery-key');assert.equal(calls[0].request.api,'openai-completions');
 assert.equal(calls[0].request.signal.aborted,false);
 await directory.discoverModels({settingsNs:'llm-pi-ai',request:{baseURL:'https://custom.example/v1',apiKey:'new-draft-key'}});
 assert.equal(calls[1].request.apiKey,'new-draft-key');assert.equal(calls[1].key,undefined);
 for(const args of [{settingsNs:'wrong',request:{}},{settingsNs:'llm-pi-ai',request:null},
  {settingsNs:'llm-pi-ai',request:{baseURL:'http://bad.test'}},
  {settingsNs:'llm-pi-ai',request:{baseURL:provider.baseURL,api:'anthropic-messages'}},
 ])await assert.rejects(directory.discoverModels(args),{code:'llm/model-discovery-rejected'});
 assert.equal(calls.length,2);
 const failed=await openGlobalModels(join(dir,'models'),{discover:async()=>{throw Error('synthetic-secret-leak');}});
 await assert.rejects(failed.discoverModels({settingsNs:'llm-pi-ai',request:{baseURL:provider.baseURL}}),error=>error.code==='llm/model-discovery-rejected'&&!error.message.includes('synthetic-secret'));
 assert.equal(directory.view().revision,1);
});

test('the search credential is the official DeepSeek route\'s own key, and none when another origin shares that key',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-model-search-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const official={...provider,baseURL:'https://api.deepseek.com',apiKeyEnv:'MUSE_DEEPSEEK_KEY'};
 const open=async(providers,credentials)=>{const file=join(dir,'models-'+Object.keys(providers).join('-'));
  await writeFile(file,JSON.stringify({version:2,revision:1,metadataRevision:1,providers,credentials}),{mode:0o600});return await openGlobalModels(file);};
 let directory=await open({'deepseek-official':official,studio:provider},{MUSE_DEEPSEEK_KEY:'deepseek-key',GLM_KEY:'studio-key'});
 assert.deepEqual(directory.searchCredential(),{credentialClass:'deepseekOfficial',baseURL:'https://api.deepseek.com',apiKey:'deepseek-key'});
 directory=await open({'deepseek-official':official,shared:{...provider,apiKeyEnv:'MUSE_DEEPSEEK_KEY'}},{MUSE_DEEPSEEK_KEY:'deepseek-key'});
 assert.equal(directory.searchCredential(),undefined);
 directory=await open({studio:provider},{GLM_KEY:'studio-key'});
 assert.equal(directory.searchCredential(),undefined);
 // A named credential no route uses serves search; one a non-DeepSeek route uses, or a missing one, does not.
 directory=await open({studio:provider,jubian:{...provider,apiKeyEnv:'JUBIAN_KEY'}},{GLM_KEY:'studio-key',JUBIAN_KEY:'jubian-key',RECOVERY:'recovery-key'});
 assert.deepEqual(directory.searchCredential('RECOVERY'),{credentialClass:'deepseekOfficial',baseURL:'https://api.deepseek.com',apiKey:'recovery-key'});
 assert.equal(directory.searchCredential('JUBIAN_KEY'),undefined);
 assert.equal(directory.searchCredential('MISSING'),undefined);
 assert.equal(directory.searchCredential('constructor'),undefined);
});
