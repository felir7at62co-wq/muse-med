/**
 * The first fill of the asset library from the team's gallery (#393/#426, owner 12-08): the reviewed character references of
 * the public bucket and the manifest rows around them. Every record comes in as `standard`, the bar the Agent judges the rest
 * by. Running it again adds nothing: an image is known by its pointer. A plan only counts; applying writes.
 */
import {CHARACTER_ORIGIN} from './characters.mjs';
import {addRecord} from './asset-library-store.mjs';

/** The source line every imported record carries. */
export const IMPORT_NOTE='#393 导入';
const CATEGORY_TAGS=['女频','男频','萌宝'];

/**
 * The pointer of an image address, or null when it is not one the library can keep: a bucket address becomes `tos:<key>`, a
 * file the manifest serves from the console's own disk has no address of its own until it is copied (later step).
 * @param {unknown} url Address as the gallery rows carry it.
 * @returns {string|null} Pointer.
 */
export function pointerOf(url){
 if(typeof url!=='string'||!url.startsWith(CHARACTER_ORIGIN+'/'))return null;
 try{
  const path=new URL(url).pathname.slice(1).split('/').map(decodeURIComponent).join('/');
  return path&&!/[\s\u0000-\u001f]/.test(path)?'tos:'+path:null;
 }catch{return null;}
}

const safeId=value=>{
 const id=String(value??'').replace(/[^A-Za-z0-9:._-]/g,'_').replace(/^[^A-Za-z0-9]+/,'').slice(0,150);
 return id||'row';
};

/**
 * Turn the gallery rows into records and say what an import would do.
 * @param {{id:string,tags?:string[],text?:string,images?:{url?:string,thumb?:string,label?:string}[],notes?:{url?:string,thumb?:string,label?:string}[]}[]} rows Gallery rows (people references and the manifest's).
 * @param {Set<string>} known Pointers the library already holds.
 * @returns {{records:object[],report:{rows:number,images:number,newRecords:number,newImages:number,alreadyThere:number,notBucket:number,idsChanged:number}}} The records to add (with only the images not yet held) and the counts.
 */
export function planImport(rows,known=new Set()){
 const report={rows:rows.length,images:0,newRecords:0,newImages:0,alreadyThere:0,notBucket:0,idsChanged:0};
 const records=[],seen=new Set(),ids=new Set();
 for(const row of rows){
  const images=[];
  for(const [role,list] of [['image',row.images??[]],['note',row.notes??[]]]){
   for(const image of list){
    report.images++;
    const pointer=pointerOf(image.url);
    if(pointer===null){report.notBucket++;continue;}
    if(known.has(pointer)||seen.has(pointer)){report.alreadyThere++;continue;}
    seen.add(pointer);
    images.push({pointer,thumb:pointerOf(image.thumb),label:image.label??'',role});
   }
  }
  if(!images.length)continue;
  let id='ref:'+safeId(row.id);
  if(id!=='ref:'+row.id)report.idsChanged++;
  for(let n=2;ids.has(id);n++)id='ref:'+safeId(row.id)+'_'+n;
  ids.add(id);
  const tags=row.tags??[];
  records.push({id,caption:row.text??'',category:CATEGORY_TAGS.find(tag=>tags.includes(tag))??null,tags,source:{kind:'reference',import:IMPORT_NOTE},standard:true,images});
  report.newRecords++;report.newImages+=images.length;
 }
 return {records,report};
}

/**
 * Write a plan. Each record goes through `addRecord`, so one that was added meanwhile is left as it is.
 * @param {import('node:sqlite').DatabaseSync} db Database with `assetLibrarySchema`.
 * @param {{records:object[]}} plan What `planImport` gave.
 * @param {{actor:string,now:number}} who The person who confirmed it and the time.
 * @returns {{records:number,images:number,skipped:number}} What was written.
 */
export function applyImport(db,plan,{actor,now}){
 const done={records:0,images:0,skipped:0};
 for(const record of plan.records){
  try{
   const added=addRecord(db,{...record,actor,via:'import',now});
   if(added.created)done.records++;
   done.images+=added.added;done.skipped+=added.skipped;
  }catch(error){if(error?.code!=='no_image')throw error;done.skipped+=record.images.length;}
 }
 return done;
}
