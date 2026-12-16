import {test} from 'vitest';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {createApp} from '../src/server/app.ts';
import {DataRepository} from '../src/server/repository.ts';
import {createDataSource} from '../../muse-console/sources.mjs';
import {catalogTopicsBody} from '../../muse-console/pages/data.mjs';

test('isolated station candidate to console adapter and renderer preserves missing heat and pages',async()=>{
 const database=new PGlite();
 try{
  const repository=new DataRepository(database);await repository.initialize({seedDemo:false});
  const observedAt='2026-12-03T10:00:00.000Z';
  const works=Array.from({length:60},(_,i)=>{const sourceId=String(i+1).padStart(3,'0');return {
   id:`hongguo:${sourceId}`,sourceId,platform:'hongguo',kind:'drama',title:`合成都市${sourceId}`,author:null,
   description:'都市合成样例',coverUrl:null,sourceUrl:'https://example.invalid/work',tags:['都市'],category:'都市',
   episodeCount:null,wordCount:null,serialStatus:null,publishedAt:null,
   metrics:i===0?[{key:'heat',label:'热度',value:100}]:[],rank:i===0?1:null,rankChange:null,
   board:i===0?'综合热播榜':'合成目录',origin:'live',observedAt,sourceUpdatedAt:null,
  };});
  for(let i=1;i<=3;i++)works.push({...works[0],id:`hongguo:u${i}`,sourceId:`u${i}`,title:`合成无细分${i}`,
   description:'合成样本',tags:[],category:'',metrics:[],rank:null,board:'合成目录'});
  await repository.ingestBatch({platform:'hongguo',observedAt,coverage:'合成联测',works});
  const {app}=createApp({repository});const requests=[];
  const fetch=async(url,init)=>{requests.push([init.method,new URL(url).pathname]);return app.request(url,init);};
  const source=createDataSource({origin:'http://127.0.0.1:4317',cookieName:'test',fetch,ttlMs:0});
  const viewer={session:'synthetic',account:'synthetic',name:'合成',role:'member'};
  const board=await source.catalogThemes(viewer,{windowDays:8});
  const urban=board.themes.find(item=>item.id==='urban');assert.ok(urban);
  assert.equal(board.catalogCount,63);assert.equal(board.untagged,3);assert.equal(urban.catalogCount,60);
  assert.equal(urban.catalogHeatSampleCount,1);assert.equal(urban.onBoardCount,1);assert.equal(urban.heatSampleCount,1);
  assert.equal(urban.heat,100);assert.equal(urban.change,null);
  const trendBoard=await source.themes(viewer,{platform:'hongguo',windowDays:8,fresh:true});
  assert.equal(trendBoard.board,'综合热播榜');
  const trendUrban=trendBoard.themes.find(item=>item.id==='urban');assert.ok(trendUrban);
  assert.equal(trendUrban.heat,100);assert.equal(trendUrban.change,null);
  const first=await source.catalogThemeWorks(viewer,{topicId:'urban',page:1,limit:50});
  const second=await source.catalogThemeWorks(viewer,{topicId:'urban',page:2,limit:50});
  assert.equal(first.items.length,50);assert.equal(second.items.length,10);
  assert.equal([...first.items,...second.items].filter(item=>item.catalogHeat===null).length,59);
  const html=catalogTopicsBody({base:'/console',admin:false,win:7,sort:'count',open:'urban',board,detail:second,notice:null,trendBoard});
  const header=html.match(/<div class="row tp th">([\s\S]*?)<\/div>/);assert.ok(header);
  assert.deepEqual([...header[1].matchAll(/<span[^>]*>([^<]+)<\/span>/g)].map(match=>match[1]),['题材','收录','热度','7 天走势','涨跌','我们']);
  assert.match(html,/原榜 综合热播榜/);
  const scatter=html.match(/<svg[^>]*aria-label="每个题材的热度和涨跌"[^>]*>[\s\S]*?<\/svg>/);assert.ok(scatter);
  assert.match(scatter[0],/open=urban/);assert.match(scatter[0],/涨跌待补/);
  assert.match(html,/本站红果全部收录 63 部/);assert.match(html,/目录热度有值 1 部/);
  assert.match(html,/合成都市060/);assert.match(html,/目录热度未知/);assert.match(html,/不可比较/);assert.match(html,/第 2 \/ 2 页/);
  const unknown=await source.catalogThemeWorks(viewer,{topicId:'unclassified',page:1,limit:50});
  assert.equal(unknown.total,3);assert.equal(unknown.items.length,3);
  const unknownHtml=catalogTopicsBody({base:'/console',admin:false,win:7,sort:'count',open:'unclassified',board,detail:unknown,notice:null});
  assert.match(unknownHtml,/未分类 3 部/);assert.match(unknownHtml,/合成无细分1/);assert.match(unknownHtml,/目录热度未知/);
  assert.ok(requests.every(([method,path])=>method==='GET'&&(path.startsWith('/api/catalog/hongguo/themes')||path==='/api/boards/themes')));
 }finally{await database.close();}
});
