import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createDataSource} from './sources.mjs';
const summary=JSON.parse(readFileSync(new URL('./test/adx-themes-summary.synthetic.json',import.meta.url),'utf8'));
const works=JSON.parse(readFileSync(new URL('./test/adx-themes-works.synthetic.json',import.meta.url),'utf8'));
const viewer=account=>({session:'synthetic-'+account,account,name:account,role:'member'});
const response=(url)=>{const u=new URL(url),body=structuredClone(u.pathname.endsWith('/works')?works:summary);body.page=Number(u.searchParams.get('page'));body.limit=Number(u.searchParams.get('limit'));return body;};

test('ADX history requires an exact date even when the station is older or has no board',async()=>{
 const day='2026-12-14',asked=[];
 let body={configured:true,lastAttempt:null,latest:null};
 const data=createDataSource({socketPath:'/synthetic',ttlMs:0,fetch:async url=>{
  asked.push(new URL(url).search);return Response.json(body);
 }});
 assert.equal((await data.adxBoard(viewer('a'))).latest,null);
 await assert.rejects(data.adxBoard(viewer('a'),{date:'2026-02-29'}),{code:'invalid'});
 await assert.rejects(data.adxBoard(viewer('a'),{date:day}),{code:'bad_response'});
 assert.deepEqual(asked,['','?date='+day]);
 body={...body,requestedDate:day,previousDate:'2026-12-12'};
 assert.deepEqual(await data.adxBoard(viewer('a'),{date:day}),body);
 body.previousDate=day;
 await assert.rejects(data.adxBoard(viewer('a'),{date:day}),{code:'bad_response'});
 body.previousDate=null;
 body.latest={boardDate:'2026-12-15',observedAt:'2026-12-15T12:00:00+08:00',coverage:{total:1,pagesRead:1},entries:[]};
 await assert.rejects(data.adxBoard(viewer('a'),{date:day}),{code:'bad_response'});
});

test('ADX topic sources use the documented window, paging, evidence and exact decimal values',async()=>{
 const seen=[];const data=createDataSource({socketPath:'/synthetic',fetch:async(url,init)=>{
  seen.push({url:new URL(url),init});const body=response(url);
  if(body.themes){body.themes[0].directionHits=[{direction:'年代文',evidenceTag:'八零年代',distinctWorks:1}];body.themes[0].series.at(-1).heat.value='900719925474099500.25';}
  else body.items[0].directionHits=[{direction:'年代文',evidenceTag:'八零年代'}];return Response.json(body);
 }});
 const board=await data.adxThemes(viewer('a'),{windowDays:7,endDate:'2026-12-15',direction:'hit'});
 assert.equal(board.themes[0].series.at(-1).heat.value,'900719925474099500.25');
 assert.deepEqual(board.themes[0].directionHits,[{direction:'年代文',evidenceTag:'八零年代',distinctWorks:1}]);
 assert.equal(board.coverage.days[0].status,'missing');assert.equal(board.themes[0].series[0].matchedWorks,null);
 const detail=await data.adxThemeWorks(viewer('a'),{topicId:'family',windowDays:7,endDate:'2026-12-15'});
 assert.equal(detail.items[0].sourceId,'9007199254740995');assert.equal(detail.items[0].directionHits[0].evidenceTag,'八零年代');
 assert.equal(seen[0].url.pathname,'/api/adx/themes');assert.equal(seen[0].url.searchParams.get('direction'),'hit');
 assert.equal(seen[1].url.pathname,'/api/adx/themes/family/works');
 assert(seen.every(call=>call.init.headers['x-muse-console-account']==='a'&&call.init.headers.cookie===undefined));
 for(const q of [{windowDays:8},{windowDays:7,endDate:'2026-02-30'},{windowDays:7,direction:'all'},{windowDays:7,limit:51}])await assert.rejects(data.adxThemes(viewer('a'),q),{code:'invalid'});
 for(const topicId of ['../x','A',''])await assert.rejects(data.adxThemeWorks(viewer('a'),{topicId,windowDays:7}),{code:'invalid'});
 assert.equal(seen.length,2);
});

test('ADX topic responses reject zeroed missing days and fabricated direction filters',async()=>{
 let bad='missing';const data=createDataSource({origin:'http://synthetic.invalid',cookieName:'c',fetch:async url=>{
  const body=response(url);
  if(bad==='missing')body.themes[0].series[0].matchedWorks=0;
  if(bad==='direction')body.themes[0].directionHits=null;
  if(bad==='decimal')body.themes[0].series.at(-1).heat.value='1e6';
  return Response.json(body);
 }});
 await assert.rejects(data.adxThemes(viewer('a'),{windowDays:7}),{code:'bad_response'});
 bad='direction';await assert.rejects(data.adxThemes(viewer('a'),{windowDays:7,direction:'hit'}),{code:'bad_response'});
 bad='decimal';await assert.rejects(data.adxThemes(viewer('a'),{windowDays:7}),{code:'bad_response'});
});

test('ADX topic reads are authorized each time and are not shared across viewers',async()=>{
 let denied=false;const seen=[];const data=createDataSource({origin:'http://synthetic.invalid',cookieName:'c',fetch:async(url,init)=>{
  seen.push(init.headers.cookie);if(denied)return new Response('{}',{status:403});
  const body=response(url);body.themes[0].label=init.headers.cookie;return Response.json(body);
 }});
 assert.equal((await data.adxThemes(viewer('a'),{windowDays:7})).themes[0].label,'c=synthetic-a');
 assert.equal((await data.adxThemes(viewer('b'),{windowDays:7})).themes[0].label,'c=synthetic-b');
 assert.equal((await data.adxThemes(viewer('a'),{windowDays:7})).themes[0].label,'c=synthetic-a');
 denied=true;await assert.rejects(data.adxThemes(viewer('a'),{windowDays:7}),{code:'forbidden'});
 assert.deepEqual(seen,['c=synthetic-a','c=synthetic-b','c=synthetic-a','c=synthetic-a']);
});

test('ADX original-unit samples preserve decimals and reject mixed-unit count inconsistencies',async()=>{
 let inconsistent=false;const data=createDataSource({origin:'http://synthetic.invalid',cookieName:'c',fetch:async url=>{
  const body=response(url);body.themes[0].distinctWorks=2;body.themes[0].series.at(-1).matchedWorks=2;
  body.themes[0].series.at(-1).heat={metric:'consumeNum',validSamples:2,value:null,
   unitTotals:[{unit:'w',validSamples:inconsistent?1:2,value:'17'}],missingSamples:0,unsupportedSamples:0};return Response.json(body);
 }});
 const board=await data.adxThemes(viewer('a'),{windowDays:7});assert.equal(board.themes[0].series.at(-1).heat.unitTotals[0].value,'17');
 inconsistent=true;await assert.rejects(data.adxThemes(viewer('a'),{windowDays:7}),{code:'bad_response'});
});

test('an unclassified ADX original tag keeps its own source-specific identifier',async()=>{
 const id='adx-tag-'+'a'.repeat(64);let bad=false;
 const data=createDataSource({origin:'http://synthetic.invalid',cookieName:'c',fetch:async url=>{
  const body=response(url);body.themes[0].id=bad?'adx-tag-bad':id;body.themes[0].kind='source-tag';return Response.json(body);
 }});
 assert.equal((await data.adxThemes(viewer('a'),{windowDays:7})).themes[0].id,id);
 bad=true;await assert.rejects(data.adxThemes(viewer('a'),{windowDays:7}),{code:'bad_response'});
});
