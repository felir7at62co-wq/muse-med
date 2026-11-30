/**
 * 受众分组 (受众画像库, 2026-11-30): the audience groups a drama is written for, and the system's guess of a drama's group from
 * its title and platform tags. The groups, their names, which ones are the main ones and the words that point to each
 * live in a JSON file (segments.json beside this module, or the file `MUSE_CONSOLE_SEGMENTS_FILE` names), so they change
 * without a code change while the owner and the director settle them. A group's `id` is what the script library stores;
 * renaming a group changes only its `name`.
 */
import {readFileSync} from 'node:fs';

const fail=message=>{throw Object.assign(Error('segments file: '+message),{code:'invalid_segments'});};

/**
 * Read and check a segments file.
 * @param {string|URL} [file] Path; default segments.json beside this module.
 * @returns {{version:string,undecided:string,segments:{id:string,name:string,main:boolean,gender:'female'|'male'|null,words:string[]}[]}} Groups in the order pages show them.
 */
export function loadSegments(file=new URL('./segments.json',import.meta.url)){
 let raw;
 try{raw=JSON.parse(readFileSync(file,'utf8'));}catch(error){fail(error.message);}
 if(!raw||typeof raw!=='object'||!Array.isArray(raw.segments)||!raw.segments.length||raw.segments.length>20)fail('needs 1–20 segments');
 const ids=new Set();
 const segments=raw.segments.map(item=>{
  if(typeof item?.id!=='string'||!/^\S{1,20}$/.test(item.id)||ids.has(item.id))fail('each segment needs its own short id');
  ids.add(item.id);
  if(typeof item.name!=='string'||!item.name.trim()||item.name.length>40)fail(`segment ${item.id} needs a name`);
  if(!['female','male',null,undefined].includes(item.gender))fail(`segment ${item.id}: gender is female, male or null`);
  if(!Array.isArray(item.words)||item.words.some(word=>typeof word!=='string'||!word||word.length>20))fail(`segment ${item.id}: words are short strings`);
  return {id:item.id,name:item.name.trim(),main:item.main===true,gender:item.gender??null,words:[...new Set(item.words)]};
 });
 const undecided=typeof raw.undecided==='string'&&raw.undecided.trim()?raw.undecided.trim():'未定';
 if(ids.has(undecided))fail('undecided must differ from every id');
 return {version:String(raw.version??''),undecided,segments};
}

/**
 * Guess a drama's group: each group scores one for every one of its words found in the title and tags, and one more when a
 * 男频 or 女频 tag matches its gender. The highest score wins; a tie goes to the group listed first. No word found is no guess.
 * @param {ReturnType<typeof loadSegments>} config Groups.
 * @param {{title?:string|null,tags?:string[],category?:string|null}} drama Title, platform tags and category.
 * @returns {{segment:string,words:string[]}|null} The group's id and the words that decided it, or null.
 */
export function guessSegment(config,{title,tags=[],category}){
 const text=[title,category,...tags].filter(value=>typeof value==='string').join(' ');
 if(!text)return null;
 const gender=tags.includes('男频')||category==='男频'?'male':tags.includes('女频')||category==='女频'?'female':null;
 let best=null;
 for(const segment of config.segments){
  const words=segment.words.filter(word=>text.includes(word));
  if(!words.length)continue;
  const score=words.length+(gender&&segment.gender===gender?1:0);
  if(!best||score>best.score)best={segment:segment.id,words,score};
 }
 return best&&{segment:best.segment,words:best.words};
}

/**
 * Whether a drama is live action, AI look-alike or animation, from its platform tags. 漫剧 carries the owner's warning
 * (11-30: 「3d漫 收藏虚高，效益低」).
 * @param {string[]} tags Platform tags and category.
 * @returns {{form:'真人'|'AI 仿真人'|'漫剧',note:string|null}|null} The form, or null when the tags do not say.
 */
export function formOf(tags){
 const text=tags.filter(value=>typeof value==='string').join(' ');
 if(/漫剧|动漫|动画|3D|3d|二次元/.test(text))return {form:'漫剧',note:'收藏虚高'};
 if(/AI|仿真人|数字人/.test(text))return {form:'AI 仿真人',note:null};
 if(/真人/.test(text))return {form:'真人',note:null};
 return null;
}

/**
 * Display name of a stored group id: its configured name, or the id itself when the file no longer has it.
 * @param {ReturnType<typeof loadSegments>} config Groups.
 * @param {string|null} id Stored id.
 * @returns {string} 「甲 熟龄女性 · 家庭婚姻」, the bare id, or the undecided word.
 */
export function segmentLabel(config,id){
 if(!id)return config.undecided;
 const found=config.segments.find(segment=>segment.id===id);
 return found?`${found.id} ${found.name}`:id;
}
