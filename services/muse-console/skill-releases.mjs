/**
 * Opt-in, content-addressed professional methods. The server operator selects the active
 * release and may retain earlier ones for existing work. Neither the tool payload nor the
 * release directory can select another source, account or filesystem root.
 */
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync,realpathSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {pageHeldFor} from './exams.mjs';
import {createKnowledgePages,docTarget,PAGE_BYTES_MAX,parseKnowledgeSources,separateSource} from './knowledge-pages.mjs';

/** Only this source participates in task-scoped edition selection. */
export const METHOD_SOURCE='company-methods';
/** Opaque work identifier, scoped by the authenticated account. Never an authorization credential. */
export const TASK_PATTERN=/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,95}$/;
/** SHA-256 of the immutable manifest entries. */
export const RELEASE_PATTERN=/^[0-9a-f]{64}$/;
/** Only Markdown method bodies and their local Markdown references become visible pages. */
export const METHOD_FILE=/^(?:SKILL\.md|references\/[a-z0-9][a-z0-9_-]{0,119}\.md)$/;
const slug=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const hash=value=>createHash('sha256').update(value).digest('hex');
const bounded=(value,pattern)=>typeof value==='string'&&pattern.test(value);
const unavailable=()=>Object.assign(Error('skill_release_unavailable'),{code:'skill_release_unavailable',status:503});
const changed=()=>Object.assign(Error('skill_release_changed'),{code:'skill_release_changed',status:409});
const check=value=>{if(!value)throw unavailable();};

// Only a plain, operator-provided file is accepted. No following links out of the release store.
function readControl(file){
 const stat=lstatSync(file);
 check(stat.isFile()&&stat.nlink===1&&stat.size<=1024*1024&&realpathSync(file)===file);
 return JSON.parse(readFileSync(file,'utf8'));
}

/**
 * Validate a selected manifest and pin the list of allowed bytes for every source refresh.
 * @param {string} root Canonical release store.
 * @param {string} release Operator-approved edition.
 * @returns {object} Company Markdown source with per-path integrity checks.
 */
export function methodSource(root,release){
 return readRelease(root,release).source;
}

// Keep the private evidence list outside the page index and its source descriptors.
function readRelease(root,release){
 try{
  check(bounded(release,RELEASE_PATTERN)&&isAbsolute(root)&&realpathSync(root)===root);
  const dir=join(root,release),path=join(dir,'pages');
  check(realpathSync(path)===path&&lstatSync(path).isDirectory());
  const manifest=join(dir,'manifest.json');
  const {version,entries,release:claimed}=readControl(manifest);
  check(claimed===release);
  check(version===1&&Array.isArray(entries)&&entries.length>0&&entries.length<=2000&&hash(JSON.stringify(entries))===release);
  const hashes=new Map(),bodyHashes=new Map();
  for(const entry of entries){
   const {name,file,pageSha256,bodySha256,originalSha256}=entry;
   check(bounded(name,slug)&&name.length<=120&&bounded(file,METHOD_FILE)&&[pageSha256,bodySha256,originalSha256].every(v=>bounded(v,RELEASE_PATTERN)));
   const key='methods/'+name+'/'+file;
   check(!hashes.has(key));
   hashes.set(key,pageSha256);
   bodyHashes.set(key,bodySha256);
  }
  for(const {name} of entries)check(hashes.has('methods/'+name+'/SKILL.md'));
  const [source]=parseKnowledgeSources({version:1,sources:[{id:METHOD_SOURCE,title:'公司专业方法',default:'company',path,skillDirectories:['methods']}]});
  return {dir,entries,source:Object.freeze({...source,release,hashes,bodyHashes,manifestHash:hash(readFileSync(manifest))})};
 }catch{throw unavailable();}
}

// Older sources.md pages cite the same method's archived originals. Check the complete
// set, including license and source record, before returning only the literal link targets.
function verifiedAttribution({dir,entries},path){
 try{
  const parent=entries.find(entry=>entry.file==='SKILL.md'&&path==='methods/'+entry.name+'/references/sources.md');
  check(Array.isArray(parent?.evidence)&&parent.evidence.length<=100);
  const targets=new Set();
  for(const {file,sha256} of parent.evidence){
   check(bounded(file,/^upstream\/(?:SOURCE\.json|LICENSE|[a-z0-9_-]+\.md)$/)&&bounded(sha256,RELEASE_PATTERN));
   check(!targets.has('../'+file));
   const archive=join(dir,'attribution',parent.name,file),stat=lstatSync(archive);
   check(stat.isFile()&&stat.nlink===1&&stat.size<=PAGE_BYTES_MAX&&realpathSync(archive)===archive);
   const same=other=>other.dev===stat.dev&&other.ino===stat.ino&&other.nlink===1&&other.size===stat.size&&other.ctimeMs===stat.ctimeMs;
   const fd=openSync(archive,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
   try{
    check(same(fstatSync(fd))&&hash(readFileSync(fd))===sha256);
    check(same(fstatSync(fd))&&same(lstatSync(archive))&&realpathSync(archive)===archive);
   }finally{closeSync(fd);}
   targets.add('../'+file);
  }
  check(targets.has('../upstream/LICENSE')&&targets.has('../upstream/SOURCE.json'));
  return targets;
 }catch{throw unavailable();}
}

/**
 * Read the owner's release selection once at startup. Ordinary sources are never widened or replaced.
 * @param {string|null} file Absolute selection file or null to preserve the old configuration.
 * @param {readonly object[]} sources Already validated sources, including optional application methods.
 * @returns {object} Configuration for the normal page index and authenticated MCP lookups.
 */
export function loadSkillReleases(file,sources){
 if(!file)return {knowledgeSources:sources};
 try{
  const {version,root,current,retained=[]}=readControl(resolve(file));
  check(version===1&&Array.isArray(retained)&&retained.length<=256&&new Set(retained).size===retained.length);
  check(retained.every(value=>bounded(value,RELEASE_PATTERN)&&value!==current));
  const active=methodSource(root,current);
  const ordinary=sources.map(source=>Object.freeze({...source,excludedStore:root}));
  check(ordinary.every(separateSource));
  parseKnowledgeSources({version:1,sources:[...sources,active]});
  return {knowledgeSources:Object.freeze([...ordinary,active]),skillReleases:Object.freeze({root,current,retained:Object.freeze(retained)})};
 }catch{throw Error('Invalid MUSE_CONSOLE_SKILL_RELEASES: check the selected manifest, source id and directories');}
}

// Request-local views are marked so that a direct method read and its links share
// the same filters, including when companyPages projects an existing historical view.
const protectedViews=new WeakSet();

/**
 * Apply the same parent visibility to direct console reads, graph pages and native agents.
 * @param {object} ctx Console request context with a live page index or a pinned view.
 * @returns {object|null} Read-only index, with a method and its references subject to the same parent holds.
 */
export function visibleSkillPages(ctx){
 const pages=ctx.knowledgePages;
 if(!pages||!ctx.config?.skillReleases||protectedViews.has(pages))return pages??null;
 return intersect(pages,pages,ctx);
}

// A historical path must be readable in both views. Owner copies and narrower current scopes
// can hide an old page. The ordinary exam filter still runs outside this view for both reads.
function intersect(live,previous,ctx){
 const held=pageHeldFor(ctx);
 const privateCopies=previous===live?null:live.restrictedCopies(previous.pages({source:METHOD_SOURCE,scope:{role:'member'},org:null}));
 const permitted=(now,prior)=>now&&prior&&!privateCopies?.has(prior.id)&&now.skill===prior.skill&&held(now)===null&&held(prior)===null;
 const parentOf=path=>path.split('/').slice(0,2).join('/')+'/SKILL.md';
 const view={
  sources:()=>live.sources(),
  status:()=>previous.status(),
  pages(viewer){
   const past=previous.pages(viewer);
   const current=previous===live?past:live.pages(viewer);
   const visible=new Map(current.map(p=>[p.id,p]));
   const allowed=p=>p.source===METHOD_SOURCE?permitted(visible.get(p.id),p):visible.has(p.id);
   const parents=new Set(past.filter(p=>p.source===METHOD_SOURCE&&p.skill&&allowed(p)).map(p=>p.path));
   return past.filter(p=>allowed(p)&&(p.source!==METHOD_SOURCE||parents.has(parentOf(p.path))));
  },
  page(viewer,id,path){
   const page=previous.page(viewer,id,path);
   if(!page)return null;
   if(id!==METHOD_SOURCE)return live.page(viewer,id,path);
   const now=previous===live?page:live.page(viewer,id,path);
   if(!permitted(now,page))return null;
   if(!page.skill){
    const parent=parentOf(path);
    if(!permitted(live.page(viewer,id,parent),previous.page(viewer,id,parent)))return null;
   }
   return page;
  },
 };
 protectedViews.add(view);
 return view;
}

/**
 * Scope one read to a work item. The first verified method read (never a search or failed
 * request) binds it. A desktop continuation can inherit the account's saved edition only
 * by reading a visible method. Only a digest of account and task, and the immutable release, persist.
 * @param {object} ctx Authenticated console context, newly allocated for this request.
 * @param {object} args Validated search or read request.
 * @returns {(result:object)=>object} Finalizer to call only after successful read and membership checks.
 */
export function selectSkillRelease(ctx,args){
 const store=ctx.config?.skillReleases;
 const task=args.task_ref;
 if(!store){
  if(task!==undefined||args.expected_release!==undefined)throw unavailable();
  return result=>result;
 }
 const binding=ref=>ref===undefined?null:hash(JSON.stringify([ctx.me.id,ref]));
 const saved=id=>id===null?undefined:ctx.state.prepare('SELECT release FROM knowledge_task_releases WHERE binding=?').get(id)?.release;
 const key=binding(task),priorKey=binding(args.resume_from_task);
 const known=saved(key),inherited=saved(priorKey);
 if(priorKey!==null){
  // A missing source, including a task belonging to another account, never selects the current edition.
  check(inherited!==undefined);
  if(known!==undefined&&known!==inherited)throw changed();
  const target=docTarget(args.page);
  // A reference cannot create a continuation on its own. Reject before recording a successful read.
  if(!known&&target?.source===METHOD_SOURCE&&!target.path.endsWith('/SKILL.md'))throw unavailable();
 }
 const release=known??inherited??store.current;
 if(args.expected_release!==undefined&&args.expected_release!==release)throw changed();
 const live=ctx.knowledgePages;
 const present=live.sources().find(s=>s.id===METHOD_SOURCE);
 check(present?.release===store.current);
 const ready=pages=>pages.status().some(s=>s.id===METHOD_SOURCE&&!s.error);
 let selected=present;
 if(release!==store.current){
  check(store.retained.includes(release)&&ready(live)&&live.status().every(s=>!s.error));
  const retained=readRelease(store.root,release);
  selected=retained.source;
  const previous=createKnowledgePages({sources:live.sources().map(s=>s.id===METHOD_SOURCE?selected:s)});
  check(ready(previous));
  ctx.knowledgePages=intersect(live,previous,ctx);
  ctx.retainedAttribution=path=>verifiedAttribution(retained,path);
 }else{
  if(task!==undefined||args.expected_release!==undefined)check(ready(live));
  ctx.knowledgePages=intersect(live,live,ctx);
 }
 // The visible source list describes today's library. A retained body must match its own manifest.
 ctx.methodBodyHashes=selected.bodyHashes;
 return result=>{
  if(result.source!==METHOD_SOURCE&&!Array.isArray(result.docs))return result;
  const read=result.source===METHOD_SOURCE&&result.readOnly===true&&typeof result.body==='string';
  if(read||task!==undefined||args.expected_release!==undefined)check(ready(live)&&ready(ctx.knowledgePages));
  if(priorKey!==null)check(saved(priorKey)===release);
  if(read&&key!==null){
   if(priorKey===null)ctx.state.prepare('INSERT OR IGNORE INTO knowledge_task_releases(binding,release) VALUES(?,?)').run(key,release);
   else ctx.state.prepare(`INSERT OR IGNORE INTO knowledge_task_releases(binding,release)
    SELECT ?,release FROM knowledge_task_releases WHERE binding=? AND release=?`).run(key,priorKey,release);
  }
  const bound=saved(key);
  if(read&&key!==null)check(bound!==undefined);
  if(bound!==undefined&&bound!==release)throw changed();
  return {...result,skillRelease:release,...key!==null?{taskBound:bound===release}:{}};
 };
}
