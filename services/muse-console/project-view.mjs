/**
 * What a drama's pages show, put together from what the console already holds: how far it is, its assets from the asset
 * cards and the generation records, and the shots that use each asset.
 */
import {assetsByName,pickProject} from './video-workbench.mjs';

/** The four steps of a drama, in the order its progress bar draws them. */
export const STEP_WORDS=Object.freeze(['剧本','资产','出片','交付']);
/** The kinds of asset the asset page lists, in tab order. */
export const SHELF_KINDS=Object.freeze([['character','角色'],['scene','场景'],['prop','道具'],['poster','海报'],['other','其他']]);
// Shots are read one episode at a time, so a drama with more episodes than this does not say where its assets are used.
const USES_EPISODES=30;

/**
 * The step a drama is on: delivered when its 进度 says so, 交付 while it waits to be delivered, else the furthest of 出片
 * and 资产 its records reach, else 剧本.
 * @param {{steps:boolean[],status:{name:string}|null}} row A row of `projectTableOf`.
 * @returns {{at:number,done:boolean,word:string}} The step (1–4), whether the drama is delivered, and the word shown.
 */
export function stageOfRow(row){
 if(row.steps[3])return {at:4,done:true,word:'已交付'};
 const at=row.status?.name==='待交付'?4:row.steps[2]?3:row.steps[1]?2:1;
 return {at,done:false,word:STEP_WORDS[at-1]};
}

/**
 * One drama's assets: those on the asset cards, one per name (the viewer's own card first), then the asset pictures its
 * records hold that no card names.
 * @param {{cards:Array<{account:string,items:object[]}>,viewer:string,pictures:{ref:string,prompt:string}[]}} input Cards the viewer
 * may see and the asset pictures of the generation records.
 * @returns {{key:string,name:string,kind:string,state:'making'|'done'|'failed'|'none',picked:number|null,prompt:string|null,ratio:string|null,
 * versions:{n:number,state:string,ref:string|null,reason:string|null,fen:number|null}[]}[]} Assets in card order; `picked` is the
 * version in use: the card's choice, else its newest done version.
 */
export function assetShelf({cards,viewer,pictures}){
 const named=[...assetsByName(cards,viewer).values()].map(item=>{
  const versions=item.versions.map(version=>({n:version.n,state:version.state,ref:version.ref??null,reason:version.reason??null,fen:version.cost_fen??null}));
  const done=versions.filter(version=>version.state==='done');
  const picked=(done.find(version=>version.n===item.picked)??done.at(-1))?.n??null;
  const state=versions.some(version=>version.state==='making')?'making':picked!==null?'done':versions.length?'failed':'none';
  return {key:'n:'+item.name,name:item.name,kind:item.category,state,picked,prompt:item.prompt??null,ratio:item.ratio??null,versions};
 });
 const held=new Set(cards.flatMap(card=>card.items.flatMap(item=>item.versions.map(version=>version.ref))).filter(Boolean));
 const loose=pictures.filter(picture=>!held.has(picture.ref)).map(picture=>({key:'r:'+picture.ref,name:picture.prompt||'—',kind:'other',state:'done',picked:1,prompt:null,ratio:null,
  versions:[{n:1,state:'done',ref:picture.ref,reason:null,fen:picture.fen??null}]}));
 return [...named,...loose];
}

/**
 * How far Muse has read the script for the drama's assets, as the cards say: the viewer's own card first, then the newest.
 * @param {Array<{account:string,read:{done:number,of:number}|null}>} cards Cards the viewer may see, newest first.
 * @param {string} viewer The viewer's account.
 * @returns {{done:number,of:number}|null} Episodes read and in the script, or null when no card says.
 */
export function readProgress(cards,viewer){
 return [...cards.filter(card=>card.account===viewer),...cards.filter(card=>card.account!==viewer)].find(card=>card.read)?.read??null;
}

/**
 * The shots that name each asset, across the episodes of the drama's video project.
 * @param {{source:ReturnType<typeof import('./video-workbench.mjs').createVideoProjectsSource>|null,cookie:string,viewer:string,name:string}} input
 * The gateway reader, the viewer's session and account, and the drama.
 * @returns {Promise<Map<string,{episode:number,shot:string,index:number}[]>|null>} Asset name → its shots; null when it
 * cannot be told: the video records cannot be read, or more than 30 episodes have shots.
 */
export async function assetUses({source,cookie,viewer,name}){
 if(!source)return null;
 try{
  const found=pickProject(await source.projects(cookie),{name,viewer});
  if(!found)return new Map();
  const episodes=((await source.project(cookie,found.id)).episodes??[]).filter(episode=>episode.shots>0);
  if(episodes.length>USES_EPISODES)return null;
  const uses=new Map();
  for(const episode of await Promise.all(episodes.map(item=>source.episode(cookie,item.id))))episode.shots.forEach((shot,index)=>{
   for(const asset of new Set((shot.assets??[]).map(item=>item.asset))){
    const list=uses.get(asset)??[];
    list.push({episode:episode.number,shot:shot.id,index:index+1});
    uses.set(asset,list);
   }
  });
  return uses;
 }catch(error){if(error?.name!=='SourceError')throw error;return null;}
}
