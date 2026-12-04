#!/usr/bin/env node
/**
 * The owner's projection: the pages of the owner's own knowledge library that may leave the owner's Mac, with nothing
 * else (owner 12-03: 「企业知识库完全按照权限向员工开放」; each page's `privacy` decides). It runs on the Mac, reads the
 * library and never changes it; without `--to` it only says which pages would go and why the others stay.
 *
 *   node knowledge-project.mjs --from <library> [--to <projection>] [--commit <sha>]
 *
 * A page goes only when all of these hold:
 * - it is a `.md` file, not hidden, not a symbolic link, at most 256 KB, and not under `raw/`, `meta/`, `scripts/` or
 *   `企业/`, nor the root `log.md`: originals, machine files, the log and what came back from the server never go;
 * - its frontmatter can be read and its `privacy` is `company`, `leads`, `admins` or `owner` (owner 12-04: owner pages go
 *   too; on the server the owner and the cloud Bots, which run under the owner's account, read them, and knowledge-pages.mjs
 *   holds a page that copies one from everyone else). A page without `privacy` or with `private-local` stays; any other
 *   word stays too and is listed as a problem.
 * The projected page keeps only `title`, `type`, `summary`, `updated`, `author`, `knowledge_as_of`, `privacy`, `departments`
 * and the record references (knowledge-pages.mjs `REF_FIELDS`) from its frontmatter, and a link to a page that stays becomes its words.
 *
 * `--to` names a directory that is absent, empty, or an earlier projection (it holds `.projection.json`); anything else is
 * refused. The new projection is written beside it and swapped in, so a page that stopped qualifying disappears from the
 * copy. Output lists paths and counts, never page text.
 */
import {readdirSync,readFileSync,lstatSync,existsSync,mkdirSync,writeFileSync,renameSync,rmSync,realpathSync} from 'node:fs';
import {join,resolve,dirname,basename,relative,isAbsolute} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {parseFrontmatter,linkedPath,PRIVACY,PAGE_BYTES_MAX,PAGES_DEFAULT,REF_FIELDS} from './knowledge-pages.mjs';

/** Top-level directories that never leave the library. */
export const NEVER_DIRS=Object.freeze(['raw','meta','scripts','企业']);
/** Root files that never leave the library. */
export const NEVER_FILES=Object.freeze(['log.md']);
/** Frontmatter fields a projected page keeps. */
export const KEPT_FIELDS=Object.freeze(['title','type','summary','updated','author','knowledge_as_of','privacy','departments',...REF_FIELDS]);
/** The `privacy` words that let a page leave the owner's Mac. */
export const PROJECTED_PRIVACY=Object.freeze(['company','leads','admins','owner']);
/** The manifest an earlier projection carries. */
export const MANIFEST='.projection.json';
const DEPTH_MAX=8;

/**
 * Decide every file of a library.
 * @param {string} from Library root.
 * @returns {{pages:Array<{path:string,privacy:string,text:string}>,withheld:Record<string,number>,problems:Array<{path:string,problem:string}>}}
 *  Pages that go with their projected text, how many files stay for each reason, and pages whose markings need fixing.
 */
export function decideLibrary(from){
 const chosen=[],withheld={excluded:0,hidden:0,link:0,other:0,large:0,frontmatter:0,private:0,unknown:0,more:0},problems=[];
 const walk=(dir,rel,depth)=>{
  for(const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
   const path=rel?rel+'/'+entry.name:entry.name;
   if(entry.name.startsWith('.')){withheld.hidden++;continue;}
   if(entry.isSymbolicLink()){withheld.link++;continue;}
   if(entry.isDirectory()){
    if(depth===0&&NEVER_DIRS.includes(entry.name)){withheld.excluded++;continue;}
    if(depth<DEPTH_MAX)walk(join(dir,entry.name),path,depth+1);else withheld.other++;
    continue;
   }
   if(!entry.isFile()||!entry.name.endsWith('.md')){withheld.other++;continue;}
   if(depth===0&&NEVER_FILES.includes(entry.name)){withheld.excluded++;continue;}
   const file=join(dir,entry.name);
   if(lstatSync(file).size>PAGE_BYTES_MAX){withheld.large++;continue;}
   const {fields,body}=parseFrontmatter(readFileSync(file,'utf8'));
   if(fields===null){withheld.frontmatter++;problems.push({path,problem:'frontmatter 读不出来'});continue;}
   const privacy=fields.privacy;
   if(privacy!==undefined&&(typeof privacy!=='string'||!PRIVACY.includes(privacy))){withheld.unknown++;problems.push({path,problem:'privacy 不认识：'+String(privacy).slice(0,40)});continue;}
   if(!PROJECTED_PRIVACY.includes(privacy)){withheld.private++;continue;}
   if(chosen.length>=PAGES_DEFAULT){withheld.more++;continue;}
   chosen.push({path,privacy,fields,body});
  }
 };
 walk(from,'',0);
 const going=new Set(chosen.map(page=>page.path));
 const pages=chosen.map(({path,privacy,fields,body})=>({path,privacy,text:projectedText(path,fields,body,going)}));
 return {pages,withheld,problems};
}

const yamlValue=value=>Array.isArray(value)?JSON.stringify(value.map(String)):JSON.stringify(String(value));

function projectedText(path,fields,body,going){
 const head=KEPT_FIELDS.filter(key=>Object.hasOwn(fields,key)).map(key=>key+': '+yamlValue(fields[key]));
 // A link to a page that stays keeps its words and loses its target, so neither the address nor a broken link remains.
 const text=body.replace(/\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/g,(whole,words,target)=>{
  if(/^https?:\/\//i.test(target))return whole;
  const linked=linkedPath(path,target);
  return linked&&going.has(linked)?whole:words;
 });
 return '---\n'+head.join('\n')+'\n---\n'+text.replace(/^\n+/,'\n');
}

const inside=(parent,child)=>{const rel=relative(parent,child);return rel===''||(!rel.startsWith('..')&&!isAbsolute(rel));};

/**
 * Write a projection, replacing an earlier one.
 * @param {{from:string,to:string,commit?:string|null,now?:number}} options Library root, projection directory, the library's
 *  commit the projection was made from, and the time.
 * @returns {{written:number,removed:number,manifest:object}} How many pages the new copy holds, how many the earlier copy
 *  had that are gone, and the manifest written.
 */
export function writeProjection({from,to,commit=null,now=Date.now()}){
 const root=realpathSync(from),target=resolve(to);
 const real=existsSync(target)?realpathSync(target):resolve(realpathSync(dirname(target)),basename(target));
 if(inside(root,real)||inside(real,root))throw Error('--to 不能在知识库里面，也不能包含知识库。');
 let before=null;
 if(existsSync(real)){
  if(!lstatSync(real).isDirectory())throw Error('--to 已经存在，而且不是目录。');
  const names=readdirSync(real);
  if(names.length&&!names.includes(MANIFEST))throw Error('--to 里已经有别的文件；只接受空目录或以前的投影。');
  if(names.includes(MANIFEST))before=JSON.parse(readFileSync(join(real,MANIFEST),'utf8'));
 }
 if(commit!==null&&!/^[0-9a-f]{7,64}$/.test(commit))throw Error('--commit 要写提交号。');
 const {pages,withheld,problems}=decideLibrary(root);
 const temporary=join(dirname(real),'.'+basename(real)+'.new-'+randomBytes(6).toString('hex'));
 mkdirSync(temporary,{mode:0o750});
 try{
  for(const page of pages){
   const file=join(temporary,...page.path.split('/'));
   mkdirSync(dirname(file),{recursive:true,mode:0o750});
   writeFileSync(file,page.text,{mode:0o640,flag:'wx'});
  }
  const manifest={version:1,generated_at:now,from_commit:commit,pages:pages.map(page=>({path:page.path,privacy:page.privacy,
   sha256:createHash('sha256').update(page.text).digest('hex'),bytes:Buffer.byteLength(page.text)})),withheld,problems:problems.length};
  writeFileSync(join(temporary,MANIFEST),JSON.stringify(manifest,null,1)+'\n',{mode:0o640,flag:'wx'});
  const old=existsSync(real)?join(dirname(real),'.'+basename(real)+'.old-'+randomBytes(6).toString('hex')):null;
  if(old)renameSync(real,old);
  renameSync(temporary,real);
  if(old)rmSync(old,{recursive:true,force:true});
  const kept=new Set(pages.map(page=>page.path));
  return {written:pages.length,removed:(before?.pages??[]).filter(page=>!kept.has(page?.path)).length,manifest};
 }catch(error){
  rmSync(temporary,{recursive:true,force:true});
  throw error;
 }
}

/**
 * What a dry run reports: paths and counts only.
 * @param {ReturnType<typeof decideLibrary>} decision Decision for every file.
 * @returns {object} Report.
 */
export const dryReport=({pages,withheld,problems})=>({going:pages.map(({path,privacy})=>({path,privacy})),withheld,problems});

function argsOf(argv){
 const out={from:null,to:null,commit:null};
 for(let index=0;index<argv.length;index+=2){
  const key=argv[index],value=argv[index+1];
  if(!['--from','--to','--commit'].includes(key)||value===undefined)throw Error('用法：node knowledge-project.mjs --from <知识库> [--to <投影目录>] [--commit <提交号>]');
  out[key.slice(2)]=value;
 }
 if(!out.from)throw Error('需要 --from <知识库>。');
 return out;
}

/**
 * Run the command.
 * @param {string[]} argv Arguments after the script name.
 * @param {{write:(text:string)=>void}} [out] Where the report goes.
 * @returns {number} Exit code.
 */
export function main(argv,out=process.stdout){
 const {from,to,commit}=argsOf(argv);
 if(to===null){out.write(JSON.stringify(dryReport(decideLibrary(realpathSync(from))),null,1)+'\n');return 0;}
 const result=writeProjection({from,to,commit});
 out.write(JSON.stringify({written:result.written,removed:result.removed,withheld:result.manifest.withheld,problems:result.manifest.problems},null,1)+'\n');
 return 0;
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
 try{process.exitCode=main(process.argv.slice(2));}
 catch(error){process.stderr.write(String(error?.message??error)+'\n');process.exitCode=1;}
}
