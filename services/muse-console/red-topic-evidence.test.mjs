import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createDataSource} from './sources.mjs';
import {catalogTopicsBody} from './pages/data.mjs';
const fixture=JSON.parse(readFileSync(new URL('./test/hongguo-catalog-fixture.json',import.meta.url),'utf8'));
const viewer={session:'synthetic',account:'synthetic',name:'合成',role:'member'};
function split(){
 const sample=structuredClone(fixture),t=sample.summary.themes[0],series=t.series;
 t.evidence={platform:{catalogCount:1,catalogHeatSampleCount:1,catalogHeatSources:[t.catalogHeatSources[1]],onBoardCount:1,heatSampleCount:1,heat:100,series},
  textOnly:{catalogCount:1,catalogHeatSampleCount:1,catalogHeatSources:[t.catalogHeatSources[0]],onBoardCount:0,heatSampleCount:0,heat:null,series:series.map(day=>({...day,onBoardCount:0,heatSampleCount:0,heat:null}))}};
 sample.summary.evidenceCoverage={missingTagsWorks:1,unclassifiedWorks:1};
 sample.works.items[0].topicEvidence={source:'platform',evidence:'都市'};
 sample.works.items[1].topicEvidence={source:'text',evidence:'现代都市故事'};
 return sample;
}
const args={base:'/console',admin:false,win:7,sort:'heat',open:'urban',notice:null};

test('red topic source validates platform and text evidence without mixing them',async()=>{
 let sample=split();const fetch=async url=>Response.json(new URL(url).pathname.endsWith('/works')?sample.works:sample.summary);
 const source=createDataSource({origin:'http://synthetic.invalid',cookieName:'test',fetch});
 const board=await source.catalogThemes(viewer,{windowDays:8}),detail=await source.catalogThemeWorks(viewer,{topicId:'urban'});
 assert.equal(board.themes[0].evidence.platform.catalogCount,1);assert.equal(board.themes[0].evidence.textOnly.catalogCount,1);
 assert.deepEqual(detail.items.map(item=>item.topicEvidence.source),['platform','text']);
 sample=split();sample.summary.themes[0].evidence.platform.catalogCount=3;
 await assert.rejects(source.catalogThemes(viewer,{windowDays:8}),{code:'bad_response'});
 sample=split();sample.works.items[0].topicEvidence={source:'unknown',evidence:{bad:true}};
 await assert.rejects(source.catalogThemeWorks(viewer,{topicId:'urban'}),{code:'bad_response'});
});

test('the default uses only platform tags; text and mixed views require an explicit choice',()=>{
 const sample=split(),base={...args,board:sample.summary,detail:sample.works};
 let html=catalogTopicsBody(base);
 assert.match(html,/收录 1 部/);assert.match(html,/合成作品甲/);assert.doesNotMatch(html,/合成作品乙/);
 assert.match(html,/平台标签 · 都市/);assert.match(html,/空页不代表该题材没有此类作品/);
 assert.match(html,/依据分组使用当前目录标签，不能倒推历史榜日标签/);assert.match(html,/平台标签缺失 1 部/);
 html=catalogTopicsBody({...base,basis:'text'});assert.match(html,/合成作品乙/);assert.doesNotMatch(html,/合成作品甲/);assert.match(html,/标题／简介线索 · 现代都市故事/);
 html=catalogTopicsBody({...base,basis:'all'});assert.match(html,/收录 2 部/);assert.match(html,/合成作品甲/);assert.match(html,/合成作品乙/);
});

test('an older red summary leaves source-specific figures unknown and does not claim a zero',()=>{
 const html=catalogTopicsBody({...args,board:fixture.summary,detail:fixture.works});
 assert.match(html,/依据拆分尚未返回/);assert.match(html,/部数和热度显示未知/);assert.doesNotMatch(html,/收录 0 部/);
 assert.doesNotMatch(html,/合成作品甲/);assert.match(html,/未返回依据/);
 const legacy=catalogTopicsBody({...args,basis:'all',board:fixture.summary,detail:fixture.works});assert.match(legacy,/合成作品甲/);
});

test('missing evidence is not promoted to a platform tag and incomparable heat is named',()=>{
 const sample=split(),platform=sample.summary.themes[0].evidence.platform;
 platform.heatSampleCount=0;platform.unsupportedHeatSamples=1;platform.heat=null;
 platform.series=platform.series.map(day=>({...day,heatSampleCount:0,unsupportedHeatSamples:1,heat:null}));
 sample.works.items[0].topicEvidence={source:'platform',evidence:null};
 const html=catalogTopicsBody({...args,board:sample.summary,detail:sample.works});
 assert.match(html,/不可比 1 部/);assert.match(html,/部分作品未返回依据/);assert.doesNotMatch(html,/合成作品甲/);
});
