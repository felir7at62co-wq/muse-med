/**
 * The scripts one 对照考试名单 entry holds, with their text, for grading:
 * `node exam-originals.mjs --db <console state.sqlite> --entry <id> [--records <export.sqlite>]` prints one JSON document with
 * the entry, its sentence, whether it is open, and each held script's current version with every episode. It opens the
 * databases read-only and works the same after the entry opened.
 *
 * It is for a scoring program that compares a handed-in script with the original and prints only numbers. Run it under an
 * account that can read the state database and that no Bot can use (for example through a sudo rule that allows only the
 * scoring program); run from a Bot's own shell, the text would reach the conversation.
 */
import {realpathSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {examFamilies} from './exams.mjs';

const USAGE='usage: node exam-originals.mjs --db <console state.sqlite> --entry <id> [--records <export.sqlite>]';

/**
 * One entry's family with the text of every script it holds.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{entry:number,records?:import('node:sqlite').DatabaseSync|null}} input Entry id, and the export database for the spend
 *  table's 剧目 and 上线剧名.
 * @returns {{entry:object,note:string,open:object|null,scripts:Array<{id:number,title:string,kind:string|null,status:string,version:number,
 *  episodes:Array<{order:number,title:string,content:string}>}>}|null} The family, oldest script first; null when no such entry exists.
 */
export function examOriginals(db,{entry,records=null}){
 const family=examFamilies(db,{records}).find(item=>item.entry.id===entry);
 if(!family)return null;
 const read=db.prepare(`SELECT s.id,s.title,s.kind,s.status,s.current_version version,v.episodes_json FROM scripts s
  JOIN script_versions v ON v.script_id=s.id AND v.number=s.current_version WHERE s.id=?`);
 const scripts=[...family.scripts].sort((a,b)=>a-b).map(id=>read.get(id)).filter(Boolean)
  .map(({episodes_json,...row})=>({...row,episodes:JSON.parse(episodes_json).map(({order,title,content})=>({order,title,content}))}));
 return {entry:family.entry,note:family.note,open:family.open,scripts};
}

/**
 * Command entry: print one entry's family as JSON.
 * @param {string[]} [args] Command arguments.
 * @returns {void}
 * @throws {Error} A usage error, or `no exam entry <id>`.
 */
export function main(args=process.argv.slice(2)){
 const {values}=parseArgs({args,options:{db:{type:'string'},entry:{type:'string'},records:{type:'string'}}});
 if(!values.db||!/^\d{1,12}$/.test(values.entry??''))throw Error(USAGE);
 const db=new DatabaseSync(values.db,{readOnly:true});
 const records=values.records?new DatabaseSync(values.records,{readOnly:true}):null;
 try{
  const found=examOriginals(db,{entry:Number(values.entry),records});
  if(!found)throw Error('no exam entry '+values.entry);
  process.stdout.write(JSON.stringify(found)+'\n');
 }finally{db.close();records?.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
 try{main();}catch(error){console.error(String(error?.message??error));process.exitCode=1;}
}
