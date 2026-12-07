/**
 * 考题指纹: the file the cloud Muse checks a write into its 知识库/ against while a 考题 is under exam (the plan's stage 2b).
 * Muse's write, edit and apply_patch (muse-account knowledge-guard.ts) and the knowledge base's git hooks
 * (deploy/cloud-muse/kb-guard/kb_guard.py) refuse text that repeats a held original or names a held drama; they say only
 * that the text cannot go in, and log which entry it hit where Bots do not read.
 *
 * The file holds no plain text. For every 考题 entry not yet opened (`category` exam, `examFamilies` open is null) it keeps,
 * hashed with the file's salt:
 * - the current version of every script the entry holds, its episodes folded together and cut into GRAM-character pieces
 *   at every GRAM-th position, one string of hashes per script in order. A check refuses text that repeats RUN pieces of one
 *   script in a row, which shares at least `GRAM * RUN` (60) characters with it; every shared run of `runCaught()` (71)
 *   characters or more contains such pieces wherever it starts;
 * - its drama names (`dramaKey`, NAME_MIN folded characters or more) by length, which a checker looks for in every window of
 *   that length of the folded text;
 * - its 剧壳 ids as `shell:<id>` and its work ids as `work:<id>` (WORK_MIN characters or more), which a checker compares with
 *   the letter-and-digit words of the text: a 剧壳 id after 「剧壳」 or on a `shells` line, a work id anywhere.
 * The hash of a value is the first HASH_BYTES bytes of SHA-256 over the salt and the value's UTF-8. Lengths and positions
 * count code points. A Bot can read the file: hashing names or ids it already suspects would tell it which are held, which
 * its tool calls would show (exam-audit.mjs).
 *
 * The file is written with the gateway's exam file (exams.mjs `writeExamFile`): when the list changes, every 10 minutes,
 * and by root's exam-open.mjs when an entry opens. The salt stays the one the file already has.
 * @module
 */
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {writeAtomic} from './access.mjs';
import {examFamilies} from './exams.mjs';

/** Piece length in folded characters. */
export const GRAM=12;
/** Pieces of one original in a row that refuse a write: 60 characters or more. */
export const RUN=5;
/** Shortest folded drama name looked for; shorter ones would match ordinary words. */
export const NAME_MIN=3;
/** Shortest work id looked for. */
export const WORK_MIN=6;
/** Bytes kept of each hash. */
export const HASH_BYTES=8;
const SALT_BYTES=16;

/**
 * The shortest run of characters shared with an original that a check always finds: from any start it covers RUN whole
 * pieces at the original's GRAM-character stride.
 * @returns {number} `GRAM * (RUN + 1) - 1`, 71 with these values; runs of `GRAM * RUN` (60) or more may be found.
 */
export const runCaught=()=>GRAM*(RUN+1)-1;

/**
 * Fold a text as every check folds it: NFKC, without whitespace (JavaScript's and Python's), punctuation or symbols, lower
 * case. Python's kb_guard.py folds the same way.
 * @param {unknown} text Text.
 * @returns {string} Folded text.
 */
export function guardFold(text){
 return String(text??'').normalize('NFKC').replace(/[\s\x1c-\x1f\x85\p{P}\p{S}]/gu,'').toLowerCase();
}

/**
 * Hash one value.
 * @param {Buffer} salt Salt.
 * @param {string} value Value.
 * @returns {Buffer} The first HASH_BYTES bytes of SHA-256 over the salt and the value's UTF-8.
 */
export function guardHash(salt,value){
 return createHash('sha256').update(salt).update(value,'utf8').digest().subarray(0,HASH_BYTES);
}

/**
 * The hashes of a folded text's pieces at every GRAM-th code point, in order.
 * @param {Buffer} salt Salt.
 * @param {string} folded Folded text.
 * @returns {Buffer} HASH_BYTES bytes per piece.
 */
export function pieceHashes(salt,folded){
 const points=Array.from(folded),out=[];
 for(let at=0;at+GRAM<=points.length;at+=GRAM)out.push(guardHash(salt,points.slice(at,at+GRAM).join('')));
 return Buffer.concat(out);
}

// A 剧壳 id after 「剧壳」 may be written with leading zeros, which a checker drops.
const shellIds=id=>[...new Set([id,id.replace(/^0+(?=.)/,'')])].map(value=>'shell:'+value);

/**
 * The fingerprint document of the 考题 entries not yet opened.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{records?:import('node:sqlite').DatabaseSync|null,now:number,salt:Buffer}} input The export database (spend names, see
 *  `examFamilies`), the time and the salt.
 * @returns {{version:1,generated_at:number,salt:string,gram:number,run:number,entries:Array<{id:number,texts:string[],
 *  names:Record<string,string[]>,ids:string[]}>}} Document; hashes in base64, `texts` one string per held script with a
 *  current version, `names` by folded length.
 */
export function examGuardDocument(db,{records=null,now,salt}){
 const read=db.prepare(`SELECT v.episodes_json FROM scripts s JOIN script_versions v ON v.script_id=s.id AND v.number=s.current_version WHERE s.id=?`);
 const entries=examFamilies(db,{records}).filter(family=>family.entry.category==='exam'&&family.open===null).map(family=>{
  const texts=[...family.scripts].sort((a,b)=>a-b).map(id=>read.get(id)).filter(Boolean)
   .map(row=>pieceHashes(salt,guardFold(JSON.parse(row.episodes_json).map(episode=>episode.content).join('\n'))).toString('base64'));
  const names={};
  for(const name of new Set([...family.names].map(guardFold))){
   const length=Array.from(name).length;
   if(length>=NAME_MIN)(names[length]??=[]).push(guardHash(salt,name).toString('base64'));
  }
  const ids=[...family.shells].flatMap(shellIds).concat([...family.works].map(work=>work.slice(work.indexOf(':')+1)).filter(id=>id.length>=WORK_MIN).map(id=>'work:'+id));
  return {id:family.entry.id,texts,names,ids:[...new Set(ids)].map(value=>guardHash(salt,value).toString('base64'))};
 });
 return {version:1,generated_at:now,salt:salt.toString('base64'),gram:GRAM,run:RUN,entries};
}

// The salt of the file already written, so a check that loaded it keeps matching until it reloads.
function currentSalt(path){
 try{
  const salt=Buffer.from(JSON.parse(readFileSync(path,'utf8')).salt,'base64');
  if(salt.length===SALT_BYTES)return salt;
 }catch{/* no file yet, or one that cannot be read: a new salt */}
 return randomBytes(SALT_BYTES);
}

/**
 * Write the fingerprint file now.
 * @param {{config:{examGuardFile:string|null},state:import('node:sqlite').DatabaseSync,records?:()=>import('node:sqlite').DatabaseSync|null,now:number}} deps
 *  Configuration, state, the export database when there is one, and the time.
 * @returns {boolean} False when no fingerprint file is configured.
 */
export function writeExamGuardFile({config,state,records,now}){
 if(!config.examGuardFile)return false;
 writeAtomic(config.examGuardFile,JSON.stringify(examGuardDocument(state,{records:records?.()??null,now,salt:currentSalt(config.examGuardFile)})));
 return true;
}
