import test from 'node:test';
import assert from 'node:assert/strict';
import {createChatRates,fitRates,nonNegativeFit} from './chat-rates.mjs';

// 元 per million tokens: uncached input, cached input, output.
const TRUE={input:0.4,cached:0.04,output:1.6};
const cost=({input,cached,output},rates=TRUE)=>Math.round(((input-cached)*rates.input+cached*rates.cached+output*rates.output));
const call=i=>({input:100000+i*7000,cached:(i*13%20)*5000,output:100+(i*37%50)*40});
const near=(actual,expected,share,label)=>assert.ok(Math.abs(actual-expected)<=Math.abs(expected)*share,`${label}: ${actual} is not within ${share*100}% of ${expected}`);

test('the three prices come back from calls of varied make-up',()=>{
 const rates=fitRates([...Array(60).keys()].map(i=>{const units=call(i);return {uncached:units.input-units.cached,cached:units.cached,output:units.output,micros:cost(units)};}));
 near(rates.input,TRUE.input,0.01,'input');near(rates.cached,TRUE.cached,0.05,'cached');near(rates.output,TRUE.output,0.02,'output');
});

test('no price comes out negative, and a class the calls never use prices at 0',()=>{
 assert.deepEqual(nonNegativeFit([[1,0,0],[0.5,0.5,0],[0.2,0.8,0]],[2,1.5,1.2]).map(value=>Math.round(value*1000)/1000),[2,1,0]);
 const rates=fitRates([...Array(30).keys()].map(i=>({uncached:1000+i,cached:0,output:0,micros:(1000+i)*3})));
 assert.equal(rates.cached,0);assert.equal(rates.output,0);near(rates.input,3,0.001,'input');
});

test('calls 剧变 logged at its placeholder price before it reconciled them do not move the price',()=>{
 const samples=[...Array(60).keys()].map(i=>{const units=call(i);return {uncached:units.input-units.cached,cached:units.cached,output:units.output,micros:cost(units)*(i%12===0?500:1)};});
 const rates=fitRates(samples);
 near(rates.input,TRUE.input,0.05,'input');near(rates.output,TRUE.output,0.1,'output');
});

test('a model has a price from its twentieth settled call, prices hits at the cached price, and forgets calls older than a week',()=>{
 const clock={t:Date.UTC(2026,11,9)};
 const rates=createChatRates({now:()=>clock.t});
 for(let i=0;i<19;i++){const units=call(i);rates.observe('gemini-4-hydrogen','chat:'+i,units,cost(units));}
 assert.equal(rates.yuan('gemini-4-hydrogen',{input:1000,cached:0,output:0}),null);
 const units=call(19);rates.observe('gemini-4-hydrogen','chat:19',units,cost(units));
 const priced=rates.yuan('gemini-4-hydrogen',{input:150000,cached:140000,output:500});
 near(priced.yuan,(10000*TRUE.input+140000*TRUE.cached+500*TRUE.output)/1e6,0.03,'yuan');
 assert.equal(priced.samples,20);
 near(rates.yuan('gemini-4-hydrogen',{input:1000,cached:5000,output:0}).yuan,1000*TRUE.cached/1e6,0.05,'hits beyond the input count as input');
 assert.equal(rates.yuan('other',{input:1000,cached:0,output:0}),null);
 clock.t+=7*86400000+1;
 assert.equal(rates.yuan('gemini-4-hydrogen',{input:1000,cached:0,output:0}),null);
 assert.deepEqual(rates.status(),{'gemini-4-hydrogen':{samples:0}});
});

test('a call 剧变 corrected replaces its earlier amount, and each model keeps only its newest calls',()=>{
 const clock={t:Date.UTC(2026,11,9)};
 const rates=createChatRates({now:()=>clock.t,minSamples:2,maxSamples:3});
 rates.observe('m','chat:a',{input:1000,cached:0,output:0},1000);
 rates.observe('m','chat:a',{input:1000,cached:0,output:0},2000);
 assert.equal(rates.status().m.samples,1);
 rates.observe('m','chat:b',{input:1000,cached:0,output:0},2000);
 near(rates.yuan('m',{input:1e6,cached:0,output:0}).yuan,2,0.001,'corrected price');
 for(const key of ['c','d','e'])rates.observe('m','chat:'+key,{input:1000,cached:0,output:0},5000);
 assert.equal(rates.status().m.samples,3);
 clock.t+=60000;
 near(rates.yuan('m',{input:1e6,cached:0,output:0}).yuan,5,0.001,'only the newest three');
 rates.observe('m','chat:f',{input:0,cached:0,output:0},5000);rates.observe('m','chat:g',{input:10,cached:0,output:0},0);rates.observe('','chat:h',{input:10},1);
 assert.equal(rates.status().m.samples,3,'calls without tokens, at ¥0 (剧变 fills the amount in later) or without a model teach nothing');
});
