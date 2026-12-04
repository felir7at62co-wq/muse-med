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
 * `knowledge.links` turn them into edges. A page without `privacy` takes its source's `default`; a source whose default is null
 * (the owner's projection) shows only pages that say it themselves. A page whose frontmatter cannot be read, or whose
 * `privacy` is a word not listed here, is never shown.
 *
 * Hidden files and directories, symbolic links, files that are not `.md` and files over the size limit are skipped and
 * counted. A source directory that cannot be read is reported, never silently left out.
 */
import {readdirSync,readFileSync,lstatSync,existsSync} from 'node:fs';
import {join,isAbsolute,posix} from 'node:path';
import {createHash} from 'node:crypto';
import {inDepartments,manages} from './access.mjs';

/** Every `privacy` word, from widest to narrowest; `private-local` is never shown. */
export const PRIVACY=Object.freeze(['company','leads','admins','owner','private-local']);
/** The words a page may be shown under. */
export const SHOWN_PRIVACY=Object.freeze(['company','leads','admins','owner']);
/** Most sources the configuration file may list. */
export const SOURCES_MAX=10;
/** Largest page read, in bytes. */
export const PAGE_BYTES_MAX=256*1024;
/** Most pages read from one source. */
export const PAGES_MAX=5000;
/** Deepest directory read below a source. */
const DEPTH_MAX=8;
const SOURCE_ID=/^[a-z][a-z0-9-]{0,31}$/;
const CONTROL=/[\x00-\x1f\x7f]/;
/** Frontmatter fields that link a page to the company's records, each a list of at most `REFS_MAX` values. */
export const REF_FIELDS=Object.freeze(['scripts','shells','dramas','works','tasks','people','groups','bots']);
const REFS_MAX=50;
/** Pages returned by one listing call before `next` is needed. */
export const DOCS_PAGE=50;

const fail=message=>{throw Error('Invalid knowledge sources: '+message);};

/**
 * Validate the sources file (`MUSE_CONSOLE_KNOWLEDGE_SOURCES`).
 * @param {unknown} value Parsed JSON: `{version:1,sources:[{id,title,path,default,skip?}]}`.
 * @returns {ReadonlyArray<Readonly<{id:string,title:string,path:string,default:string|null,skip:ReadonlyArray<string>}>>} Sources in file order.
 */
export function parseKnowledgeSources(value){
 if(!value||typeof value!=='object'||value.version!==1||!Array.isArray(value.sources))fail('the file must be {"version":1,"sources":[…]}');
 if(value.sources.length>SOURCES_MAX)fail('at most '+SOURCES_MAX+' sources');
 const ids=new Set(),paths=new Set();
 return Object.freeze(value.sources.map(item=>{
  if(!item||typeof item!=='object')fail('each source must be an object');
  const {id,title,path,skip=[]}=item;
  if(typeof id!=='string'||!SOURCE_ID.test(id)||ids.has(id))fail('source id must be unique lowercase text');
  if(typeof title!=='string'||!title.trim()||title.length>20||CONTROL.test(title))fail('source '+id+' needs a title of at most 20 characters');
  if(typeof path!=='string'||!isAbsolute(path)||paths.has(path))fail('source '+id+' needs its own absolute path');
  if(!Object.hasOwn(item,'default')||(item.default!==null&&!SHOWN_PRIVACY.includes(item.default)))fail('source '+id+' default must be company, leads, admins, owner or null');
  if(!Array.isArray(skip)||skip.length>20||skip.some(name=>typeof name!=='string'||!name||name.includes('/')||name.startsWith('.')||CONTROL.test(name)))fail('source '+id+' skip must list top-level directory names');
  ids.add(id);paths.add(path);
  return Object.freeze({id,title:title.trim(),path,default:item.default,skip:Object.freeze([...skip])});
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
 return page.departments.length===0||manages(scope)||inDepartments(org,scope.id,page.departments);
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

function readSource(source,{maxBytes,maxPages}){
 const pages=[],skipped={hidden:0,link:0,other:0,large:0,unreadable:0,more:0};
 const walk=(dir,rel,depth)=>{
  for(const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
   if(entry.name.startsWith('.')){skipped.hidden++;continue;}
   if(CONTROL.test(entry.name)){skipped.other++;continue;}
   const path=rel?rel+'/'+entry.name:entry.name;
   if(entry.isSymbolicLink()){skipped.link++;continue;}
   if(entry.isDirectory()){
    if(depth===0&&source.skip.includes(entry.name))continue;
    if(depth<DEPTH_MAX)walk(join(dir,entry.name),path,depth+1);else skipped.other++;
    continue;
   }
   if(!entry.isFile()||!entry.name.endsWith('.md')){skipped.other++;continue;}
   if(pages.length>=maxPages){skipped.more++;continue;}
   const file=join(dir,entry.name);
   let bytes;
   try{
    const stat=lstatSync(file);
    if(stat.size>maxBytes){skipped.large++;continue;}
    bytes=readFileSync(file);
   }catch(error){
    // A file removed or made unreadable between listing and reading: counted, and the rest of the source is still read.
    if(['ENOENT','EACCES','EPERM'].includes(error?.code)){skipped.unreadable++;continue;}
    throw error;
   }
   pages.push(pageOf(source,path,bytes));
  }
 };
 walk(source.path,'',0);
 return {pages,skipped};
}

function pageOf(source,path,bytes){
 const text=bytes.toString('utf8'),{fields,body}=parseFrontmatter(text);
 const sha256=createHash('sha256').update(bytes).digest('hex');
 const base={source:source.id,path,id:docId(source.id,path),sha256,bytes:bytes.length,body};
 const noRefs=Object.fromEntries(REF_FIELDS.map(key=>[key,[]]));
 if(fields===null)return {...base,title:posix.basename(path,'.md'),summary:null,updated:null,privacy:null,departments:[],...noRefs,refused:'frontmatter'};
 const stated=typeof fields.privacy==='string'?fields.privacy:null;
 const privacy=stated??source.default;
 const refused=fields.privacy!==undefined&&typeof fields.privacy!=='string'?'privacy':
  privacy===null?'no_privacy':!PRIVACY.includes(privacy)?'privacy':privacy==='private-local'?'private':null;
 const title=typeof fields.title==='string'&&fields.title.trim()?fields.title.trim():firstHeading(body)??posix.basename(path,'.md');
 return {...base,title:title.slice(0,200),summary:typeof fields.summary==='string'?fields.summary.slice(0,400):null,
  updated:typeof fields.updated==='string'?fields.updated.slice(0,40):null,privacy:refused?null:privacy,
  departments:listOf(fields.departments).map(String).slice(0,20),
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
 * Pages of every configured source, read again at most once per `ttlMs`.
 * @param {{sources:ReturnType<typeof parseKnowledgeSources>,now?:()=>number,ttlMs?:number,maxBytes?:number,maxPages?:number}} options Sources and limits.
 * @returns {{sources:Function,pages:Function,page:Function,status:Function}} Store.
 */
export function createKnowledgePages({sources,now=Date.now,ttlMs=60_000,maxBytes=PAGE_BYTES_MAX,maxPages=PAGES_MAX}){
 const byId=new Map(sources.map(source=>[source.id,source]));
 let cache={at:-Infinity,value:null};
 const read=()=>{
  if(cache.value&&now()-cache.at<ttlMs)return cache.value;
  const value=new Map();
  for(const source of sources){
   try{
    const {pages,skipped}=readSource(source,{maxBytes,maxPages});
    value.set(source.id,{source,pages,byPath:new Map(pages.map(page=>[page.path,page])),skipped,manifest:manifestOf(source.path),error:null});
   }catch(error){
    // The whole directory is missing or unreadable (the copy has not run yet, or permissions changed): reported per source.
    if(!['ENOENT','EACCES','EPERM','ENOTDIR'].includes(error?.code))throw error;
    value.set(source.id,{source,pages:[],byPath:new Map(),skipped:null,manifest:null,error:error.code});
   }
  }
  cache={at:now(),value};
  return value;
 };
 return {
  /** @returns {ReadonlyArray<object>} The configured sources. */
  sources:()=>sources,
  /**
   * Pages a viewer may read, in source order and then by path.
   * @param {{scope:object,org:object|null,source?:string}} viewer Scope, organization copy and an optional source id.
   * @returns {object[]} Pages.
   */
  pages({scope,org,source}){
   const out=[];
   for(const [id,entry] of read())if(source===undefined||source===id)
    for(const page of entry.pages)if(page.privacy!==null&&mayRead(scope,page,org))out.push(page);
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
   const page=read().get(source)?.byPath.get(path);
   return page&&page.privacy!==null&&mayRead(scope,page,org)?page:null;
  },
  /** @returns {Array<{id:string,title:string,error:string|null,pages:number,refused:number,manifest:object|null}>} Each source's state. */
  status(){
   return [...read().values()].map(({source,pages,error,manifest})=>({id:source.id,title:source.title,error,pages:pages.filter(page=>page.privacy!==null).length,
    refused:pages.filter(page=>page.privacy===null).length,manifest}));
  },
 };
}
