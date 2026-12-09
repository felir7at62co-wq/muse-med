/**
 * 演练 of the 剧本库 / 储备栏 split (owner 12-09): how many scripts of a console database each side shows. Nothing is
 * written; the split is read from the scripts as they are (`reserveIds`), so releasing the pages is what moves them.
 *
 *   node reserve-plan.mjs <console state database>
 */
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {reserveScripts} from './scripts.mjs';

/**
 * Count the split. Reads only.
 * @param {DatabaseSync} db Console state database.
 * @returns {{total:number,library:number,reserve:number,transcribe:number,shell:number,claimed:number,final:number}}
 *  All scripts, those 剧本库 shows and those 储备栏 takes; of the latter, the transcriptions, the 剧壳 imports, those a group
 *  holds and those marked 定稿.
 */
export function planReserve(db){
 const total=db.prepare('SELECT count(*) n FROM scripts').get().n,rows=reserveScripts(db),count=test=>rows.filter(test).length;
 return {total,library:total-rows.length,reserve:rows.length,transcribe:count(row=>row.kind==='transcribe'),shell:count(row=>row.kind==='shell'),
  claimed:count(row=>row.claim),final:count(row=>row.status==='final')};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const path=process.argv[2];
 if(!path){process.stderr.write('usage: node reserve-plan.mjs <console state database>\n');process.exit(2);}
 const db=new DatabaseSync(path,{readOnly:true});
 const plan=planReserve(db);
 db.close();
 process.stdout.write(`剧本一共 ${plan.total} 本：留在剧本库 ${plan.library} 本，挪到储备栏 ${plan.reserve} 本。\n`
  +`挪过去的里面：视频转写 ${plan.transcribe}，剧壳导入 ${plan.shell}，有组在做的 ${plan.claimed}，标着定稿的 ${plan.final}。\n`);
}
