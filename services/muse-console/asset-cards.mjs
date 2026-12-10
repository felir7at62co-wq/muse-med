/**
 * Asset cards (资产卡): each person's Muse keeps a drama's image assets (characters, scenes, props, posters) on a card in
 * the drama's folder on that person's computer, and sends the console the card's latest state through
 * `POST /console/api/asset-cards` after every change. The console keeps one row per account and drama, replaced by each
 * newer card, so a page shows what the chat shows: the assets by kind, what is made, each version's cost and the version in
 * use. A card names its pictures by the gateway's result references, which the page signs for the viewer like every other
 * generation picture. It may carry each asset's prompt and how far Muse has read the script for the drama's assets; it
 * holds no paths or file contents.
 *
 * Who sees a card is the console's own scope rule (access.mjs): owner and administrators every card, a lead their own
 * and their members', a member their own.
 */
import {PROMPT_MAX} from './asset-generate.mjs';
import {transaction} from './state.mjs';
import {canSee} from './access.mjs';

/** Largest request body, in bytes. */
export const ASSET_CARD_BODY_MAX=512*1024;
/** Kinds of asset, in the order a card shows them. */
export const ASSET_KINDS=Object.freeze(['character','scene','prop','poster']);
const VERSION_STATES=new Set(['making','done','failed']),JUBIAN_STATES=new Set(['syncing','done','failed','no-project']);
const RATIOS=new Set(['1:1','2:3','3:2','3:4','4:3','9:16','16:9','21:9']);
const ITEMS_MAX=200,VERSIONS_MAX=50,TEXT_MAX=100,REASON_MAX=300,EPISODES_MAX=10_000;
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/,REF=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CONTROL=/[\u0000-\u001f\u007f]/,PROMPT_CONTROL=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * Create the asset card table.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {void}
 */
export function assetCardsSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS asset_cards(account TEXT NOT NULL,project TEXT NOT NULL,rev INTEGER NOT NULL,received_at INTEGER NOT NULL,body TEXT NOT NULL,
   PRIMARY KEY(account,project));
  CREATE INDEX IF NOT EXISTS asset_cards_project ON asset_cards(project);
  CREATE INDEX IF NOT EXISTS asset_cards_rev ON asset_cards(rev);`);
}

const invalid=field=>Object.assign(Error('invalid_field'),{status:400,field});
// Lengths count characters as Muse cuts them, so a name of 100 characters fits however many of them are emoji.
const size=value=>Array.from(value).length;
const text=(value,field,max=TEXT_MAX)=>{
 if(typeof value!=='string'||!value.trim()||size(value)>max||CONTROL.test(value))throw invalid(field);
 return value.trim();
};
// A reason is only read by people: its line breaks become spaces, a long one is cut and an empty one is left out, so one
// version's reason never keeps the rest of the card off the console.
const reasonOf=(value,field)=>{
 if(value===undefined||value===null)return undefined;
 if(typeof value!=='string')throw invalid(field);
 const said=value.replace(/[\u0000-\u001f\u007f\s]+/g,' ').trim();
 return said?Array.from(said).slice(0,REASON_MAX).join(''):undefined;
};
const fen=(value,field)=>{
 if(value===undefined)return undefined;
 if(value===null)return null;
 if(!Number.isSafeInteger(value)||value<0)throw invalid(field);
 return value;
};

/**
 * Read a card as Muse sends it, keeping only the fields a page shows.
 * @param {unknown} body Request body: `project` (the drama title), optional `read` (`{done, of}`: episodes of the script
 *   read for its assets), `items` with `id`, `category`, `name`, optional `ratio`, `picked`, `quote_fen` and `prompt`, and
 *   `versions` with `n`, `state`, optional `at`, `quote_fen`, `cost_fen`, `ref`, `reason` and `jubian`.
 * @returns {{project:string,read?:{done:number,of:number},items:object[]}} The card.
 * @throws {Error} 400 `invalid_field` naming the first field that cannot be read.
 */
export function readAssetCard(body){
 if(body===null||typeof body!=='object'||Array.isArray(body))throw invalid('body');
 const project=text(body.project,'project');
 const read=body.read;
 if(read!==undefined&&(read===null||typeof read!=='object'||!Number.isSafeInteger(read.of)||read.of<1||read.of>EPISODES_MAX||!Number.isSafeInteger(read.done)||read.done<0||read.done>read.of))throw invalid('read');
 if(!Array.isArray(body.items)||body.items.length>ITEMS_MAX)throw invalid('items');
 const items=body.items.map((item,index)=>{
  const at=`items[${index}]`;
  if(item===null||typeof item!=='object')throw invalid(at);
  if(typeof item.id!=='string'||!ID.test(item.id))throw invalid(`${at}.id`);
  if(!ASSET_KINDS.includes(item.category))throw invalid(`${at}.category`);
  if(item.picked!==undefined&&(!Number.isSafeInteger(item.picked)||item.picked<1))throw invalid(`${at}.picked`);
  if(item.ratio!==undefined&&!RATIOS.has(item.ratio))throw invalid(`${at}.ratio`);
  if(!Array.isArray(item.versions)||item.versions.length>VERSIONS_MAX)throw invalid(`${at}.versions`);
  const versions=item.versions.map((version,place)=>{
   const where=`${at}.versions[${place}]`;
   if(version===null||typeof version!=='object'||!Number.isSafeInteger(version.n)||version.n<1)throw invalid(`${where}.n`);
   if(!VERSION_STATES.has(version.state))throw invalid(`${where}.state`);
   if(version.ref!==undefined&&(typeof version.ref!=='string'||!REF.test(version.ref)))throw invalid(`${where}.ref`);
   const jubian=version.jubian;
   if(jubian!==undefined&&(jubian===null||typeof jubian!=='object'||!JUBIAN_STATES.has(jubian.state)))throw invalid(`${where}.jubian`);
   const out={n:version.n,state:version.state,quote_fen:fen(version.quote_fen,`${where}.quote_fen`)??null};
   const cost=fen(version.cost_fen,`${where}.cost_fen`);
   if(cost!==undefined)out.cost_fen=cost;
   if(typeof version.at==='string'&&version.at.length<=40)out.at=version.at;
   if(version.ref!==undefined)out.ref=version.ref;
   const reason=reasonOf(version.reason,`${where}.reason`);
   if(reason!==undefined)out.reason=reason;
   if(jubian!==undefined)out.jubian={state:jubian.state,...typeof jubian.asset_id==='string'&&jubian.asset_id.length<=40?{asset_id:jubian.asset_id}:{}};
   return out;
  });
  const quote=fen(item.quote_fen,`${at}.quote_fen`);
  // A prompt keeps its tabs and line breaks (a CR LF reads as a line break).
  const prompt=typeof item.prompt==='string'?item.prompt.replace(/\r\n?/g,'\n').trim():item.prompt;
  if(prompt!==undefined&&(typeof prompt!=='string'||!prompt||size(prompt)>PROMPT_MAX||PROMPT_CONTROL.test(prompt)))throw invalid(`${at}.prompt`);
  return {id:item.id,category:item.category,name:text(item.name,`${at}.name`),...item.picked===undefined?{}:{picked:item.picked},...item.ratio===undefined?{}:{ratio:item.ratio},
   ...quote===undefined?{}:{quote_fen:quote},...prompt===undefined?{}:{prompt},versions};
 });
 return {project,...read===undefined?{}:{read:{done:read.done,of:read.of}},items};
}

/**
 * Keep an account's newest card of one drama, replacing the one before.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{account:string,body:unknown,now:number}} input Sender, request body and time of receipt.
 * @returns {{project:string,rev:number,items:number}} What was kept.
 */
export function putAssetCard(db,{account,body,now}){
 const card=readAssetCard(body);
 return transaction(db,()=>{
  const rev=Number(db.prepare('SELECT coalesce(max(rev),0)+1 value FROM asset_cards').get().value);
  db.prepare(`INSERT INTO asset_cards(account,project,rev,received_at,body) VALUES(?,?,?,?,?)
   ON CONFLICT(account,project) DO UPDATE SET rev=excluded.rev,received_at=excluded.received_at,body=excluded.body`).run(account,card.project,rev,now,JSON.stringify(card));
  return {project:card.project,rev,items:card.items.length};
 });
}

/**
 * The cards of one drama the viewer may see, newest first.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{project:string,scope:{all:boolean,sees:Set<string>|null}}} filter Drama and the viewer's scope.
 * @returns {Array<{account:string,receivedAt:number,rev:number,read:{done:number,of:number}|null,items:object[]}>} Cards.
 */
export function assetCardsOf(db,{project,scope}){
 let rows;
 try{rows=db.prepare('SELECT account,rev,received_at,body FROM asset_cards WHERE project=? ORDER BY received_at DESC').all(project);}
 catch{return [];}
 return rows.filter(row=>canSee(scope,row.account))
  .map(row=>{const card=JSON.parse(row.body);return {account:row.account,receivedAt:row.received_at,rev:row.rev,read:card.read??null,items:card.items};});
}

/**
 * The name of each picture the cards of a drama show, by its reference: an asset's name, with the version number when the
 * asset has more than one picture. The newest card names a picture first.
 * @param {Array<{items:object[]}>} cards Cards from `assetCardsOf`, newest first.
 * @returns {Map<string,string>} Reference → name.
 */
export function assetLabels(cards){
 const labels=new Map();
 for(const card of cards)for(const item of card.items){
  const made=item.versions.filter(version=>version.ref);
  for(const version of made)if(!labels.has(version.ref))labels.set(version.ref,made.length>1?`${item.name} · v${version.n}`:item.name);
 }
 return labels;
}

/**
 * Dramas that have a card the viewer may see, with the newest time, for the asset library's list.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{all:boolean,sees:Set<string>|null}} scope The viewer's scope.
 * @returns {Map<string,number>} Drama → newest card time.
 */
export function assetCardProjects(db,scope){
 const out=new Map();
 let rows;
 try{rows=db.prepare('SELECT account,project,received_at FROM asset_cards').all();}
 catch{return out;}
 for(const row of rows)if(canSee(scope,row.account))out.set(row.project,Math.max(out.get(row.project)??0,row.received_at));
 return out;
}
