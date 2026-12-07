import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import https from 'node:https';
import {Readable} from 'node:stream';
import {forwardedToolSchemas,stringEnumsOnly} from './model-tool-schema.mjs';
import {forwardModel} from './model-relay.mjs';

const fixture=JSON.parse(readFileSync(new URL('./model-tool-schema.fixture.json',import.meta.url),'utf8'));
const tools=fixture.tools.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}));
const request=model=>({model,stream:true,messages:[{role:'user',content:'fixture'}],tools:structuredClone(tools)});
const schemaOf=(body,name)=>body.tools.find(tool=>tool.function.name===name).function.parameters;
function nonStringEnums(node,path='',found=[]){
 if(Array.isArray(node))node.forEach((child,index)=>nonStringEnums(child,path+'['+index+']',found));
 else if(node&&typeof node==='object'){
  if(Array.isArray(node.enum)&&node.enum.some(value=>typeof value!=='string'))found.push(path);
  for(const [key,child] of Object.entries(node))nonStringEnums(child,path+'.'+key,found);
 }
 return found;
}

test('the recorded 剧变 and project tools carry the non-string enums Gemini refuses',()=>{
 const body=request('gemini-4-argon');
 assert.deepEqual(schemaOf(body,'jubian_asset').properties.asset_type.enum,[1,2,3,4]);
 assert.deepEqual(schemaOf(body,'jubian_project').properties.production_type.enum,[0,1]);
 assert.deepEqual(schemaOf(body,'drama_project').properties.changes.properties.delivery.properties.subtitle_visual.properties.schema_version,{type:'integer',enum:[1]});
});

test('a Gemini request moves every non-string enum of the real tools into the description',()=>{
 const body=request('gemini-4-argon'),before=structuredClone(body);
 const sent=forwardedToolSchemas(body);
 assert.deepEqual(body,before);
 assert.deepEqual(sent.tools.flatMap(tool=>nonStringEnums(tool.function.parameters)),[]);
 const asset=schemaOf(sent,'jubian_asset').properties.asset_type,original=schemaOf(before,'jubian_asset').properties.asset_type;
 assert.equal(asset.enum,undefined);assert.equal(asset.type,original.type);
 assert.equal(asset.description,original.description.trimEnd()+' Allowed values: [1,2,3,4].');
 assert.ok(schemaOf(sent,'jubian_project').properties.production_type.description.endsWith(' Allowed values: [0,1].'));
 assert.deepEqual(schemaOf(sent,'drama_project').properties.changes.properties.delivery.properties.subtitle_visual.properties.schema_version,{type:'integer',description:'Allowed values: [1].'});
 // String enums, other fields and other messages are kept as they were.
 const medium=schemaOf(sent,'drama_project').properties.changes.properties.visual_medium;
 assert.deepEqual(medium,schemaOf(before,'drama_project').properties.changes.properties.visual_medium);
 assert.deepEqual(medium.enum,['animation_3d','photorealistic']);
 assert.equal(sent.messages,body.messages);assert.equal(sent.model,body.model);
});

test('requests for other models, and Gemini requests without such enums, keep the same object and bytes',()=>{
 for(const model of ['deepseek-v4.1-flash-1017','glm-5.3-flash-260828','gpt-6-astra','deepseek-gemini-4']){
  const body=request(model),bytes=JSON.stringify(body);
  assert.equal(forwardedToolSchemas(body),body);assert.equal(JSON.stringify(body),bytes);
 }
 const strings={model:'gemini-4-carbon',messages:[],tools:[{type:'function',function:{name:'pick',parameters:{type:'object',properties:{side:{type:'string',enum:['left','right']}}}}}]};
 assert.equal(forwardedToolSchemas(strings),strings);
 const none={model:'gemini-4-carbon',messages:[]};
 assert.equal(forwardedToolSchemas(none),none);
});

test('Gemini is recognised by the last path segment of the upstream model id',()=>{
 for(const model of ['gemini-4-argon','Gemini-4-Carbon','google/gemini-4-hydrogen'])assert.equal(stringEnumsOnly(model),true,model);
 for(const model of ['deepseek-gemini-4','gemini','geminis-1','gemini-4-argon/router',undefined])assert.equal(stringEnumsOnly(model),false,String(model));
});

test('only schema keywords are rewritten, never values under default, const or examples',()=>{
 const parameters={type:'object',properties:{
  enum:{type:'integer',enum:[2,4]},
  level:{type:'integer',default:{enum:[1]},examples:[{enum:[1]}],const:1},
  choice:{anyOf:[{type:'boolean',enum:[true]},{type:'string',enum:['auto']}]},
  rows:{type:'array',items:{type:'object',additionalProperties:{type:'number',enum:[0.5]}}},
 },$defs:{flag:{type:'null',enum:[null]}}};
 const sent=forwardedToolSchemas({model:'gemini-4-argon',messages:[],tools:[{type:'function',function:{name:'shape',parameters}}]}).tools[0].function.parameters;
 assert.deepEqual(sent.properties.enum,{type:'integer',description:'Allowed values: [2,4].'});
 assert.equal(sent.properties.level,parameters.properties.level);
 assert.deepEqual(sent.properties.choice.anyOf,[{type:'boolean',description:'Allowed values: [true].'},{type:'string',enum:['auto']}]);
 assert.equal(sent.properties.choice.anyOf[1],parameters.properties.choice.anyOf[1]);
 assert.deepEqual(sent.properties.rows.items.additionalProperties,{type:'number',description:'Allowed values: [0.5].'});
 assert.deepEqual(sent.$defs.flag,{type:'null',description:'Allowed values: [null].'});
});

function captureUpstream(t){
 const sent=[];
 t.mock.method(https,'request',(url,options,receive)=>{
  const upstream=new EventEmitter();upstream.setTimeout=()=>upstream;upstream.destroy=()=>upstream.emit('close');
  upstream.end=payload=>{sent.push(String(payload));queueMicrotask(()=>{
   const response=Readable.from([Buffer.from('{"error":{"code":"invalid_request","message":"fixture"}}')]);
   response.statusCode=400;response.headers={'content-type':'application/json'};receive(response);
  });};
  return upstream;
 });
 return sent;
}
function clientResponse(){
 const res=new EventEmitter();res.headers={};res.setHeader=()=>{};
 res.writeHead=(status,headers)=>{res.statusCode=status;Object.assign(res.headers,headers);};res.write=()=>true;res.end=()=>{};
 return res;
}

test('forwardModel sends the rewritten tools to Gemini and the untouched body to any other model',async t=>{
 const sent=captureUpstream(t),config={apiKey:'synthetic-private-key',maxTokens:1024,baseURL:'https://supplier.example/v1'};
 const gemini=request('gemini-4-argon'),deepseek=request('deepseek-v4.1-flash-1017');
 await forwardModel({config:{...config,model:gemini.model},body:gemini,res:clientResponse(),signal:new AbortController().signal});
 await forwardModel({config:{...config,model:deepseek.model},body:deepseek,res:clientResponse(),signal:new AbortController().signal});
 assert.equal(sent.length,2);
 assert.equal(sent[0],JSON.stringify(forwardedToolSchemas(gemini)));
 assert.deepEqual(JSON.parse(sent[0]).tools.flatMap(tool=>nonStringEnums(tool.function.parameters)),[]);
 assert.equal(sent[1],JSON.stringify(deepseek));
});
