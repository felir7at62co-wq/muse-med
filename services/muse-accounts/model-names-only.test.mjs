import {test} from 'node:test';
import assert from 'node:assert/strict';
import {desktopModelCatalog} from './desktop-models.mjs';
import {neutralModelNames} from './public-model-catalog.mjs';

const model=(id,name)=>({id,name,contextWindow:128000,maxTokens:8192,input:['text'],reasoningEfforts:false});
const providers={'deepseek-official':{displayName:'DeepSeek 官方',models:[model('deepseek-v4.1-flash-261017','DeepSeek V4.1 Flash')]},
 'volcengine-ark':{displayName:'火山',models:[model('glm-5.3-flash-260828','GLM 5.3'),model('ark-other')]},
 yunying:{displayName:'云映',models:[model('gpt-6.1-sol','GPT-6.1 Sol'),model('gemini-3.1-pro'),model('gpt-6-sol')]},
 'alibaba-bailian':{displayName:'百炼',models:[model('deepseek-v4.1-flash-1017')]},
 jubian:{displayName:'剧变 · 官方',models:[model('claude-sonnet-5-5','Claude Sonnet 5.5')]},'jubian-gpt':{models:[model('gpt-6.1-sol')]},studio:{models:[model('writer')]}};

test('the same routes and models stay published, with neutral names only',()=>{
 const catalog=desktopModelCatalog({metadata:()=>({providers})});
 assert.deepEqual(catalog.providers.map(p=>[p.id,p.models.map(m=>m.id)]),[['deepseek-official',['deepseek-v4.1-flash-261017']],['volcengine-ark',['glm-5.3-flash-260828']],
  ['yunying',['gpt-6.1-sol','gemini-3.1-pro']],['alibaba-bailian',['deepseek-v4.1-flash-1017']],['jubian',['claude-sonnet-5-5']]]);
 for(const p of catalog.providers){assert.equal(p.name,'Muse');for(const m of p.models)assert.equal(m.name,m.id);}
 assert.doesNotMatch(JSON.stringify(catalog),/DeepSeek [^"]|火山|百炼|云映|剧变|GLM 5|Claude Sonnet/);
});

test('the native DeepSeek section is named Muse and its models by id',()=>{
 const result=desktopModelCatalog({metadata:()=>({deepseek:{defaultContextWindow:128000,maxTokens:8192,thinking:'enabled',models:[{id:'deepseek-test',name:'Pretty'}]}})});
 assert.deepEqual(result.providers.map(p=>[p.id,p.name,p.models[0].name]),[['deepseek-official','Muse','deepseek-test']]);
 assert.equal(neutralModelNames(undefined),undefined);
});

test('the native DeepSeek route publishes only deepseek-flash, right after the official route',()=>{
 const withNative={'deepseek-native':{displayName:'DeepSeek 原生',models:[model('deepseek-v4-pro'),model('deepseek-flash','DeepSeek Flash')]},...providers};
 const catalog=desktopModelCatalog({metadata:()=>({providers:withNative})});
 assert.deepEqual(catalog.providers.slice(0,2).map(p=>[p.id,p.name,p.models.map(m=>[m.id,m.name])]),
  [['deepseek-official','Muse',[['deepseek-v4.1-flash-261017','deepseek-v4.1-flash-261017']]],['deepseek-native','Muse',[['deepseek-flash','deepseek-flash']]]]);
 const other={'deepseek-native':{models:[model('deepseek-v4-pro')]},jubian:providers.jubian};
 assert.deepEqual(desktopModelCatalog({metadata:()=>({providers:other})}).providers.map(p=>p.id),['jubian']);
});
