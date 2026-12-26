/**
 * Local, deterministic ranking of a previously authorized method catalog. No model, body expansion,
 * skill identifiers or provider names. Old literal results remain reachable, including mentions in text.
 */
const compact=text=>String(text??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
const canon=text=>compact(text).replace(/网络小说|网文/g,'小说').replace(/分场剧本|短剧剧本/g,'剧本')
 .replace(/分镜头脚本|镜头脚本|分镜脚本/g,'分镜').replace(/台词/g,'对白').replace(/重剪|复剪/g,'剪辑')
 .replace(/第一集/g,'首集');
const form='小说|推文|文案|剧本|短剧|视频|成片|原片|音频|语音|分镜|字幕|大纲';
const verb='改编|改写|转写|转化|转换|还原|反推|制作|生成|拍摄|整理|扩写|变成|做出|扩|编|做|改|转|写|变|拍|到';
const leadingAction=new RegExp('^(?:'+verb+')('+form+')(?:为|成|到|至)('+form+')$','u');
const directed=new RegExp('^(?:把|将|从)?('+form+')(?:'+verb+')(?:为|成|到|至)?('+form+')$','u');
const asMedium=t=>t==='原片'||t==='成片'?'视频':t;
const clip=text=>text.replace(/原片|成片/g,'视频');
const targetFor=(from,to)=>from==='小说'&&to==='短剧'?'剧本':asMedium(to);
const short=/^[\p{Script=Han}a-z0-9]{2,36}$/u;

// Only an explicit positive conversion contributes new results. Prose such as writing technique,
// a list of media, or a prohibition may still have a literal hit but must not imply a direction.
const exclude=/(?:禁止|严禁|不得|不准|不支持|不用于|不适用|不(?:是|能|可|要|做|将|把|应|提供|允许|负责|涉及|含|接受|包括|建议)|不能|别将|不必|无需|无权|切勿|勿将|拒绝|不可|避免|无法|排除|并非|不转|不改|不写|不做)/u;
const outcome=/^(?:(?:改编|改写|转写|转化|转换|还原|反推|制作|生成|拍摄|整理|扩写|转|改|拍)(?:成|为|至|到)?|(?:写|变|做|编)(?:成|为|出)|到)(?:分场|可演的|可拍的|连贯的|真人|分集|短篇|完整的){0,2}/u;
function directedMatch(field,from,to){
 const outputs=from==='小说'&&to==='剧本'?['剧本','短剧']:[to];
 for(const clause of clip(field).split(/[，。；、,.;!?！？\n]/u)){
  if(exclude.test(clause))continue;
  const first=clause.indexOf(from);
  if(first<0)continue;
  const left=clause.slice(first+from.length).replace(/^(?:原文|章节|文件|片段|文本|原稿|素材|画面|内容)/u,'');
  const action=outcome.exec(left);
  if(!action||action[0].startsWith('到')&&!clause.slice(0,first).endsWith('从'))continue;
  const result=left.slice(action[0].length);
  if(outputs.some(t=>result.startsWith(t)))return true;
 }
 return false;
}

// Reduce a short operation phrase only. A question, a negation or an unsupported direction
// never falls back to an inferred source just because the two medium names co-occurred.
function requestTerms(query){
 if(!short.test(query))return query;
 return query.replace(/^(?:请|麻烦)?(?:帮我|帮忙)?(?:将|从|把|拿|用|照着?|按(?:照)?|根据|基于)?(?:这|那|一|原来那)?(?:本书的|本|段|个|份|部|条|场|篇)?/u,'')
  .replace(/^(?:现有的?|已有的?|给定的?)?/u,'')
  .replace(/(?:网络)?小说(?:原文|章节|文件)/gu,'小说')
  .replace(/(?:能|可以|可)拍(?:摄)?的(?:戏|脚本)|(?:分场|可拍|可演)戏|分场脚本/gu,'剧本')
  .replace(/(?:一部|一份|一篇|一段|一本)(?=剧本|视频|短剧|小说)/gu,'')
  .replace(/^(?:戏|剧稿)(?=改|变|扩|转|编)/u,'剧本');
}

// Only narrowly defined work concepts may be expanded. Unrecognized intent keeps the lexical search.
function purpose(phrase){
 const query=requestTerms(phrase);
 const direction=directed.exec(query)??leadingAction.exec(query);
 if(direction){
  const from=asMedium(direction[1]),to=targetFor(from,direction[2]);
  if(from===to)return null;
  return {from,to};
 }
 if(/^(?:原片|视频|成片)(?:的|来)?(?:排镜头?|分镜|拆镜头?|做分镜|写分镜|设计分镜|拆分镜头)$/u.test(query))
  return {terms:['原片'],detail:/排镜|分镜|拆镜/u};
 if(/^(?:润色|改写|优化|精修|修改|打磨|调整)?对白(?:润色|精修|改写|优化|改得?|修改|写得?|说得?)?(?:更|再)?(?:口语化|自然|顺口|顺畅|流畅|口语|生活化|精炼|生动|真实)(?:点|一些|些|一点)?$/u.test(query)
    ||/^(?:润色|改写|优化|精修|修改|打磨|调整)对白$|^对白(?:润色|调整|精修|改写|优化)$/u.test(query))
  return {terms:['对白'],detail:/精修|打磨|润色|口语|书面腔/u};
 if(/^(?:改编小说|小说改编)$/u.test(query))return {from:'小说',to:'剧本'};
 if(/^(?:改编短剧|短剧改编|剧本改编|改编剧本)$/u.test(query))return {adapt:true};
 if(/^(?:小说|短剧|剧本|ip)?选材$/u.test(query))return {terms:['选材']};
 if(/^(?:小说|短剧|剧本)?首集(?:怎么|如何|在哪[里]?)?(?:断点?|卡点|结尾|收尾|停|结束)?(?:在哪[里]?)?$/u.test(query))
  return {terms:[...query.startsWith('小说')?['小说']:[],'首集'],detail:/断点|停|集尾|结尾|卡点/u};
 if(/^(?:按|根据)?(?:已有)?(?:集头|分集标题)(?:拆分|拆|拆稿|拆剧本|拆分剧本)$/u.test(query))
  return {terms:['拆分'],detail:/集头|分集标题/u};
 if(/^(?:只)?(?:转写|提取)?(?:音频|音视频|视频)?(?:里|中)?(?:的)?(?:语音|对白)(?:转写|识别|提取)?$/u.test(query)
   &&/转写|提取|识别/u.test(query))return {terms:['语音','转写']};
 if(/^(?:音频|视频|音视频)转写$/u.test(query))return {terms:[query.slice(0,-2),'转写']};
 if(/^(?:生成视频|视频生成)$/u.test(query))return {terms:['生成','视频']};
 return null;
}


// Interpret generic short work phrases only. Keep raw lexical matching separate.
// No catalog ID, document name, user material or negative instruction feeds an expansion.
function shortRequest(text){
 if(text.length>36)return '';
 // A separate, explicitly excluded follow-up does not undo a positive preceding request.
 text=text.replace(/[,，](?:先|暂时)?(?:不要|不必|无需|不用|无须|别)[^,，。!?！？]+$/u,'');
 const outside=/请假|考勤|工位|出勤|查查|分镜组|员工|离职|同事|工单|预算|招聘|名单|工资|不|无须|勿|别(?:把|写|给|转|再)|疑问|什么叫|是什么|什么意思|怎么读|造句|字数|几个字|统计|计算|查询|报销|收费|翻译|译成|解释|区别|比较|能不能|是否|哪个|不同|含义|定义|造价|原理|软件|口碑|好不好|推荐平台|有几|多少人|培训|课程|讲义|词义|拼音|翻成|价格|下载|打印|链接|费用|安排人|工时|多少钱|什么时候|审批|校对|合同|封面|排期|延期|报表|权限|怎么用|哪个好/u;
 if(exclude.test(text)||outside.test(text))return '';
 const s=text.replace(/^(?:(?:请|麻烦|能否|想在|我在|在|帮忙|帮我|帮咱们|给我|来|帮|想要|需要|我想|我要|可以|你|再|先)[,，]?){1,4}/u,'')
  .replace(/(?:一下|一下子|一下吧|一遍|一版|一次|一份|吧|呢|好吗|可以吗)$/u,'')
  .replace(/^(?:将|从|把|拿|用|照着?|按(?:照)?|根据|基于|依据|参照|针对|给|为)/u,'')
  .replace(/^(?:这|那|一|手上这|手头这)?(?:本|段|个|份|部|条|场|篇)?(?:已有的?|现成的?|给定的?|现有的?)?/u,'')
  .replace(/[，,、]/gu,'');
 return short.test(s)?s:'';
}

// Collapse medium/format variants, with explicit source and destination on opposite sides of a verb.
function mediumWords(s){
 return s.replace(/(?:连载中?的?|完结的?|长篇|短篇|网络|原作|原著)小说(?:的?原文|内容|稿件|片段|章节)?/gu,'小说')
  .replace(/(?:原著|原书)(?=改编|改写|转成)/gu,'小说')
  .replace(/(?:已经拍好的?|拍好的?|完整的?|一条|一段|一集|单集|整段|原始的?)?(?:原剧视频|短剧视频|视频片段|短视频|原视频|实拍片|原剧(?!本)|片子|影片|原片|成片)/gu,'视频')
  .replace(/(?:可供拍摄的?|能拍的?|可拍的?|可演的?|拍摄用的?|一份|分场|真人|拍摄|短剧|一集|一套){0,3}(?:剧本|剧稿|分场稿)/gu,'剧本')
  .replace(/(?:制作|生成|拍|转|变|写|改|还原)(?:成|为|到)(?:一部|一个|一条|一段|一份|一版|一本)?(?=短剧|视频|剧本|小说)/gu,match=>match.replace(/一[部个条段份版本]$/u,''))
  .replace(/(?:一场场|一场一场的?|分场的?|一场一场能拍的|能演的|能拍的)戏/gu,'剧本')
  .replace(/(?:原文|章节|稿件|文档|片段|故事)(?=转|改|拍|编|写|生成|制作|还原)/gu,'')
  .replace(/(?:改编|转写|改写|整理|还原|编写|生成|写|做|剪|拍|编|创作|拍摄|转)(?:出|成|为|到|一份|一个)?(?=剧本|分镜|视频|小说|短剧|推文)/gu,'转')
  .replace(/^(小说|视频)(?:来|的)?(?:剧本化|改编成戏|改成戏|转成戏)$/u,'$1转剧本');
}

// For longer phrases, require an action between an explicit input and a distinct intended output.
// Do not expand media listed side by side, negated tasks, or a reverse conversion on shared nouns.
function requestedConversion(text){
 const forms=[...text.matchAll(/小说|视频|剧本|短剧|推文|文案|音频|语音|漫画|分镜|文章|故事|散文|有声书/gu)];
 const [first,last]=forms;
 if(!first||!last||first[0]===last[0]||forms.length>3)return null;
 const from=first[0],to=targetFor(from,last[0]);
 if(forms[2]&&targetFor(from,forms[2][0])!==to)return null;
 if(from===to||from==='短剧'||/还是|或者|并列|各自|对比|对照|同时|写回|想找|比较|举例|小说家/u.test(text))return null;
 const between=text.slice(first.index+from.length,last.index);
 const after=text.slice(last.index+last[0].length);
 if(/^(?:文案|提纲|大纲|脚本|字幕|方案|简介|提示词|标题|摘要|介绍|解说|列表|目录|文件|链接|评测|制作人|封面)/u.test(after))return null;
 if(between.length>15||/和|以及|与|里的|及其|跟|包含|旁边/u.test(between)||/写作|制作人|拍摄地|改名|剪辑|配音|标注|读完|构图|演示|改动|播放|暂停|编辑器|字幕|稿费|交接|教程|配角|演员|拍卖|口播|文章|转发|成本/u.test(text))return null;
 const direction=/(?:改编|改写|转写|制作|拍摄|生成|反推|还原|编写|整理|改|做|转|写|拍|变)(?:成|为|到|出|一版|一份|一集|剧本|分场|按场|可拍|可演|$)/u.test(between);
 const explicit=/^(?:把|将)/u.test(between)&&/^(?:整理|还原|写出|拍出|做出|编写|反推)/u.test(after);
 return direction||explicit?{from,to}:null;
}

// Only use an operation with clear evidence. Review and creation remain separate purposes.
function workTerms(q){
 if(!q)return null;
 const s=mediumWords(q);
 const d=directed.exec(s)??leadingAction.exec(s);
 if(d&&d[2]!=='分镜'){
  const from=asMedium(d[1]),to=targetFor(from,d[2]);
  return from===to?null:{from,to};
 }
 if(/用法|翻译|讲解|例句|核对|审核|审片|审校|复核|依赖|检查|查重|质检|验收|有无|对照|评测|简介|教程|区别|对比|是否|如何用/u.test(q))return null;
 const relation=requestedConversion(s);
 if(relation)return relation;
 if(/(?:为|转|改|写|成|变|编|回|到)(?:成|为|回)?(?:一部|一本|一份|长篇|短篇|连载)?(?:故事|网文|小说|散文|文案|文章|小说稿|推文|介绍|报告|摘要|梗概|海报|简介|日记|诗|英语|英文|大纲|解说|漫画|有声书)/u.test(s))return null;
 if(/选书|选材|挑书|找书|选原著|挑原著|选小说|(?:找|挑|选).{0,12}(?:小说|原著|作品|书目)/u.test(q)&&!/改编|转写|润色|分场|做成|写成|已选/u.test(q))return {terms:['选材']};

 if(/(?:语音|对话|台词|对白|说话|说的|声音|录音|音频|音轨|人声|字幕)/u.test(q)&&/摘出|转写|转录|识别|转成?文[字本]|转为文[字本]|提取|听写|听录|逐字|听成文字|提出来|扒出/u.test(q))
  return {terms:['语音','转写']};
 if(/(?:对白|对话)/u.test(q)&&/润色|精修|自然|口语|顺口|打磨|说人话|像人说|平时说|书面|生活化|精简|书面腔|口吻|改好|接地气|顺畅|润一润/u.test(q))
  return {terms:['对白'],detail:/精修|打磨|润色|口语|书面腔/u};
 if(/(?:剧本|分场稿|分场戏)/u.test(q)&&/(?:格式|排版|规范|标注|写法|样式)/u.test(q)&&!/文档|文件|转换|word|pdf|导出/u.test(q))return {terms:['剧本','格式'],prefer:/分场/u};
 if(/换(?:一?个|一下|一套|新|一种|个新)?梗|换题材|换设定|换人设|换职业|换金手指/u.test(q))return {terms:['换梗'],prefer:/写|创作/u};
 if(/(?:每集|各集|逐集).{0,5}(?:故事|情节|剧情|内容|讲什么|写什么|演什么|怎么分|怎么安排|大纲)|(?:划分|拆成|拆为|怎么分|分成|安排|规划|拆出|做成)(?:多少|几|多|[一二三四五六七八九十百零\d]{1,4})集|分集(?:规划|大纲|安排|剧情|设计|方案|节奏|梗概|提纲)|(?:规划|设计|安排|重排|重新分|怎么|如何|拆|做个|做)分集/u.test(q)&&!/片长|字幕|集头|已有分集|拆稿|目录|已分好|拆出单集|按集头/u.test(q))
  return {terms:['分集'],prefer:/设计|规划/u};
 const storyboards=/拆(?:成|分|为|出)?(?:连续的?|一个个的?|几个|一组)?镜头|分镜|排镜|拆镜/u;
 const mediumAndShot=/^(?:[a-z0-9]|写实|手机|仿真人|真人|动漫|实拍|竖版|横版|竖屏|横屏|短剧|视频|剧本|画面|分镜|设计|创作|的|表|写|做|制作|一个|一份|生成|整理|拆|排|按|格式|稿|脚本|头|规划|镜头)+$/u;
 const createShot=/安排|绘制|分镜头|生成|改写|拆|排镜|设计|写|创作|制作|画出|怎么拍/u;
 if(storyboards.test(q)&&(mediumAndShot.test(q)||createShot.test(q))&&!/核对|对白|删|翻|上传|下载|费用|合并/u.test(q)){
  if(/原片|原剧|成片|原视频|^(?:视频|视频片段)/u.test(q))return {terms:['原片'],detail:/排镜|分镜|拆镜/u};
  const size=/竖屏|竖版|直屏/u.test(q)?'竖屏':/横屏|横版|宽屏/u.test(q)?'横屏':'';
  return {terms:[...size?[size]:[],'分镜']};
 }
 if(/^(?:小说|ip|题材|短剧)?选题$/u.test(q))return {terms:['选材']};
 return null;
}

/**
 * Prepare a classifier for one short, already normalized skills query. A qualified source is
 * inferred only from the names of sources already visible to the same reader.
 * @param {string} query Folded search phrase.
 * @param {object[]} sources Authorized sources.
 * @returns {(page:object,literal:string|null)=>{weight:number,kind:string}|null} No new hit for an unrelated query.
 */
export function skillMatcher(query,sources){
 const original=compact(query).replace(/[?。!]+$/u,''),plain=canon(original);
 const work=shortRequest(plain);
 const labels=sources.flatMap(({id,title})=>{
  const full=compact(title),root=full.replace(/ip$/u,'');
  return [...new Set([full,root])].filter(t=>t.length>=2&&(plain.startsWith(t)||work.startsWith(t))).map(t=>({t,id}));
 }).sort((a,b)=>b.t.length-a.t.length);
 const originNames=new Map(sources.map(s=>[s.id,canon(s.title)]));
 const prefix=labels[0]?.t??'';
 const named=new Set(labels.filter(v=>v.t===prefix).map(v=>v.id));
 const q=prefix&&!plain.startsWith(prefix)?work.slice(prefix.length):plain.slice(prefix.length);
 const phrase=work.slice(prefix.length);
 const narrow=short.test(q)&&!exclude.test(q)?purpose(q):null;
 const intent=narrow?.to==='分镜'?(workTerms(phrase)??narrow):narrow??workTerms(phrase);
 const expand=(short.test(q)||!!intent)&&!/^(?:不|别|无需|禁止)/u.test(q);
 return (page,literal)=>{
  const title=canon(page.title).replace(/^muse/u,'');
  const summary=canon(page.summary).split(/[。；！？;!?]/u).filter(v=>!exclude.test(v)).join('。');
  if(!expand)return literal?{weight:literal==='正文提及'?1:literal==='顺序相关'?2:3,kind:literal}:null;
  const qualified=named.has(page.source),related=expand&&(!prefix||qualified);
  // An explicitly branded title is narrower than a general method. Prefer it only when requested.
  const scope=originNames.get(page.source);
  const specialized=!prefix&&scope?.length>=2&&title.startsWith(scope)&&!plain.includes(scope);
  const penalty=weight=>!specialized?0:intent?.terms&&weight>=90?40:weight>=90?18:0;
  const score=(weight,kind)=>({weight:weight+(qualified?30:0)-penalty(weight),kind});
  const direct=literal==='标题命中'||literal==='摘要命中';
  if(intent&&exclude.test(title))return literal?{weight:5,kind:literal}:null;
  if(related&&intent?.from){
   const {from,to}=intent;
   if(directedMatch(title,from,to)){
    const clean=directed.exec(clip(title));
    const concise=clean&&asMedium(clean[1])===from&&targetFor(from,clean[2])===to;
    return score(concise?140:clip(title).startsWith(from)?132:120,direct?literal:'任务方向');
   }
   if(directedMatch(summary,from,to))return score(81,direct?literal:'用途相关');
  }
  if(related&&intent?.adapt){
   if(/改编/u.test(summary+title)&&/(?:短剧|剧本)/u.test(title+summary)
      &&(/改编/u.test(title)||directedMatch(title,'小说','剧本')||/改编[成为]|改编.*(?:分场|剧本|短剧)/u.test(summary))){
    const adaptTitle=directedMatch(title,'小说','剧本');
    return score(adaptTitle?(directed.test(title)?122:110):78,'用途相关');
   }
  }
  if(related&&intent?.terms){
   // A literal method name beats a related conversion with an inferred source or output.
   if(title===q)return score(140,literal==='标题命中'?literal:'同义匹配');
   // A generic choice of subject or book may be described as 选题 or 挑题材 in an unbranded title.
   // Apply the same catalog equivalence to every source before its explicit qualifier is scored.
   const all=field=>intent.terms.every(w=>field.includes(w)
    ||w==='音频'&&field.includes('音视频')
    ||w==='选材'&&/选题|[挑选][^。，；、]{0,6}题材/u.test(field))&&(!intent.detail||intent.detail.test(field));
   if(intent.terms.includes('视频')&&intent.terms.includes('转写')&&directedMatch(title,'视频','剧本'))return score(128,'任务方向');
   if(intent.terms.includes('生成')&&directedMatch(title,'剧本','视频'))return score(128,'任务方向');
   if(all(title))return score(124+(intent.prefer?.test(title)?12:0),direct?literal:'用途相关');
   if(all(title+' '+summary))return score(87,direct?literal:'用途相关');
  }
  if(related&&!intent?.from&&(title.includes(q)||(!intent&&summary.includes(q)))){
   if(title.includes(q))return score(title===q?125:title.startsWith(q)?115:100,literal==='标题命中'?literal:'同义匹配');
   return score(76,direct?literal:'同义匹配');
  }
  if(!literal)return null;
  const weight={'标题命中':100,'摘要命中':75,'路径命中':68,'顺序相关':35,'正文提及':10}[literal];
  return score(weight,literal);
 };
}
