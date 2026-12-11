/**
 * Who made a drama's pictures and videos, and what it cost (owner 12-11: 「项目卡片上能看到这个项目的花费，项目里面也有地方能看到谁参与过生成，
 * 花了多少钱」): one row per person from the console's copy of the generation jobs, which holds only what was made through
 * our gateway; what someone makes on 剧变's own site is not in it. Money shows only for the people whose money the viewer
 * may see, like everywhere in the console.
 */
import {generationsConnected} from './generations.mjs';

// Kinds that make video, as the project pages count them.
const VIDEO_KINDS="('video','upscale','erase')";

/**
 * The people who made a drama's pictures and videos.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {string} name Drama title, exactly as recorded.
 * @param {{scope:{all?:boolean,sees?:Set<string>|null}}} options The viewer's scope.
 * @returns {{people:{account:string,images:number,videos:number,fen:number|null,unpriced:number,lastAt:number}[],fen:number,unpriced:number,hidden:boolean}|null}
 * Each person's image and video calls and, when the viewer may see it, the money (null otherwise), most money first, then
 * most calls; the money the viewer sees in all, the calls in it with no price yet, and whether someone's money is hidden.
 * Null when generation records are not copied.
 */
export function projectPeople(db,name,{scope}){
 if(!generationsConnected(db)||typeof name!=='string'||!name)return null;
 const rows=db.prepare(`SELECT account_id AS account,SUM(kind IN ${VIDEO_KINDS}) AS videos,SUM(kind NOT IN ${VIDEO_KINDS}) AS images,
  SUM(CASE WHEN cost_fen IS NOT NULL AND cost_state IS NOT 'unpriced' THEN cost_fen ELSE 0 END) AS fen,
  SUM(cost_fen IS NULL OR cost_state IS 'unpriced') AS unpriced,MAX(started_at) AS last_at
  FROM generations WHERE project=? GROUP BY account_id`).all(name);
 const sees=account=>!!scope.all||!!scope.sees?.has(account);
 const people=rows.map(row=>({account:row.account,images:Number(row.images),videos:Number(row.videos),fen:sees(row.account)?Number(row.fen):null,
  unpriced:sees(row.account)?Number(row.unpriced):0,lastAt:Number(row.last_at)}))
  .sort((a,b)=>(b.fen??-1)-(a.fen??-1)||b.images+b.videos-(a.images+a.videos)||a.account.localeCompare(b.account));
 return {people,fen:people.reduce((sum,person)=>sum+(person.fen??0),0),unpriced:people.reduce((sum,person)=>sum+person.unpriced,0),hidden:people.some(person=>person.fen===null)};
}
