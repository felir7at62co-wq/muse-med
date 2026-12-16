import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {catalogTopicsBody} from './pages/data.mjs';
import {readAdxTopics,optionalTopicRead} from './adx-topic-data.mjs';
const fixture=name=>JSON.parse(readFileSync(new URL('./test/'+name,import.meta.url),'utf8'));
const stamp='2026-12-15T04:00:00.000Z';
const topic=(id,label)=>({id,label,group:'plot',catalogCount:2,catalogHeatSampleCount:1,onBoardCount:1,heatSampleCount:1,heat:9,change:null,since:null,series:[{date:'2026-12-15',onBoardCount:1,heatSampleCount:1,heat:9}]});
const board=()=>({platform:'hongguo',origin:'live',population:'collected',board:'综合热播榜',windowDays:8,metric:{key:'heat',label:'热度'},catalogCount:2,catalogHeatSampleCount:1,untagged:0,latestCatalogObservationAt:stamp,boardUpdatedAt:stamp,generatedAt:stamp,days:['2026-12-15'],themes:[topic('family','合成家庭'),topic('urban','合成都市')]});
const adx=()=>{const value=fixture('adx-themes-summary.synthetic.json');value.themes[0].directionHits=[{direction:'年代文',evidenceTag:'八零年代',distinctWorks:1}];return value;};
const base={base:'/console',admin:false,win:7,sort:'heat',open:null,board:board(),detail:null,notice:null};

test('ADX and Hongguo stay separate, missing days remain unknown and ADX-only topics remain visible',()=>{
 const a=adx();a.themes.push({...structuredClone(a.themes[0]),id:'adx-only',label:'仅ADX合成题材',distinctWorks:3});
 a.themes[0].series.at(-1).heat.unitTotals=[{unit:'w',validSamples:1,value:'900719925474099500.25'}];
 const html=catalogTopicsBody({...base,open:'family',adx:a});
 assert.match(html,/红果收录/);assert.match(html,/ADX 上榜作品/);assert.match(html,/ADX 窗口去重 \/ 日热力/);
 assert.match(html,/完整 1\/7 天/);assert.match(html,/疑似 1 天/);assert.match(html,/缺 5 天/);
 assert.match(html,/900719925474099500\.25/);assert.match(html,/仅ADX合成题材/);assert.match(html,/仅 ADX 有线索/);
 assert.match(html,/仅计平台原标签/);assert.match(html,/不是播放量/);assert.doesNotMatch(html,/5 天.*0 部/);
});

test('direction filtering is explicit, and an unavailable ADX leaves Hongguo visible',()=>{
 const a=adx();let html=catalogTopicsBody({...base,adx:a,direction:'hit'});
 assert.match(html,/合成家庭/);assert.doesNotMatch(html,/合成都市/);assert.match(html,/不等于不适合/);
 html=catalogTopicsBody({...base,adx:null,direction:'hit'});
 assert.match(html,/合成家庭/);assert.match(html,/合成都市/);assert.match(html,/筛选暂未生效/);
});

test('opened topic distinguishes source tags, text hints and verified Fanqie book IDs',()=>{
 const a=adx(),d=fixture('adx-themes-works.synthetic.json');d.items[0].directionHits=[{direction:'年代文',evidenceTag:'八零年代'}];
 const books={page:1,limit:20,total:3,items:[{title:'<平台书>',evidence:'platform',bookId:'123'},{title:'推测书',evidence:'text',bookId:null},{title:'未知书',evidence:null,bookId:'../bad'}]};
 const detail={topicId:'family',total:2,page:1,limit:50,boardUpdatedAt:stamp,items:[]};
 const html=catalogTopicsBody({...base,open:'family',adx:a,adxDetail:d,topicBooks:books,detail});
 assert.match(html,/ADX 上榜作品/);assert.match(html,/平台原标签：家庭/);assert.match(html,/方向线索：年代文/);assert.match(html,/同剧原标签示例 八零年代/);
 assert.match(html,/番茄同题材候选/);assert.match(html,/平台标签/);assert.match(html,/标题／简介线索/);assert.match(html,/题材依据未知/);
 assert.match(html,/https:\/\/fanqienovel\.com\/page\/123/);assert.match(html,/&lt;平台书&gt;/);assert.doesNotMatch(html,/page\/\.\.\/bad/);
 assert.match(html,/不代表改编或授权/);assert.match(html,/观察时间未知/);assert.doesNotMatch(html,/fanqienovel\.com\/page\/9007199254740995/);
});

test('summary pagination reads pages only, preserves all topics and rejects a changed snapshot',async()=>{
 const first=adx(),items=Array.from({length:51},(_,i)=>({...structuredClone(first.themes[0]),id:'t-'+i}));
 const calls=[];let changed=false;const source={adxThemes:async(_viewer,q)=>{calls.push(q);return {...first,page:q.page,limit:50,total:51,
  latestObservedAt:changed&&q.page===2?'2026-12-16T00:00:00Z':first.latestObservedAt,themes:items.slice((q.page-1)*50,q.page*50)};}};
 const result=await readAdxTopics(source,{account:'a'},{windowDays:7});assert.equal(result.themes.length,51);
 assert.deepEqual(calls.map(c=>c.page),[1,2]);assert(calls.every(c=>c.limit===50));
 changed=true;await assert.rejects(readAdxTopics(source,{account:'a'},{windowDays:7}),{name:'SourceError',code:'unavailable'});
});

test('optional ADX timeout and expected source failures do not block Hongguo',async()=>{
 assert.equal(await optionalTopicRead(()=>new Promise(()=>{}),20),null);
 assert.equal(await optionalTopicRead(()=>Promise.reject(Object.assign(Error('down'),{name:'SourceError'})),20),null);
});

test('ADX displays same-day values grouped by their original units, without combining units',()=>{
 const a=adx();a.themes[0].series.at(-1).heat={metric:'consumeNum',validSamples:3,value:null,
  unitTotals:[{unit:'w',validSamples:2,value:'17'},{unit:'万',validSamples:1,value:'2.5'}],missingSamples:1,unsupportedSamples:1};
 const html=catalogTopicsBody({...base,open:'family',adx:a});
 assert.match(html,/17 w（2 样本）/);assert.match(html,/2\.5 万（1 样本）/);assert.match(html,/缺值 1/);assert.match(html,/格式未识别 1/);
 assert.doesNotMatch(html,/19\.5/);
});

test('unmatched ADX source tags are not joined to a dictionary topic or a Fanqie book',()=>{
 const a=adx(),raw='adx-tag-'+'a'.repeat(64);
 a.themes=[{...a.themes[0],id:raw,kind:'source-tag',label:'合成原始标签'}];
 const d=fixture('adx-themes-works.synthetic.json');d.topic={id:raw,label:'合成原始标签',group:'source-tag',kind:'source-tag'};
 const html=catalogTopicsBody({...base,open:raw,adx:a,adxDetail:d,topicBooks:{page:1,limit:20,total:1,items:[{title:'不能关联',evidence:'platform',bookId:'123'}]}});
 assert.match(html,/ADX 原始标签（未匹配字典）/);assert.match(html,/不能据此关联番茄题材/);assert.doesNotMatch(html,/不能关联/);
});

test('large ADX summaries expose pages instead of hiding a truncated result',async()=>{
 const first=adx(),items=Array.from({length:101},(_,i)=>({...structuredClone(first.themes[0]),id:'topic-'+i})),calls=[];
 const source={adxThemes:async(_viewer,q)=>{calls.push(q.page);return {...first,page:q.page,limit:50,total:101,themes:items.slice((q.page-1)*50,q.page*50)};}};
 const result=await readAdxTopics(source,{account:'a'},{windowDays:7,summaryPage:2});
 assert.equal(result.partial,true);assert.equal(result.summaryPage,2);assert.equal(result.totalPages,3);assert.equal(result.themes[0].id,'topic-50');
 assert.deepEqual(calls,[1,2]);
 const html=catalogTopicsBody({...base,adx:result,direction:'hit'});assert.match(html,/ADX 题材当前第 2 \/ 3 页/);
 assert.match(html,/红果保留全部题材/);assert.match(html,/合成都市/);assert.match(html,/adxTopicsPage=3/);
});


test('ADX and book detail stay expanded when their next page is requested',()=>{
 const a=adx(),d=fixture('adx-themes-works.synthetic.json');d.page=2;d.total=100;
 const books={page:2,limit:20,total:25,items:[{title:'合成第二区书',evidence:'platform',bookId:'456'}]};
 const html=catalogTopicsBody({...base,open:'family',adx:a,adxDetail:d,topicBooks:books,detail:null});
 assert.match(html,/<details class="topic-detail" open><summary>ADX 线索/);
 assert.match(html,/<details class="topic-detail" open><summary>番茄同题材候选/);
 assert.match(html,/合成第二区书/);assert.match(html,/fanqienovel\.com\/page\/456/);
});
