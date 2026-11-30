/** Feishu owns schedule rows. SQLite retains create receipts across uncertain provider responses. */
import {createHash,randomUUID} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync,statfsSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createFeishuScheduleApi} from './feishu-schedule-api.mjs';
import {createFeishuScheduleFields} from './feishu-schedule-fields.mjs';

const CREATE_ID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const READBACK_FAILURE='飞书已收到请求，但还无法确认写入结果。请重试原操作。';
const editorKeys=['project','style','jingliuProjectId','board','copyright','notes','kickoff','deadline'];
const associationKeys=['style','jingliuProjectId','workshopScriptId','workshopVersion'];
const fail=(status,message)=>Object.assign(Error(message),{status});
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest();

function serviceCredentialDirectory(file,name){
 const dir=process.env.CREDENTIALS_DIRECTORY;
 if(process.platform!=='linux'||!/^\/run\/credentials\/[A-Za-z0-9.@_-]+\.service$/u.test(dir??'')||file!==join(dir,name))return null;
 const info=lstatSync(dir);
 if(!info.isDirectory()||info.uid!==0||info.gid!==0||![0o500,0o550].includes(info.mode&0o777))return null;
 const {type}=statfsSync(dir);
 return type===0x01021994||type===0x858458f6?dir:null;
}

function privateJson(path,credentialName){
 let fd;
 try{
  fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  const info=fstatSync(fd);
  const mode=info.mode&0o777;
  // systemd can expose the service's read ACL through the file's group permission bits.
  const serviceAcl=mode===0o440&&info.uid===0&&info.gid===0&&serviceCredentialDirectory(path,credentialName);
  if(!info.isFile()||info.size>65_536||process.platform!=='win32'&&(mode&0o077)!==0&&!serviceAcl)
   throw Error('Invalid private Feishu configuration file');
  return JSON.parse(readFileSync(fd,'utf8'));
 }
 catch(error){throw Error('无法读取飞书排期配置文件。',{cause:error});}
 finally{if(fd!==undefined)closeSync(fd);}
}

/** Load explicit view and field settings with credentials from a separate application file.
 * @param {string} file Absolute schedule configuration path.
 * @returns {{api:object,scope:string,mapping:object,viewUrl:string}} Application API and its exact view.
 */
export function loadFeishuSchedule(file){
 const {viewUrl,appConfigFile,mapping,refreshMs=30_000}=privateJson(file,'feishu-schedule.json');
 const unitDir=appConfigFile==='feishu-app.json'?serviceCredentialDirectory(file,'feishu-schedule.json'):null;
 const appFile=unitDir?join(unitDir,appConfigFile):appConfigFile;
 if(typeof appFile!=='string'||!isAbsolute(appFile))throw Error('飞书应用配置必须使用绝对路径。');
 if(!Number.isSafeInteger(refreshMs)||refreshMs<5_000||refreshMs>300_000)throw Error('飞书排期刷新间隔须为 5 至 300 秒。');
 const url=new URL(viewUrl);
 const appToken=/^\/base\/([A-Za-z0-9_-]{1,128})$/u.exec(url.pathname)?.[1];
 const tableId=url.searchParams.get('table'),viewId=url.searchParams.get('view');
 if(url.protocol!=='https:'||!url.hostname.endsWith('.feishu.cn')||url.username||url.password||url.hash||
    !appToken||!/^tbl[A-Za-z0-9]+$/u.test(tableId??'')||!/^vew[A-Za-z0-9]+$/u.test(viewId??'')||
    [...url.searchParams].length!==2)throw Error('飞书排期需要一个明确指定数据表和视图的链接。');
 const {appId,appSecret,appType}=privateJson(appFile,'feishu-app.json');
 if(appType!==undefined&&appType!=='custom')throw Error('飞书排期配置需要企业自建应用。');
 const api=createFeishuScheduleApi({appId,appSecret,appToken,tableId,viewId});
 return {api,scope:hash([appId,appToken,tableId,viewId]).toString('hex'),mapping,viewUrl:url.href,refreshMs};
}

/** Open a persistent create journal scoped to the application and view.
 * @param {string} path SQLite journal path.
 * @returns {object} Journal prepared by the console owner and closed by the caller.
 */
export function openFeishuScheduleJournal(path){
 const db=new DatabaseSync(path);
 try{
  db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;');
  const {user_version:version}=db.prepare('PRAGMA user_version').get();
  if(version===0){
   if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 1").get())
    throw Error('飞书排期回执需要一个独立的 SQLite 数据库。');
   db.exec(`CREATE TABLE feishu_schedule_creates (
    scope TEXT NOT NULL, token TEXT NOT NULL, actor TEXT NOT NULL, digest TEXT NOT NULL, record_id TEXT,
    PRIMARY KEY (scope, token)
   ) STRICT;
   CREATE TABLE feishu_schedule_associations (
    scope TEXT NOT NULL, record_id TEXT NOT NULL, style TEXT NOT NULL, project_id TEXT NOT NULL, workshop_id INTEGER, workshop_version INTEGER,
    PRIMARY KEY (scope, record_id)
   ) STRICT; PRAGMA user_version=1;`);
  }else if(version!==1)throw Error('飞书排期回执数据库版本不受支持。');
  db.exec('COMMIT');
  const insert=db.prepare('INSERT OR IGNORE INTO feishu_schedule_creates VALUES (?, ?, ?, ?, NULL)');
  const find=db.prepare('SELECT actor, digest, record_id FROM feishu_schedule_creates WHERE scope=? AND token=?');
  const confirm=db.prepare('UPDATE feishu_schedule_creates SET record_id=? WHERE scope=? AND token=? AND record_id IS NULL');
  const findAssociation=db.prepare(`SELECT style,project_id AS jingliuProjectId, workshop_id AS workshopScriptId, workshop_version AS workshopVersion
   FROM feishu_schedule_associations WHERE scope=? AND record_id=?`);
  const saveAssociation=db.prepare(`INSERT INTO feishu_schedule_associations VALUES (?, ?, ?, ?, ?, ?)
   ON CONFLICT(scope,record_id) DO UPDATE SET style=excluded.style, project_id=excluded.project_id,
    workshop_id=excluded.workshop_id,workshop_version=excluded.workshop_version`);
  return {
   prepare(scope,token,actor,digest){
    insert.run(scope,token,actor,digest);
    const row=find.get(scope,token);
    if(row.actor!==actor||row.digest!==digest)throw fail(409,'此创建请求的内容已变更，请重新打开排期草稿。');
    return row.record_id;
   },
   confirm:(scope,token,recordId)=>confirm.run(recordId,scope,token),
   association:(scope,recordId)=>findAssociation.get(scope,recordId),
   associate(scope,recordId,links){
    saveAssociation.run(scope,recordId,links.style??'',links.jingliuProjectId??'',links.workshopScriptId??null,links.workshopVersion??null);
   },
   close:()=>db.close(),
  };
 }catch(error){
  db.close();
  throw error;
 }
}

function projected(fields,record,association){
 const {recordId,display,...task}=fields.decode(record);
 for(const key of associationKeys)if(!fields.has(key)&&association)task[key]=association[key];
 const deliveryStatus=fields.deliveryStatus(record);
 const revision=hash([recordId,task,deliveryStatus]).readUIntBE(0,6)+1;
 return {...task,id:recordId,revision,display,deliveryStatus};
}

function writeChanges(before,after,fields){
 const changes={};
 for(const key of editorKeys){
  if(fields.has(key)&&after[key]!==before[key])changes[key]=after[key];
 }
 if('jingliuProjectId' in changes&&before.delivered)changes.delivered=false;
 return changes;
}

/** Connect schedule views and writes to the same Feishu table.
 * @param {object} deps Exact view API, field mapping, public origin and persistent create journal.
 * @returns {{snapshot:Function}} A fresh authenticated table projection with serialized writes.
 */
export function createFeishuSchedule({api,scope,mapping,viewUrl,publicOrigin,projectPath,journal,refreshMs=30_000}){
 let queue=Promise.resolve();
 function serialize(run){
  const result=queue.then(run);
  queue=result.then(()=>undefined,()=>undefined);
  return result;
 }
 async function verifyWrite(before,expected,read,write){
  try{await write();}
  catch(issue){
   if(![502,504].includes(issue.status))throw issue;
   const current=await read();
   if(Object.entries(expected).every(([key,value])=>current[key]===value))return current;
   if(current.revision!==before.revision)throw fail(409,'飞书记录已变更，请刷新后重试。');
   throw fail(502,READBACK_FAILURE);
  }
  const current=await read();
  if(Object.entries(expected).some(([key,value])=>current[key]!==value))throw fail(409,'飞书记录已变更，请刷新后重试。');
  return current;
 }

 return {
  async snapshot({actor,authorize}){
   const [view,allFields,visibleFields,records]=await Promise.all([api.view(),api.fields(),api.fields({viewOnly:true}),api.list()]);
   const fields=createFeishuScheduleFields({mapping,fields:allFields,visibleFieldIds:visibleFields.map(field=>field.field_id),publicOrigin,projectPath});
   const localKeys=associationKeys.filter(key=>!fields.has(key));
   const project=record=>projected(fields,record,localKeys.length?journal.association(scope,record.record_id):undefined);
   const rows=records.map(project);
   const indexed=new Map(rows.map(row=>[row.id,row]));
   if(indexed.size!==rows.length)throw fail(502,'飞书视图返回了重复记录。');
   const read=async id=>project(await api.get(id));
   const associationOf=task=>Object.fromEntries(localKeys.map(key=>[key,task[key]]));
   function check(id,revision){
    const row=indexed.get(id);
    if(!row)throw fail(404,'在当前飞书视图中找不到此任务。');
    if(row.revision!==revision)throw fail(409,'飞书记录已变更，请刷新后重试。');
    return row;
   }
   return {
    feishu:{name:view.view_name,url:viewUrl,columns:fields.displayFields,has:key=>fields.has(key)||localKeys.includes(key),
     requiresStyle:fields.has('style'),newToken:randomUUID,refreshMs},
    list:()=>rows,
    get:id=>indexed.get(id),
    projectTasks:projectId=>rows.filter(row=>row.jingliuProjectId===projectId),
    create:(task,token)=>serialize(async()=>{
     if(!CREATE_ID.test(token??''))throw fail(400,'请重新打开飞书排期草稿。');
     const input={delivered:false};
     for(const key of [...editorKeys,'workshopScriptId','workshopVersion']){
      if(fields.has(key)&&task[key]!==''&&task[key]!==null)input[key]=task[key];
     }
     const payload=Object.fromEntries(Object.entries(fields.encode(input)).filter(([,value])=>value!==null));
     const association=associationOf(task);
     await authorize();
     let recordId=journal.prepare(scope,token,actor,hash([payload,association]).toString('hex'));
     if(!recordId){
      const created=await api.create(payload,token);
      recordId=created.record_id;
      if(localKeys.length)journal.associate(scope,recordId,association);
      journal.confirm(scope,token,recordId);
     }
     const current=await read(recordId);
     if(Object.entries(input).some(([key,value])=>current[key]!==value))throw fail(409,'飞书记录已变更，请查看创建结果。');
     return current;
    }),
    update:(id,revision,task)=>serialize(async()=>{
     check(id,revision);
     const before=await read(id);
     if(before.revision!==revision)throw fail(409,'飞书记录已变更，请刷新后重试。');
     const changes=writeChanges(before,task,fields);
     const associationChange=localKeys.some(key=>task[key]!==before[key]);
     if(localKeys.includes('jingliuProjectId')&&task.jingliuProjectId!==before.jingliuProjectId&&before.delivered)changes.delivered=false;
     if(!Object.keys(changes).length&&!associationChange)return before;
     await authorize();
     const updated=Object.keys(changes).length
      ?await verifyWrite(before,changes,()=>read(id),()=>api.update(id,fields.encode(changes))):before;
     if(!associationChange)return updated;
     journal.associate(scope,id,associationOf(task));
     return read(id);
    }),
    setDelivery:(projectId,id,revision,delivered)=>serialize(async()=>{
     if(check(id,revision).jingliuProjectId!==projectId)throw fail(404,'此任务未关联当前项目。');
     const before=await read(id);
     if(before.jingliuProjectId!==projectId||before.revision!==revision)throw fail(409,'飞书记录已变更，请刷新后重试。');
     if(before.delivered===delivered)return before;
     const patch=fields.encode({delivered});
     await authorize();
     const deliveryStatus=fields.deliveryStatus({record_id:id,fields:patch});
     return verifyWrite(before,{delivered,deliveryStatus},()=>read(id),()=>api.update(id,patch));
    }),
   };
  },
 };
}
