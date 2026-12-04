import test from 'node:test';
import assert from 'node:assert/strict';
import {rankChoice,presetRange,shiftRange,rangeText,beijingDay} from './rank-choice.mjs';
import {RANK_OPTIONS} from './test/rank-options.mjs';

const TODAY='2026-12-04';
const pick=query=>rankChoice(RANK_OPTIONS,new URLSearchParams(query),TODAY);

test('an empty address opens the default platform\'s 全部收录 with every first-collected date',()=>{
 const choice=pick('');
 assert.equal(choice.platform.id,'hongguo');assert.equal(choice.list.id,'all');assert.equal(choice.board,false);
 assert.equal(choice.range,null);assert.equal(choice.preset,'all');assert.equal(choice.sort,'heat');assert.equal(choice.page,1);
 assert.equal(pick('platform=nope').platform.id,'hongguo','an unknown platform falls back to the default');
 assert.equal(pick('platform=qimao').list.id,'all','another platform opens its own default list');
});

test('a 大类 keeps the boards of every 大类 and swaps a dropped hot board for its own',()=>{
 assert.deepEqual(pick('category=manju').lists.map(list=>list.id),['all','漫剧热播榜','热播榜']);
 assert.equal(pick('category=manju&list=真人热播榜').list.id,'漫剧热播榜');
 assert.equal(pick('category=real&list=热播榜').list.id,'热播榜');
 assert.equal(pick('platform=qimao&category=manju').category,null,'a platform without 大类 drops it');
 assert.equal(pick('category=nope').category,null);
});

test('a board shows its latest day until a range is chosen, and old addresses keep working',()=>{
 const latest=pick('list=热播榜');
 assert.equal(latest.board,true);assert.equal(latest.preset,'latest');assert.equal(latest.range,null);
 assert.deepEqual(pick('board=热播榜&period=day&date=2026-11-27').range,{from:'2026-11-27',to:'2026-11-27'},'`board` and `date` from before');
 assert.equal(pick('list=热播榜&from=2026-11-28&to=2026-12-04').preset,'last7');
 assert.equal(pick('list=热播榜&from=2026-11-05&to=2026-12-04').preset,'last30');
 assert.equal(pick('list=热播榜&from=2026-12-01&to=2026-12-04').preset,'month');
 assert.equal(pick('list=热播榜&from=2026-11-28&to=2026-12-04&custom=1').preset,'custom','自选 stays open over a preset range');
 assert.equal(pick('list=热播榜&from=2026-11-20&to=2026-11-21').preset,'custom');
 assert.equal(pick('list=热播榜&from=2026-11-20').range,null,'one end alone is no range');
});

test('a backwards or too long range is shown with the reason and never read',()=>{
 assert.equal(pick('list=热播榜&from=2026-12-02&to=2026-12-01').problem,'开始日期不能晚于结束日期');
 assert.equal(pick('list=热播榜&from=2026-01-01&to=2026-12-01').problem,'最多选 92 天');
 assert.equal(pick('list=热播榜&from=2026-09-04&to=2026-12-04').problem,null,'92 days is allowed');
});

test('each list offers its own orders, and the page and search are kept tidy',()=>{
 assert.equal(pick('platform=douyin&sort=gain').sort,'gain');
 assert.equal(pick('sort=gain').sort,'heat','gain only orders Douyin\'s 全部收录');
 assert.equal(pick('sort=recent&page=3').page,3);assert.equal(pick('page=0').page,1);assert.equal(pick('page=x').page,1);
 assert.equal(pick('q=%20'+'长'.repeat(80)).q.length,50);
});

test('dates move by the range\'s own length and print short',()=>{
 assert.deepEqual(presetRange('last7',TODAY),{from:'2026-11-28',to:TODAY});
 assert.deepEqual(presetRange('month','2026-03-31'),{from:'2026-03-01',to:'2026-03-31'});
 assert.deepEqual(shiftRange({from:'2026-11-28',to:'2026-12-04'},-1),{from:'2026-11-21',to:'2026-11-27'});
 assert.deepEqual(shiftRange({from:'2026-12-04',to:'2026-12-04'},1),{from:'2026-12-05',to:'2026-12-05'});
 assert.equal(rangeText({from:'2026-11-28',to:'2026-12-04'}),'11-28 至 12-04');
 assert.equal(rangeText({from:'2025-12-28',to:'2026-01-03'}),'2025-12-28 至 2026-01-03');
 assert.equal(rangeText({from:TODAY,to:TODAY}),TODAY);
 assert.equal(beijingDay(Date.parse('2026-12-03T16:30:00Z')),'2026-12-04','after 16:00 UTC it is the next Beijing day');
});
