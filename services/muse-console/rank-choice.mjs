/**
 * The 数据榜 selection read from a console address (`platform`, `category`, `list`, `from`, `to`, `custom`, `sort`, `page`,
 * `q`, `open`), checked against the station's `RankOptions`. A board shows its latest collected day and 全部收录 every
 * work until a range is chosen; 全部收录 filters by first-collected date. Old addresses keep working: `board` names the
 * list and `date` is a one-day range.
 */

/** Date presets of the filter bar; 最新一天 belongs to boards and 不限 to 全部收录. */
export const BOARD_PRESETS=['latest','last7','last30','month','custom'];
export const COLLECTED_PRESETS=['all','last7','last30','month','custom'];
export const PRESET_LABELS={latest:'最新一天',all:'不限',last7:'近 7 天',last30:'近 30 天',month:'本月',custom:'自选'};
const DAY=/^20\d{2}-\d{2}-\d{2}$/;

/**
 * The Beijing calendar date of an instant.
 * @param {number} ms Epoch milliseconds.
 * @returns {string} `YYYY-MM-DD`.
 */
export const beijingDay=ms=>new Date(ms+8*3_600_000).toISOString().slice(0,10);
/**
 * A calendar date moved by whole days.
 * @param {string} date `YYYY-MM-DD`.
 * @param {number} days Days to add; negative moves back.
 * @returns {string} `YYYY-MM-DD`.
 */
export const addDays=(date,days)=>new Date(Date.parse(date+'T00:00:00Z')+days*86_400_000).toISOString().slice(0,10);
/**
 * The days an inclusive range covers.
 * @param {{from:string,to:string}} range Range.
 * @returns {number} Days, below 1 for a backwards range.
 */
export const rangeDays=({from,to})=>Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86_400_000)+1;

/**
 * The range a preset stands for on a given day.
 * @param {string} preset `last7`, `last30` or `month`.
 * @param {string} today Today's Beijing date.
 * @returns {{from:string,to:string}} Inclusive range ending today.
 */
export function presetRange(preset,today){
 if(preset==='last7')return {from:addDays(today,-6),to:today};
 if(preset==='last30')return {from:addDays(today,-29),to:today};
 return {from:today.slice(0,8)+'01',to:today};
}

/**
 * Moves a range by its own length: one day moves a day, seven days move seven.
 * @param {{from:string,to:string}} range Range shown now.
 * @param {-1|1} direction Earlier or later.
 * @returns {{from:string,to:string}} Moved range.
 */
export function shiftRange(range,direction){
 const length=rangeDays(range);
 return {from:addDays(range.from,direction*length),to:addDays(range.to,direction*length)};
}

/**
 * Short text of a range: the date for one day, `MM-DD 至 MM-DD` within a year.
 * @param {{from:string,to:string}} range Range.
 * @returns {string} Text.
 */
export function rangeText({from,to}){
 if(from===to)return from;
 return from.slice(0,4)===to.slice(0,4)?`${from.slice(5)} 至 ${to.slice(5)}`:`${from} 至 ${to}`;
}

/**
 * Lists offered under a 大类: a list that holds one 大类 shows only when that 大类, or none, is chosen.
 * @param {{lists:{category:string|null}[]}} platform Platform options.
 * @param {string|null} category Chosen 大类.
 * @returns {object[]} Lists in the station's order.
 */
export const listsFor=(platform,category)=>platform.lists.filter(list=>list.category===null||category===null||list.category===category);
/**
 * Whether a list ranks by date (a board or the 抖音日增榜) rather than collecting works.
 * @param {{kind:string}} list List options.
 * @returns {boolean} True for a board.
 */
export const ranksByDate=list=>list.kind==='board'||list.kind==='douyin-gain';

/**
 * Reads the selection from an address.
 * @param {object} options Station `RankOptions` (from `createDataSource().rankOptions`).
 * @param {URLSearchParams} params Address query.
 * @param {string} today Today's Beijing date.
 * @returns {{platform:object,category:string|null,list:object,lists:object[],board:boolean,range:{from:string,to:string}|null,preset:string,problem:string|null,sort:string,page:number,q:string,open:string|null}} The selection; `range` null means 最新一天 for a board and 不限 for 全部收录, and a `problem` range is shown but not read.
 */
export function rankChoice(options,params,today){
 const platform=options.platforms.find(item=>item.id===params.get('platform'))
  ??options.platforms.find(item=>item.id===options.defaults.platform)??options.platforms[0];
 const wanted=params.get('category');
 const category=platform.categories&&options.categories.some(item=>item.id===wanted)?wanted:null;
 const lists=listsFor(platform,category);
 const named=params.get('list')??params.get('board');
 // A 大类 that drops the chosen hot board shows that 大类's own hot board instead.
 const dropped=platform.lists.find(item=>item.id===named&&!lists.includes(item));
 const fallback=platform.id===options.defaults.platform?options.defaults.list:platform.defaultList;
 const list=lists.find(item=>item.id===named)
  ??(dropped?lists.find(item=>item.kind===dropped.kind&&item.category===category):undefined)
  ??lists.find(item=>item.id===fallback)??lists[0];
 const board=ranksByDate(list);
 const date=params.get('date'),from=params.get('from'),to=params.get('to');
 let range=null;
 if(DAY.test(from??'')&&DAY.test(to??''))range={from,to};
 else if(DAY.test(date??''))range={from:date,to:date};
 const days=range?rangeDays(range):0;
 const problem=!range?null:days<1?'开始日期不能晚于结束日期':days>options.maxRangeDays?`最多选 ${options.maxRangeDays} 天`:null;
 const preset=!range?board?'latest':'all':params.get('custom')==='1'?'custom'
  :['last7','last30','month'].find(name=>{const span=presetRange(name,today);return span.from===range.from&&span.to===range.to;})??'custom';
 const sorts=list.kind==='douyin-collected'?['heat','gain','recent']:['heat','recent'];
 const sort=sorts.includes(params.get('sort'))?params.get('sort'):'heat';
 const page=/^[1-9]\d{0,4}$/.test(params.get('page')??'')?Number(params.get('page')):1;
 return {platform,category,list,lists,board,range,preset,problem,sort,page,q:(params.get('q')??'').trim().slice(0,50),open:(params.get('open')??'').slice(0,200)||null};
}
