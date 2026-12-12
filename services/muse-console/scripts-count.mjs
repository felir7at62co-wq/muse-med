/**
 * How many scripts the library has, under each way of counting, and how the library lines up with the cloud Muse's
 * 剧本库 folder (意见箱 6261c652: the folder, the console and a daily sum gave three different totals). Every count comes
 * from `listScripts`, so it is the number the page and `scripts.list` give for the same filter.
 */
import {listScripts} from './scripts.mjs';

/** Entries kept in each difference list; the list says how many there are in all. */
const SAMPLE=100;

/** Where a script came from, by the prefix of its `script_key`. */
const SOURCES=[['folder:','folder'],['shell:','shell'],['jubian:','jubian']];

const hasTable=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const cut=items=>({count:items.length,items:items.slice(0,SAMPLE)});

/**
 * Count the scripts under each way of counting, and compare the library with the 剧本库 folder.
 * @param {import('node:sqlite').DatabaseSync} db Database with `scriptsSchema`.
 * @param {{library?:{list:()=>{folder:string,info:{title?:string}|null,mtime:number}[]}|null}} [sources] The folder library reader (`createFolderLibrary`), null when the console has no copy of the folder.
 * @returns {{counts:{rows:number,list:number,library:number,reserve:number,archived:number},bySource:{folder:number,shell:number,jubian:number,console:number},folders:{onDisk:number,matched:number,missing:{count:number,items:{folder:string,title:string|null,reason:string}[]},gone:{count:number,items:{id:number,title:string,folder:string}[]}}|null,line:string}}
 *   `rows` every script record; `list` what the page and `scripts.list` count with no shelf asked (one row per drama, archived dramas left out, a transcription folded under its drama's official script not listed); `library` and `reserve` the same
 *   for each shelf; `archived` the archived dramas that stand alone in the list. `bySource` counts the records by where they came from. `folders` is null without a folder copy; otherwise `onDisk` is the number of
 *   folders, `matched` those with a script record, `missing` the folders without one (with the reason: not read yet, or no episode files in it) and `gone` the records of a folder the copy no longer has.
 *   `line` is the totals and their meaning in one sentence to copy.
 */
export function countScripts(db,{library=null}={}){
 const total=options=>listScripts(db,{limit:1,...options}).total;
 const counts={rows:db.prepare('SELECT COUNT(*) AS n FROM scripts').get().n,list:total({}),library:total({shelf:'library'}),reserve:total({shelf:'reserve'}),archived:total({archived:'only'})};
 const bySource={folder:0,shell:0,jubian:0,console:0},imported=new Map();
 for(const row of db.prepare('SELECT id,title,script_key FROM scripts').all()){
  const key=row.script_key??'',source=SOURCES.find(([prefix])=>key.startsWith(prefix));
  bySource[source?source[1]:'console']++;
  if(source?.[1]==='folder')imported.set(key.slice('folder:'.length),{id:row.id,title:row.title});
 }
 let folders=null;
 if(library){
  const disk=library.list(),names=new Set(disk.map(item=>item.folder));
  const read=new Set(hasTable(db,'folder_sync')?db.prepare('SELECT folder FROM folder_sync').all().map(row=>row.folder):[]);
  const missing=disk.filter(item=>!imported.has(item.folder)).map(item=>({folder:item.folder,title:item.info?.title??null,reason:read.has(item.folder)?'读过了，里面没有分集稿':'还没读进来'}));
  const gone=[...imported].filter(([folder])=>!names.has(folder)).map(([folder,script])=>({id:script.id,title:script.title,folder}));
  folders={onDisk:disk.length,matched:disk.length-missing.length,missing:cut(missing),gone:cut(gone)};
 }
 const line=`剧本库 ${counts.library} 部，储备 ${counts.reserve} 部，清单共 ${counts.list} 部（每部剧一行；归档的 ${counts.archived} 部和折在剧壳、剧变正版下面的转写不算；库里稿共 ${counts.rows} 条，来自剧本库目录 ${bySource.folder}、剧壳 ${bySource.shell}、剧变 ${bySource.jubian}、其他 ${bySource.console}）`
  +(folders?`；剧本库目录 ${folders.onDisk} 个，对上 ${folders.matched} 个，目录有库里没有 ${folders.missing.count} 个，库里有目录没有 ${folders.gone.count} 个`:'；管理台没有剧本库目录的副本，没法对账');
 return {counts,bySource,folders,line};
}
