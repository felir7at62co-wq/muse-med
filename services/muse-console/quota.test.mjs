import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {quotaSchema,stopListDocument} from './quota.mjs';

test('the stop list leaves out entries whose account the gateway would refuse',()=>{
 const db=new DatabaseSync(':memory:');quotaSchema(db);
 const state=(account,step)=>({account,quotaFen:100,usedFen:step?150:10,step,unpriced:2,split:{language:0,image:0,video:0}});
 const document=stopListDocument(db,{states:[state('u1',100),state('bad id!',100),state('u2',0)],now:Date.UTC(2026,10,27),enforced:true,leadNameOf:()=>null});
 assert.deepEqual(document.blocked.map(item=>item.account),['u1']);
 assert.equal(document.blocked[0].reason,'这个月的生成额度用完了，生图、生视频先停，聊天照常；找主人或管理员加');
 assert.deepEqual(Object.keys(document.quotas),['u1','u2']);
 assert.deepEqual(document.quotas.u2,{quota_fen:100,used_fen:10,unpriced:2});
});

test('the lead name in the stop sentence loses bidirectional marks that could reorder it',()=>{
 const db=new DatabaseSync(':memory:');quotaSchema(db);
 const state={account:'u1',quotaFen:100,usedFen:150,step:100,unpriced:0,split:{language:0,image:0,video:0}};
 const [item]=stopListDocument(db,{states:[state],now:Date.UTC(2026,10,27),enforced:true,leadNameOf:()=>'\u202e乙\u2066组长\u200f'}).blocked;
 assert.equal(item.lead_name,'乙组长');assert.equal(item.reason,'这个月的生成额度用完了，生图、生视频先停，聊天照常；找组长 乙组长 加');
});
