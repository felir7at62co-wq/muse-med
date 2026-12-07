import test from 'node:test';
import assert from 'node:assert/strict';
import {stopListDocument} from './quota.mjs';
import {QUOTA_PAGE,filterQuotaPeople,quotaQuery,walletState,walletWords} from './quota-people.mjs';

test('the stop list file lists nobody: only the gateway wallet balance stops anyone (owner 12-04)',()=>{
 const now=Date.UTC(2026,10,27);
 assert.deepEqual(stopListDocument(now),{version:1,generated_at:now,month:'2026-11',blocked:[]});
});

test('one 额度: a wallet state and its words, with 已停 only where the gateway stops a spent-out person',()=>{
 const state=(left,received)=>walletState({left,received});
 assert.deepEqual([state(-1,100),state(0,0),state(0,100),state(10_000,100_000),state(10_001,100_000)],['overdrawn','unallocated','empty','low','ok']);
 assert.equal(walletState(null),'unallocated','no wallet: the money never came');
 assert.deepEqual(walletWords('empty','enforce'),['bad','已用尽，已停']);
 assert.deepEqual(walletWords('overdrawn','enforce'),['bad','已透支，已停']);
 assert.deepEqual(walletWords('empty','record'),['bad','已用尽'],'only recording: nobody is stopped');
 assert.deepEqual(walletWords('unallocated','enforce'),['off','没收到钱']);
 assert.deepEqual(walletWords('low','enforce'),['warn','余额偏低']);
 assert.deepEqual(walletWords('ok'),['ok','充足']);
});

const person=(account,{left=0,received=left,dept='d0',reclaimOnly=false}={})=>{
 const wallet={left,received};
 return {account,label:account,username:account,deptId:dept,groupId:null,department:dept?'制作部':reclaimOnly?'不在名单':'未归属部门',team:'未分组',reclaimOnly,wallet,state:walletState(wallet)};
};

test('待收回 wallets stay out of the people, attention and 没收到钱 counts, come last and are listed alone by status=reclaim',()=>{
 const people=[person('gone-a',{left:500,received:900,dept:null,reclaimOnly:true}),person('ok',{left:50_000}),person('low',{left:100}),
  person('fresh',{left:0,received:0,dept:null}),person('gone-b',{left:80,received:900,reclaimOnly:true})];
 const all=filterQuotaPeople(people,new URLSearchParams());
 assert.deepEqual([all.total,all.attention,all.unallocated,all.reclaim],[3,2,1,2]);
 assert.deepEqual(all.rows.map(row=>row.account),['fresh','low','ok','gone-b','gone-a'],'everyone else first, then the wallets to take back');
 assert.deepEqual(filterQuotaPeople(people,new URLSearchParams('sort=name')).rows.slice(-2).map(row=>row.reclaimOnly),[true,true]);
 assert.deepEqual(filterQuotaPeople(people,new URLSearchParams('status=reclaim')).rows.map(row=>row.account),['gone-b','gone-a']);
 assert.deepEqual(filterQuotaPeople(people,new URLSearchParams('status=attention')).rows.map(row=>row.account),['fresh','low']);
 assert.deepEqual(filterQuotaPeople(people,new URLSearchParams('status=low')).rows.map(row=>row.account),['low'],'a wallet state lists only the people in the catalog');
 assert.deepEqual(all.departments.map(([,label])=>label).sort(),['不在名单','制作部','未归属部门'].sort(),'不在名单 has its own department choice');
 assert.deepEqual(filterQuotaPeople(people,new URLSearchParams('dept=:none:')).rows.map(row=>row.account),['fresh']);
});

test('the list shows 50 people a page after filtering and sorting, counts the whole list and opens the page of a linked person',()=>{
 const people=Array.from({length:120},(_,index)=>person('p'+String(index).padStart(3,'0'),{left:50_000+index}));
 const sorted=new URLSearchParams('sort=name');
 const second=filterQuotaPeople(people,new URLSearchParams('sort=name&page=2'));
 assert.equal(QUOTA_PAGE,50);
 assert.deepEqual(second.page,{number:2,pages:3,offset:50});
 assert.deepEqual([second.shown[0].account,second.shown.length,second.rows.length,second.total],['p050',50,120,120]);
 assert.equal(filterQuotaPeople(people,new URLSearchParams('sort=name&page=9')).page.number,3,'a page past the end shows the last');
 assert.equal(filterQuotaPeople(people,sorted,{focus:'p101'}).page.number,3,'a linked person without a page opens their page');
 assert.equal(filterQuotaPeople(people,new URLSearchParams('sort=name&page=1'),{focus:'p101'}).page.number,1,'an asked page wins');
 assert.equal(filterQuotaPeople(people,new URLSearchParams('q=p11&page=2')).page.number,1,'a page past a narrowed list shows its last page');
});

test('return links keep a page past the first and the 待收回 filter',()=>{
 assert.equal(String(quotaQuery(new URLSearchParams('status=reclaim&page=3&who=u4'))),'status=reclaim&page=3');
 assert.equal(String(quotaQuery(new URLSearchParams('page=1'))),'');
 assert.equal(String(quotaQuery(new URLSearchParams('page=x&status=gone'))),'');
});
