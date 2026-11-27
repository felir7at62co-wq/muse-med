import {test} from 'node:test';
import assert from 'node:assert/strict';
import {desktopModelCatalog} from './desktop-models.mjs';
import {neutralModelNames,PUBLIC_MODEL_IDS} from './public-model-catalog.mjs';

const model=(id,name)=>({id,name,contextWindow:128000,maxTokens:8192,input:['text'],reasoningEfforts:false});
const providers={'deepseek-official':{displayName:'DeepSeek 官方',models:[model('deepseek-v4.1-flash-261017','DeepSeek V4.1 Flash')]},
 'volcengine-ark':{displayName:'火山',models:[model('glm-5.3-flash-260828','GLM 5.3'),model('ark-other')]},
 yunying:{displayName:'云映',models:[model('gpt-6.1-sol','GPT-6.1 Sol'),model('gemini-3.1-pro'),model('gpt-6-sol')]},
 'alibaba-bailian':{displayName:'百炼',models:[model('deepseek-v4.1-flash-1017')]},
 jubian:{displayName:'剧变 · 官方',models:[model('claude-sonnet-5-5','Claude Sonnet 5.5'),model('deepseek-v4.1-flash','DeepSeek V4.1 Flash'),
  model('deepseek-v4.1-flash-abliterated','DeepSeek V4.1 Flash 破甲'),model('claude-opus-5-5','Claude Opus 5.5'),model('claude-fable-5-2','Claude Fable 5.2'),
  model('gpt-6-astra','GPT-6 Astra')]},'jubian-gpt':{models:[model('gpt-6.1-sol')]},studio:{models:[model('writer')]}};

test('only the configured company models are published, in display order, with neutral names',()=>{
 const catalog=desktopModelCatalog({metadata:()=>({providers})});
 assert.deepEqual(catalog.providers.map(p=>[p.id,p.models.map(m=>m.id)]),[['jubian',[...PUBLIC_MODEL_IDS]]]);
 for(const p of catalog.providers){assert.equal(p.name,'Muse');for(const m of p.models)assert.equal(m.name,m.id);}
 assert.doesNotMatch(JSON.stringify(catalog),/DeepSeek [^"]|火山|百炼|云映|剧变|GLM 5|Claude (Sonnet|Opus|Fable)|GPT-6/);
});

test('the open catalog still names the native DeepSeek section Muse and its models by id',()=>{
 const result=desktopModelCatalog({metadata:()=>({deepseek:{defaultContextWindow:128000,maxTokens:8192,thinking:'enabled',models:[{id:'deepseek-test',name:'Pretty'}]}})},undefined,undefined,'all');
 assert.deepEqual(result.providers.map(p=>[p.id,p.name,p.models[0].name]),[['deepseek-official','Muse','deepseek-test']]);
 assert.equal(neutralModelNames(undefined),undefined);
});

test('the selected catalog does not publish the native DeepSeek section or the old DeepSeek routes',()=>{
 const withNative={'deepseek-native':{displayName:'DeepSeek 原生',models:[model('deepseek-v4-pro'),model('deepseek-flash','DeepSeek Flash')]},...providers};
 const native={deepseek:{defaultContextWindow:128000,maxTokens:8192,thinking:'enabled',models:[{id:'deepseek-flash'}]},providers:withNative};
 assert.deepEqual(desktopModelCatalog({metadata:()=>native}).providers.map(p=>p.id),['jubian']);
 const old={'deepseek-native':withNative['deepseek-native'],'deepseek-official':providers['deepseek-official']};
 assert.deepEqual(desktopModelCatalog({metadata:()=>({providers:old})}).providers,[]);
});
