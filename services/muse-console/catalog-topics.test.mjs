import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createDataSource} from './sources.mjs';
import {catalogTopicsBody,topicsBody} from './pages/data.mjs';

const stamp='2026-12-03T10:00:00.000Z';
const theme=(id,heat,change,catalogCount=2)=>({id,label:'合成'+id,group:'setting',catalogCount,
 catalogHeatSampleCount:1,onBoardCount:1,heatSampleCount:heat===null?0:1,heat,change,since:change===null?null:'2026-11-26',
 series:[{date:'2026-12-01',onBoardCount:1,heatSampleCount:1,heat:4},{date:'2026-12-03',onBoardCount:1,heatSampleCount:1,heat:5}]});
const catalog=(windowDays=8)=>({platform:'hongguo',origin:'live',population:'collected',board:'综合热播榜',windowDays,
 metric:{key:'heat',label:'热度'},catalogCount:5,catalogHeatSampleCount:2,untagged:1,latestCatalogObservationAt:stamp,
 boardUpdatedAt:stamp,generatedAt:stamp,days:['2026-12-01','2026-12-03'],themes:[theme('urban',10,0.5),theme('zero',0,0),theme('unknown',null,null)]});
const work=(id,fields={})=>({id:'hongguo:'+id,sourceId:id,title:'合成作品',firstCollectedAt:stamp,observedAt:stamp,
 catalogHeat:77,catalogHeatObservedAt:stamp,catalogHeatSourceBoard:null,inBoard:false,rank:null,heat:null,heatObservedAt:null,...fields});
const detail=(id='urban',page=1)=>({topicId:id,total:51,page,limit:50,boardUpdatedAt:stamp,items:[work(String(page))]});
const viewer={session:'synthetic',account:'synthetic',name:'合成',role:'member'};

test('catalog source forwards viewer identity and rejects a legacy board or unavailable interface',async()=>{
 const seen=[];let mode='ok';
 const fetch=async(url,init)=>{seen.push({url:new URL(url),init});
  if(mode==='missing')return new Response('{}',{status:404});
  if(mode==='forbidden')return new Response('{}',{status:403});
  if(mode==='legacy')return Response.json({platform:'hongguo',board:'综合热播榜',days:[],themes:[]});
  if(mode==='invalid-topic')return Response.json({...catalog(),themes:[{...catalog().themes[0],id:'../x'}]});
  return Response.json(new URL(url).pathname.endsWith('/works')?detail():catalog());};
 const data=createDataSource({origin:'http://synthetic.invalid',cookieName:'test',fetch});
 assert.equal((await data.catalogThemes(viewer,{windowDays:8})).population,'collected');
 assert.equal(seen[0].url.pathname,'/api/catalog/hongguo/themes');
 assert.equal(seen[0].url.searchParams.get('windowDays'),'8');
 assert.equal(seen[0].init.method,'GET');assert.equal(seen[0].init.headers.cookie,'test=synthetic');
 assert.equal((await data.catalogThemeWorks(viewer,{topicId:'urban'})).items[0].sourceId,'1');
 assert.equal(seen[1].url.pathname,'/api/catalog/hongguo/themes/urban/works');
 assert.equal(seen[1].url.search,'?page=1&limit=50');
 mode='legacy';await assert.rejects(data.catalogThemes(viewer,{windowDays:8}),{code:'bad_response'});
 mode='invalid-topic';await assert.rejects(data.catalogThemes(viewer,{windowDays:8}),{code:'bad_response'});
 mode='missing';assert.equal(await data.catalogThemes(viewer,{windowDays:8}),null);
 mode='forbidden';await assert.rejects(data.catalogThemes(viewer,{windowDays:8}),{code:'forbidden'});
 const callsBeforeInvalid=seen.length;
 for(const windowDays of [0,91,1.5])await assert.rejects(data.catalogThemes(viewer,{windowDays}),{code:'invalid'});
 for(const topicId of ['', '../x', 'Urban', 'a'.repeat(121)])
  await assert.rejects(data.catalogThemeWorks(viewer,{topicId}),{code:'invalid'});
 for(const query of [{topicId:'urban',page:0},{topicId:'urban',page:100001},{topicId:'urban',limit:101}])
  await assert.rejects(data.catalogThemeWorks(viewer,query),{code:'invalid'});
 assert.equal(seen.length,callsBeforeInvalid);
 assert.ok(seen.every(call=>call.init.method==='GET'&&!call.url.pathname.includes('/collect')));
});

test('the documented 120-character topic ID is accepted and encoded once',async()=>{
 const id='a'.repeat(120);let seen;
 const data=createDataSource({origin:'http://synthetic.invalid',cookieName:'test',fetch:async url=>{
  seen=new URL(url);return Response.json(detail(id));
 }});
 assert.equal((await data.catalogThemeWorks(viewer,{topicId:id})).topicId,id);
 assert.equal(seen.pathname,`/api/catalog/hongguo/themes/${id}/works`);
});

test('catalog reads carry only the existing private socket viewer identity',async()=>{
 const seen=[];
 const data=createDataSource({socketPath:'/synthetic',cookieName:'test',fetch:async(url,init)=>{
  seen.push({url:new URL(url),init});return Response.json(new URL(url).pathname.endsWith('/works')?detail():catalog());
 }});
 await data.catalogThemes(viewer,{windowDays:8});
 await data.catalogThemeWorks(viewer,{topicId:'urban',page:1,limit:50});
 assert.equal(seen.length,2);
 for(const call of seen){
  assert.equal(call.init.method,'GET');
  assert.equal(call.init.headers['x-muse-console-account'],viewer.account);
  assert.equal(call.init.headers['x-muse-console-role'],viewer.role);
  assert.equal(call.init.headers.cookie,undefined);
  assert.equal(call.init.headers.origin,undefined);
 }
 await assert.rejects(data.catalogThemes({...viewer,role:'invalid'},{windowDays:8}),{code:'signin'});
 assert.equal(seen.length,2);
});

test('catalog renderer separates coverage, board samples, nulls, gaps and paginated detail',()=>{
 const board=catalog(), result=detail();board.themes[0].catalogCount=51;
 result.items=[work('1',{title:'<合成剧>',catalogHeatSourceBoard:'目录<来源>'})];
 const html=catalogTopicsBody({basis:'all',base:'/console',admin:false,win:7,sort:'heat',open:'urban',board,detail:result,notice:null});
 assert.match(html,/本站红果全部收录 5 部/);assert.match(html,/目录热度有值 2 部/);
 assert.match(html,/热度、走势和涨跌只看综合热播榜样本/);assert.match(html,/不代表红果全网/);
 assert.match(html,/目录热度有值 1 部/);assert.match(html,/有热度样本 1 部/);assert.match(html,/不可比较/);assert.match(html,/>0%<\/span>/);
 assert.match(html,/综合榜样本热度/);assert.match(html,/<div class="dirs">/);
 assert.match(html,/未保证实时/);assert.match(html,/不代表全库刷新/);assert.match(html,/2026-12-03 18:00:00/);
 assert.match(html,/精确榜单热度：10/);
 assert.match(html,/<span class="track"><i style="width:/);
 assert.match(html,/aria-label="红果题材统计表，可左右滚动"/);
 const singleDay={...board,days:['2026-12-03']};
 assert.match(catalogTopicsBody({basis:'all',base:'/console',admin:false,win:7,sort:'heat',open:null,board:singleDay,detail:null,notice:null}),/可用观察不足两天，趋势未知/);
 assert.match(html,/&lt;合成剧&gt;/);assert.match(html,/目录&lt;来源&gt;/);assert.doesNotMatch(html,/<合成剧>/);
 assert.match(html,/第 1 \/ 2 页/);assert.match(html,/topicPage=2/);assert.match(html,/剧本待核/);
 const chart=html.match(/<div class="ch">([^]*?)<span class="xs">/)[1];
 assert.equal((chart.match(/<circle /g)??[]).length,2,'isolated observations remain separate points');
 assert.doesNotMatch(chart,/<polyline /,'missing calendar day is not connected');
 const mismatch=catalogTopicsBody({basis:'all',base:'/console',admin:false,win:7,sort:'heat',open:'urban',board,detail:{...result,total:50},notice:null});
 assert.match(mismatch,/汇总与明细查询时数据有变化/);
 const missing=catalogTopicsBody({basis:'all',base:'/console',admin:false,win:7,sort:'heat',open:null,board:null,detail:null,notice:'红果全部收录的题材数据暂不可用'});
 assert.match(missing,/暂不可用/);assert.doesNotMatch(missing,/综合热播榜 · 热度是/);
});

test('the old renderer remains available for other platforms',()=>{
 const old={board:'合成旧榜',metric:{label:'热度'},days:['2026-12-03'],updatedAt:stamp,untagged:0,
  themes:[{id:'old',label:'合成旧题材',count:1,heat:8,change:null,since:null,series:[{date:'2026-12-03',heat:8,count:1}],works:[],ours:0}]};
 const html=topicsBody({base:'/console',admin:false,platform:'douyin',win:7,sort:'heat',open:null,board:old,notice:null});
 assert.match(html,/合成旧榜 · 热度是每部剧的热度加总/);assert.match(html,/合成旧题材/);
 assert.doesNotMatch(html,/本站红果全部收录/);
});

test('the server-provided synthetic interface example reaches the page without changing its populations',async()=>{
 const sample=JSON.parse(readFileSync(new URL('./test/hongguo-catalog-fixture.json',import.meta.url),'utf8'));
 const fetch=async url=>Response.json(new URL(url).pathname.endsWith('/works')?sample.works:sample.summary);
 const source=createDataSource({origin:'http://synthetic.invalid',cookieName:'test',fetch,ttlMs:0});
 const board=await source.catalogThemes(viewer,{windowDays:8});
 const entries=await source.catalogThemeWorks(viewer,{topicId:'urban'});
 const html=catalogTopicsBody({basis:'all',base:'/console',admin:false,win:7,sort:'heat',open:'urban',board,detail:entries,notice:null});
 assert.match(html,/收录 2 部/);assert.match(html,/有热度样本 1 部/);assert.match(html,/合成作品甲/);assert.match(html,/合成作品乙/);
 assert.match(html,/综合榜第 1 名/);assert.match(html,/未在综合榜/);assert.match(html,/不可比较/);
 assert.match(html,/目录热度 55/);assert.match(html,/来源未确认/);
 assert.match(html,/目录有值来源及读数时间/);assert.match(html,/未标榜 1 部/);
});

test('works and topics without any heat remain visible and sort by collected count',()=>{
 const board=catalog();
 board.themes.push({...theme('no-heat',null,null,90),catalogHeatSampleCount:0,onBoardCount:0,heatSampleCount:0,
  series:[{date:'2026-12-03',onBoardCount:0,heatSampleCount:0,heat:null}]});
 const noMetric=work('no-metric',{title:'合成无指标作品',catalogHeat:null,catalogHeatObservedAt:null,inBoard:false});
 const entries={topicId:'no-heat',total:90,page:1,limit:50,boardUpdatedAt:stamp,items:[noMetric]};
 const html=catalogTopicsBody({basis:'all',base:'/console',admin:false,win:7,sort:'count',open:'no-heat',board,detail:entries,notice:null});
 const labels=[...html.matchAll(/<b><a class="open"[^>]*>(.*?)<\/a><\/b>/g)].map(match=>match[1]);
 assert.equal(labels[0],'合成no-heat');assert.match(html,/收录 90 部/);
 assert.match(html,/合成无指标作品/);assert.match(html,/目录热度未知/);assert.match(html,/有热度样本 0 部/);
});

test('catalog and topic pages recheck each viewer and never reuse an earlier role or refused result',async()=>{
 const seen=[];let revision=1,deny=false;
 const data=createDataSource({socketPath:'/synthetic',cookieName:'test',fetch:async(url,init)=>{
  const account=init.headers['x-muse-console-account'],role=init.headers['x-muse-console-role'];
  seen.push({account,role,path:new URL(url).pathname,revision});
  if(deny)return new Response('{}',{status:403});
  const label=account+'-'+role+'-'+revision;
  if(new URL(url).pathname.endsWith('/works'))return Response.json({...detail(),items:[work('1',{title:label})]});
  const body=catalog();body.themes[0].label=label;return Response.json(body);
 }});
 const a={...viewer,account:'alpha'},b={...viewer,account:'beta'},admin={...a,role:'admin'};
 assert.equal((await data.catalogThemes(a,{windowDays:8})).themes[0].label,'alpha-member-1');
 assert.equal((await data.catalogThemes(b,{windowDays:8})).themes[0].label,'beta-member-1');
 assert.equal((await data.catalogThemeWorks(admin,{topicId:'urban'})).items[0].title,'alpha-admin-1');
 revision=2;
 assert.equal((await data.catalogThemeWorks(a,{topicId:'urban'})).items[0].title,'alpha-member-2');
 deny=true;
 await assert.rejects(data.catalogThemes(a,{windowDays:8}),{code:'forbidden'});
 await assert.rejects(data.catalogThemeWorks(a,{topicId:'urban'}),{code:'forbidden'});
 assert.deepEqual(seen.map(item=>item.account),['alpha','beta','alpha','alpha','alpha','alpha']);
 assert.deepEqual(seen.map(item=>item.role),['member','member','admin','member','member','member']);
});


test('topic table keeps six original columns and does not draw unknown counts as zero',()=>{
 const board=catalog();board.themes[2]={...board.themes[2],catalogCount:null,onBoardCount:null,heat:undefined};
 const html=catalogTopicsBody({basis:'all',base:'/console',admin:false,win:7,sort:'heat',open:'unknown',board,detail:detail('unknown'),notice:null});
 const heading=html.match(/<div class="row tp th">([^]*?)<\/div>/)?.[1];
 assert.ok(heading);
 assert.deepEqual([...heading.matchAll(/<span(?: [^>]*)?>([^<]+)<\/span>/g)].map(match=>match[1]),['题材','收录','热度','7 天走势','涨跌','我们']);
 const rows=[...html.matchAll(/<div class="row tp hov catalog-row">([^]*?)<\/div>/g)].map(match=>match[1]);
 assert.match(rows.find(row=>row.includes('合成urban')),/class="track"/);
 assert.doesNotMatch(rows.find(row=>row.includes('合成unknown')),/class="track"/);
 assert.match(html,/精确榜单热度：未知/);
});

test('the original scatter retains comparable topics and labels an unknown on-board count',()=>{
 const board=catalog();board.themes=[
  {...theme('known-a',10,0.5),onBoardCount:2},
  {...theme('known-b',15,-0.3),onBoardCount:3},
  {...theme('unknown-count',20,0.4),onBoardCount:null},
 ];
 const html=catalogTopicsBody({basis:'all',base:'/console',admin:false,win:7,sort:'heat',open:null,board,detail:null,notice:null});
 const scatter=html.match(/<svg[^>]+aria-label="每个题材的热度和涨跌"[^>]*>([^]*?)<\/svg>/)?.[1];
 assert.ok(scatter);assert.match(scatter,/合成known-a：在榜 2 部/);assert.match(scatter,/合成known-b：在榜 3 部/);
 assert.match(scatter,/合成unknown-count：在榜未知/);assert.match(html,/合成unknown-count/);
});


test('native board reads can recheck the viewer without the shared cache',async()=>{
 let denied=false;const seen=[];
 const data=createDataSource({socketPath:'/synthetic',cookieName:'test',ttlMs:600000,fetch:async(_url,init)=>{
  seen.push(init.headers['x-muse-console-role']);if(denied)return new Response('{}',{status:403});
  return Response.json({board:'合成榜',days:[],themes:[]});
 }});
 const query={platform:'hongguo',windowDays:8};
 assert.equal((await data.themes(viewer,query)).board,'合成榜');
 denied=true;await assert.rejects(data.themes(viewer,{...query,fresh:true}),{code:'forbidden'});
 assert.deepEqual(seen,['member','member']);
});

test('native board scatter keeps overlap links and separates missing changes without inventing zero',()=>{
 const board=catalog(),trendBoard={board:'合成原榜',updatedAt:stamp,themes:[
  {id:'urban',label:'合成原榜甲',heat:100,change:0.4,since:'2026-11-26',count:2},
  {id:'zero',label:'合成原榜乙',heat:100,change:0.4,since:'2026-11-26',count:3},
  {id:'unknown',label:'合成待补',heat:50,change:null,since:null,count:null},
 ]};
 const html=catalogTopicsBody({basis:'all',base:'/console',admin:false,win:7,sort:'heat',open:null,board,detail:null,notice:null,trendBoard});
 assert.match(html,/原榜 合成原榜/);assert.match(html,/涨跌待补/);assert.match(html,/合成待补：在榜未知，热度 50，涨跌待补/);
 assert.match(html,/2 个重叠题材：合成原榜甲[^]*合成原榜乙/);assert.match(html,/href="#scatter-overlap-0"/);
 assert.match(html,/id="scatter-overlap-0"[^]*open=urban/);assert.match(html,/id="scatter-overlap-0"[^]*open=zero/);
});

test('a page with no known heat shows an empty state instead of fake points',()=>{
 const board=catalog();board.themes=board.themes.map(topic=>({...topic,heat:null,change:null}));
 const html=catalogTopicsBody({basis:'all',base:'/console',admin:false,win:7,sort:'heat',open:null,board,detail:null,notice:null});
 assert.match(html,/暂无热度数据/);assert.doesNotMatch(html,/aria-label="每个题材的热度和涨跌"/);
});

test('when the original board has no heat, the chart uses catalog evidence without combining sources',()=>{
 const board=catalog(),trendBoard={board:'没有热度的原榜',updatedAt:stamp,themes:[{id:'urban',label:'原榜未知',heat:null,change:null,count:1}]};
 const html=catalogTopicsBody({basis:'all',base:'/console',admin:false,win:7,sort:'heat',open:null,board,detail:null,notice:null,trendBoard});
 assert.match(html,/综合榜样本热度 · 按当前依据/);assert.match(html,/合成urban：在榜 1 部，热度 10/);
 assert.doesNotMatch(html,/原榜 没有热度的原榜/);assert.doesNotMatch(html,/原榜未知：/);
});
