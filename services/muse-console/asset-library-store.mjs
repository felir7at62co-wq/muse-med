/**
 * The asset library: a curated gallery of good-looking reference images that every signed-in person sees (owner 12-08), kept
 * in the console's own append-only store as a section of the knowledge base.
 *
 * A record is one subject (a character, a scene, a prop, a project's picked picture) with its caption, tags, category and
 * source, and the images it shows; each image is a pointer (`tos:` a key of the public bucket, `go:` a gateway output, later
 * `kb:` a copy the knowledge base keeps) and never the bytes. Records the owner's team picked as the bar are `standard`; the
 * Agent reads those to judge what else is worth keeping. Nothing enters on its own: a record comes from an import, a person
 * or the Agent, and every change is a line of the log (who, which Bot, how, before and after) that can be undone.
 */
import {transaction} from './state.mjs';

/** The categories a person or the Agent files a record under (owner 12-11), listed here and nowhere else. An import may keep another name. */
export const CATEGORIES=Object.freeze(['角色','场景','道具','其他']);
/** Where an image can be read from; the part after the colon is the key. */
export const POINTER_KINDS=Object.freeze(['tos','go','kb']);
const POINTER=/^(?:tos|go|kb):[^\s\u0000-\u001f]{1,400}$/;
const ID=/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/;
const CAPTION_MAX=2000,CATEGORY_MAX=20,TAG_MAX=20,TAGS_MAX=24,LABEL_MAX=120;
const VIAS=['web','muse','import'];
const STATUSES=['active','removed'];
const SOURCE_KINDS=['reference','project','upload','agent','import'];

const fail=(code,status=400)=>Object.assign(Error(code),{code,status});

/**
 * Create the asset library tables.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {void}
 */
export function assetLibrarySchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS asset_records(
  n INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,caption TEXT NOT NULL DEFAULT '',category TEXT,tags_json TEXT NOT NULL DEFAULT '[]',
  source_json TEXT NOT NULL DEFAULT '{}',standard INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'active',
  added_by TEXT,added_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS asset_images(
  record_id TEXT NOT NULL REFERENCES asset_records(id),idx INTEGER NOT NULL,role TEXT NOT NULL DEFAULT 'image',pointer TEXT NOT NULL UNIQUE,
  thumb_pointer TEXT,label TEXT NOT NULL DEFAULT '',sha256 TEXT,mime TEXT,width INTEGER,height INTEGER,bytes INTEGER,PRIMARY KEY(record_id,idx));
  CREATE TABLE IF NOT EXISTS asset_log(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,record_id TEXT NOT NULL,at INTEGER NOT NULL,actor TEXT,bot TEXT,via TEXT NOT NULL,action TEXT NOT NULL,
  before_json TEXT,after_json TEXT,undoes INTEGER);
  CREATE INDEX IF NOT EXISTS asset_log_record ON asset_log(record_id,seq);
  CREATE INDEX IF NOT EXISTS asset_records_category ON asset_records(category,status);`);
}

const text=(value,max,field)=>{
 if(value===undefined||value===null)return '';
 if(typeof value!=='string'||[...value].length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))throw fail('invalid_'+field);
 return value.trim();
};

/**
 * Check and normalise a tag list: short words, no repeats, at most 24.
 * @param {unknown} value Tags as given.
 * @returns {string[]} Tags in order.
 * @throws {Error} `invalid_tags` when it is not a list of short words.
 */
export function cleanTags(value){
 if(value===undefined||value===null)return [];
 if(!Array.isArray(value)||value.length>TAGS_MAX*2)throw fail('invalid_tags');
 const tags=[];
 for(const item of value){
  if(typeof item!=='string'||/[,，;；\n]/.test(item))throw fail('invalid_tags');
  const tag=item.trim();
  if(!tag)continue;
  if([...tag].length>TAG_MAX)throw fail('invalid_tags');
  if(!tags.includes(tag))tags.push(tag);
 }
 if(tags.length>TAGS_MAX)throw fail('invalid_tags');
 return tags;
}

const cleanCategory=value=>{
 const category=text(value,CATEGORY_MAX,'category');
 return category===''?null:category;
};

function cleanSource(value){
 const source=value===undefined||value===null?{}:value;
 if(typeof source!=='object'||Array.isArray(source))throw fail('invalid_source');
 const out={};
 if(source.kind!==undefined){if(!SOURCE_KINDS.includes(source.kind))throw fail('invalid_source');out.kind=source.kind;}
 for(const key of ['who','project','task','import','note'])if(source[key]!==undefined&&source[key]!==null)out[key]=text(source[key],key==='note'?CAPTION_MAX:120,'source');
 return out;
}

function cleanImage(image,index){
 if(image===null||typeof image!=='object')throw fail('invalid_image');
 if(typeof image.pointer!=='string'||!POINTER.test(image.pointer))throw fail('invalid_pointer');
 if(image.thumb!==undefined&&image.thumb!==null&&(typeof image.thumb!=='string'||!POINTER.test(image.thumb)))throw fail('invalid_pointer');
 const number=value=>Number.isSafeInteger(value)&&value>0?value:null;
 return {idx:index,role:image.role==='note'?'note':'image',pointer:image.pointer,thumb:image.thumb??null,label:text(image.label,LABEL_MAX,'label'),
  sha256:typeof image.sha256==='string'&&/^[0-9a-f]{64}$/.test(image.sha256)?image.sha256:null,mime:typeof image.mime==='string'&&/^image\/[a-z0-9.+-]{1,30}$/.test(image.mime)?image.mime:null,
  width:number(image.width),height:number(image.height),bytes:number(image.bytes)};
}

const tagsOf=row=>JSON.parse(row.tags_json);
const sourceOf=row=>JSON.parse(row.source_json);
const recordOf=row=>row&&{id:row.id,caption:row.caption,category:row.category,tags:tagsOf(row),source:sourceOf(row),standard:row.standard===1,status:row.status,
 addedBy:row.added_by,addedAt:row.added_at,updatedAt:row.updated_at,revision:row.revision};
const imageOf=row=>({idx:row.idx,role:row.role,pointer:row.pointer,thumb:row.thumb_pointer,label:row.label,sha256:row.sha256,mime:row.mime,width:row.width,height:row.height,bytes:row.bytes});

const writeLog=(db,{record,at,actor,bot,via,action,before,after,undoes=null})=>
 db.prepare('INSERT INTO asset_log(record_id,at,actor,bot,via,action,before_json,after_json,undoes) VALUES(?,?,?,?,?,?,?,?,?)')
  .run(record,at,actor??null,bot??null,via,action,before===undefined?null:JSON.stringify(before),after===undefined?null:JSON.stringify(after),undoes).lastInsertRowid;

const checkVia=via=>{if(!VIAS.includes(via))throw fail('invalid_via');};

/**
 * Add a record with its images. An image whose pointer the library already holds is left out (and counted), so adding the same
 * picture twice, or running an import again, changes nothing.
 * @param {import('node:sqlite').DatabaseSync} db Database with `assetLibrarySchema`.
 * @param {{id:string,caption?:string,category?:string|null,tags?:string[],source?:object,standard?:boolean,images:{pointer:string,thumb?:string|null,label?:string,role?:string,sha256?:string,mime?:string,width?:number,height?:number,bytes?:number}[],actor?:string|null,bot?:string|null,via:'web'|'muse'|'import',now:number}} input The record, who adds it and how.
 * @returns {{id:string,created:boolean,added:number,skipped:number}} Whether the record is new, how many images went in and how many were already there.
 * @throws {Error} `invalid_*` for a field that cannot be kept, `exists` when the id is taken by another subject, `no_image` when nothing is left to show.
 */
export function addRecord(db,{id,caption,category,tags,source,standard=false,images,actor=null,bot=null,via,now}){
 checkVia(via);
 if(typeof id!=='string'||!ID.test(id))throw fail('invalid_id');
 if(!Array.isArray(images)||!images.length||images.length>60)throw fail('invalid_images');
 const clean=images.map((image,index)=>cleanImage(image,index));
 const fields={caption:text(caption,CAPTION_MAX,'caption'),category:cleanCategory(category),tags:cleanTags(tags),source:cleanSource(source)};
 return transaction(db,()=>{
  const taken=new Set(db.prepare('SELECT pointer FROM asset_images').all().map(row=>row.pointer));
  const fresh=clean.filter(image=>!taken.has(image.pointer));
  const existing=db.prepare('SELECT id FROM asset_records WHERE id=?').get(id);
  if(!fresh.length&&!existing)throw fail('no_image');
  if(!fresh.length)return {id,created:false,added:0,skipped:clean.length};
  if(!existing){
   db.prepare('INSERT INTO asset_records(id,caption,category,tags_json,source_json,standard,status,added_by,added_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(id,fields.caption,fields.category,JSON.stringify(fields.tags),JSON.stringify(fields.source),standard?1:0,'active',actor,now,now);
  }
  let idx=Number(db.prepare('SELECT coalesce(max(idx),-1)+1 n FROM asset_images WHERE record_id=?').get(id).n);
  const insert=db.prepare('INSERT INTO asset_images(record_id,idx,role,pointer,thumb_pointer,label,sha256,mime,width,height,bytes) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
  for(const image of fresh)insert.run(id,idx++,image.role,image.pointer,image.thumb,image.label,image.sha256,image.mime,image.width,image.height,image.bytes);
  writeLog(db,{record:id,at:now,actor,bot,via,action:existing?'add_images':'add',after:{...fields,standard:!!standard,images:fresh.map(image=>image.pointer)}});
  if(existing)db.prepare('UPDATE asset_records SET updated_at=?,revision=revision+1 WHERE id=?').run(now,id);
  return {id,created:!existing,added:fresh.length,skipped:clean.length-fresh.length};
 });
}

/**
 * One record with its images.
 * @param {import('node:sqlite').DatabaseSync} db Database with `assetLibrarySchema`.
 * @param {string} id Record id.
 * @returns {{record:object,images:object[]}|null} The record and its images in order, null when there is none.
 */
export function getRecord(db,id){
 const row=db.prepare('SELECT * FROM asset_records WHERE id=?').get(String(id));
 if(!row)return null;
 return {record:recordOf(row),images:db.prepare('SELECT * FROM asset_images WHERE record_id=? ORDER BY idx').all(row.id).map(imageOf)};
}

/**
 * Every image pointer the library holds, removed records included (a pointer is held once, whatever its record's state).
 * @param {import('node:sqlite').DatabaseSync} db Database with `assetLibrarySchema`.
 * @returns {Set<string>} Pointers.
 */
export function knownPointers(db){
 return new Set(db.prepare('SELECT pointer FROM asset_images').all().map(row=>row.pointer));
}

/**
 * The library's pictures that came from generation (pointer `go:<ref>`), newest record first, for a new picture to take
 * as a reference: the generation relay accepts these references, and not the library's other files.
 * @param {import('node:sqlite').DatabaseSync} db Database with `assetLibrarySchema`.
 * @param {{limit?:number}} [options] How many to give.
 * @returns {{ref:string,name:string}[]} Gateway reference and the picture's label, else its record's caption.
 */
export function generatedPictures(db,{limit=40}={}){
 return db.prepare(`SELECT i.pointer pointer,i.label label,r.caption caption FROM asset_images i JOIN asset_records r ON r.id=i.record_id
   WHERE r.status='active' AND i.pointer LIKE 'go:%' ORDER BY r.n DESC,i.idx LIMIT ?`).all(Math.min(Math.max(Math.floor(limit)||40,1),200))
  .map(row=>({ref:row.pointer.slice(3),name:row.label||row.caption||'资产库'}));
}

const like=value=>'%'+String(value).replace(/[\\%_]/g,'\\$&')+'%';
// One word against everything written about a record; the pattern is bound six times.
const WORD_HIT="(r.caption LIKE ? ESCAPE '\\' OR r.category LIKE ? ESCAPE '\\' OR r.tags_json LIKE ? ESCAPE '\\' OR r.source_json LIKE ? ESCAPE '\\' OR r.id LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM asset_images i WHERE i.record_id=r.id AND i.label LIKE ? ESCAPE '\\'))";
const hitParams=word=>Array(6).fill(like(word));

/**
 * List records, filtered. Each word of `q` (spaces apart, six at most) is looked for in the caption, category, a tag, the
 * source, an image label and the id. Records must hold every word and come in the order they came in; with `any` one word is
 * enough, those holding more come first, and each row says which in `matched`.
 * @param {import('node:sqlite').DatabaseSync} db Database with `assetLibrarySchema`.
 * @param {{q?:string,any?:boolean,category?:string,tag?:string,standard?:boolean,source?:string,project?:string,incomplete?:boolean,status?:'active'|'removed'|'all',offset?:number,limit?:number}} [options] Filters and the window; `category: 'unset'` keeps the records with none, `incomplete` those missing a caption, one of {@link CATEGORIES} or a tag.
 * @returns {{rows:{record:object,images:object[],matched?:string[]}[],total:number,counts:{category:string|null,count:number}[]}} The window, how many match, and the matches per category.
 */
export function listRecords(db,{q='',any=false,category,tag,standard,source,project,incomplete,status='active',offset=0,limit=60}={}){
 const clauses=[],params=[];
 if(status!=='all'){clauses.push('r.status=?');params.push(status==='removed'?'removed':'active');}
 const words=[...new Set(String(q).split(/\s+/).filter(Boolean))].slice(0,6),ranked=any===true&&words.length>0;
 if(ranked){clauses.push('('+words.map(()=>WORD_HIT).join(' OR ')+')');params.push(...words.flatMap(hitParams));}
 else for(const word of words){clauses.push(WORD_HIT);params.push(...hitParams(word));}
 if(incomplete===true){
  clauses.push(`(r.caption='' OR r.category IS NULL OR r.category NOT IN (${CATEGORIES.map(()=>'?').join(',')}) OR r.tags_json='[]')`);
  params.push(...CATEGORIES);
 }
 const base=[...clauses],baseParams=[...params];
 if(category==='unset')clauses.push('r.category IS NULL');
 else if(typeof category==='string'&&category!==''){clauses.push('r.category=?');params.push(category);}
 if(typeof tag==='string'&&tag!==''){clauses.push("r.tags_json LIKE ? ESCAPE '\\'");params.push(like(JSON.stringify(tag).slice(1,-1)));}
 if(standard===true)clauses.push('r.standard=1');
 if(typeof source==='string'&&SOURCE_KINDS.includes(source)){clauses.push("json_extract(r.source_json,'$.kind')=?");params.push(source);}
 if(typeof project==='string'&&project!==''){clauses.push("json_extract(r.source_json,'$.project')=?");params.push(project);}
 const where=clauses.length?' WHERE '+clauses.join(' AND '):'';
 const total=Number(db.prepare('SELECT COUNT(*) n FROM asset_records r'+where).get(...params).n);
 const size=Math.min(Math.max(Math.floor(Number(limit))||60,1),500),from=Math.max(Math.floor(Number(offset))||0,0);
 const hits=words.map((_,index)=>'hit'+index);
 const found=db.prepare('SELECT r.*'+(ranked?hits.map(name=>`,CASE WHEN ${WORD_HIT} THEN 1 ELSE 0 END ${name}`).join(''):'')+' FROM asset_records r'+where+' ORDER BY '+(ranked?hits.join('+')+' DESC,':'')+'r.n LIMIT ? OFFSET ?')
  .all(...ranked?words.flatMap(hitParams):[],...params,size,from);
 const imagesOf=db.prepare('SELECT * FROM asset_images WHERE record_id=? ORDER BY idx');
 const rows=found.map(row=>({record:recordOf(row),images:imagesOf.all(row.id).map(imageOf),...ranked?{matched:words.filter((_,index)=>row[hits[index]]===1)}:{}}));
 const counted=db.prepare('SELECT r.category category,COUNT(*) count FROM asset_records r'+(base.length?' WHERE '+base.join(' AND '):'')+' GROUP BY r.category ORDER BY MIN(r.n)').all(...baseParams)
  .map(row=>({category:row.category,count:Number(row.count)}));
 return {rows,total,counts:counted};
}

/**
 * Change a record's caption, category, tags, standard flag or status, and log it. Only the fields given change; a change that
 * leaves everything as it was writes nothing.
 * @param {import('node:sqlite').DatabaseSync} db Database with `assetLibrarySchema`.
 * @param {{id:string,fields:{caption?:string,category?:string|null,tags?:string[],standard?:boolean,status?:'active'|'removed'},expected?:number,actor?:string|null,bot?:string|null,via:'web'|'muse'|'import',action?:string,now:number}} input What to change, the revision it was read at (a record changed since is refused), and who.
 * @returns {{changed:boolean,revision:number,seq:number|null}} Whether anything changed, the revision now, and the log line.
 * @throws {Error} `not_found`, `conflict` for a stale revision, `invalid_*`.
 */
export function editRecord(db,{id,fields,expected,actor=null,bot=null,via,action,now}){
 checkVia(via);
 return transaction(db,()=>{
  const row=db.prepare('SELECT * FROM asset_records WHERE id=?').get(String(id));
  if(!row)throw fail('not_found',404);
  if(expected!==undefined&&Number(expected)!==row.revision)throw fail('conflict',409);
  const before={},after={},sets=[],params=[];
  const change=(name,column,old,value,store=value)=>{if(JSON.stringify(old)!==JSON.stringify(value)){before[name]=old;after[name]=value;sets.push(column+'=?');params.push(store);}};
  if('caption' in fields)change('caption','caption',row.caption,text(fields.caption,CAPTION_MAX,'caption'));
  if('category' in fields)change('category','category',row.category,cleanCategory(fields.category));
  if('tags' in fields){const tags=cleanTags(fields.tags);change('tags','tags_json',tagsOf(row),tags,JSON.stringify(tags));}
  if('standard' in fields)change('standard','standard',row.standard===1,fields.standard===true,fields.standard===true?1:0);
  if('status' in fields){if(!STATUSES.includes(fields.status))throw fail('invalid_status');change('status','status',row.status,fields.status);}
  if(!sets.length)return {changed:false,revision:row.revision,seq:null};
  db.prepare(`UPDATE asset_records SET ${sets.join(',')},updated_at=?,revision=revision+1 WHERE id=?`).run(...params,now,row.id);
  const kind=action??(after.status==='removed'?'remove':after.status==='active'?'restore':Object.keys(after).length===1?Object.keys(after)[0]:'edit');
  const seq=Number(writeLog(db,{record:row.id,at:now,actor,bot,via,action:kind,before,after}));
  return {changed:true,revision:row.revision+1,seq};
 });
}

/**
 * The log of one record, newest first.
 * @param {import('node:sqlite').DatabaseSync} db Database with `assetLibrarySchema`.
 * @param {string} id Record id.
 * @param {number} [limit] Most lines.
 * @returns {{seq:number,at:number,actor:string|null,bot:string|null,via:string,action:string,before:object|null,after:object|null,undoes:number|null}[]} Lines.
 */
export function recordLog(db,id,limit=30){
 return db.prepare('SELECT * FROM asset_log WHERE record_id=? ORDER BY seq DESC LIMIT ?').all(String(id),Math.min(Math.max(Number(limit)||30,1),200))
  .map(row=>({seq:Number(row.seq),at:row.at,actor:row.actor,bot:row.bot,via:row.via,action:row.action,before:row.before_json===null?null:JSON.parse(row.before_json),
   after:row.after_json===null?null:JSON.parse(row.after_json),undoes:row.undoes===null?null:Number(row.undoes)}));
}

/**
 * Take a change back: write the values it replaced, as a new line. It is refused once a later change touched the same fields.
 * @param {import('node:sqlite').DatabaseSync} db Database with `assetLibrarySchema`.
 * @param {{seq:number,actor?:string|null,bot?:string|null,via:'web'|'muse'|'import',now:number}} input The log line to take back and who does it.
 * @returns {{id:string,revision:number}} The record and its revision now.
 * @throws {Error} `not_found`, `not_undoable` for a line that holds no replaced values, `superseded` when a later change touched them, `undone` when it was already taken back.
 */
export function undoChange(db,{seq,actor=null,bot=null,via,now}){
 checkVia(via);
 return transaction(db,()=>{
  const line=db.prepare('SELECT * FROM asset_log WHERE seq=?').get(Number(seq));
  if(!line)throw fail('not_found',404);
  if(line.before_json===null||line.after_json===null||line.undoes!==null)throw fail('not_undoable');
  if(db.prepare('SELECT 1 FROM asset_log WHERE undoes=?').get(line.seq))throw fail('undone',409);
  const before=JSON.parse(line.before_json),after=JSON.parse(line.after_json),row=db.prepare('SELECT * FROM asset_records WHERE id=?').get(line.record_id);
  if(!row)throw fail('not_found',404);
  const now_={caption:row.caption,category:row.category,tags:tagsOf(row),standard:row.standard===1,status:row.status};
  for(const name of Object.keys(after))if(JSON.stringify(now_[name])!==JSON.stringify(after[name]))throw fail('superseded',409);
  const columns={caption:'caption',category:'category',tags:'tags_json',standard:'standard',status:'status'},sets=[],params=[];
  for(const [name,value] of Object.entries(before)){sets.push(columns[name]+'=?');params.push(name==='tags'?JSON.stringify(value):name==='standard'?(value?1:0):value);}
  db.prepare(`UPDATE asset_records SET ${sets.join(',')},updated_at=?,revision=revision+1 WHERE id=?`).run(...params,now,row.id);
  writeLog(db,{record:row.id,at:now,actor,bot,via,action:'undo',before:after,after:before,undoes:Number(line.seq)});
  return {id:row.id,revision:row.revision+1};
 });
}
