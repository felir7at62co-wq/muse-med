/**
 * How the console names who did something (owner 2026-12-02): 「人名 · Bot名」 when a Bot did it, the person's name alone
 * when they did it themselves on the web, and 「未知 · Bot名」 when the Bot's owner cannot be found — never a Bot name on
 * its own and never both mixed in one sentence. Every page and every JSON reader Muse uses takes its text from here.
 *
 * Muse on a person's computer counts as the Bot 「Muse」. The cloud production Bots that write the transcription folders
 * run under the owner's account, so their work reads 「<owner> · <Bot>」.
 * @module
 */

/** What stands in for a person the console cannot find. */
export const UNKNOWN='未知';
/** The Bot name Muse itself goes by when no named Bot is known. */
export const MUSE='Muse';

const clean=value=>typeof value==='string'?value.trim():'';

/**
 * One 「谁」: the person, then the Bot when a Bot did it.
 * @param {string|null|undefined} person The person's name (null when not known).
 * @param {string|null|undefined} [bot] The Bot's name (null or empty when the person did it themselves).
 * @returns {string} 「人名 · Bot名」, 「人名」, 「未知 · Bot名」, or 「—」 when neither is known.
 */
export function whoText(person,bot){
 const name=clean(person),by=clean(bot);
 if(!by)return name||'—';
 return (name||UNKNOWN)+' · '+by;
}

// Version sources whose 「谁」 is a data source rather than a person or a Bot: they read as they are.
const SOURCES=new Set(['shell','jubian','workshop']);

/**
 * Names for one request: by account and Bot, and by script version.
 * @param {{nameOf:(account:string)=>string,owner?:string|null}} names The console's names and the owner's account.
 * @returns {{of:(input:{account?:string|null,bot?:string|null,cloud?:boolean})=>string,version:(row:{source?:string|null,submitted_by?:string|null,account?:string|null,bot?:string|null})=>string}}
 * `of` names an account and its Bot (`cloud` means a cloud production Bot, which belongs to the owner); `version` names
 * who saved a script version from its stored source, name, account and Bot.
 */
export function whoReader({nameOf,owner=null}){
 const name=account=>account?nameOf(account):null;
 const of=({account=null,bot=null,cloud=false}={})=>whoText(name(account)??(cloud?name(owner):null),bot);
 const version=row=>{
  const by=clean(row?.submitted_by);
  if(row?.source==='muse')return whoText(name(row.account)??(by||null),clean(row.bot)||MUSE);
  // A transcription folder is written by a cloud production Bot; its name is what the folder says.
  if(row?.source==='folder')return by?of({bot:by,cloud:true}):'—';
  if(SOURCES.has(row?.source))return by||'—';
  return name(row?.account)??(by||'—');
 };
 return {of,version};
}

/**
 * `whoReader` for one request: the console's names and the owner named in the roles file.
 * @param {{names:{nameOf:(account:string)=>string},config?:{roles?:{owner?:string}}}} ctx Request context.
 * @returns {ReturnType<typeof whoReader>} Names for this request.
 */
export const whoFor=ctx=>whoReader({nameOf:ctx.names.nameOf,owner:ctx.config?.roles?.owner??null});

/**
 * Who sent a 放行记录 row: a person by the name they gave, a Bot as 「人名 · Bot名」 under the account that sent the row.
 * @param {(account:string)=>string} nameOf Names by account.
 * @param {{account:string,by:{kind:'person'|'bot',name:string}}} row A row from `listReleases`.
 * @returns {string} The text.
 */
export const releaseWho=(nameOf,row)=>row.by?.kind==='bot'?whoText(nameOf(row.account),row.by.name):whoText(row.by?.name);
