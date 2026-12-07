import {test} from 'node:test';
import assert from 'node:assert/strict';
import {whoText,whoReader,releaseWho,UNKNOWN} from './who.mjs';
import {pager,pageAt,pageOf} from './html.mjs';

const names={u1:'杨礼楷',boss:'主人甲'};
const who=whoReader({nameOf:id=>names[id]??id,owner:'boss'});

test('whoText: a person alone, a person and their Bot, an unknown owner, nothing', () => {
 assert.equal(whoText('杨礼楷'),'杨礼楷');
 assert.equal(whoText('杨礼楷','飞书转写4'),'杨礼楷 · 飞书转写4');
 assert.equal(whoText(null,'转写1'),UNKNOWN+' · 转写1');
 assert.equal(whoText('',''),'—');
});

test('versions: Muse hand-ins name the account and the Bot, folders the owner, web saves the person', () => {
 assert.equal(who.version({source:'muse',submitted_by:'杨礼楷',account:'u1',bot:'改编1'}),'杨礼楷 · 改编1');
 assert.equal(who.version({source:'muse',submitted_by:'杨礼楷',account:'u1',bot:null}),'杨礼楷 · Muse','a hand-in from before Bots were kept reads Muse');
 assert.equal(who.version({source:'folder',submitted_by:'飞书转写4'}),'主人甲 · 飞书转写4','cloud production Bots belong to the owner');
 assert.equal(who.version({source:'folder',submitted_by:null}),'—');
 assert.equal(who.version({source:'web',submitted_by:'杨礼楷',account:'u1'}),'杨礼楷');
 assert.equal(who.version({source:'shell',submitted_by:'剧壳导入'}),'剧壳导入');
 assert.equal(who.version({source:'jubian',submitted_by:'剧变'}),'剧变');
 assert.equal(whoReader({nameOf:id=>id}).version({source:'folder',submitted_by:'转写1'}),UNKNOWN+' · 转写1','no owner known');
});

test('of: an account and its Bot, a cloud Bot, a Bot nobody owns', () => {
 assert.equal(who.of({account:'u1',bot:'Muse'}),'杨礼楷 · Muse');
 assert.equal(who.of({bot:'转写2',cloud:true}),'主人甲 · 转写2');
 assert.equal(who.of({bot:'转写2'}),UNKNOWN+' · 转写2');
 assert.equal(who.of({account:'u1'}),'杨礼楷');
});

test('releaseWho: a Bot row names the account that sent it', () => {
 const nameOf=id=>names[id]??id;
 assert.equal(releaseWho(nameOf,{account:'u1',by:{kind:'bot',name:'转写1'}}),'杨礼楷 · 转写1');
 assert.equal(releaseWho(nameOf,{account:'u1',by:{kind:'person',name:'杨礼楷'}}),'杨礼楷');
});

test('pager: 上一页 · 第 n / N 页 · 下一页, nothing for one page', () => {
 const href=n=>'/x?page='+n;
 assert.equal(pager({page:1,pages:1,href}),'');
 const first=pager({page:1,pages:9,href});
 assert.match(first,/<span class="btn" aria-disabled="true">上一页<\/span>/);
 assert.match(first,/第 1 \/ 9 页/);
 assert.match(first,/href="\/x\?page=2#list">下一页/);
 const last=pager({page:9,pages:9,href});
 assert.match(last,/href="\/x\?page=8#list">上一页/);
 assert.match(last,/<span class="btn" aria-disabled="true">下一页<\/span>/);
 assert.match(pager({page:2,pages:null,more:true,href,anchor:''}),/第 2 页.*href="\/x\?page=3">下一页/s);
});

test('pageAt and pageOf: a page past the end shows the last, anything odd is page 1', () => {
 assert.deepEqual(pageAt(3,120,50),{number:3,pages:3,offset:100});
 assert.deepEqual(pageAt(7,120,50),{number:3,pages:3,offset:100});
 assert.deepEqual(pageAt(1,0,50),{number:1,pages:1,offset:0});
 assert.equal(pageOf(new URLSearchParams('page=4')),4);
 assert.equal(pageOf(new URLSearchParams('page=0')),1);
 assert.equal(pageOf(new URLSearchParams('page=x')),1);
});
