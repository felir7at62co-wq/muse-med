import test from 'node:test';
import assert from 'node:assert/strict';
import {buildGraph,GRAPH_EDGES} from './graph.mjs';

const people=[
 {id:'u1',name:'李响',department:{id:'d1',name:'制作一部'},group:{id:'lead:u1',name:'李响组',lead:'u1'}},
 {id:'u2',name:'王悦',department:{id:'d1',name:'制作一部'},group:{id:'lead:u1',name:'李响组',lead:'u1'}},
 {id:'u3',name:'孙晴',department:{id:'d2',name:'内容部'},group:null},
 {id:'u4',name:'没有部门',department:null,group:null}];
const find=(graph,id)=>graph.nodes.find(node=>node.id===id);
const linked=(graph,source,target,label)=>graph.edges.some(edge=>edge.source===source&&edge.target===target&&edge.label===label);

test('the company, its departments, groups and people are linked by 属于, each with the page it opens',()=>{
 const graph=buildGraph({base:'/console',people});
 assert.ok(linked(graph,'dept:d1','company','属于'));assert.ok(linked(graph,'group:lead:u1','dept:d1','属于'));
 assert.ok(linked(graph,'person:u2','group:lead:u1','属于'));assert.ok(linked(graph,'person:u3','dept:d2','属于'),'no group: the department');
 assert.ok(linked(graph,'person:u4','company','属于'),'no department: the company');
 assert.equal(find(graph,'person:u2').href,'/console/usage/person?id=u2');
 assert.deepEqual(find(graph,'group:lead:u1').facts,[['人','2']]);
 assert.ok(graph.edges.every(edge=>GRAPH_EDGES.includes(edge.label)),'every edge is named');
 assert.ok(graph.nodes.every(node=>Number.isFinite(node.x)&&Number.isFinite(node.y)&&node.size>0));
 assert.equal(graph.counts.person,4);assert.equal(graph.counts.dept,2);
});

test('dramas: one node per title, who is on it, its project and characters, the board work it comes from, and a late task in red',()=>{
 const graph=buildGraph({base:'/console',people,today:'2026-12-02',
  dramas:[{id:7,title:'《闪婚后》',status:'final',episodes:80,hold:{account:'u2',group:'u1'},platform:'hongguo'},{id:8,title:'闪婚后',status:'checking'}],
  tasks:[{id:3,title:'闪婚后',script:null,editor:'u1',group:'u1',due:'2026-12-01',delivered:false},{id:4,title:'新剧',editor:null,group:null,due:'2026-12-09'}],
  projects:[{name:'闪婚后',members:['u3'],script:null},{name:'散图',members:['u4'],script:null}],
  roles:[{project:'闪婚后',name:'傅总'},{project:'没有这个项目',name:'谁'}],
  works:[{platform:'hongguo',board:'热播榜',position:3,id:'hongguo:1',title:'闪婚后',script:{id:7}},{platform:'fanqie',board:'新书榜',position:1,id:'fanqie:2',title:'别的书',script:null}]});
 assert.equal(graph.counts.drama,2,'《闪婚后》 and 闪婚后 are one drama; the task with no script is its own');
 const drama=find(graph,'drama:7');
 assert.ok(drama.late);assert.ok(drama.facts.some(([key])=>key==='逾期'));assert.equal(drama.href,'/console/scripts/7');
 assert.ok(linked(graph,'person:u2','drama:7','在做'),'the hold');assert.ok(linked(graph,'person:u1','drama:7','在做'),'the task editor');
 assert.ok(linked(graph,'group:lead:u1','drama:7','在做'),'the task group');assert.ok(linked(graph,'person:u3','drama:7','在做'),'a project member');
 assert.ok(find(graph,'project:散图'),'a project with no drama stands alone');
 assert.ok(linked(graph,'drama:7','role:闪婚后:傅总','有'));assert.equal(graph.counts.role,1,'a character of an unknown project is left out');
 assert.ok(linked(graph,'drama:7','work:hongguo:1','出自'));assert.ok(find(graph,'work:fanqie:2'),'a board work we do not hold is still drawn');
 assert.equal(find(graph,'task:4').late,undefined,'not due yet');
});

test('Bots hang off their person and are 在做 the projects they named; archived catalog entries stay out',()=>{
 const graph=buildGraph({base:'/console',people,projects:[{name:'闪婚后',members:[]}],bots:[{account:'u2',name:'剧本助手',projects:['闪婚后']},{account:'nobody',name:'孤儿'}],
  skills:[{id:'novel-to-script',name:'小说转剧本',category:'剧本'}]});
 assert.ok(linked(graph,'person:u2','bot:u2:剧本助手','有'));assert.ok(linked(graph,'bot:u2:剧本助手','project:闪婚后','在做'));
 assert.equal(graph.counts.bot,1,'a Bot of someone not in the company is left out');
 assert.equal(graph.counts.skill,undefined);
 assert.ok(graph.nodes.every(item=>item.kind!=='skill'&&item.href!=='/console/skills'));
 const empty=buildGraph({base:'/console',people:[]});
 assert.deepEqual(empty.nodes.map(node=>node.kind),['company']);assert.equal(empty.edges.length,0);
});

test('spend is on a node only when the caller passed it, and on a group only when every member\'s is known',()=>{
 const graph=buildGraph({base:'/console',people,fen:new Map([['u1',100],['u2',250]])});
 assert.equal(find(graph,'person:u1').fen,100);assert.equal(find(graph,'group:lead:u1').fen,350);
 assert.equal(find(graph,'person:u3').fen,undefined);
 const partial=buildGraph({base:'/console',people,fen:new Map([['u1',100]])});
 assert.equal(find(partial,'group:lead:u1').fen,undefined,'a group sum would reveal the member it leaves out');
 assert.ok(buildGraph({base:'/console',people}).nodes.every(node=>!('fen' in node)));
});

test('dramas sharing a name keep distinct source IDs and knowledge links',()=>{
 const graph=buildGraph({base:'/console',dramas:[
  {id:1,identity:'work:hongguo:a',title:'同名剧'},
  {id:2,identity:'work:hongguo:b',title:'同名剧'},
  {id:3,identity:'work:hongguo:a',title:'同名剧'},
 ],projects:[{name:'同名剧',members:[],script:{id:1}}]});
 assert.deepEqual(graph.nodes.filter(row=>row.kind==='drama').map(row=>row.knowledgeHref),[
  '/console/knowledge/drama-1','/console/knowledge/drama-2',
 ]);
 assert.ok(graph.nodes.some(row=>row.kind==='project'));
});

test('knowledge pages are drawn with 讲到 to each record their frontmatter names and 链到 to the pages they link; a name that matches nothing is returned',()=>{
 const refs=over=>({scripts:[],dramas:[],works:[],tasks:[],people:[],groups:[],bots:[],...over});
 const graph=buildGraph({base:'/console',people,
  dramas:[{id:7,title:'闪婚后',status:'final',identity:'work:hongguo:9',platform:'hongguo'},{id:8,title:'重名',status:'final'},{id:9,title:'重名',status:'final',identity:'work:fanqie:1'}],
  tasks:[{id:4,title:'新剧',editor:null,group:null,due:'2026-12-09'}],works:[{platform:'hongguo',board:'热播榜',position:3,id:'hongguo:1',title:'别的剧',script:null}],
  bots:[{account:'u2',name:'剧本助手',projects:[]}],
  pages:[
   {id:'doc-a',title:'闪婚后复盘',href:'/console/knowledge/doc-a',source:'cloud',sourceTitle:'云上笔记',updated:'2026-12-01',links:['doc-b','doc-gone'],
    refs:refs({scripts:['7'],works:['hongguo:9','hongguo:1'],tasks:['4'],people:['王悦','u3'],groups:['李响组'],bots:['剧本助手'],dramas:['重名','没有这部']})},
   {id:'doc-b',title:'换梗笔记',href:'/console/knowledge/doc-b',source:'cloud',sourceTitle:'云上笔记',updated:null,links:[],refs:refs({})}]});
 const page=find(graph,'doc-a');
 assert.equal(page.kind,'page');assert.equal(page.knowledgeHref,'/console/knowledge/doc-a');assert.equal(page.href,null,'one way to open it: the knowledge page');
 assert.deepEqual(page.facts,[['来源','云上笔记'],['更新','2026-12-01']]);
 for(const target of ['drama:7','work:hongguo:1','task:4','person:u2','person:u3','group:lead:u1','bot:u2:剧本助手'])assert.ok(linked(graph,'doc-a',target,'讲到'),target);
 assert.ok(linked(graph,'doc-a','doc-b','链到'));assert.ok(!graph.edges.some(edge=>edge.target==='doc-gone'),'a link to a page not drawn draws nothing');
 assert.deepEqual(graph.unmatched,[{page:'doc-a',field:'dramas',value:'重名'},{page:'doc-a',field:'dramas',value:'没有这部'}],'a title two dramas share is not guessed');
 assert.equal(graph.counts.page,2);assert.ok(graph.edges.every(edge=>GRAPH_EDGES.includes(edge.label)));
 assert.ok(graph.nodes.every(node=>Number.isFinite(node.x)&&Number.isFinite(node.y)&&node.size>0));
});
