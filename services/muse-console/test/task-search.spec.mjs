import assert from 'node:assert/strict';
import {test} from 'node:test';
import {highlightTaskText,taskSearchMatch} from '../task-search.mjs';

const row = {
 task:{
  id:91,title:'ＡＢＣ 试拍',rename:'次版片名',note:'补拍三场',novel:'原作小说',project:'关联项目',
  episodes:48,editor:'a',gens:['b','c'],asset:'d',group:'lead',week:'2026-12-07',
  start:'2026-12-09',due:'2026-12-18',style:10,rights:[20],sheet:30,script:40,delivered:false,
 },
 stage:{i:2},
};
const context = {
 tags:{byId:new Map([
  [10,{set:'style',name:'写实漫'}],[20,{set:'rights',name:'原著授权'}],[30,{set:'sheet',name:'IP 剧'}],
 ])},
 groups:new Map([['lead','一组制作']]),
 nameOf:id=>({a:'严编剧',b:'Ren Yao',c:'李生成',d:'章资产师',lead:'金组长'}[id]),
 scriptsById:new Map([[40,{id:40,title:'锁版剧本'}]]),
};

test('search matches native values and their displayed names',()=>{
 for(const query of [
  '', '　', 'abc', '次版片名', '三场', '原作小说', '关联项目', '48', '#91',
  '严编剧', 'ren yao', '李生成', '章资产师', '一组制作', '写实漫', '原著授权', 'ip 剧',
  '锁版剧本', '12月第二周', '2026/12/09', '2026-12-18', '12-18', '资产', '未交付',
 ])assert.equal(taskSearchMatch(row,query,context),true,query);
 assert.equal(taskSearchMatch(row,'看不到的记录',context),false);
});

test('uses the specified tag set and prefers the script exposed by the current row',()=>{
 const mismatched = {...row,task:{...row.task,style:20,rights:[10]}};
 assert.equal(taskSearchMatch(mismatched,'原著授权',context),false);
 const supplied = {...row,facts:{script:{title:'当前关联剧本'}}};
 assert.equal(taskSearchMatch(supplied,'当前关联剧本',context),true);
 assert.equal(taskSearchMatch(supplied,'锁版剧本',context),false);
 assert.equal(taskSearchMatch({...row,facts:{script:null}},'锁版剧本',context),false);
});

test('highlights literal and Unicode matches in original, escaped text',()=>{
 assert.equal(highlightTaskText('ＡBc abc & <img src=x>','abc'),
  '<mark>ＡBc</mark> <mark>abc</mark> &amp; &lt;img src=x&gt;');
 assert.equal(highlightTaskText('Cafe\u0301 & Straße','CAFÉ'),'<mark>Cafe\u0301</mark> &amp; Straße');
 assert.equal(highlightTaskText('Cafe\u0301 & Straße','STRASSE'),'Cafe\u0301 &amp; <mark>Straße</mark>');
 assert.equal(highlightTaskText('<tag> a.b [a.b]','a.b'),'&lt;tag&gt; <mark>a.b</mark> [<mark>a.b</mark>]');
 assert.equal(highlightTaskText('👩‍💻 团队','💻'),'<mark>👩‍💻</mark> 团队');
 assert.equal(highlightTaskText('<img src=x>','　'),'&lt;img src=x&gt;');
});
