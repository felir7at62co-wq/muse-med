/**
 * Markdown knowledge pages kept in git working trees on the server (企业知识库, owner 12-03 and 12-04): the company's own
 * pages, the cloud team's notes and the owner's projected pages, each a directory the console reads but never writes.
 *
 * Every page states who may read it in its frontmatter `privacy`, in the same words the owner's own library uses:
 * - `company`: everyone signed in to the console;
 * - `leads`: the owner, full administrators and team leads;
 * - `admins`: the owner and full administrators;
 * - `owner`: the owner alone;
 * - `private-local`: never shown; such a page should not have left the owner's Mac.
 * A page may also name `departments` (Feishu department ids or names): then only people in one of them, and the owner
 * and full administrators, read it.
 *
 * A page links itself to the company's records by naming them in its frontmatter (`REF_FIELDS`): library `scripts`, 剧壳
 * `shells`, drama titles `dramas`, data station `works` (`hongguo:123`), task-table `tasks`, `people` and `groups` (account
 * or group ids, or names) and `bots` (Bot names). The Agents who write a page draw these links; 公司图 and
 * `knowledge.links` turn them into edges. `author` names who wrote the page (a Bot or a person, as written; 公司图 shows
 * it). A page that names none takes, when its source directory is the top of a git working tree, the author of the newest
 * commit that touched it: the cloud Bots commit their own pages under their names, so the storage layer records the writer.
 * A page without `privacy` takes its source's `default`; a source whose default is null
 * (the owner's projection) shows only pages that say it themselves. A page whose frontmatter cannot be read, or whose
 * `privacy` is a word not listed here, is never shown.
 *
 * Hidden files and directories, symbolic links, files that are not `.md` and files over the size limit are skipped and
 * counted. A source directory that cannot be read is reported, never silently left out.
 *
 * A page that names `people` and states neither `privacy` nor `departments` is read by team leads and up in the named
 * people's own departments (owner 12-04: 写到具体员工的页默认组长以上、限本部门), or by the owner and full administrators
 * alone when none of them is found; a source whose default is narrower than `leads`, or null, keeps its own rule.
 *
 * Owner pages are read by the owner and by the cloud Bots, which run under the owner's account. A page that repeats an
 * owner page for `COPY_CHARS` characters or more in a row (folded as shared-runs.mjs folds) is read only by those who may
 * read that owner page too, so a Bot's note that copies one is not passed on to others; each page lists them in `copies`.
 * Which way the text went is not known: an owner page that quotes a company page holds the company page as well.
 */
import {readdirSync,readFileSync,lstatSync,realpathSync,existsSync,openSync,closeSync,fstatSync,constants} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join,isAbsolute,posix,relative,resolve,dirname,basename,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {inDepartments,manages} from './access.mjs';
import {foldText,indexRuns,sharedRuns} from './shared-runs.mjs';

/** Every `privacy` word, from widest to narrowest; `private-local` is never shown. */
export const PRIVACY=Object.freeze(['company','leads','admins','owner','private-local']);
/** The words a page may be shown under. */
export const SHOWN_PRIVACY=Object.freeze(['company','leads','admins','owner']);
/** How each shown `privacy` word reads on a page and in an answer. */
export const PRIVACY_LABELS=Object.freeze({company:'全员可读',leads:'组长以上可读',admins:'管理员可读',owner:'只给主人'});
/** Characters in a row, folded, that make a page a copy of an owner page; the default of exam-audit's `--leak-chars`. */
export const COPY_CHARS=80;
/** Most sources the configuration file may list. */
export const SOURCES_MAX=10;
/** Largest page read, in bytes. */
export const PAGE_BYTES_MAX=256*1024;
/** Pages read from a source whose entry does not set `pages`. */
export const PAGES_DEFAULT=5000;
/** Most pages a source entry may set in `pages`. */
export const PAGES_LIMIT=50000;
/** Deepest directory read below a source. */
const DEPTH_MAX=8;
const SOURCE_ID=/^[a-z][a-z0-9-]{0,31}$/;
const CONTROL=/[\x00-\x1f\x7f]/;
/** Frontmatter fields that link a page to the company's records, each a list of at most `REFS_MAX` values. */
export const REF_FIELDS=Object.freeze(['scripts','shells','dramas','works','tasks','people','groups','bots']);
const REFS_MAX=50;
/** Pages returned by one listing call before `next` is needed. */
export const DOCS_PAGE=50;
/** Longest one `git` call reading a source's commits may take, in milliseconds. */
export const GIT_TIMEOUT_MS=10_000;
/** Most output one `git log` of a source may print, in bytes. */
export const GIT_BYTES_MAX=64*1024*1024;
const AUTHOR_MAX=40;

const fail=message=>{throw Error('Invalid knowledge sources: '+message);};

/**
 * Validate the sources file (`MUSE_CONSOLE_KNOWLEDGE_SOURCES`).
 * @param {unknown} value Parsed JSON: `{version:1,sources:[{id,title,path,default,skip?,pages?,skillDirectories?}]}`.
 * @returns {ReadonlyArray<Readonly<{id:string,title:string,path:string,default:string|null,skip:ReadonlyArray<string>,pages:number,skillDirectories?:ReadonlyArray<string>}>>} Sources
 *  in file order; `pages` is the most pages read from the source, `PAGES_DEFAULT` when the entry does not set it.
 */
export function parseKnowledgeSources(value){
 if(!value||typeof value!=='object'||value.version!==1||!Array.isArray(value.sources))fail('the file must be {"version":1,"sources":[…]}');
 if(value.sources.length>SOURCES_MAX)fail('at most '+SOURCES_MAX+' sources');
 const ids=new Set(),paths=new Set();
 return Object.freeze(value.sources.map(item=>{
  if(!item||typeof item!=='object')fail('each source must be an object');
  const {id,title,path,skip=[],pages=PAGES_DEFAULT,skillDirectories=[]}=item;
  if(typeof id!=='string'||!SOURCE_ID.test(id)||ids.has(id))fail('source id must be unique lowercase text');
  if(typeof title!=='string'||!title.trim()||title.length>20||CONTROL.test(title))fail('source '+id+' needs a title of at most 20 characters');
  if(typeof path!=='string'||!isAbsolute(path)||paths.has(path))fail('source '+id+' needs its own absolute path');
  if(!Object.hasOwn(item,'default')||(item.default!==null&&!SHOWN_PRIVACY.includes(item.default)))fail('source '+id+' default must be company, leads, admins, owner or null');
  if(!Array.isArray(skip)||skip.length>20||skip.some(name=>typeof name!=='string'||!name||name.includes('/')||name.startsWith('.')||CONTROL.test(name)))fail('source '+id+' skip must list top-level directory names');
  if(!Number.isSafeInteger(pages)||pages<1||pages>PAGES_LIMIT)fail('source '+id+' pages must be a whole number from 1 to '+PAGES_LIMIT);
  if(!Array.isArray(skillDirectories)||skillDirectories.length>20||new Set(skillDirectories).size!==skillDirectories.length
   ||skillDirectories.some(dir=>typeof dir!=='string'||dir.length>200||CONTROL.test(dir)||dir.includes('\\')
    ||dir.split('/').some(part=>!part||part.startsWith('.'))))fail('source '+id+' skillDirectories must list relative, visible directories');
  if(skillDirectories.length&&item.default!=='company')fail('source '+id+' skillDirectories require a company source');
  ids.add(id);paths.add(path);
  return Object.freeze({id,title:title.trim(),path,default:item.default,skip:Object.freeze([...skip]),pages,
   ...skillDirectories.length?{skillDirectories:Object.freeze([...skillDirectories])}:{}});
 }));
}

/**
 * Read the sources file named by the environment, or none.
 * @param {string|null} path Absolute path of the JSON file, or null when the variable is unset.
 * @returns {ReturnType<typeof parseKnowledgeSources>} Sources; empty when unset.
 */
export function loadKnowledgeSources(path){
 if(path===null)return Object.freeze([]);
 let value;
 try{value=JSON.parse(readFileSync(path,'utf8'));}catch{fail('MUSE_CONSOLE_KNOWLEDGE_SOURCES must be readable JSON');}
 return parseKnowledgeSources(value);
}

// A JSON value that does not parse is an unreadable frontmatter line, answered as undefined; any other error is real.
const parsedOrUndefined=value=>{try{return JSON.parse(value);}catch(error){if(error instanceof SyntaxError)return undefined;throw error;}};
const unquote=raw=>{
 const value=raw.trim();
 if(value.startsWith('"')){const parsed=parsedOrUndefined(value);return typeof parsed==='string'?parsed:undefined;}
 if(value.startsWith("'"))return value.length>1&&value.endsWith("'")?value.slice(1,-1).replaceAll("''","'"):undefined;
 return value;
};

function scalarOrList(raw){
 const value=raw.trim();
 if(!value.startsWith('['))return unquote(value);
 if(!value.endsWith(']'))return undefined;
 const parsed=parsedOrUndefined(value);
 if(Array.isArray(parsed)&&parsed.every(item=>typeof item==='string'||typeof item==='number'))return parsed.map(String);
 const inner=value.slice(1,-1).trim();
 if(!inner)return [];
 const items=inner.split(',').map(unquote);
 return items.every(item=>typeof item==='string')?items:undefined;
}

/**
 * Split a page into its frontmatter fields and body. The frontmatter is the plain subset of YAML the libraries write: one
 * `key: value` per line, a value being a quoted or bare string or a `[…]` list, or a key followed by `- item` lines.
 * @param {string} text Whole file.
 * @returns {{fields:Record<string,string|string[]>|null,body:string}} `fields` is `{}` without frontmatter and null when a
 *  frontmatter line cannot be read, so a caller deciding privacy can refuse the page.
 */
export function parseFrontmatter(text){
 const source=text.replace(/^﻿/,'');
 if(!/^---\r?\n/.test(source))return {fields:{},body:source};
 const lines=source.split(/\r?\n/);
 const end=lines.indexOf('---',1);
 if(end<0)return {fields:null,body:source};
 const fields={},body=lines.slice(end+1).join('\n');
 let list=null;
 for(const line of lines.slice(1,end)){
  if(!line.trim()||line.trimStart().startsWith('#'))continue;
  const item=/^\s+-\s+(.*)$/.exec(line);
  if(item){
   if(list===null)return {fields:null,body};
   const value=unquote(item[1]);
   if(typeof value!=='string')return {fields:null,body};
   fields[list].push(value);continue;
  }
  const pair=/^([A-Za-z_][A-Za-z0-9_-]{0,63}):(?:\s+(.*))?$/.exec(line);
  if(!pair||Object.hasOwn(fields,pair[1]))return {fields:null,body};
  if(pair[2]===undefined||!pair[2].trim()){fields[pair[1]]=[];list=pair[1];continue;}
  const value=scalarOrList(pair[2]);
  if(value===undefined)return {fields:null,body};
  fields[pair[1]]=value;list=null;
 }
 return {fields,body};
}

const listOf=value=>value===undefined?[]:Array.isArray(value)?value:[value];
const firstHeading=body=>/^#\s+(.+)$/m.exec(body)?.[1]?.trim()??null;

/**
 * Whether a viewer may read a page under its privacy and departments.
 * @param {{role:string,id:string}} scope Viewer scope (access.mjs `scopeOf`).
 * @param {{privacy:string,departments:ReadonlyArray<string>}} page Page.
 * @param {{members?:object[]}|null} org Organization copy, for department membership.
 * @returns {boolean} True when the viewer may read it.
 */
export function mayRead(scope,page,org){
 const level={company:true,leads:scope.role==='lead'||manages(scope),admins:manages(scope),owner:scope.role==='owner'}[page.privacy]===true;
 if(!level)return false;
 if(manages(scope))return true;
 if(page.peopleDefault){const departments=peopleDepartments(org,page.people);return departments.length>0&&inDepartments(org,scope.id,departments);}
 return page.departments.length===0||inDepartments(org,scope.id,page.departments);
}

/**
 * The departments people belong to directly: the last department of each of their paths in the organization copy.
 * @param {{members?:Array<{id:string,name?:string,departmentPaths?:Array<Array<{id:string,name:string}>>}>}|null} org Organization copy.
 * @param {ReadonlyArray<string>} people Account ids or full names.
 * @returns {string[]} Department ids; people not found add none.
 */
export function peopleDepartments(org,people){
 const wanted=new Set(people),out=new Set();
 for(const member of org?.members??[])if(wanted.has(member.id)||(member.name&&wanted.has(member.name)))
  for(const path of member.departmentPaths??[])if(path.length)out.add(path[path.length-1].id);
 return [...out];
}

/**
 * Who may read a page, as the web page and Muse say it.
 * @param {{privacy:string,departments:ReadonlyArray<string>,peopleDefault?:boolean}} page Shown page.
 * @returns {string} Label, with the departments it is narrowed to.
 */
export function readersOf(page){
 return PRIVACY_LABELS[page.privacy]+(page.peopleDefault?' · 限写到的人所在部门':page.departments.length?' · 限 '+page.departments.join('、'):'');
}

/**
 * Where a relative markdown link of a page points, or null for an external, absolute or escaping link.
 * @param {string} from Path of the page the link is in.
 * @param {string} target Link target as written.
 * @returns {string|null} Path in the same source.
 */
export function linkedPath(from,target){
 const bare=target.split('#')[0];
 if(!bare||/^[a-z][a-z0-9+.-]*:/i.test(bare)||bare.startsWith('/')||!bare.endsWith('.md'))return null;
 let decoded;
 try{decoded=decodeURIComponent(bare);}catch(error){if(error instanceof URIError)return null;throw error;}
 const path=posix.normalize(posix.join(posix.dirname(from),decoded));
 return path.startsWith('../')||path==='..'?null:path;
}

/**
 * The console id of one page: `doc-` and its source and path in base64url, so the knowledge route's pattern accepts it.
 * @param {string} source Source id.
 * @param {string} path Path below the source, with `/` between directories.
 * @returns {string} Page id.
 */
export const docId=(source,path)=>'doc-'+Buffer.from(source+':'+path,'utf8').toString('base64url');

/**
 * The source and path an id names, or null when it is not a page id this function would make.
 * @param {string} key Page id.
 * @returns {{source:string,path:string}|null} Source and path.
 */
export function docTarget(key){
 if(typeof key!=='string'||!/^doc-[A-Za-z0-9_-]{4,540}$/.test(key))return null;
 const text=Buffer.from(key.slice(4),'base64url').toString('utf8'),cut=text.indexOf(':');
 if(cut<1)return null;
 const source=text.slice(0,cut),path=text.slice(cut+1);
 return SOURCE_ID.test(source)&&path&&docId(source,path)===key?{source,path}:null;
}

const fileState=stat=>[stat.dev,stat.ino,stat.mode,stat.uid,stat.gid,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
const READ_FAILURES=new Set(['ENOENT','EACCES','EPERM','ENOTDIR','ELOOP','EAGAIN']);
function fileStateAt(path){
 try{return fileState(lstatSync(path));}
 catch(error){if(READ_FAILURES.has(error?.code))return null;throw error;}
}
/**
 * Keep ordinary sources disjoint from the version store. The terminal directory may not
 * exist yet during startup, so resolve its nearest existing ancestor and recheck on use.
 * @param {object} source Index source with an optional operator-only release boundary.
 * @returns {boolean} True when the source cannot enumerate the release tree or any part of it.
 */
export function separateSource(source){
 if(!source.excludedStore)return true;
 const unavailable=[];
 let probe=resolve(source.path);
 for(;;){
  try{
   const path=join(realpathSync(probe),...unavailable);
   const outside=(a,b)=>{
    const rel=relative(a,b);
    return rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel);
   };
   return outside(path,source.excludedStore)&&outside(source.excludedStore,path);
  }catch(error){
   if(error?.code!=='ENOENT'||dirname(probe)===probe)return false;
   unavailable.unshift(basename(probe));probe=dirname(probe);
  }
 }
}

const sourceState=source=>['','.git','.projection.json',...source.hashes?['../manifest.json']:[]].map(path=>fileStateAt(join(source.path,path))).join('|');

function readSource(source,{maxBytes}){
 const pages=[],stamps=new Map(),skipped={hidden:0,link:0,other:0,large:0,unreadable:0,more:0};
 const walk=(dir,rel,depth)=>{
  const directory=lstatSync(dir);
  if(!directory.isDirectory())return false;
  stamps.set(rel,fileState(directory));
  for(const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
   if(entry.name.startsWith('.')){skipped.hidden++;continue;}
   if(CONTROL.test(entry.name)){skipped.other++;continue;}
   const path=rel?rel+'/'+entry.name:entry.name;
   if(entry.isSymbolicLink()){skipped.link++;continue;}
   if(entry.isDirectory()){
    if(depth===0&&source.skip.includes(entry.name))continue;
    if(depth<DEPTH_MAX){if(!walk(join(dir,entry.name),path,depth+1))return false;}else skipped.other++;
    continue;
   }
   if(!entry.isFile()||!entry.name.endsWith('.md')){skipped.other++;continue;}
   if(pages.length>=source.pages){skipped.more++;continue;}
   const file=join(dir,entry.name);
   let bytes;
   try{
    const stat=lstatSync(file);
    stamps.set(path,fileState(stat));
    if(!stat.isFile()||source.hashes&&stat.nlink!==1){skipped.link++;continue;}
    if(stat.size>maxBytes){skipped.large++;continue;}
    const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
    try{
     if(fileState(fstatSync(fd))!==fileState(stat)){skipped.unreadable++;continue;}
     bytes=readFileSync(fd);
     if(fileState(fstatSync(fd))!==fileState(stat)||fileStateAt(file)!==fileState(stat)){skipped.unreadable++;continue;}
    }finally{closeSync(fd);}
   }catch(error){
    // A file removed or made unreadable between listing and reading: counted, and the rest of the source is still read.
    if(READ_FAILURES.has(error?.code)){skipped.unreadable++;continue;}
    throw error;
   }
   pages.push(pageOf(source,path,bytes));
  }
  return true;
 };
 if(source.hashes){
  const control=join(source.path,'..','manifest.json'),stat=lstatSync(control);
  if(!stat.isFile()||stat.nlink!==1||stat.size>1024*1024
   ||createHash('sha256').update(readFileSync(control)).digest('hex')!==source.manifestHash)return {error:'RELEASE_MISMATCH'};
 }
 if(!walk(source.path,'',0))return {error:'ENOTDIR'};
 // Immutable releases are all-or-nothing, including files not named in the search.
 if(source.hashes&&(pages.length!==source.hashes.size||Object.values(skipped).some(Boolean)
   ||pages.some(p=>p.privacy!=='company'||p.departments.length||p.sha256!==source.hashes.get(p.path)
    ||p.path.endsWith('/SKILL.md')&&p.skill!==p.path.split('/')[1])))return {error:'RELEASE_MISMATCH'};
 return {pages,skipped,stamps};
}

function changedPaths(source,entry,path){
 const paths=path===undefined?entry.stamps.keys():[path,...path.split('/').slice(0,-1).map((_,index)=>path.split('/').slice(0,index+1).join('/'))];
 for(const key of paths)if(entry.stamps.has(key)&&fileStateAt(join(source.path,key))!==entry.stamps.get(key))return true;
 return false;
}

function pageOf(source,path,bytes){
 const text=bytes.toString('utf8'),{fields,body}=parseFrontmatter(text);
 const sha256=createHash('sha256').update(bytes).digest('hex');
 const base={source:source.id,path,id:docId(source.id,path),sha256,bytes:bytes.length,body};
 const noRefs=Object.fromEntries(REF_FIELDS.map(key=>[key,[]]));
 if(fields===null)return {...base,title:posix.basename(path,'.md'),summary:null,updated:null,author:null,privacy:null,departments:[],peopleDefault:false,...noRefs,refused:'frontmatter'};
 const stated=typeof fields.privacy==='string'?fields.privacy:null;
 const people=listOf(fields.people).map(value=>String(value).trim()).filter(Boolean);
 // A page about named people takes `leads` in their departments instead of a wider source default.
 const peopleDefault=stated===null&&fields.departments===undefined&&people.length>0&&(source.default==='company'||source.default==='leads');
 const privacy=peopleDefault?'leads':stated??source.default;
 const refused=fields.privacy!==undefined&&typeof fields.privacy!=='string'?'privacy':
  privacy===null?'no_privacy':!PRIVACY.includes(privacy)?'privacy':privacy==='private-local'?'private':null;
 const title=typeof fields.title==='string'&&fields.title.trim()?fields.title.trim():firstHeading(body)??posix.basename(path,'.md');
 const summary=typeof fields.summary==='string'?fields.summary.slice(0,400):null;
 const skill=fields.privacy==='company'&&listOf(fields.departments).length===0&&summary?.trim()
  &&typeof fields.skill==='string'&&fields.skill.length<=200&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fields.skill)
  &&(source.skillDirectories??[]).some(dir=>path.startsWith(dir+'/'))?fields.skill:null;
 return {...base,title:title.slice(0,200),summary,...skill===null?{}:{skill},
  updated:typeof fields.updated==='string'?fields.updated.slice(0,40):null,author:typeof fields.author==='string'&&fields.author.trim()?fields.author.trim().slice(0,AUTHOR_MAX):null,
  privacy:refused?null:privacy,
  departments:listOf(fields.departments).map(String).slice(0,20),peopleDefault,
  ...Object.fromEntries(REF_FIELDS.map(key=>[key,listOf(fields[key]).map(value=>String(value).trim()).filter(Boolean).slice(0,REFS_MAX)])),refused};
}

/**
 * The projection manifest a source carries when it was written by knowledge-project.mjs.
 * @param {string} root Source directory.
 * @returns {{generatedAt:number|null,fromCommit:string|null,pages:number}|null} Manifest summary, or null without one.
 */
function manifestOf(root){
 const file=join(root,'.projection.json');
 if(!existsSync(file))return null;
 try{
  const value=JSON.parse(readFileSync(file,'utf8'));
  return {generatedAt:Number.isSafeInteger(value?.generated_at)?value.generated_at:null,fromCommit:typeof value?.from_commit==='string'?value.from_commit.slice(0,64):null,
   pages:Array.isArray(value?.pages)?value.pages.length:0};
 }catch(error){if(error instanceof SyntaxError)return {generatedAt:null,fromCommit:null,pages:0};throw error;}
}

/**
 * Run git in a source directory. The call changes no git configuration and trusts no directory git itself would refuse,
 * so a working tree owned by another user than the console's fails instead of being read.
 * @param {string} root Source directory, the top of a git working tree.
 * @param {string[]} args Git arguments.
 * @returns {string} Standard output; a non-zero exit, a missing `git`, a timeout or too much output throws the
 *  `execFileSync` error, which carries `status`.
 */
export const runGit=(root,args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',timeout:GIT_TIMEOUT_MS,maxBuffer:GIT_BYTES_MAX,stdio:['ignore','pipe','pipe']});

/** Arguments of the `git log` that `lastAuthors` reads: every commit reachable from HEAD, newest first, with its markdown files. */
export const AUTHOR_LOG=Object.freeze(['log','--no-renames','--format=%x1e%an','--name-only','-z','HEAD','--','*.md']);

/**
 * The author of the newest commit that touched each path.
 * @param {string} log Output of `git` with `AUTHOR_LOG`: per commit, a record separator and the author name, then the files
 *  it touched, every field ending in NUL.
 * @returns {Map<string,string>} Author name, trimmed and cut to the length a frontmatter `author` keeps, by path below the
 *  working tree; a path whose newest commit has a blank author is left out.
 */
export function lastAuthors(log){
 const out=new Map(),seen=new Set();
 let author=null;
 for(const field of log.split('\0')){
  if(field.startsWith('\x1e')){author=field.slice(1).trim().slice(0,AUTHOR_MAX)||null;continue;}
  const path=field.startsWith('\n')?field.slice(1):field;
  if(!path||seen.has(path))continue;
  seen.add(path);
  if(author!==null)out.set(path,author);
 }
 return out;
}

/**
 * The owner pages each page repeats.
 * @param {ReadonlyArray<{id:string,privacy:string|null,body:string}>} pages Shown pages of every source.
 * @param {number} [min] Shortest run, folded, that counts.
 * @returns {Map<string,string[]>} Ids of the other `owner` pages a page shares a run of `min` or more with, by page id; only
 *  pages that share one are listed.
 */
export function ownerCopies(pages,min=COPY_CHARS){
 const owned=pages.filter(page=>page.privacy==='owner'),out=new Map();
 if(!owned.length)return out;
 const index=indexRuns(owned.map(page=>({id:page.id,text:foldText(page.body)})));
 for(const page of pages){
  const from=[];
  for(const [item,length] of sharedRuns(foldText(page.body),index))if(length>=min&&index.items[item].id!==page.id)from.push(index.items[item].id);
  if(from.length)out.set(page.id,from.sort());
 }
 return out;
}

/**
 * Parsed pages remain cached for `ttlMs`. Each operation checks source publication metadata; page reads also check that
 * page and its indexed parents, and listings check indexed file metadata. Changes reload only the affected source;
 * unchanged page reads do not enumerate it. An unrelated unpublished in-place edit is found by listing or TTL refresh.
 * Each page carries `copies`. In a source whose
 * directory holds `.git`, a page whose frontmatter names no `author` takes the author of the newest commit that touched it
 * (`lastAuthors`), read again only when the source's HEAD moved. When git fails there (missing, refusing a tree owned by
 * another user, timing out), the pages are still shown without commit authors and one `knowledge_authors_failed` warning
 * is logged until a read succeeds again.
 * @param {{sources:ReturnType<typeof parseKnowledgeSources>,now?:()=>number,ttlMs?:number,maxBytes?:number,git?:typeof runGit}} options Sources
 *  (each with its own page limit), the size limit and the git runner.
 * @returns {{sources:Function,pages:Function,page:Function,status:Function,version:Function}} Store.
 */
export function createKnowledgePages({sources,now=Date.now,ttlMs=60_000,maxBytes=PAGE_BYTES_MAX,git=runGit}){
 const byId=new Map(sources.map(source=>[source.id,source]));
 let cached=null,copies={print:null,value:new Map()};
 // The copy check runs again only when a shown page's content or privacy changed.
 const copiesOf=shown=>{
  const print=createHash('sha256').update(shown.map(page=>page.id+' '+page.sha256+' '+page.privacy).join('\n')).digest('hex');
  if(print!==copies.print)copies={print,value:ownerCopies(shown)};
  return copies.value;
 };
 // Commit authors by source id: the HEAD they were read at ('' before the first commit, null after git failed).
 const commits=new Map();
 const authorsOf=source=>{
  if(!existsSync(join(source.path,'.git'))){commits.delete(source.id);return null;}
  const known=commits.get(source.id);
  try{
   let head='';
   // `rev-parse --verify -q` exits 1 when the tree has no commit yet; any other exit is a failure.
   try{head=git(source.path,['rev-parse','--verify','-q','HEAD']).trim();}catch(error){if(error?.status!==1)throw error;}
   if(known?.head===head)return known.authors;
   const authors=head?lastAuthors(git(source.path,AUTHOR_LOG)):new Map();
   commits.set(source.id,{head,authors});
   return authors;
  }catch(error){
   // Only a git call's own outcome is contained here: execFileSync errors carry `status`, other errors are bugs.
   if(!Object.hasOwn(error??{},'status'))throw error;
   if(known?.head!==null)console.warn(JSON.stringify({level:'warn',code:'knowledge_authors_failed',source:source.id,
    reason:String(error.code??'exit '+error.status).slice(0,40),detail:String(error.stderr??'').trim().split('\n')[0].slice(0,160)}));
   commits.set(source.id,{head:null,authors:null});
   return null;
  }
 };
 const readable=(state,scope,org,page)=>page.privacy!==null&&mayRead(scope,page,org)&&page.copies.every(id=>{const from=state.byId.get(id);return from!==undefined&&mayRead(scope,from,org);});
 const read=({listing=false,target}={})=>{
  const value=new Map();
  let refreshed=cached===null;
  for(const source of sources){
   const previous=cached?.entries.get(source.id),allowed=separateSource(source),signal=allowed?sourceState(source):'reserved';
   const unavailable=error=>({source,pages:[],byPath:new Map(),skipped:null,stamps:new Map(),manifest:null,error,signal,at:now()});
   if(allowed&&previous&&now()-previous.at<ttlMs&&previous.signal===signal
     &&(!listing&&!source.hashes||!changedPaths(source,previous))
     &&(target?.source!==source.id||!changedPaths(source,previous,target.path))){value.set(source.id,previous);continue;}
   refreshed=true;
   try{
    const loaded=allowed?readSource(source,{maxBytes}):{error:'RESERVED'};
    if(loaded.error)value.set(source.id,unavailable(loaded.error));
    else{
     const {pages,skipped,stamps}=loaded,authors=authorsOf(source),manifest=manifestOf(source.path);
     if(!separateSource(source)||sourceState(source)!==signal)value.set(source.id,unavailable('EAGAIN'));
     else{
      if(authors)for(const page of pages)page.author??=authors.get(page.path)??null;
      value.set(source.id,{source,pages,byPath:new Map(pages.map(page=>[page.path,page])),skipped,stamps,manifest,error:null,signal,at:now()});
     }
    }
   }catch(error){
    // The whole directory is missing or unreadable (the copy has not run yet, or permissions changed): reported per source.
    if(!READ_FAILURES.has(error?.code))throw error;
    value.set(source.id,unavailable(error.code));
   }
   const next=value.get(source.id),priorOwners=[...(previous?.guardPages??[]),...(previous?.pages??[]).filter(page=>page.privacy==='owner')];
   next.guardPages=[...new Map(priorOwners.filter(page=>{
    const current=next.byPath.get(page.path);
    return !current||current.privacy!=='owner'&&(current.privacy!=='company'||current.departments.length>0||current.peopleDefault);
   }).map(page=>[page.id,page])).values()];
  }
  if(!refreshed)return cached;
  // An unavailable original never widens access to its previously restricted copies.
  const guards=[...value.values()].flatMap(entry=>entry.guardPages??[]),all=[...value.values()].flatMap(entry=>entry.pages),found=copiesOf([...all,...guards].filter(page=>page.privacy!==null));
  for(const page of all)page.copies=found.get(page.id)??[];
  const version=createHash('sha256').update(copies.print+'\n'+sources.map(source=>commits.get(source.id)?.head??'').join('\n')).digest('hex');
  cached={entries:value,byId:new Map([...guards,...all].map(page=>[page.id,page])),version};
  return cached;
 };
 return {
  /** @returns {ReadonlyArray<object>} The configured sources. */
  sources:()=>sources,
  /**
   * Evaluate archived company pages against the live owner's copy index, including
   * guards for previously seen private originals that have since disappeared.
   * @param {object[]} candidates Pages from a retained release.
   * @returns {Set<string>} Page ids that cannot be returned to a company-wide reader.
   */
  restrictedCopies(candidates){
   const entries=read({listing:true}).entries;
   const owners=[...entries.values()].flatMap(entry=>[...entry.guardPages??[],...entry.pages.filter(p=>p.privacy==='owner')]);
   const matches=ownerCopies([...owners,...candidates]);
   return new Set(candidates.filter(p=>matches.has(p.id)).map(p=>p.id));
  },
  /**
   * Pages a viewer may read, in source order and then by path.
   * @param {{scope:object,org:object|null,source?:string}} viewer Scope, organization copy and an optional source id.
   * @returns {object[]} Pages.
   */
  pages({scope,org,source}){
   const state=read({listing:true}),out=[];
   for(const [id,entry] of state.entries)if(source===undefined||source===id)
    for(const page of entry.pages)if(readable(state,scope,org,page))out.push(page);
   return out;
  },
  /**
   * One page a viewer may read, or null when it does not exist or the viewer may not read it, so a hidden page and a
   * missing one answer alike.
   * @param {{scope:object,org:object|null}} viewer Scope and organization copy.
   * @param {string} source Source id.
   * @param {string} path Path below the source.
   * @returns {object|null} Page.
   */
  page({scope,org},source,path){
   if(!byId.has(source))return null;
   const state=read({target:{source,path}}),page=state.entries.get(source)?.byPath.get(path);
   return page&&readable(state,scope,org,page)?page:null;
  },
  /**
   * Each source's state; `copied` counts its pages that repeat an owner page.
   * @returns {Array<{id:string,title:string,error:string|null,pages:number,refused:number,copied:number,manifest:object|null}>} States.
   */
  status(){
   return [...read().entries.values()].map(({source,pages,error,manifest})=>({id:source.id,title:source.title,error,pages:pages.filter(page=>page.privacy!==null).length,
    refused:pages.filter(page=>page.privacy===null).length,copied:pages.filter(page=>page.privacy!==null&&page.copies.length).length,manifest}));
  },
  /**
   * A fingerprint of every shown page's id, content and privacy and of each git source's HEAD, as of the last read.
   * @returns {string} Fingerprint; it changes when a shown page arrives, leaves, or changes its text or privacy, and when a
   *  git source gets a commit, which may change a page's commit author.
   */
  version(){return read().version;},
 };
}
