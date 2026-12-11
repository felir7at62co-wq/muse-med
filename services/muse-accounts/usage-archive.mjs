/** Pack settled usage days into one gzip file each, keeping their saved totals, so a day costs one file instead of three per request.
 *
 * Runs as its own process (a daily timer, as the gateway user) on the gateway's usage root while the gateway keeps writing new records.
 * For each day older than `--after-days`: the reader computes and saves every account's totals; the day's records are written to
 * `archive/<day>.ndjson.gz` and read back; the marker `day-summaries/<day>/.archived.json` is written; only then is the day's directory
 * renamed away and removed. Queries then answer that day from the saved totals and list none of its records (usage-ledger-reader.mjs).
 * A day that fails any step keeps its records and gets no marker. `--restore <day>` unpacks a day and removes its marker.
 *
 * usage: usage-archive.mjs --root DIR --after-days N [--max-days N] [--files-per-second N]
 *        usage-archive.mjs --root DIR --restore YYYY-MM-DD
 */
import {createHash,randomUUID} from 'node:crypto';
import {closeSync,createReadStream,createWriteStream,existsSync,mkdirSync,openSync,readdirSync,readFileSync,realpathSync,renameSync,rmSync,statSync,writeFileSync,writeSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {createGunzip,createGzip} from 'node:zlib';
import {ARCHIVED,DAY,SUMMARIES,UUID,archivedDay,createUsageReader,stampOf} from './usage-ledger-reader.mjs';
import {validId} from './store.mjs';

/** Folder under the usage root that holds packed days. */
export const ARCHIVE='archive';
const KIND='muse-usage-day',FILE_NAME=/^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** An archive or restore step that stopped; the day is left with its records, or its archive, as it was. */
export class UsageArchiveError extends Error{
 constructor(message){super(message);this.name='UsageArchiveError';}
}

const byName=(left,right)=>left.name<right.name?-1:left.name>right.name?1:0;
function accountsOf(root,day){
 const entries=readdirSync(join(root,day),{withFileTypes:true}).sort(byName),odd=entries.find(entry=>!entry.isDirectory()||!validId(entry.name));
 if(odd)throw new UsageArchiveError(`${day}/${odd.name} is not an account folder`);
 return entries.map(entry=>entry.name);
}
const stampsOf=(root,day,accounts)=>JSON.stringify(accounts.map(id=>[id,stampOf(statSync(join(root,day,id)))]));
function writeAtomic(file,text){const temp=file+'.'+randomUUID()+'.tmp';writeFileSync(temp,text,{flag:'wx',mode:0o600});renameSync(temp,file);}
async function sha256File(file){const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');}
/** Decompress a gzip file chunk by chunk; a read or decompression error rejects the iteration. */
function gunzipped(file,encoding){
 const source=createReadStream(file),gunzip=createGunzip();
 source.on('error',error=>gunzip.destroy(error));source.pipe(gunzip);if(encoding)gunzip.setEncoding(encoding);
 return gunzip;
}
function removeDay(root,day){const doomed=join(root,`.removing-${day}`);renameSync(join(root,day),doomed);rmSync(doomed,{recursive:true,force:true});}

/** List the days an archive run takes.
 * @param {string} root Usage root.
 * @param {{now?:number, afterDays:number}} options Clock and the whole UTC days a day stays unpacked.
 * @returns {string[]} Days with records that are older than `afterDays` days before `now`, oldest first.
 */
export function archivableDays(root,{now=Date.now(),afterDays}){
 const cutoff=new Date(now-afterDays*86400000).toISOString().slice(0,10);
 return readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isDirectory()&&DAY.test(entry.name)&&entry.name<cutoff).map(entry=>entry.name).sort();
}

/** Pack one day's records, save its totals, mark it archived and remove its records.
 * A day whose marker exists but whose records are still present (a run stopped after the marker) has its records removed when no account
 * day changed since the marker was written.
 * @param {string} root Usage root.
 * @param {string} day UTC day older than any day the gateway still writes.
 * @param {{reader:ReturnType<typeof createUsageReader>}} options Reader that computes and saves the totals.
 * @returns {Promise<{day:string, records:number, accounts:number, bytes:number, resumed:boolean}>} What the day's archive holds.
 * @throws {UsageArchiveError|Error} When a step fails; `usage_corrupt` from the reader when a record cannot be read.
 */
export async function archiveDay(root,day,{reader}){
 if(!DAY.test(day))throw new UsageArchiveError(`${day} is not a UTC day`);
 const dir=join(root,day),earlier=archivedDay(root,day);
 if(earlier!==null){
  if(!existsSync(dir))throw new UsageArchiveError(`${day} is already archived`);
  if(stampsOf(root,day,accountsOf(root,day))!==JSON.stringify(Object.entries(earlier.accounts).map(([id,entry])=>[id,entry.stamp])))throw new UsageArchiveError(`${day} changed after it was packed; restore it or remove its marker by hand`);
  removeDay(root,day);
  return {day,records:earlier.records,accounts:Object.keys(earlier.accounts).length,bytes:earlier.bytes,resumed:true};
 }
 const accounts=accountsOf(root,day),stamps=stampsOf(root,day,accounts),cancelled=new Int32Array(new SharedArrayBuffer(4)),entries={};
 for(const [id,stamp]of JSON.parse(stamps)){
  const part=await reader.read({root,day,accountId:id,totals:true,page:null,cancelled,save:{stamp,settledLongAgo:true}});
  if(part.saved!==true)throw new UsageArchiveError(`the totals of ${day}/${id} were not saved`);
  entries[id]={stamp,records:0};
 }
 mkdirSync(join(root,ARCHIVE),{recursive:true,mode:0o700});
 const target=join(root,ARCHIVE,`${day}.ndjson.gz`),plain=join(root,ARCHIVE,`.${day}.${randomUUID()}.ndjson`),packed=plain+'.gz',written=createHash('sha256');
 let records=0;
 try{
  const fd=openSync(plain,'wx',0o600);
  try{
   const put=value=>{const line=JSON.stringify(value)+'\n';written.update(line);writeSync(fd,line);};
   put({version:1,kind:KIND,day});
   for(const id of accounts){
    for(const request of readdirSync(join(dir,id),{withFileTypes:true}).sort(byName)){
     if(!request.isDirectory()||!UUID.test(request.name))throw new UsageArchiveError(`${day}/${id}/${request.name} is not a request folder`);
     const folder=join(dir,id,request.name),files={};
     for(const file of readdirSync(folder,{withFileTypes:true}).sort(byName)){
      if(!file.isFile()||!FILE_NAME.test(file.name))throw new UsageArchiveError(`${day}/${id}/${request.name}/${file.name} is not a record file`);
      files[file.name]=readFileSync(join(folder,file.name),'utf8');
     }
     put({accountId:id,requestId:request.name,files});entries[id].records++;records++;
    }
   }
  }finally{closeSync(fd);}
  await pipeline(createReadStream(plain),createGzip(),createWriteStream(packed,{flags:'wx',mode:0o600}));
  const reread=createHash('sha256');let lines=0;
  for await(const chunk of gunzipped(packed)){reread.update(chunk);for(let at=chunk.indexOf(10);at!==-1;at=chunk.indexOf(10,at+1))lines++;}
  if(reread.digest('hex')!==written.digest('hex')||lines!==records+1)throw new UsageArchiveError(`${target} does not decompress to the records that were written`);
  renameSync(packed,target);
 }finally{rmSync(plain,{force:true});rmSync(packed,{force:true});}
 if(stampsOf(root,day,accountsOf(root,day))!==stamps)throw new UsageArchiveError(`${day} changed while it was packed`);
 const bytes=statSync(target).size;
 mkdirSync(join(root,SUMMARIES,day),{recursive:true,mode:0o700});
 writeAtomic(join(root,SUMMARIES,day,ARCHIVED),JSON.stringify({version:1,day,file:`${ARCHIVE}/${day}.ndjson.gz`,sha256:await sha256File(target),bytes,records,accounts:entries})+'\n');
 removeDay(root,day);
 return {day,records,accounts:accounts.length,bytes,resumed:false};
}

/** Unpack an archived day into its record folders and remove its marker; the archive file stays.
 * @param {string} root Usage root.
 * @param {string} day An archived UTC day.
 * @returns {Promise<{day:string, records:number}>} The records written back.
 * @throws {UsageArchiveError|Error} When the day is not archived, still has records, or its archive does not match its marker.
 */
export async function restoreDay(root,day){
 if(!DAY.test(day))throw new UsageArchiveError(`${day} is not a UTC day`);
 const marker=archivedDay(root,day);
 if(marker===null)throw new UsageArchiveError(`${day} is not archived`);
 if(existsSync(join(root,day)))throw new UsageArchiveError(`${day} still has its records`);
 if(marker.file!==`${ARCHIVE}/${day}.ndjson.gz`)throw new UsageArchiveError(`the marker of ${day} names ${marker.file}`);
 const file=join(root,marker.file);
 if(await sha256File(file)!==marker.sha256)throw new UsageArchiveError(`${file} does not match the marker of ${day}`);
 const staging=join(root,`.restoring-${day}`);rmSync(staging,{recursive:true,force:true});mkdirSync(staging,{mode:0o700});
 let header=false,records=0,rest='';
 const take=line=>{
  const value=JSON.parse(line);
  if(!header){if(value.version!==1||value.kind!==KIND||value.day!==day)throw new UsageArchiveError(`${file} is not the archive of ${day}`);header=true;return;}
  if(!validId(value.accountId)||!UUID.test(value.requestId)||typeof value.files!=='object'||value.files===null)throw new UsageArchiveError(`${file} holds a malformed record`);
  const folder=join(staging,value.accountId,value.requestId);mkdirSync(folder,{recursive:true,mode:0o700});
  for(const [name,text]of Object.entries(value.files)){
   if(!FILE_NAME.test(name)||typeof text!=='string')throw new UsageArchiveError(`${file} holds a malformed record`);
   writeFileSync(join(folder,name),text,{flag:'wx',mode:0o600});
  }
  records++;
 };
 try{
  for await(const chunk of gunzipped(file,'utf8')){const parts=(rest+chunk).split('\n');rest=parts.pop();for(const line of parts)take(line);}
  if(rest!==''||records!==marker.records)throw new UsageArchiveError(`${file} holds ${records} records, its marker ${marker.records}`);
  renameSync(staging,join(root,day));
 }finally{rmSync(staging,{recursive:true,force:true});}
 rmSync(join(root,SUMMARIES,day,ARCHIVED));
 return {day,records};
}

/** Run the archive or a restore from command-line arguments.
 * @param {string[]} argv Arguments after the script path.
 * @param {{now?:number, log?:(line:string)=>void}} [options] Clock and output.
 * @returns {Promise<number>} Exit status.
 */
export async function main(argv,{now=Date.now(),log=console.log}={}){
 const {values}=parseArgs({args:argv,strict:true,options:{root:{type:'string'},'after-days':{type:'string'},'max-days':{type:'string'},'files-per-second':{type:'string'},restore:{type:'string'}}});
 const whole=(name,least)=>{const value=Number(values[name]);if(!Number.isSafeInteger(value)||value<least)throw new UsageArchiveError(`--${name} must be a whole number of at least ${least}`);return value;};
 if(!values.root||!isAbsolute(values.root))throw new UsageArchiveError('--root must be an absolute path');
 const root=realpathSync(values.root);
 if(values.restore!==undefined){const done=await restoreDay(root,values.restore);log(`restored ${done.day}: ${done.records} records`);return 0;}
 // Two days cover records whose results arrive after midnight; a day the gateway may still write is never taken.
 const afterDays=whole('after-days',2),maxDays=values['max-days']===undefined?Infinity:whole('max-days',1);
 const reader=createUsageReader({readShare:1,idleMs:1000,...values['files-per-second']===undefined?{}:{filesPerSecond:whole('files-per-second',1)}});
 for(const entry of readdirSync(root,{withFileTypes:true}))if(entry.isDirectory()&&entry.name.startsWith('.removing-'))rmSync(join(root,entry.name),{recursive:true,force:true});
 for(const day of archivableDays(root,{now,afterDays}).slice(0,maxDays)){
  const done=await archiveDay(root,day,{reader});
  log(`archived ${done.day}: ${done.records} records of ${done.accounts} accounts in ${done.bytes} bytes${done.resumed?' (finished an earlier run)':''}`);
 }
 return 0;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
 main(process.argv.slice(2)).then(code=>{process.exitCode=code;},error=>{console.error(`usage archive FAILED: ${error.message}`);process.exitCode=1;});
}
