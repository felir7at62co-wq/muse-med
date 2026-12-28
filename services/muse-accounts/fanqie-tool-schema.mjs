/** MCP input schemas and the explicitly supported structured fields for Fanqie operations. */
import {MCP_MAX_BODY,refuse} from './gen-mcp.mjs';

const text=(description,maxLength=128)=>({type:'string',minLength:1,maxLength,description});
const integer=(description,minimum=1,maximum=Number.MAX_SAFE_INTEGER)=>({type:'integer',minimum,maximum,description});
const flag=description=>({type:'boolean',description});
const choice=(description,...values)=>({type:'string',enum:values,description});
const id=(description,maxLength=64)=>({...text(description,maxLength),pattern:'^[0-9]+$'});
const bookId=id('所选番茄小说书号，原样传十进制字符串');
const originalId=id('对标原著的番茄书号，和所选小说分开');
const batch=text('书单批次编号');
const requestId=text('本次操作的唯一请求编号，保持原值查回执，禁止同号改参');
const dramaMedia=value=>['live_action','comic','drama'].includes(value);
const mediaGuide='已确认是剧时可填 mediaType（live_action、comic 或 drama）。小说、有声书、章节数或关联书目都不能当作剧版。';
const rankDate=desc=>({...text(desc,10),pattern:'^20\\d{2}-\\d{2}-\\d{2}$'});
const topics=['锦鲤萌宝','做饭美食类','肥妻逆袭','年代甜宠糙汉军官','穿梭两界带全家致富','年代打猎宠妻系统空间','都市甜宠/萌宝寻亲'];
const filters={
 bookId,q:text('按书名、作者、书号或已确认的对标原著检索',200),
 kind:choice('分类','main','short','preview','reference','excluded','oldLive'),
 topic:choice('题材',...topics,'unknown'),
 tier:choice('版权中心等级','潜力','精品','典藏','unknown'),
 readers:choice('在读人数，分界为 1 万和 5 万','low','mid','high','unknown'),
 length:choice('7 万字以内含 7 万字为短篇','short','long','unknown'),
 picked:choice('挑选次数，零、1–4、至少 5 次或未知','zero','few','many','unknown'),
 progress:choice('版权中心制作进度','adapting','listed','unlisted','unknown'),
 seasonGap:flag('是否有一季断更依据'),hasPair:flag('是否有已核对标'),
 sort:choice('按在读降序，省略时优先看零上架','readers'),
 offset:integer('起始位置，默认 0',0),limit:integer('每页记录数，默认 100',1,500),
};

// Some MCP clients expose only tool descriptions, without the server's instructions.
const selectionActions=new Set(['catalog_list','find_book','sources','publish_book','publish_pair','publish_leads','add_reserve']);
function tool(scope,action,title,description,required,optional={}){
 if(selectionActions.has(action))description='选材前先读 fanqie_selection_guide。'+description;
 return {name:'fanqie_'+action,scope:'fanqie.'+scope,title,description,
  readOnly:scope==='read',
  inputSchema:{type:'object',additionalProperties:false,required:Object.keys(required),properties:{...required,...optional}}};
}

/** Public descriptors. Names, permissions and validation are shared by discovery and dispatch. */
export const fanqieDefinitions=[
 tool('read','selection_guide','读番茄 IP 选材要求','从公司知识库读取当前版选材技能全文和版本。选材、维护书单或入储前先读并遵循。',{}),
 tool('read','catalog_list','查番茄 IP 书单','未达选材条件的线索另查 scope=leads，支持 leadType、reviewState、书号或 q、来源日期，limit 至多 100。线索不计新增、不可入储。默认 all 查全部书单，含当前可见的待核书目，按爆款程度混排。current 查首次上榜的新增，默认零上架优先、同档在读降序，首日见 firstRankDate，历史补录 backfilled=true 不计新增，补齐红果不重复计入。pending 仅维护者可单查，与 all 重叠，按 bookId 去重。逐本看 items[].ranked 和 eligible，勿用列表标记或总数判断资格。仅缺红果时 ranked=true、editionPending=true、eligible=false。其他门槛未过的待核书 reviewOnly=true、ranked=false、eligible=false，仅展示，不计新增，原因见 reviewReason。fromDate 查当日，另传 toDate 查区间。上榜书取最佳日 rankDate 对应的剧版 editions，平手取最新日。剧版有变化时 currentEditions 为截止日明细，勿混加。配对取截止日有效核验，checkedAt 为确认时间。bookDate 是截止日书目统计日期，rankReaders 仅用于峰值排序。direction 见选材方向。candidateLeads 是原表待核线索，不计入 hasCandidates。confirmedCount、leadCount 分别为已核、待核数。用 all 配 hasLead 查含迭代的原著，另用 benchmarks 查榜外参考，分开计数。novelRanking 是单次分类榜成绩，不能据此认定 novelHit。前瞻看 copyrightConfirmed，不能据字数推定版权。',
  {},{...filters,scope:choice('默认 all 全部书单含可见待核，current 本轮首次上榜，pending 仅维护者查待核，history 历史书目，excluded 排除，reference 仅参考。benchmarks 查另列的迭代参考原著，始终不可入储。仅传 kind=preview 时查 history。leads 查待核线索及处理结果','all','current','pending','history','excluded','reference','benchmarks','leads'),batch,
   leadType:choice('仅 scope=leads，老真人线索、待核对标、历史观察、待补证标杆','oldLive','pair','history','benchmark'),
   reviewState:choice('仅 scope=leads，待核、有变化待复查或已处理','pending','recheck','closed'),
   offset:integer('从 0 开始。保持筛选、日期和排序，按本页 offset 加 items.length 取下一页，达到 total 时结束。total 包含当前视图所有匹配书号',0),
   limit:integer('每页 1 至 500 本，默认 100。若结果过大，保持原 offset 并减小 limit，勿跳过该页',1,500),
   q:text('按书名、已确认的原著别名、作者、书号、剧名、剧号或核实的对标及迭代书名检索。精确反查改名短剧用 fanqie_reverse_editions。',200),
   genre:choice('在 all、current、pending 中按截止日选材方向筛选','新选候选','复刻候选','方向待核'),
   hasLead:flag('是否有迭代小说，含待核线索和已确认候选。可用于 all、current、pending 和 benchmarks'),
   forProduction:flag('按本期制作资格筛选 all、current、pending，入储前再用 find_book 核实当前资格与权限'),
   tripleZero:flag('按版权中心明确 0 挑选、0 改编中、0 上架筛选 all、current、pending，不能推断红果为零'),
   hasCandidates:flag('按原著是否有已确认对标的迭代小说筛选上榜书目，含剧版待核的迭代书'),
   sort:choice('爆款程度、在读、零上架优先','popularity','readers','zero'),
   fromDate:rankDate('all、current 或 pending 的北京日期 YYYY-MM-DD，不与批次混用'),toDate:rankDate('与 fromDate 同传，含结束日，省略时只查起始日')}),
 tool('read','find_book','查番茄原著详情','按书号查当前可见书目、对标、剧版及来源历史。book.ranked 表示已上榜，book.eligible 表示已核制作资格。book.reviewOnly=true 仅展示待核，不计新增或放行制作，verified 保留原始核验值。book.editionPending 表示红果待补，原因见 book.reviewReason。unknown_total 总量未知、incomplete_coverage 明细未齐、drama_facts 剧版资料未齐可与上榜并存。book_facts 书目待核、pair_needed 对标待核、photoreal_series 仿真人多季、archive_review 旧档待核仍按原限制处理。小说爆款依据见 book.novelHit，短剧逐部见 editions.items[].dramaHit。题材相似不能证明同一原著。format_pending 待核制作形式、season_pending 仿真人季数未知、season_conflict 季数有冲突，均不可入储。3D 漫多季仍可评估。老真人剧需单剧原始收藏达 100 万、未见 AI 改编，零挑选另筛。book.novelRanking 只表示历史成绩，不能代替爆款依据。',{bookId}),
 tool('read','read_editions','读番茄同书号剧版','按书号读回红果剧版。knownCount 为已知明细数，total 为来源总数，complete 表示明细是否核齐。total=null 表示未知，no_match 表示完整检索未命中，均不可据此填 0。核对各剧的 mediaType、format、seasons、release、updated、stalled、seasonEvidence、dramaHit 和逐项来源 fieldSources、观察时间 fieldDates。favoritesExact=false 的近似值不作百万门槛依据。',{bookId}),
 tool('read','reverse_editions','按番茄原著书号、书名或别名反查改名短剧',
  '只查当前账号可见的站内记录，不请求外部平台。status 为 matched 时命中一本，ambiguous 时同名书按书号分别返回，先核对作者和书号，不能合并剧版。truncated=true 时超过 25 本，请按书号收窄。not_found 表示站内未匹配。matches 每项含 bookId、title、author、aliases 和 editions。未匹配、明细为空或总量未知都不能推定为零部。',
  {query:{...text('精确的正式原著书名、已确认的原著别名或番茄书号。书号原样传数字字符串。',200),pattern:'\\S'}}),
 tool('read','sources','核对番茄选材来源','返回 readMode=archive 表示历史快照，不能当作实时结果。版权 observedAt 在 timeBasis=export_file_time 时是导出文件时间。ADX 依原榜日读取。版权中心 previousEvidence 仅为以前的核实依据，须单列日期，不可代填当前未知字段。批量查番茄作品快照只传 source=fanqie 和 bookIds，每次 1 至 50 本。按序逐本核对 items、observedAt 和 metricsObservedAt。ok 仍可能缺字段，未知值不可补零。收到顶层 reason 或受限时停本轮，不续查。单本查询保留原用法。书号、剧号、关键词、榜名至多选一个。保留原始单位和观测时间。红果已核实的剧版可带 mediaType，缺省时不推断具体类型。作品榜不能替代版权中心，ADX 仅作投放线索。',
  {source:choice('版权中心、红果、番茄或 ADX','copyright','hongguo','fanqie','adx')},
  {bookIds:{type:'array',items:id('原始书号',30),minItems:1,maxItems:50,uniqueItems:true,description:'仅番茄作品快照，1 至 50 个唯一书号字符串。不能再传其他筛选、编号或分页。'},
   bookId:id('版权中心、番茄或红果原著书号',30),dramaId:id('红果剧号',32),q:text('来源内关键词',80),board:text('红果或番茄原榜名',160),
   date:{...text('仅原榜或 ADX 使用，北京日期 YYYY-MM-DD',10),pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'},
   offset:integer('起始位置，默认 0。版权中心上限 20000，其他来源 10000',0,20000),limit:integer('每页记录数，默认 50',1,50)}),
 tool('read','list_reserves','查番茄改编储备','按所选小说查储备，核对执行人、约定范围、已交版本、缺集和下一集。查阅不会领取任务。',
  {},{...filters,status:choice('待改编、改编中、待续写或已完成','pending','writing','continuation','completed'),mine:flag('只看本人领取的任务')}),
 tool('read','get_reserve','读番茄改编任务','按书号获取 task 和最新 revision。核对本批范围、阻断原因、参考剧和已交集号，手动进度不能替代交稿。',{bookId}),
 tool('publish','publish_book','登记或更新番茄书目','只刷新已登记或待核旧书的在读和字数时，bookJson 仅填 bookId、source、checkedAt 和 readers 或 words，不改原有题材和资格。用来源的实际采集时间作 checkedAt。在读取 metricsObservedAt，字数取 observedAt，时刻不同时分两次按各自字段更新。不要使用同步时间。完整书目保存仅代表登记。符合版权、赛道和其余选材条件时，红果未齐也可上主榜并保留待核。查 fanqie_catalog_list 核对 ranked，制作资格另看 eligible。reviewOnly 仅展示，不计新增。上述状态由管理台判断，勿写入 bookJson。main 和 short 须核作者、精确字数、题材、在读、完结和番茄版权。上榜还须核 IP 等级及挑选、改编中、上架数。前瞻超过 7 万字，满 30 万仍在连载或版权待核可继续跟踪。新收不足万读的潜力书先用 reference，曾入榜的旧书可刷新。核心题材外仅用 reference/excluded。书目不含正文。topic 选择 '+topics.join('、')+'。',
  {batch,requestId,bookJson:text('指标更新用最小对象，见工具说明。完整书目 JSON 对象必填 bookId 字符串、title、kind（main/short/preview/reference/excluded）、source、checkedAt 毫秒。另可填 author、words、readers、finished、verified、copyright、topic、tier、tags、picked、adapting、listed、seasonGap、seasonEvidence、seasons、oldLive、threeD、hasAI、consecutiveHit、exhausted、coverUrl、url、reason、sources、genre（新选候选或复刻候选）。sources 中带独立剧号 dramaId 的来源记录可标注剧类。'+mediaGuide+'剧版明细用 fanqie_save_editions 登记。核过未见 AI 才填 hasAI=false。单次分类榜名次只作成绩展示，有明确小说爆款证据才填 novelHit 对象，origin 为出处、item 为具体依据，均为非空短文本。同类更新省略字段沿用旧值，撤回爆款依据用更新的 checkedAt 和 null。计数未知不能填 0。',MCP_MAX_BODY)}),
 tool('publish','publish_leads','登记或复核番茄选材线索','仅维护者，在选材前读公司方法。批量登记有出处的待核线索，不能借此确认版权、对标、百万收藏专题、正式排除或入储。核对结果用 fanqie_catalog_list(scope=leads)。已存资料变化须回传当前 revision。关闭或重开只改变线索状态，不改变书目。每次原子处理，不开启上榜批次。',
  {requestId,leadsJson:text('1 至 50 行的 JSON 数组。每行必填 leadType、bookId、title、source，可填 observedOn 北京日期、author、readers、words、reason。原日期不详保留 null。oldLive 另填 dramaId、dramaTitle 及单部百万级 favorites 或 followCount，追剧单列。pair 的 bookId 是原著，另填 candidateId、candidateTitle，可填 candidateAuthor、same、difference、hook。benchmark 仅待补证。history 另填 reason 和 reasonCode，选 low_readers、overadapted、unlisted、seasons、mixed。关闭或重开仅传 leadType、bookId、对标的 candidateId 或历史观察的 reasonCode 和原 observedOn、revision、decision（close 或 reopen）、reviewNote。来源和说明用公开短文本，不传链接、正文、账号或私人信息。',MCP_MAX_BODY)}),
 tool('publish','publish_pair','发布番茄对标核验','仅有推荐线索用 status=lead，传来源 source 和双方书号，未登记书补 originalTitle、candidateTitle。只入待核，不能代替审核。批量用 fanqie_publish_leads。逐本核对候选与原著。可靠资料充分说明人物设定和具体情节时，可注明依据确认对标，无须实读正文。仅凭标签或原表推荐不能确认。首次收录参考候选须给批号。依据不足、无法读取或排除须写原因。',
  {candidateId:id('候选书号'),originalId,status:choice('确认、依据不足、无法读取、排除或待核线索','confirmed','insufficient','unavailable','rejected','lead'),requestId},
  {batch,reason:text('未确认的原因',500),source:text('线索出处，不传凭据或路径',200),
   originalTitle:text('原著书名',200),candidateTitle:text('候选书名',200),observedOn:rankDate('原推荐日期'),
   same:text('初步相似点',300),difference:text('关键差异',300),hook:text('改编切入',300),revision:text('已有线索的当前版本',24),
   evidenceJson:text('confirmed 必填 JSON 对象。candidate 和 original 分别二选一，可混用。实读填 read:true、version 版本（最多128字）、chapters 章节（最多200字）。资料核实填 read:false、source 可定位的可靠来源（如番茄作品简介及书号，最多200字）、setting 具体人物设定、plot 具体情节。另填 relationship、conflict、turn、emotion、difference、angle、market 七项对比。除 read 外均为短文本，未另注上限的每项最多500字。不传正文，缺少依据时不要确认。',MCP_MAX_BODY)}),
 tool('publish','finish_batch','更新番茄书单批次','标记开始、正常结束或失败。仅正常结束且无新增才能报零本，更新失败保留已核实项。查 fanqie_catalog_list 的 current 确认首次上榜，补齐剧版不算再次新增。',
  {batch,status:choice('批次状态','running','complete','failed'),requestId}),
 tool('publish','save_editions','登记番茄同书号剧版','仅登记已核实的红果剧版。代表剧用 details。已知总数但未齐用 book、真实 total 和 complete=false。核齐后提交 book、total、complete=true 及全量明细，遗漏的旧剧会退出当前记录。制作核验逐剧核对原著关联、剧名、制作形式、详情链接、集数及至少一项实绩。确认无剧才可填 0。仅主人可在红果精确搜索当前完整书名且查完无命中时用 search，传 query、source、searchComplete=true、complete=false、itemsJson="[]" 并省略 total。回执 no_match 保留总数未知。挑选、改编中、上架均为 0 时可凭此核验剧版。模糊、失败、未查完或只查站内快照均不可报。',
  {bookId,requestId,observedAt:integer('来源核验时间，毫秒'),coverage:choice('代表剧明细、同书号统计或精确书名搜索无命中','details','book','search'),
   itemsJson:text('至多 50 项的 JSON 数组。各项需 bookId 和 dramaId 字符串、title、relation（related_novel_book_id、novel.book_id 或 series_index）。series_index 仅用于 coverage=details。剧号不能与原著书号相同。'+mediaGuide+'可填 observedAt、coverUrl、url、episodes、seasons、heat、plays、favorites 和 format（真人剧、3D漫、2D漫、仿真人、漫剧、AI剧、漫剧或AI剧）。按剧核季数，3D漫多季可评估，仿真人两季以上仅参考。上线 release、最后更新 updated 为北京日期 YYYY-MM-DD。日期及断更状态 stalled 均须同项填 source 来源短文本。一季断更 stalled=true 还须填 seasons=1 和 seasonEvidence 短说明。逐剧填 dramaHit 对象，origin 为出处、item 为具体爆款依据，均为非空短文本。新证据字段省略沿用，撤回用更新的 observedAt 和 null。mediaType 可省略，不接受 null。',MCP_MAX_BODY)},
  {total:integer('同书号剧版总数，仅 book 可填，search 必须省略',0),complete:flag('仅同书号全部明细核齐才传 true，search 必填 false'),
   query:text('仅 search 必填，逐字使用已登记的完整当前书名',200),
   source:text('仅 search 必填，可追溯的红果检索入口或记录，例如红果短剧 App 精确书名搜索（全部结果）。不传链接或凭据。',200),
   searchComplete:flag('仅 search 必填 true，确认已查完本次全部搜索结果且无命中')}),
 tool('publish','refresh_editions','更新番茄同书号剧版','查询数据站和已接入的 Open 红果。明确要求主动反查原著别名和剧版时传 discover=true。只读站内记录用 fanqie_reverse_editions。核对 refreshStatus、sourceStatus、refreshReason、refreshSource、stationReason 和 lookupReason。数据站首次明确未连接时才允许经现有授权补查，拒绝、限流、受理不明立即停止。no_match 表示完整搜索未命中，总量仍须按同书号证据判断。失败保留旧值，限流或拒绝停查。补齐后用 fanqie_find_book 核对资格，不重复登记新书。',
  {bookId},{discover:flag('true 主动向外部平台反查别名和剧版，false 或省略沿用原刷新方式。')}),
 tool('reserve','add_reserve','把番茄小说加入储备','仅主人、管理员和组长可入储或补已核参考剧。先核对所选书的制作资格 eligible，已上榜仍可能待核。普通小说只需书号。补参考剧还需对标原著书号，不会重开已有任务。',
  {bookId},{originalId,dramaId:id('对标原著已核实的参考剧号'),requestId}),
];

const platform=value=>typeof value==='string'&&/^[0-9]{1,64}$/.test(value);
const scalar=value=>value===null||typeof value==='boolean'||typeof value==='string'||Number.isSafeInteger(value);
const record=(value,fields,extra={})=>value!==null&&typeof value==='object'&&!Array.isArray(value)
 &&Object.entries(value).every(([key,item])=>Object.hasOwn(extra,key)?extra[key](item):fields.includes(key)&&scalar(item));
const sourceFields=['source','checkedAt','title','url','tier','picked','adapting','listed','readers','words','metric','value','unit'];
const observation=(value,bookId)=>record(value,sourceFields,{bookId:id=>id===null||platform(id),dramaId:id=>id===null||platform(id),
 mediaType:type=>dramaMedia(type)&&platform(value.dramaId)&&value.dramaId!==bookId});
const bookFields=['title','author','kind','words','source','checkedAt','copyright','tier','topic','url','coverUrl','seasonEvidence','seasons','reason','genre',
 'picked','adapting','listed','readers','verified','finished','seasonGap','oldLive','threeD','hasAI','consecutiveHit','exhausted'];
const editionFields=['title','format','coverUrl','episodes','seasons','heat','plays','favorites','url','observedAt','relation',
 'source','release','updated','stalled','seasonEvidence'];
const hit=value=>value===null||record(value,['origin','item'])&&['origin','item'].every(key=>typeof value[key]==='string'&&value[key].trim());
const comparisonFields=['relationship','conflict','turn','emotion','difference','angle','market'];
const note=(value,max=500)=>typeof value==='string'&&value.length<=max&&Boolean(value.trim());
function editionInput(items,args){
 if(!Array.isArray(items)||items.length>50)return false;
 if(args.coverage==='search')return items.length===0&&args.complete===false&&args.searchComplete===true
  &&!Object.hasOwn(args,'total')&&note(args.query,200)&&note(args.source,200);
 return !['query','source','searchComplete'].some(key=>Object.hasOwn(args,key))
  &&items.every(item=>record(item,editionFields,{bookId:platform,dramaId:platform,dramaHit:hit,mediaType:dramaMedia})
   &&item.bookId===args.bookId&&platform(item.dramaId)&&item.dramaId!==item.bookId);
}
function comparisonSide(value){
 if(value?.read===true)return record(value,['read','version','chapters'])&&note(value.version,128)&&note(value.chapters,200);
 return value?.read===false&&record(value,['read','source','setting','plot'])&&note(value.source,200)&&note(value.setting)&&note(value.plot);
}
const leadFields=['leadType','title','author','source','observedOn','reason','readers','words','revision',
 'dramaTitle','favorites','followCount','reasonCode','candidateTitle','candidateAuthor','same','difference','hook','decision','reviewNote'];
const fields={
 leadsJson:rows=>Array.isArray(rows)&&rows.length>=1&&rows.length<=50&&rows.every(row=>
  record(row,leadFields,{bookId:platform,candidateId:platform,dramaId:platform})&&platform(row.bookId)&&
  ['oldLive','pair','history','benchmark'].includes(row.leadType)),
 bookJson:value=>record(value,bookFields,{
  bookId:platform,novelHit:hit,tags:tags=>tags===null||Array.isArray(tags)&&tags.length<=48&&tags.every(item=>typeof item==='string'),
  sources:list=>list===null||Array.isArray(list)&&list.length<=32&&list.every(entry=>observation(entry,value.bookId)),
 })&&platform(value.bookId),
 evidenceJson:value=>record(value,comparisonFields,{candidate:comparisonSide,original:comparisonSide})
  &&Object.hasOwn(value,'candidate')&&Object.hasOwn(value,'original')&&comparisonFields.every(key=>note(value[key])),
 itemsJson:editionInput,
};

/**
 * Decode only the declared structured inputs. The public validator has already checked
 * flat arguments against this tool's schema. The console validates business requirements.
 * @param {object} args MCP arguments including the optional list of book IDs.
 * @returns {object} Console arguments with decoded structured fields and an explicit unknown
 * total when the caller reported a completed search without matches.
 */
export function fanqieArguments(args){
 if(Object.hasOwn(args,'bookIds')&&(args.source!=='fanqie'||Object.keys(args).length!==2)){
  throw refuse('invalid_source_query','批量快照仅传 source=fanqie 和 bookIds。');
 }
 const result={};
 for(const [key,value] of Object.entries(args)){
  if(!Object.hasOwn(fields,key)){result[key]=value;continue;}
  let decoded;
  try{decoded=JSON.parse(value);}
  catch{throw refuse('invalid_request','请核对 '+key+' 的 JSON 格式。');}
  if(!fields[key](decoded,args))throw refuse('invalid_request','请核对 '+key+' 的字段、类型和编号。书号和剧号必须是十进制字符串。');
  result[key.slice(0,-4)]=decoded;
 }
 if(args.coverage==='search'&&Object.hasOwn(args,'itemsJson'))result.total=null;
 return result;
}
