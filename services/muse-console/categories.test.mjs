import test from 'node:test';
import assert from 'node:assert/strict';
import {CATEGORIES,DEFAULT_CATEGORIES,categoryId,categoryLabels} from './categories.mjs';
import {parseInfo,parseReadme,parseShellInfo} from './scripts.mjs';

test('the 风格 ids are the data station\'s 大类, read from the ids and from every name Muse and people write',()=>{
 assert.deepEqual(CATEGORIES,['manju','ai','real']);
 for(const [value,id] of [['manju','manju'],['漫剧','manju'],['3d漫剧','manju'],['3D 漫剧','manju'],['AI剧','ai'],['AI 剧','ai'],['ai真人短剧','ai'],['AI 真人短剧','ai'],['AI 仿真人','ai'],['真人剧','real'],['真人','real'],['  真人剧 ','real'],['ｒｅａｌ','real']])assert.equal(categoryId(value),id,value);
 for(const value of ['推文','2D 国风','','漫','ai ai',null,undefined,7,'x'.repeat(41)])assert.equal(categoryId(value),null,String(value));
});

test('the names on screen come from the station and fall back to its defaults for anything it did not send',()=>{
 assert.deepEqual(categoryLabels(undefined),[...DEFAULT_CATEGORIES]);
 assert.deepEqual(categoryLabels([{id:'ai',label:'AI剧',hint:null},{id:'manju',label:'漫剧',hint:'3D 漫剧'},{id:'real',label:'真人剧',hint:null}]).map(item=>[item.id,item.label,item.hint]),[['manju','漫剧','3D 漫剧'],['ai','AI剧',null],['real','真人剧',null]],'the order is the library\'s, the names are the station\'s');
 assert.deepEqual(categoryLabels([{id:'ai',label:'AI 短剧',hint:'x'.repeat(41)},{id:'other',label:'第四类'},{id:'real',label:''},{id:'manju',label:'y'.repeat(21)}]).map(item=>[item.id,item.label,item.hint]),
  [['manju','漫剧','3D 漫剧'],['ai','AI 短剧',null],['real','真人剧',null]],'an unknown id, an empty or too long name and a too long hint are not taken');
});

test('a folder description names its 风格 as the station does; one that is none of the three never makes the description invalid',()=>{
 const base={title:'盛夏',platform:'hongguo',status:'final'};
 assert.equal(parseInfo(JSON.stringify({...base,category:'漫剧'})).category,'manju');
 assert.equal(parseInfo(JSON.stringify({...base,category:'real'})).category,'real');
 assert.equal(parseInfo(JSON.stringify({...base,category:'推文'})).category,null);
 assert.equal(parseInfo(JSON.stringify(base)).category,null);
 assert.equal(parseReadme('# 盛夏\nhongguo 编号：hongguo:7\n风格：AI 剧\n','盛夏').category,'ai');
 assert.equal(parseReadme('# 盛夏\n风格: 真人剧（红果标的）\n','盛夏').category,'real');
 assert.equal(parseReadme('# 盛夏\n风格：推文\n','盛夏').category,null);
 const shell=JSON.stringify({title:'官方',status:'final',source:'shell',kind:'official',shellId:'s1',category:'3D漫剧'});
 assert.equal(parseShellInfo(shell).category,'manju');
 assert.equal(parseShellInfo(shell.replace('3D漫剧','推文')).category,null);
 assert.equal(parseShellInfo(shell.replace(',"category":"3D漫剧"','')).category,null);
});
