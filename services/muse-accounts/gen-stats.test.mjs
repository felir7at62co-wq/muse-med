import {test} from 'node:test';
import assert from 'node:assert/strict';
import {modelStats,noStats,MIN_SAMPLE,STATS_DAYS} from './gen-stats.mjs';

const row=(kind,model,status,n,extra={})=>({kind,model,status,error_kind:'',n,priced:status==='done'?n:0,fen:status==='done'?n*100:0,...extra});

test('a model with fewer finished jobs than the minimum lists counts and no rates',()=>{
 const stats=modelStats([row('video','m','done',MIN_SAMPLE-3),row('video','m','failed',2)]);
 assert.deepEqual(stats.get('video:m'),{window_days:STATS_DAYS,jobs:MIN_SAMPLE-1,done:MIN_SAMPLE-3,failed:2,enough:false});
});

test('from the minimum on a model shows its failure rate, rejected count and average cost',()=>{
 const stats=modelStats([row('video','m','done',6,{priced:5,fen:1000}),row('video','m','failed',3,{error_kind:'content_rejected'}),row('video','m','failed',1,{error_kind:'upstream_unavailable'})]);
 assert.deepEqual(stats.get('video:m'),{window_days:STATS_DAYS,jobs:10,done:6,failed:4,enough:true,fail_rate:0.4,content_rejected:3,avg_cost_yuan:2});
});

test('the average cost counts only the finished jobs that carry a cost, and is null when none does',()=>{
 const unpriced=modelStats([row('image','m','done',10,{priced:0,fen:0})]).get('image:m');
 assert.equal(unpriced.avg_cost_yuan,null);
 assert.equal(unpriced.fail_rate,0);
 const mixed=modelStats([row('image','m','done',12,{priced:4,fen:90})]).get('image:m');
 assert.equal(mixed.avg_cost_yuan,0.23,'22.5 fen rounds to the nearest fen');
});

test('image and video models of the same id are kept apart, and states without a known outcome are ignored',()=>{
 const stats=modelStats([row('image','x','done',10),row('video','x','done',2),row('video','x','canceled',50),row('video','x','uncertain',9),row('video','x','running',4)]);
 assert.equal(stats.get('image:x').enough,true);
 assert.deepEqual(stats.get('video:x'),{window_days:STATS_DAYS,jobs:2,done:2,failed:0,enough:false});
 assert.equal(stats.size,2);
});

test('the window and the minimum can be set, and a model nothing was measured for says so',()=>{
 const stats=modelStats([row('video','m','done',3)],{days:7,minSample:3});
 assert.deepEqual(stats.get('video:m'),{window_days:7,jobs:3,done:3,failed:0,enough:true,fail_rate:0,content_rejected:0,avg_cost_yuan:1});
 assert.deepEqual(noStats(),{window_days:STATS_DAYS,jobs:0,done:0,failed:0,enough:false});
 assert.equal(noStats(7).window_days,7);
 assert.equal(modelStats([]).size,0);
});
