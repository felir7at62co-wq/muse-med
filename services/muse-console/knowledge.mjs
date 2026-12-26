/**
 * Company knowledge pages: rules, drama and role pages backed by console sources and immutable SQLite revisions, and the
 * markdown pages of the git-backed sources (knowledge-pages.mjs), which the console reads but does not change.
 *
 * Every page read on the web or through Muse is recorded in `knowledge_reads` (who, how, which page and version, and
 * whether the exam list held it), kept for `knowledgeReadsDays`; the owner and full administrators see a page's recent
 * readers on the page itself.
 */
import {createHash} from 'node:crypto';
import {skillMatcher} from './skill-match.mjs';
import {docTarget,linkedPath,readersOf,DOCS_PAGE,REF_FIELDS} from './knowledge-pages.mjs';
import {visibleSkillPages} from './skill-releases.mjs';
import {heldFor,pageHeldFor} from './exams.mjs';
import {getScript,listScripts} from './scripts.mjs';
import {allTasks} from './tasks.mjs';
import {listProjects} from './projects.mjs';
import {groupsOf,rightsOf,projectOpener} from './taskdata.mjs';
import {assetCardsOf} from './asset-cards.mjs';

const COMPANY={all:true};
/** Most characters of a markdown page one Muse read returns; `from` reads the rest. */
export const DOC_READ_MAX=12_000;
/** Days a page read stays in `knowledge_reads` when the configuration names none. */
export const READS_DAYS=180;
/** Most knowledge pages 公司图 draws for one viewer. */
export const GRAPH_PAGES=400;
const WRITING='apps/desktop-host/skills/screenplay-format/references/writing-quality.md';
const NOVEL='apps/desktop-host/skills/novel-to-script/SKILL.md';
const RULES=new Map([
 ['rule-platform',{title:'平台规则',body:'番茄小说 IP 成稿只上红果，每集 600–800 字，至少 45 秒。自制剧每集 800–1000 字，至少 1 分钟。字数不含标点（字母和数字算，标点、符号、空白不算）。忠实转写沿用原片分集。',source:WRITING,section:'分集与篇幅',quote:'番茄小说 IP 剧只上红果，每集不少于 45 秒、600–800 字；其他一律每集 1 分钟以上，自制剧各平台都上，每集 800–1000 字，对白多的集偏长。'}],
 ['rule-quality',{title:'剧本写作质量',body:'分集跟随剧情和人物选择。集尾属于本集已经发生的正文，下集承接后果、反应和新行动。改变集界或伏笔后，核对受影响的前后集。',source:WRITING,section:'分集与篇幅',quote:'集尾属于本集已经发生的正文；下集接后果、反应和新行动，不重置人物、道具或换词重演上集后半段。'}],
 ['rule-fanqie',{title:'番茄小说 IP 流程',body:'取原文，再做受众卡和分集表。分集表按集记录对应章节、事件与集尾钩子。交付记录书名、作者、番茄书号和实读章节。没有授权记录时标「授权：待办」。',source:NOVEL,section:'番茄小说 IP 剧',quote:'`qa/来源.md` 记书名、作者、番茄书号和实际读过的章节；版权授权由用户方落实，没有授权记录时在交付说明里写「授权：待办」。'}],
]);
const baseRevision={revision:1,actor:null,at:null,from_revision:null};
const byKey=(base,id)=>base+'/knowledge/'+encodeURIComponent(id);
const ruleLink=(base,id)=>({title:RULES.get(id).title,href:byKey(base,id)});
const result=(db,sql,...params)=>db.prepare(sql).get(...params);
const revisionRow=value=>({...value,references:JSON.parse(value.references)});

/** Install the append-only knowledge and pending-suggestion tables. @param {import('node:sqlite').DatabaseSync} db Console state. */
export function knowledgeSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS knowledge_revisions(
  page TEXT NOT NULL, revision INTEGER NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, "references" TEXT NOT NULL,
  actor TEXT, at INTEGER, from_revision INTEGER, PRIMARY KEY(page,revision));
  CREATE TABLE IF NOT EXISTS knowledge_suggestions(
   id INTEGER PRIMARY KEY, page TEXT NOT NULL, expected INTEGER NOT NULL, body TEXT NOT NULL, "references" TEXT NOT NULL,
   author TEXT NOT NULL, at INTEGER NOT NULL, adopted INTEGER, UNIQUE(page,expected,body,"references",author));
  CREATE INDEX IF NOT EXISTS knowledge_suggestions_page ON knowledge_suggestions(page,adopted,id);
  CREATE TABLE IF NOT EXISTS knowledge_task_releases(
   binding TEXT PRIMARY KEY CHECK(length(binding)=64),release TEXT NOT NULL CHECK(length(release)=64));
  CREATE TABLE IF NOT EXISTS knowledge_reads(
   id INTEGER PRIMARY KEY, at INTEGER NOT NULL, account TEXT NOT NULL, via TEXT NOT NULL, bot TEXT, page TEXT NOT NULL, version TEXT, outcome TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS knowledge_reads_page ON knowledge_reads(page,at);
  CREATE INDEX IF NOT EXISTS knowledge_reads_at ON knowledge_reads(at);`);
}

/**
 * Record one page read and drop reads older than the retention.
 * @param {object} ctx Console context.
 * @param {{page:string,via:'web'|'muse',version:string|null,outcome:'ok'|'held'}} read The page id, how it was read, the
 *  revision or content hash shown, and whether the exam list held its text.
 * @returns {void}
 */
export function recordKnowledgeRead(ctx,{page,via,version,outcome}){
 const days=ctx.config.knowledgeReadsDays??READS_DAYS;
 ctx.state.prepare('INSERT INTO knowledge_reads(at,account,via,bot,page,version,outcome) VALUES(?,?,?,?,?,?,?)')
  .run(ctx.now,ctx.me.id,via,via==='muse'?ctx.bot??null:null,page,version,outcome);
 ctx.state.prepare('DELETE FROM knowledge_reads WHERE at<?').run(ctx.now-days*86_400_000);
}

/**
 * Recent reads of one page, newest first.
 * @param {import('node:sqlite').DatabaseSync} db Console state.
 * @param {string} page Page id.
 * @param {number} [limit] Most rows.
 * @returns {Array<{at:number,account:string,via:string,bot:string|null,version:string|null,outcome:string}>} Reads.
 */
export function knowledgeReads(db,page,limit=30){
 return db.prepare('SELECT at,account,via,bot,version,outcome FROM knowledge_reads WHERE page=? ORDER BY at DESC,id DESC LIMIT ?').all(page,limit).map(row=>({...row}));
}

const viewerOf=ctx=>({scope:ctx.scope,org:ctx.org?.current?.()??null});
const docsOf=visibleSkillPages;

// Narrow the existing reader before it hashes or pages through matches. The underlying collection still enforces
// visibility and guards against copies of private pages across all sources. A text query must not match held text.
/**
 * @param {object} ctx Current reader and knowledge sources.
 * @returns {object|null} Company Markdown view, or null without configured pages.
 */
export function companyPages(ctx){
 const pages=docsOf(ctx);
 if(!pages)return null;
 const sources=pages.sources().filter(source=>source.default==='company');
 const ids=new Set(sources.map(source=>source.id));
 const status=()=>pages.status().filter(entry=>ids.has(entry.id));
 return {sources:()=>sources,status,
  page:(viewer,source,path)=>ids.has(source)?pages.page(viewer,source,path):null,
  pages(viewer){
   const held=pageHeldFor(ctx);
   return pages.pages(viewer).filter(page=>ids.has(page.source)&&held(page)===null);
  }};
}

/**
 * The pages a markdown page links to that this viewer may read, by the target as written.
 * @param {object} ctx Console context.
 * @param {{source:string,path:string,body:string}} page Page.
 * @param {{from:number,until:number,requireAll?:boolean}} [range] Return links starting in this segment with versions and without exam holds. A release requires all relative Markdown links to resolve before serving any part. Verified citations in retained source notes stay in the text only.
 * @returns {Map<string,{title:string,id:string,href:string,at?:number,path?:string,sha256?:string}>|null} Readable targets, or null if a required reference is unavailable.
 */
export function docLinks(ctx,page,range){
 const docs=docsOf(ctx),out=new Map();
 if(!docs)return range?.requireAll?null:out;
 const held=range?pageHeldFor(ctx):null;
 let visible,attribution;
 for(const match of page.body.matchAll(/\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/g)){
  if(range&&!range.requireAll&&match.index<range.from)continue;
  if(range&&!range.requireAll&&match.index>=range.until)break;
  const [,text,target]=match;
  if(out.has(target))continue;
  const path=linkedPath(page.path,target);
  let found;
  if(range?.requireAll){
   if(ctx.retainedAttribution&&page.path.endsWith('/references/sources.md')&&target.startsWith('../upstream/')){
    attribution??=ctx.retainedAttribution(page.path);
    if(!attribution.has(target))return null;
    continue;
   }
   const bare=target.split('#')[0];
   if(!bare.endsWith('.md')||/^(?:\/|[a-z][a-z0-9+.-]*:)/i.test(bare))continue;
   // Check the caller's filtered edition once, including links beyond the segment or reference limit.
   visible??=new Map(docs.pages({...viewerOf(ctx),source:page.source}).filter(p=>p.source===page.source).map(p=>[p.path,p]));
   found=path&&visible.get(path);
  }else found=path&&docs.page(viewerOf(ctx),page.source,path);
  if(!found||range&&(held(found)!==null||!docTarget(found.id))){
   if(range?.requireAll)return null;
   continue;
  }
  if(range&&(match.index<range.from||match.index>=range.until||out.size>DOCS_PAGE))continue;
  out.set(target,{title:found.title||text,id:found.id,href:byKey(ctx.config.basePath,found.id),
   ...range?{at:match.index,path,sha256:found.sha256}:{}});
  // The next link marks the first character of the following segment.
  if(range&&!range.requireAll&&out.size>DOCS_PAGE)break;
 }
 return out;
}

function docSource(ctx,key){
 const target=docTarget(key),docs=docsOf(ctx);
 if(!target||!docs)return null;
 const page=docs.page(viewerOf(ctx),target.source,target.path);
 if(!page)return null;
 const source=docs.sources().find(item=>item.id===page.source);
 return {kind:'doc',title:page.title,body:page.body,links:ctx.prepareKnowledgeDocument?[]:[...docLinks(ctx,page).values()].map(({title,href})=>({title,href})),related:[],rules:[],
  doc:{source:page.source,sourceTitle:source.title,path:page.path,summary:page.summary,updated:page.updated,privacy:page.privacy,departments:page.departments,
   ...page.skill?{skill:page.skill}:{},
   readers:readersOf(page),narrow:page.privacy!=='company'||page.departments.length>0||page.peopleDefault,copies:page.copies.map(id=>docTarget(id)).map(at=>at&&docs.page(viewerOf(ctx),at.source,at.path)).filter(Boolean)
    .map(found=>({title:found.title,href:byKey(ctx.config.basePath,found.id)})),sha256:page.sha256,scripts:page.scripts,shells:page.shells,dramas:page.dramas}};
}

/**
 * The knowledge pages 公司图 draws for a viewer: each readable page that names a record (`REF_FIELDS`) or links another
 * readable page, and the pages it links to; the most recently updated first.
 * @param {object} ctx Console context.
 * @param {number} [limit] Most pages.
 * @returns {Array<{id:string,title:string,href:string,source:string,sourceTitle:string,updated:string|null,readers:string|null,index:boolean,dir:string,own:boolean,author:string|null,refs:Record<string,string[]>,links:string[]}>}
 *  Pages, each with whether it is a folder's README (`index`), its folder within the source (`dir`, '' at the top),
 *  whether the source is the owner's own (`own`: a source with no default privacy), who wrote it (the page's `author`:
 *  frontmatter or, in a git source, its newest commit's author, knowledge-pages.mjs; else for a page under `Bot/<name>/`
 *  that Bot's name, the folder being that Bot's own) and the ids of the readable pages it links to.
 */
export function graphPages(ctx,limit=GRAPH_PAGES){
 const docs=docsOf(ctx);
 if(!docs)return [];
 const titles=new Map(docs.sources().map(source=>[source.id,source.title])),ownSources=new Set(docs.sources().filter(source=>source.default===null).map(source=>source.id));
 const dirOf=path=>path.includes('/')?path.slice(0,path.lastIndexOf('/')):'';
 const authorOf=page=>{const parts=dirOf(page.path).split('/');return page.author??(parts[0]==='Bot'&&parts[1]?parts[1]:null);};
 const all=docs.pages(viewerOf(ctx)),byId=new Map(all.map(page=>[page.id,page])),linksOf=new Map(),drawn=new Set();
 for(const page of all){
  const links=[...docLinks(ctx,page).values()].map(link=>link.id);
  linksOf.set(page.id,links);
  if(links.length||REF_FIELDS.some(key=>page[key].length)){drawn.add(page.id);for(const id of links)drawn.add(id);}
 }
 return [...drawn].map(id=>byId.get(id)).sort((a,b)=>String(b.updated??'').localeCompare(String(a.updated??''))).slice(0,limit)
  .map(page=>({id:page.id,title:page.title,href:byKey(ctx.config.basePath,page.id),source:page.source,sourceTitle:titles.get(page.source)??page.source,
   updated:page.updated,readers:page.privacy==='company'&&!page.departments.length?null:readersOf(page),index:/(?:^|\/)README\.md$/.test(page.path),dir:dirOf(page.path),own:ownSources.has(page.source),author:authorOf(page),refs:Object.fromEntries(REF_FIELDS.map(key=>[key,page[key]])),links:linksOf.get(page.id)}));
}

/** Address one asset-card character within its project. @param {string} project Project name. @param {string} id Asset id. @returns {string} Knowledge page id. */
export function roleKnowledgeId(project,id){
 return 'role-'+Buffer.from(JSON.stringify([project,id])).toString('base64url');
}

function roleTarget(key){
 if(!/^role-[A-Za-z0-9_-]{1,540}$/.test(key))return null;
 try{
  const pair=JSON.parse(Buffer.from(key.slice(5),'base64url').toString('utf8'));
  return Array.isArray(pair)&&pair.length===2&&pair.every(value=>typeof value==='string'&&value.length>0)&&roleKnowledgeId(...pair)===key?pair:null;
 }catch(error){if(error instanceof SyntaxError)return null;throw error;}
}

function dramaSource(ctx,id){
 const {state,config:{basePath:base}}=ctx,found=getScript(state,id);
 if(!found)return null;
 const {script,versions}=found;
 const links=[{title:'剧本库原文',href:base+'/scripts/'+id}];
 if(versions[0])links.push({title:'剧本库第 '+versions[0].number+' 版',href:base+'/scripts/'+id+'?version='+versions[0].number});
 if(script.parent_id&&!script.parent_inferred&&getScript(state,script.parent_id))links.push({title:'前作原文',href:base+'/scripts/'+script.parent_id});
 const rights=rightsOf(ctx,groupsOf(ctx));
 for(const task of allTasks(state).filter(row=>Number(row.script)===id&&rights.sees(row)).slice(0,8)){
  links.push({title:'任务表 · '+task.title,href:base+'/tasks?open='+encodeURIComponent(task.id)+'#t'+encodeURIComponent(task.id)});
 }
 const records=ctx.records();
 const sibling=result(state,"SELECT id FROM scripts WHERE id<>? AND drama_key=? AND (work_id IS NULL OR ? IS NULL OR work_id<>? OR platform IS NOT ?) LIMIT 1",
  id,script.drama_key,script.work_id,script.work_id,script.platform);
 const project=sibling?[]:listProjects(records,{scope:COMPANY,state}).projects.filter(row=>row.script?.id===id);
 const visibleProjects=project.length?new Set(listProjects(records,{scope:ctx.scope,state,opens:projectOpener(ctx)}).projects.map(row=>row.name)):new Set();
 const roles=new Map();
 for(const {name} of project){
  if(visibleProjects.has(name))
   links.push({title:'项目 · '+name,href:base+'/project?p='+encodeURIComponent(name)});
  for(const card of assetCardsOf(state,{project:name,scope:COMPANY})){
   for(const item of card.items)if(item.category==='character')roles.set(roleKnowledgeId(name,item.id),item.name);
  }
 }
 return {kind:'drama',title:script.title,body:'剧本库已收录《'+script.title+'》。'+(versions[0]?'当前可查第 '+versions[0].number+' 版，共 '+versions[0].episodes+' 集。':''),links,
  related:[...roles].map(([key,title])=>({title,href:byKey(base,key)})),rules:['rule-platform','rule-quality',
   ...script.platform==='fanqie'||found.originRecord?.source==='fanqie_novel'?['rule-fanqie']:[]]};
}

function sourceOf(ctx,key){
 const {state,config:{basePath:base}}=ctx;
 if(key.startsWith('doc-'))return docSource(ctx,key);
 const rule=RULES.get(key);
 if(rule)return {kind:'rule',...rule,links:[],related:[],rules:[],sourceHref:byKey(base,key)+'?source=1'};
 if(/^drama-[1-9][0-9]{0,8}$/.test(key))return dramaSource(ctx,Number(key.slice(6)));
 const target=roleTarget(key);
 if(!target)return null;
 const [project,id]=target;
 const has=item=>item.id===id&&item.category==='character';
 const character=assetCardsOf(state,{project,scope:COMPANY}).flatMap(card=>card.items).find(has);
 if(!character)return null;
 const visible=assetCardsOf(state,{project,scope:ctx.scope}).some(card=>card.items.some(has));
 return {kind:'role',title:character.name,body:'《'+project+'》的角色，登记于管理台资产卡。',rules:[],related:[],
  links:visible?[{title:'资产卡原资料',href:base+'/asset-card?p='+encodeURIComponent(project)}]:[]};
}

/** Read a page and its actor-scoped source links. @param {object} ctx Console context. @param {string} key Page id. @param {number} [at] Historical revision. @returns {object|null} Page or missing source/revision. */
export function readKnowledge(ctx,key,at){
 const {state,config:{basePath:base}}=ctx;
 // A markdown page has its history in git: one version, named by its content hash.
 if(key.startsWith('doc-')){
  const source=at===undefined||at===1?docSource(ctx,key):null;
  return source&&{...source,...baseRevision,references:[],id:key,href:byKey(base,key),current:1,ruleLinks:[],readOnly:true};
 }
 const latest=result(state,'SELECT * FROM knowledge_revisions WHERE page=? ORDER BY revision DESC LIMIT 1',key);
 const source=sourceOf(ctx,key)??(latest?{title:latest.title,kind:latest.kind,links:[],related:[],sourceMissing:true}:null);
 if(!source)return null;
 const saved=at===undefined?latest:result(state,'SELECT * FROM knowledge_revisions WHERE page=? AND revision=?',key,at);
 if(at!==undefined&&!saved&&(at!==1||latest))return null;
 const row=saved?revisionRow(saved):{...baseRevision,body:source.body,references:source.rules};
 return {...source,...row,title:source.title,kind:source.kind,id:key,href:byKey(base,key),current:latest?.revision??1,ruleLinks:row.references.map(id=>ruleLink(base,id))};
}

const foldedText=value=>String(value??'').normalize('NFKC').toLowerCase();

// Limit related results to short Chinese phrases in an approved method's own catalog text.
// Every word must occur in order in the same field.
const methodWords=new Intl.Segmenter('zh-CN',{granularity:'word'});
function catalogMatch(query){
 if(!/^[\p{Script=Han}\s]{4,40}$/u.test(query))return null;
 const words=Array.from(methodWords.segment(query)).filter(part=>part.isWordLike).map(part=>part.segment);
 if(words.length>8||words.filter(word=>word.length>=2).length<2)return null;
 return value=>{
  const field=foldedText(value);
  let offset=0;
  for(const word of words){
   const start=field.indexOf(word,offset);
   if(start===-1)return false;
   offset=start+word.length;
  }
  return true;
 };
}

// A changed match on any page can shift an offset. Only the ordered matches this reader may see contribute.
function docsDigest(pages,held,query,source,skillsOnly){
 const digest=createHash('sha256').update(JSON.stringify([query,source,skillsOnly]));
 for(const page of pages){
  const hidden=!skillsOnly&&held({id:page.id,title:page.title,body:page.body,doc:page})!==null;
  digest.update(JSON.stringify([page.id,hidden?null:page.sha256]));
 }
 return digest.digest('hex');
}

/**
 * List visible pages. External skill searches rank task matches above incidental mentions.
 * @param {object} ctx Console context. Use `includeDocsVersion` for the ordered page digest and `rankSkills` for external method search.
 * @param {{q?:string,source?:string,from?:number,skillsOnly?:boolean}} [filter] Search, source, offset, or only approved skills.
 * @returns {{docs:object[],next:number|null,docsSha256?:string,sources:Array<{id:string,title:string,unavailable:boolean}>}} Matching pages and each source.
 */
export function listDocs(ctx,{q='',source,from=0,skillsOnly=false}={}){
 const docs=docsOf(ctx);
 if(!docs)return {docs:[],next:null,sources:[]};
 const want=foldedText(q).trim(),base=ctx.config.basePath;
 const all=docs.pages({...viewerOf(ctx),...source===undefined?{}:{source}});
 const held=knowledgeHeldFor(ctx);
 // The external service alone opts in. Rank only after checking source, reader and exam restrictions.
 const rank=ctx.rankSkills&&skillsOnly&&want?skillMatcher(want,docs.sources()):null;
 const related=rank?catalogMatch(want):null;
 const head=[],rest=[],ranked=[];
 for(const page of all){
  if(skillsOnly&&(!page.skill||held({id:page.id,title:page.title,body:page.body,doc:page})!==null))continue;
  if(!want){head.push(page);continue;}
  if(rank){
   const literal=foldedText(page.title).includes(want)?'标题命中':foldedText(page.summary).includes(want)?'摘要命中':
    foldedText(page.path).includes(want)?'路径命中':related&&(related(page.title)||related(page.summary))?'顺序相关':
    foldedText(page.body).includes(want)?'正文提及':null;
   const relevance=rank(page,literal);
   if(relevance)ranked.push({page,...relevance});
   continue;
  }
  if(foldedText(page.title+'\n'+(page.summary??'')+'\n'+page.path).includes(want))head.push(page);
  else if(foldedText(page.body).includes(want))rest.push(page);
 }
 const matched=rank?ranked.sort((a,b)=>b.weight-a.weight).map(({page,kind})=>({...page,matchKind:kind})):[...head,...rest];
 const start=Number.isSafeInteger(from)&&from>0?from:0;
 return {docs:matched.slice(start,start+DOCS_PAGE).map(page=>({id:page.id,title:page.title,href:byKey(base,page.id),source:page.source,path:page.path,...rank&&page.matchKind?{matchKind:page.matchKind}:{},summary:page.summary,updated:page.updated,
   readers:readersOf(page),...skillsOnly?{skill:page.skill}:{},...skillsOnly||ctx.includeDocsVersion?{sha256:page.sha256}:{}})),
  ...ctx.includeDocsVersion&&(skillsOnly||start>0||matched.length>DOCS_PAGE)?{docsSha256:docsDigest(matched,held,want,source,skillsOnly)}:{},
  next:start+DOCS_PAGE<matched.length?start+DOCS_PAGE:null,sources:docs.status()
   .filter(entry=>!skillsOnly||docs.sources().some(source=>source.id===entry.id&&source.skillDirectories?.length))
   .map(({id,title,error,copied})=>({id,title,unavailable:error!==null,copied}))};
}

/** List rules, source-backed dramas and markdown pages. @param {object} ctx Console context. @param {object} [filter] Search, script library cursor, markdown source and offset. @returns {object} Current page of results. */
export function listKnowledge(ctx,{q='',cursor,source,docFrom,skillsOnly=false}={}){
 const base=ctx.config.basePath;
 const rules=skillsOnly?[]:[...RULES].filter(([,page])=>!q||page.title.includes(q)).map(([id])=>({id,...ruleLink(base,id)}));
 const dramas=skillsOnly?{rows:[],next:null}:listScripts(ctx.state,{q,cursor,limit:30});
 const markdown=listDocs(ctx,{q,source,from:docFrom,skillsOnly});
 return {rules,dramas:dramas.rows.map(row=>({id:'drama-'+row.id,title:row.title,href:byKey(base,'drama-'+row.id)})),next:dramas.next,
  docs:markdown.docs,docsNext:markdown.next,sources:markdown.sources,...markdown.docsSha256?{docsSha256:markdown.docsSha256}:{}};
}

/**
 * The sentence Muse is told instead of a page's text, or null: a drama page whose script the exam list holds, or a
 * markdown page that reaches a held family (exams.mjs `pageHeldFor`).
 * @param {object} ctx Console context with the call's Bot label.
 * @returns {(page:{id:string,doc?:object,title:string,body:string})=>string|null} Sentence by page.
 */
export function knowledgeHeldFor(ctx){
 let scripts=null,pages=null;
 return page=>{
  if(/^drama-[1-9][0-9]{0,8}$/.test(page.id)){scripts??=heldFor(ctx);return scripts(Number(page.id.slice(6)));}
  if(page.doc){pages??=pageHeldFor(ctx);return pages({title:page.title,summary:page.doc.summary,body:page.body,scripts:page.doc.scripts,shells:page.doc.shells,dramas:page.doc.dramas});}
  return null;
 };
}

/**
 * The exam sentence for a 公司图 node shown to Muse, or null: a drama by its script id and its title (a task's drama by its
 * title alone), a knowledge page as knowledge.read holds it. Other nodes are not held.
 * @param {object} ctx Console context with the call's Bot label.
 * @returns {(node:{id:string,kind:string,label:string})=>string|null} Sentence by node.
 */
export function graphNodeHeldFor(ctx){
 const pages=knowledgeHeldFor(ctx);let byName=null;
 return node=>{
  if(node.kind==='page'){const page=readKnowledge(ctx,node.id);return page?pages(page):null;}
  if(node.kind!=='drama')return null;
  byName??=pageHeldFor(ctx);
  const script=/^drama:([1-9][0-9]{0,8})$/.exec(node.id)?.[1];
  return byName({scripts:script?[script]:[],shells:[],title:node.label,summary:null,body:''});
 };
}

/**
 * Load up to 30 saved versions without exposing pending suggestions.
 * @param {object} ctx Console context.
 * @param {object} page Current knowledge page.
 * @returns {object[]} Revision numbers, authors and dates, newest first.
 */
export function knowledgeHistory(ctx,page){
 const versions=ctx.state.prepare('SELECT revision,actor,at FROM knowledge_revisions WHERE page=? ORDER BY revision DESC LIMIT 30').all(page.id);
 return versions.length?versions:[baseRevision];
}

/**
 * Refuse old form submissions and saved plans even when no methods release is selected.
 * @returns {never} Always throws a 403 without reading or changing the submitted data.
 */
export function refuseKnowledgeChange(){
 throw Object.assign(Error('公司知识库只读'),{code:'knowledge_read_only',status:403});
}

export {refuseKnowledgeChange as editKnowledge,refuseKnowledgeChange as planKnowledgeSuggestion,refuseKnowledgeChange as submitKnowledgeSuggestion};
