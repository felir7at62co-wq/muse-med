/**
 * 公司图 (owner 2026-12-02): one graph of the whole company from data the console already holds — company → department →
 * group → person, each person's Bots as the ledger names them, the dramas in the script library and on the task table with
 * their projects and characters, the board works our scripts come from, the skills in the catalog, and the knowledge pages
 * the viewer may read. Edges are named (属于 / 有 / 在做 / 用到 / 出自 / 讲到 / 链到), and every node carries the facts its
 * details panel shows and the console page it opens.
 *
 * Knowledge pages are where the Agents' own links enter the graph: a page's frontmatter names scripts, dramas, works, tasks,
 * people, groups and Bots (knowledge-pages.mjs `REF_FIELDS`), each found becomes a 讲到 edge, and a link to another
 * readable page a 链到 edge. A name that matches nothing draws no edge and is returned in `unmatched`.
 *
 * The graph is open to everyone signed in; money is not. A node carries `fen` (this month's spend) only when the caller
 * passed it for that node, and the server passes it only for what the viewer may see (all for administrators, the own
 * group for a lead, nothing for a member). Nothing is invented: a kind with no data has no nodes.
 * @module
 */

/** Node kinds in drawing order, with the label the page shows for each. */
import {roleKnowledgeId} from './knowledge.mjs';

export const GRAPH_KINDS=Object.freeze([['company','公司'],['dept','部门'],['group','组'],['person','人'],['bot','Bot'],['drama','剧'],
 ['project','项目'],['role','角色'],['work','榜单作品'],['skill','技能'],['page','知识页']]);
/** Edge names. */
export const GRAPH_EDGES=Object.freeze(['属于','有','在做','用到','照','出自','讲到','链到']);
/**
 * Knowledge page folders, grouped and coloured as in the sample the owner approved on 12-04: group key, legend label,
 * colour token and the top folders in it. A page of the owner's own source is `own`; a page in a top folder not listed
 * here is `co`, and the `co` label then names that folder too (`pageFolders`). Records are coloured by kind instead.
 */
export const PAGE_FOLDERS=Object.freeze([['dr','剧目','--accent',['剧目']],['tr','转写','--k-image',['转写']],
 ['s2f','剧本到成片 · 制作','--green',['剧本到成片','制作']],['aud','观众反应','--amber',['观众反应']],['mkt','换梗 · 选剧','--k-language',['换梗与市场','选剧与市场']],
 ['co','公司 · 小组 · 排期','--ink',['','公司','小组','排期']],['bot','Bot','--ink2',['Bot']],['own','主人库','--danger',['主人库']]].map(row=>Object.freeze(row)));
const FOLDER_OF_TOP=new Map(PAGE_FOLDERS.flatMap(([key,,,tops])=>tops.map(top=>[top,key])));
const topOf=dir=>dir.split('/')[0];

/**
 * The folder groups the given page nodes fall in, in legend order, each with its label and colour token.
 * @param {ReadonlyArray<{kind:string,folder?:string,dir?:string}>} nodes Graph nodes; only pages count.
 * @returns {Array<{key:string,label:string,color:string}>} Groups with at least one page; `co` also names each unlisted top folder present.
 */
export function pageFolders(nodes){
 const present=new Set(),extra=new Set();
 for(const node of nodes){if(node.kind!=='page')continue;present.add(node.folder);if(node.folder==='co'&&!FOLDER_OF_TOP.has(topOf(node.dir??'')))extra.add(topOf(node.dir));}
 return PAGE_FOLDERS.filter(([key])=>present.has(key)).map(([key,label,color])=>({key,label:key==='co'&&extra.size?[label,...[...extra].sort()].join(' · '):label,color}));
}

const RINGS={dept:260,group:520,drama:700,person:860,bot:960,project:780,role:840,work:1180,page:1060};
const PLATFORM_NAMES={hongguo:'红果',fanqie:'番茄',qimao:'七猫',lvpaopao:'绿泡泡',douyin:'抖音'};
const cut=(text,max=40)=>{const value=String(text??'').replace(/[\x00-\x1f\x7f]/g,'').trim();return Array.from(value).slice(0,max).join('');};
const keyOf=title=>String(title??'').replace(/[《》<>\s·・:：,，。!！?？'"“”‘’()（）\[\]【】-]/g,'').toLowerCase();

/**
 * Build the graph.
 * @param {object} input What the server gathered for one viewer:
 *   `base` (console path), `people` [{id,name,department:{id,name}|null,group:{id,name,lead}|null,jobTitle}],
 *   `dramas` [{id,title,kind,status,episodes,hold:{account,group}|null,workId,platform}] (script library, one per drama),
 *   `tasks` [{id,title,script,editor,group,due,delivered}] (`group` is the lead's account), `today` (Beijing YYYY-MM-DD),
 *   `projects` [{name,members:string[],script:{id}|null}], `roles` [{project,name}], `works` [{platform,board,position,id,title,script:{id}|null}],
 *   `skills` [{id,name,category}], `bots` [{account,name,projects:string[]}], `fen` Map(account → fen) of what the viewer may see,
 *   `pages` [{id,title,href,source,sourceTitle,updated,readers,index,dir,own,author,refs:{scripts,dramas,works,tasks,people,groups,bots},links:string[]}]
 *   (pages the viewer may read; `readers` names who may read a page narrower than everyone; `index` is true for a folder's
 *   README; `dir` is its folder, `own` whether its source is the owner's own, `author` who wrote it or null).
 * @returns {{nodes:object[],edges:object[],counts:Record<string,number>,unmatched:Array<{page:string,field:string,value:string}>}} Nodes
 *  `{id,kind,label,x,y,size,late?,fen?,facts,href}` (a page also `{folder,dir,author,updated}`, `folder` being its
 *  `PAGE_FOLDERS` key), edges `{source,target,label}`, and page references that matched no node.
 *  `size` is the dot's radius in pixels at the zoom that fits the graph, drawn as in the sample the owner approved on 12-04:
 *  a base by kind (a README page 5.5, any other page 3) plus 1.25 × √(its edges), at most 8 more; assets/graph.js writes
 *  a node's name beside it from a radius of 5.5.
 */
export function buildGraph({base,people=[],dramas=[],tasks=[],today='',projects=[],roles=[],works=[],skills=[],bots=[],fen=new Map(),pages=[]}){
 const nodes=new Map(),edges=new Map();
 const node=(id,kind,label,extra={})=>{if(!nodes.has(id))nodes.set(id,{id,kind,label:cut(label)||'—',facts:[],href:null,...extra});return nodes.get(id);};
 const edge=(source,target,label)=>{if(source===target||!nodes.has(source)||!nodes.has(target))return;const key=source+'\n'+target+'\n'+label;if(!edges.has(key))edges.set(key,{source,target,label});};
 node('company','company','公司',{href:base+'/quota'});

 // Organization: departments and groups from each person's place; a person without a group belongs to the department.
 const personGroup=new Map();
 for(const person of people){
  const dept=person.department?node('dept:'+person.department.id,'dept',person.department.name,{href:base+'/quota'}):null;
  if(dept)edge(dept.id,'company','属于');
  const group=person.group?node('group:'+person.group.id,'group',person.group.name,{lead:person.group.lead??null,href:base+'/quota'+(person.group.lead?'?wallet=g:'+encodeURIComponent(person.group.lead):'')}):null;
  if(group&&dept)edge(group.id,dept.id,'属于');
  const own=node('person:'+person.id,'person',person.name,{href:base+'/usage/person?id='+encodeURIComponent(person.id)});
  if(person.jobTitle)own.facts.push(['职位',cut(person.jobTitle)]);
  if(fen.has(person.id))own.fen=fen.get(person.id);
  edge(own.id,group?.id??dept?.id??'company','属于');
  if(group)personGroup.set(person.id,group.id);
 }
 // A group's spend is its people's, shown only when the viewer may see every one of them.
 for(const group of [...nodes.values()].filter(item=>item.kind==='group')){
  const members=people.filter(person=>personGroup.get(person.id)===group.id);
  if(members.length&&members.every(person=>fen.has(person.id)))group.fen=members.reduce((sum,person)=>sum+fen.get(person.id),0);
  group.facts.push(['人',String(members.length)]);
 }
 const leadGroup=new Map([...nodes.values()].filter(item=>item.kind==='group'&&item.lead).map(item=>[item.lead,item.id]));

 // Dramas: the script library, one node per drama, with who claimed it; the task table adds who is on it and when it is due.
 const dramaByKey=new Map(),dramaById=new Map(),dramaBySource=new Map();
 // Versions and adaptations of one title are one drama: the first script of a title names it, the rest point to it.
 const dramaNode=drama=>{
  const id='drama:'+drama.id,titleKey=keyOf(drama.title);
  const known=nodes.get(id)??nodes.get(drama.identity?dramaBySource.get(drama.identity):dramaByKey.get(titleKey));
  if(known){dramaById.set(String(drama.id),known.id);return known;}
  const item=node(id,'drama',drama.title,{href:base+'/scripts/'+drama.id,knowledgeHref:base+'/knowledge/drama-'+drama.id});
  item.facts.push(['状态',drama.status==='final'?'定稿':drama.status==='archived'?'归档':'在改'],...drama.episodes?[['集数',String(drama.episodes)]]:[]);
  if(drama.platform)item.facts.push(['平台',PLATFORM_NAMES[drama.platform]??drama.platform]);
  if(drama.identity)dramaBySource.set(drama.identity,item.id);
  dramaByKey.set(titleKey,dramaByKey.has(titleKey)?null:item.id);dramaById.set(String(drama.id),item.id);
  return item;
 };
 for(const drama of dramas){
  const item=dramaNode(drama);
  if(drama.hold?.account&&nodes.has('person:'+drama.hold.account))edge('person:'+drama.hold.account,item.id,'在做');
 }
 const taskNode=new Map();
 for(const task of tasks){
  const target=task.script&&dramaById.get(String(task.script))||dramaByKey.get(keyOf(task.title));
  const item=target?nodes.get(target):node('task:'+task.id,'drama',task.title,{href:base+'/tasks?open='+encodeURIComponent(task.id)+'#t'+encodeURIComponent(task.id)});
  if(!target)dramaByKey.set(keyOf(task.title),item.id);
  taskNode.set(String(task.id),item.id);
  if(task.due){item.facts.push(['交付',task.due]);if(!task.delivered&&today&&task.due<today){item.late=true;item.facts.push(['逾期','是']);}}
  if(task.editor&&nodes.has('person:'+task.editor))edge('person:'+task.editor,item.id,'在做');
  const group=task.group&&leadGroup.get(task.group);
  if(group)edge(group,item.id,'在做');
 }

 // Projects: the one named like a drama is that drama; the others stand on their own. Characters hang off either.
 const projectNode=new Map();
 for(const project of projects){
  const titleKey=keyOf(project.name);
  const drama=dramaByKey.get(titleKey)===null?null:project.script&&dramaById.get(String(project.script.id))||dramaByKey.get(titleKey);
  const item=drama?nodes.get(drama):node('project:'+keyOf(project.name),'project',project.name,{href:base+'/project?p='+encodeURIComponent(project.name)});
  if(drama)item.facts.push(['项目','有']);
  projectNode.set(keyOf(project.name),item.id);
  for(const member of project.members??[])if(nodes.has('person:'+member))edge('person:'+member,item.id,'在做');
 }
 for(const role of roles){
  const owner=projectNode.get(keyOf(role.project))??dramaByKey.get(keyOf(role.project));
  if(!owner)continue;
  const knowledgeId=role.assetId?roleKnowledgeId(role.project,role.assetId):null;
  const item=node(knowledgeId??'role:'+keyOf(role.project)+':'+keyOf(role.name),'role',role.name,{href:base+'/asset-card?p='+encodeURIComponent(role.project),
   ...knowledgeId?{knowledgeHref:base+'/knowledge/'+knowledgeId}:{}});
  edge(owner,item.id,'有');
 }

 // Board works: the latest list of each platform's default board; a drama we hold comes from its work.
 for(const work of works){
  const item=node('work:'+work.id,'work',work.title,{href:base+'/data?platform='+encodeURIComponent(work.platform)+'&q='+encodeURIComponent(work.title)});
  item.facts.push(['榜单',(PLATFORM_NAMES[work.platform]??work.platform)+' · '+cut(work.board,20)],['名次','#'+work.position]);
  const drama=work.script&&dramaById.get(String(work.script.id))||dramaByKey.get(keyOf(work.title));
  if(drama)edge(drama,item.id,'出自');
 }

 // Bots: the names the ledger carries for a person's recent work, and the projects they named.
 for(const bot of bots){
  if(!nodes.has('person:'+bot.account))continue;
  const item=node('bot:'+bot.account+':'+keyOf(bot.name),'bot',bot.name,{href:base+'/usage/person?id='+encodeURIComponent(bot.account)});
  edge('person:'+bot.account,item.id,'有');
  for(const project of bot.projects??[]){const target=projectNode.get(keyOf(project))??dramaByKey.get(keyOf(project));if(target)edge(item.id,target,'在做');}
 }

 // Skills: the catalog the company has.
 for(const skill of skills){
  const item=node('skill:'+skill.id,'skill',skill.name,{href:base+'/skills'});
  if(skill.category)item.facts.push(['类别',cut(skill.category,20)]);
  edge('company',item.id,'有');
 }

 // Knowledge pages: what each names in its frontmatter, and the readable pages it links to.
 const unmatched=[];
 const byLabel=kind=>{const map=new Map();for(const item of nodes.values())if(item.kind===kind){const key=keyOf(item.label);map.set(key,map.has(key)?null:item.id);}return map;};
 const personByName=byLabel('person'),groupByName=byLabel('group'),botByName=byLabel('bot');
 const finders={
  scripts:value=>dramaById.get(value),
  dramas:value=>dramaByKey.get(keyOf(value))??undefined,
  works:value=>nodes.has('work:'+value)?'work:'+value:dramaBySource.get('work:'+value),
  tasks:value=>taskNode.get(value),
  people:value=>nodes.has('person:'+value)?'person:'+value:personByName.get(keyOf(value))??undefined,
  groups:value=>nodes.has('group:'+value)?'group:'+value:groupByName.get(keyOf(value))??undefined,
  bots:value=>botByName.get(keyOf(value))??undefined,
 };
 for(const page of pages){
  const dir=cut(page.dir??'',120),folder=page.own?'own':FOLDER_OF_TOP.get(topOf(dir))??'co',author=page.author?cut(page.author):null;
  node(page.id,'page',page.title,{knowledgeHref:page.href,folder,dir,author,updated:page.updated?cut(page.updated,20):null,
   facts:[['来源',cut(page.sourceTitle??page.source,20)],...author?[['谁写的',author]]:[],...page.updated?[['更新',cut(page.updated,20)]]:[],...page.readers?[['谁能看',cut(page.readers,30)]]:[]]});
 }
 for(const page of pages){
  for(const [field,find] of Object.entries(finders))for(const value of page.refs?.[field]??[]){
   const target=find(value);
   if(target)edge(page.id,target,'讲到');else unmatched.push({page:page.id,field,value:cut(value,60)});
  }
  for(const other of page.links??[])edge(page.id,other,'链到');
 }

 const list=[...nodes.values()],links=[...edges.values()];
 layout(list,links);
 const degree=new Map();for(const link of links){degree.set(link.source,(degree.get(link.source)??0)+1);degree.set(link.target,(degree.get(link.target)??0)+1);}
 const base_={company:9,dept:6,group:5.5,drama:4.5,project:4,person:3.5,bot:3,role:3,work:3,skill:3,page:3};
 const index=new Set(pages.filter(page=>page.index).map(page=>page.id));
 for(const item of list)item.size=Math.round(((index.has(item.id)?5.5:base_[item.kind])+Math.min(8,1.25*Math.sqrt(degree.get(item.id)??0)))*10)/10;
 const counts=Object.fromEntries(GRAPH_KINDS.map(([kind])=>[kind,list.filter(item=>item.kind===kind).length]));
 return {nodes:list,edges:links,counts,unmatched};
}

/**
 * Starting positions: the company in the middle, departments around it, each department's groups and people in its own
 * slice, the dramas between the groups doing them, and board works on the outer ring next to the dramas from them. The
 * page relaxes these a little; the slices keep a department's people together.
 * @param {object[]} nodes Nodes (x and y are set in place).
 * @param {object[]} edges Edges.
 * @returns {void}
 */
function layout(nodes,edges){
 const byId=new Map(nodes.map(item=>[item.id,item])),out=new Map(),into=new Map();
 for(const link of edges){(out.get(link.source)??out.set(link.source,[]).get(link.source)).push(link);(into.get(link.target)??into.set(link.target,[]).get(link.target)).push(link);}
 const children=(id,label='属于')=>(into.get(id)??[]).filter(link=>link.label===label).map(link=>byId.get(link.source));
 const place=(item,ring,angle)=>{item.x=Math.round(Math.cos(angle)*ring);item.y=Math.round(Math.sin(angle)*ring);item.angle=angle;};
 const weight=id=>1+children(id).reduce((sum,child)=>sum+weight(child.id),0);
 const company=byId.get('company');company.x=0;company.y=0;company.angle=0;
 const depts=children('company').filter(item=>item.kind==='dept');
 const loose=children('company').filter(item=>item.kind!=='dept');
 const total=depts.reduce((sum,item)=>sum+weight(item.id),0)+loose.length||1;
 let at=-Math.PI/2;
 const spread=(list,from,span,ring)=>{const step=span/Math.max(1,list.length);list.forEach((item,index)=>place(item,ring,from+step*(index+0.5)));};
 for(const dept of depts){
  const span=2*Math.PI*weight(dept.id)/total;place(dept,RINGS.dept,at+span/2);
  const groups=children(dept.id).filter(item=>item.kind==='group'),direct=children(dept.id).filter(item=>item.kind==='person');
  const gTotal=groups.reduce((sum,item)=>sum+weight(item.id),0)+direct.length||1;let g=at;
  for(const group of groups){const gSpan=span*weight(group.id)/gTotal;place(group,RINGS.group,g+gSpan/2);spread(children(group.id),g,gSpan,RINGS.person);g+=gSpan;}
  spread(direct,g,span*direct.length/gTotal,RINGS.person);
  at+=span;
 }
 spread(loose.filter(item=>item.kind==='person'),at,2*Math.PI*loose.length/total,RINGS.person);
 // Everything else sits by what it is linked to: the mean angle of its placed neighbours, on its own ring.
 const placed=item=>item.angle!==undefined;
 const near=item=>{const angles=[...(out.get(item.id)??[]).map(link=>byId.get(link.target)),...(into.get(item.id)??[]).map(link=>byId.get(link.source))].filter(placed).map(other=>other.angle);
  if(!angles.length)return null;const x=angles.reduce((sum,a)=>sum+Math.cos(a),0),y=angles.reduce((sum,a)=>sum+Math.sin(a),0);return Math.atan2(y,x);};
 // Skills ring the company; the rest go by their neighbours, nudged apart when several share an angle.
 spread(nodes.filter(item=>item.kind==='skill'),-Math.PI/2,2*Math.PI,150);
 const taken=new Map();
 let jitter=0;
 for(const kind of ['drama','project','bot','role','work','page'])for(const item of nodes.filter(other=>other.kind===kind&&!placed(other))){
  jitter=(jitter+0.618)%1;
  const ring=RINGS[kind],angle=near(item)??2*Math.PI*jitter,slot=kind+':'+Math.round(angle*40),seen=taken.get(slot)??0;
  taken.set(slot,seen+1);
  place(item,ring+(seen%3)*45+(jitter-0.5)*30,angle+(seen?((seen%2?1:-1)*Math.ceil(seen/2)*0.035):0));
 }
 for(const item of nodes)delete item.angle;
}
