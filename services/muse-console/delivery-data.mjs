/**
 * What a drama's 交付 tab shows: the eleven things a drama delivers (owner 12-11: the page's eight and Muse's own delivery
 * folder together), each as the files it holds, and in each file the version that counts, who put it there and the other
 * versions. Files come from the gateway (delivery-source.mjs). What the console already knows of the drama (the pictures in
 * use on its asset cards, its final script) is offered beside them, to put in with one click; nothing is put in by itself,
 * so the package always holds what the page shows.
 */

/**
 * The eleven items, in the order of the labels and of the package. `fixed` are the files an item always shows, empty until
 * something is put in; `episodes` makes one per episode. `text` items are typed in, not uploaded.
 */
export const DELIVERY_ITEMS=Object.freeze([
 {key:'film',label:'成片',fixed:'episodes'},
 {key:'leads',label:'主角',fixed:['男主','女主']},
 {key:'poster',label:'海报',fixed:['1x1','16x9','9x16','2x3','3x4','7x10']},
 {key:'assets',label:'资产',fixed:[]},
 {key:'highlights',label:'精彩片段',fixed:[]},
 {key:'script',label:'剧本和简介',fixed:['剧本','简介'],text:{简介:{max:200}}},
 {key:'ai_project',label:'AI 工程文件',fixed:[]},
 {key:'edit_shots',label:'剪映工程截图',fixed:[]},
 {key:'paywall',label:'付费点',fixed:['集数'],text:{集数:{episode:true}}},
 {key:'agreement',label:'协议',fixed:[]},
 {key:'making',label:'AI 制作视频',fixed:['AI制作视频']},
].map(item=>Object.freeze(item)));

const KEYS=new Set(DELIVERY_ITEMS.map(item=>item.key));
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const word=(value,max=200)=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,max):'';
// A poster's ratio as its file name: 9:16 → 9x16.
const ratioName=ratio=>word(ratio,12).replace(':','x');

/**
 * What a file holds, by the type of its version.
 * @param {{content_type?:string,filename?:string}} version A version.
 * @returns {'image'|'video'|'text'|'file'} Kind.
 */
export function kindOf(version){
 const type=word(version?.content_type,100).toLowerCase(),name=word(version?.filename,200).toLowerCase();
 if(type.startsWith('image/')||/\.(png|jpe?g|webp|gif)$/.test(name))return 'image';
 if(type.startsWith('video/')||/\.(mp4|mov|webm)$/.test(name))return 'video';
 if(type.startsWith('text/')||/\.(txt|md)$/.test(name))return 'text';
 return 'file';
}

// One version as the page shows it; `who` is 「人」 or 「人 · Bot」.
function versionOf(raw,nameOf){
 const n=Number(raw?.n);
 if(!Number.isSafeInteger(n)||n<1)return null;
 const person=nameOf(word(raw.account,64))||'—',bot=word(raw.bot_name,40);
 return {n,who:bot?`${person} · ${bot}`:person,at:Number(raw.created_at)||0,size:Number(raw.size)||0,filename:word(raw.filename),kind:kindOf(raw),via:word(raw.via,10),
  ref:word(raw.ref,120)||null,text:typeof raw.text==='string'?raw.text.slice(0,2048):null,thumb:word(raw.thumb,2048)||null,url:word(raw.url,2048)||null};
}

/**
 * The 交付 tab of one drama.
 * @param {{items:object[]|null,episodes:number|null,shelf:Array<{name:string,kind:string,ratio:string|null,picked:number|null,versions:{n:number,ref:string|null}[]}>,
 *  script:{id:number,title:string,episodes:number}|null,nameOf:(account:string)=>string,canWrite:boolean,admin?:boolean}} input The gateway's items (null when
 *  it has no 交付 yet or none can be read), the drama's planned episodes, its asset shelf, its script in the library, names, whether the viewer may
 *  change this 交付 (the gateway project's owner or member), and whether they are an administrator, who alone changes the company's own items
 *  (`company`, owner 12-11: one 协议 for the whole company, in every package).
 * @returns {{live:boolean,canWrite:boolean,ready:number,items:Array<{key:string,label:string,done:boolean,free:boolean,company:boolean,write:boolean,files:object[],offers:object[]}>}}
 *  `live` is false while the gateway has no 交付: the page then shows what the console knows (`known`), without changes, and an item is `done`
 *  when the console knows something of it. Otherwise an item is `done` once one of its files has a version that counts; `offers` are what the
 *  console can put in, minus what is in already.
 */
export function deliveryView({items,episodes,shelf,script,nameOf,canWrite,admin=false}){
 const live=Array.isArray(items),byKey=new Map((live?items:[]).filter(item=>plain(item)&&KEYS.has(item.key)).map(item=>[item.key,item]));
 const count=Number.isSafeInteger(episodes)&&episodes>0?Math.min(episodes,999):0;
 const pictures=shelf.filter(item=>item.picked).map(item=>({name:item.name,kind:item.kind,ratio:item.ratio,ref:item.versions.find(version=>version.n===item.picked)?.ref??null})).filter(item=>item.ref);
 const shown=DELIVERY_ITEMS.filter(item=>!live||byKey.has(item.key));
 const out=shown.map(item=>{
  const raw=byKey.get(item.key),fixed=item.fixed==='episodes'?Array.from({length:count},(_,at)=>String(at+1).padStart(2,'0')):item.fixed;
  const files=(Array.isArray(raw?.files)?raw.files:[]).filter(plain).map(file=>{
   const versions=(Array.isArray(file.versions)?file.versions:[]).map(version=>versionOf(version,nameOf)).filter(Boolean).sort((a,b)=>a.n-b.n);
   const picked=versions.find(version=>version.n===Number(file.picked))??null;
   return {id:word(file.id,40),name:word(file.name,80),rev:Number(file.rev)||0,versions,picked,text:item.text?.[word(file.name,80)]??null};
  }).filter(file=>file.id&&file.name);
  const named=new Map(files.map(file=>[file.name,file]));
  // Fixed files first, in their order, empty until something is put in; then the rest, in the gateway's order.
  const list=[...fixed.map(name=>named.get(name)??{id:null,name,rev:0,versions:[],picked:null,text:item.text?.[name]??null}),...files.filter(file=>!fixed.includes(file.name))];
  const inside=new Set(files.flatMap(file=>file.versions.map(version=>version.ref)).filter(Boolean));
  const offers=[];
  if(item.key==='poster')for(const picture of pictures.filter(picture=>picture.kind==='poster'&&!inside.has(picture.ref)))
   offers.push({ref:picture.ref,label:picture.name,into:item.fixed.includes(ratioName(picture.ratio))?[ratioName(picture.ratio)]:[picture.name]});
  if(item.key==='leads')for(const picture of pictures.filter(picture=>picture.kind==='character'&&!inside.has(picture.ref)))offers.push({ref:picture.ref,label:picture.name,into:['男主','女主']});
  if(item.key==='assets')for(const picture of pictures.filter(picture=>picture.kind!=='poster'&&!inside.has(picture.ref)))offers.push({ref:picture.ref,label:picture.name,into:[picture.name]});
  if(item.key==='script'&&script&&!files.some(file=>file.name==='剧本'&&file.picked))offers.push({script:script.id,label:`${script.title} · ${script.episodes} 集`,into:['剧本']});
  const company=raw?.company===true,write=live&&(company?admin:canWrite);
  return {key:item.key,label:item.label,done:live?files.some(file=>file.picked):offers.length>0,free:!item.fixed.length,company,write,files:list,offers:write&&!company?offers:[],known:offers};
 });
 return {live,canWrite:live&&canWrite,ready:out.filter(item=>item.done).length,items:out};
}

/**
 * The text a 交付 text file takes: 简介 up to its limit, 集数 a whole episode number.
 * @param {string} item Item key.
 * @param {string} name File name.
 * @param {string} value What was typed.
 * @param {number|null} episodes The drama's planned episodes.
 * @returns {string|null} The text to keep, or null when it is not acceptable.
 */
export function deliveryText(item,name,value,episodes){
 const rule=DELIVERY_ITEMS.find(entry=>entry.key===item)?.text?.[name];
 if(!rule)return null;
 const text=String(value??'').replace(/\r\n?/g,'\n').replace(/[ \t]+$/gm,'').trim();
 if(rule.episode){const n=Number(text);return /^\d{1,4}$/.test(text)&&n>=1&&(!episodes||n<=episodes)?String(n):null;}
 return text&&[...text].length<=rule.max?text:null;
}
