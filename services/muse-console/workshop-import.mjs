/**
 * One-time import of the old Script Workshop's finalized scripts into the console store.
 * Input: two NDJSON files made with psql `row_to_json` from `script_library` and `script_library_versions` only.
 * Usage: node workshop-import.mjs --scripts <script_library.ndjson> --versions <script_library_versions.ndjson> [--dry-run] [<console-state.sqlite>]
 */
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {addVersion,scriptsSchema,episodesSha256,pythonJsonDumps} from './scripts.mjs';

export {pythonJsonDumps};
/** Totals the live Workshop store is expected to show. */
export const EXPECTED={scripts:5,episodes:385,chars:735877,versions:11};

/**
 * Parse NDJSON text; blank lines are skipped.
 * @param {string} text NDJSON.
 * @returns {object[]} Rows.
 */
export const parseNdjson=text=>text.split('\n').filter(line=>line.trim()).map((line,index)=>{try{return JSON.parse(line);}catch{throw new Error('bad JSON on line '+(index+1));}});

const toMs=value=>{
 if(value===null||value===undefined)return null;
 const text=String(value).trim().replace(' ','T'),ms=Date.parse(/(Z|[+-]\d\d(:?\d\d)?)$/.test(text)?text:text+'Z');
 return Number.isFinite(ms)?ms:null;
};
const episodesOf=content=>{const list=typeof content==='string'?JSON.parse(content):content;if(!Array.isArray(list))throw new Error('content is not a list');return list;};
const charsOf=episodes=>episodes.reduce((sum,episode)=>sum+[...String(episode.content??'')].length,0);

/**
 * Check every version's checksum and compute totals, without writing anything.
 * Totals count each script's latest version (episodes, characters) plus every version.
 * @param {{scripts:object[],versions:object[]}} input Rows of the two tables.
 * @returns {{scripts:{row:object,versions:object[],latest:object}[],totals:{scripts:number,episodes:number,chars:number,versions:number,declaredChars:number},problems:string[]}} Plan and problems; any problem means the import must not write.
 */
export function plan({scripts,versions}){
 const problems=[],byEntry=new Map();
 for(const row of scripts)byEntry.set(row.id,{row,versions:[]});
 for(const version of versions){
  const entry=byEntry.get(version.entry_id);
  if(!entry){problems.push(`version ${version.id} belongs to unknown script ${version.entry_id}`);continue;}
  let episodes;
  try{episodes=episodesOf(version.content);}catch(error){problems.push(`version ${version.id}: ${error.message}`);continue;}
  const sha=episodesSha256(episodes);
  if(sha!==version.sha256)problems.push(`checksum mismatch: script ${entry.row.id} version ${version.number} (stored ${version.sha256}, computed ${sha})`);
  entry.versions.push({...version,episodes,chars:charsOf(episodes)});
 }
 const out=[];
 const totals={scripts:0,episodes:0,chars:0,versions:0,declaredChars:0};
 for(const entry of byEntry.values()){
  entry.versions.sort((a,b)=>a.number-b.number);
  const latest=entry.versions.find(version=>version.number===entry.row.latest_version)??entry.versions.at(-1);
  if(!latest){problems.push(`script ${entry.row.id} has no versions`);continue;}
  out.push({row:entry.row,versions:entry.versions,latest});
  totals.scripts++;totals.episodes+=latest.episodes.length;totals.chars+=latest.chars;totals.versions+=entry.versions.length;totals.declaredChars+=Number(entry.row.words)||0;
 }
 return {scripts:out,totals,problems};
}

/**
 * Run the import. Refuses to write when `plan` found any problem; safe to rerun (existing versions are skipped).
 * @param {{scripts:string,versions:string,state?:string,dryRun?:boolean}} options NDJSON paths, console state database path (not needed for a dry run) and mode.
 * @returns {{totals:object,problems:string[],written:number|null,expectedMatch:boolean}} Result; `written` is the number of new versions, null for a dry run or a refusal.
 */
export function runImport({scripts,versions,state,dryRun=false}){
 const result=plan({scripts:parseNdjson(readFileSync(scripts,'utf8')),versions:parseNdjson(readFileSync(versions,'utf8'))});
 const {totals,problems}=result;
 const expectedMatch=Object.keys(EXPECTED).every(key=>totals[key]===EXPECTED[key]);
 if(dryRun||problems.length)return {totals,problems,written:null,expectedMatch};
 if(!state)throw new Error('console state database path is required');
 const db=new DatabaseSync(state);
 let written=0;
 try{
  scriptsSchema(db);
  db.exec('BEGIN IMMEDIATE');
  for(const {row,versions:list,latest} of result.scripts){
   for(const version of list){
    const current=version===latest;
    const meta={title:row.title,workId:row.origin_work_id??undefined,kind:row.kind??undefined,style:row.style??undefined,status:'final',episodesTotal:latest.episodes.length,createdAt:toMs(row.created_at)??undefined};
    const done=addVersion(db,{scriptKey:'workshop:'+row.id,meta:current?meta:{title:row.title,createdAt:meta.createdAt},episodes:version.episodes,submittedBy:'workshop-user:'+(version.created_by??row.owner_id),submittedAt:toMs(version.created_at)??toMs(row.updated_at)??Date.now(),source:'workshop',sourceRef:`workshop:${row.id}:${version.number}`,number:version.number});
    if(done.created)written++;
   }
  }
  db.exec('COMMIT');
 }catch(error){
  if(db.isTransaction)db.exec('ROLLBACK');
  throw error;
 }finally{db.close();}
 return {totals,problems,written,expectedMatch};
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),flag=name=>{const at=args.indexOf(name);return at<0?undefined:args[at+1];};
 const dryRun=args.includes('--dry-run'),state=args.find((arg,index)=>!arg.startsWith('--')&&!['--scripts','--versions'].includes(args[index-1]));
 try{
  const out=runImport({scripts:flag('--scripts'),versions:flag('--versions'),state,dryRun});
  const {totals}=out;
  console.log(`scripts ${totals.scripts}, episodes ${totals.episodes}, chars ${totals.chars} (declared ${totals.declaredChars}), versions ${totals.versions}`);
  console.log(`expected ${EXPECTED.scripts} / ${EXPECTED.episodes} / ${EXPECTED.chars} / ${EXPECTED.versions}: ${out.expectedMatch?'match':'DIFFERENT'}`);
  console.log(out.problems.length?'checksums: PROBLEMS\n'+out.problems.join('\n'):'checksums: all match');
  if(out.problems.length){console.error('refusing to write');process.exitCode=1;}
  else if(out.written===null)console.log('dry run, nothing written');
  else console.log(`wrote ${out.written} new versions`);
 }catch(error){console.error(error.message);process.exitCode=1;}
}
