/**
 * Muse console HTTP server, behind nginx under the configured base path.
 *
 * Everyone signed in to Muse may open it; what they see follows their role (see access.mjs): the owner and the full
 * administrators named in the roles file see everything and manage quotas, leads and feedback; a lead sees their
 * members; everyone else sees their own usage plus the shared pages (scripts, data, feedback).
 * Pages run only this site's own scripts: live updates (live.mjs, `assets/live.js`) and the script page's reader. Forms post back with a session-bound token from the site's own origin (forms.mjs).
 * The same data answers JSON under `/console/api/` for a person's Muse or other agents (api.mjs).
 */
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {realpathSync,readFileSync} from 'node:fs';
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {loadConfig} from './config.mjs';
import {catalogSchema} from './fanqie-catalog.mjs';
import {editionsSchema} from './fanqie-editions.mjs';
import {fanqieReserveSchema} from './fanqie-reserve.mjs';
import {createFanqieWeb} from './fanqie-web.mjs';
import {rankingTransport} from './fanqie-first-page.mjs';
import {createFanqieIntake} from './fanqie-intake.mjs';
import {createFanqieMcpHandler} from './fanqie-mcp-handler.mjs';
import {listenFanqie} from './fanqie-socket.mjs';
import {createGatewayReader,cookieValue} from './gateway.mjs';
import {loadPrices} from './prices.mjs';
import {openRecords,exportedAt} from './records.mjs';
import {layout,messagePage as renderMessage,recordsBody,escape,pageOf,pageAt} from './html.mjs';
import {whoFor} from './who.mjs';
import {directory,spanOf} from './views.mjs';
import {filterOf,filterBar,FILTER_CSS} from './filters.mjs';
import {answerApi} from './api.mjs';
import {recordsCsv,jobsCsv} from './answers.mjs';
import {openState,formSecret,recordChange,transaction} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {reconcileDisabledMembers} from './deactivate.mjs';
import {scopeOf,manages,canSee,setLeadDepartment} from './access.mjs';
import {formToken,readForm,MAX_FORM_BYTES,MAX_EDIT_FORM_BYTES,MAX_FEEDBACK_FORM_BYTES,MAX_UPLOAD_FORM_BYTES} from './forms.mjs';
import {quotaSchema,setQuota,setDepartmentQuota,setGroupQuota,groupQuotas,quotasOf} from './quota.mjs';
import {taken} from './credit-data.mjs';
import {spentByAccount,spentQuery} from './spent.mjs';
import {migrateHolds,holdPeople} from './migrate-holds.mjs';
import {currentPeople,writeViewers,quotaTick,fileAge,syncFolders} from './cycle.mjs';
import {recordsData,recordsSpend,callsData,routeHealth,ledgerUsageData,personProjects} from './pagedata.mjs';
import {walletState} from './quota-people.mjs';
import {usageBody,personBody,USAGE_CSS} from './pages/usage.mjs';
import {peopleRecords} from './records-people.mjs';
import {recordsPeopleBody,RECORDS_PEOPLE_CSS} from './pages/records-people.mjs';
import {CREDIT_CSS} from './pages/credit.mjs';
import {QUOTA_CSS} from './pages/quota.mjs';
import {createQuotaRoutes} from './quota-routes.mjs';
import {createQuotaHolds} from './quota-holds.mjs';
import {patrolSchema,createDoorClient,createCollector,safeOverview,evaluate,readCounts,readBreakdowns,readRestarts} from './patrol.mjs';
import {serviceStates} from './status.mjs';
import {timeGateway} from './timing.mjs';
import {createAuditLog,answerResult,errorResult} from './audit-log.mjs';
import {serverBody,SERVER_CSS} from './pages/server.mjs';
import {createMediaStatusSource,serviceStatusData,serviceResultUrl} from './service-status.mjs';
import {serviceStatusBody} from './pages/service-status.mjs';
import {createFeedbackSource,createDataSource,createComputersSource,createAgentConnectionsSource,createMediaSource,dataViewer} from './sources.mjs';
import {feedbackBody,SOURCES_CSS} from './pages/sources.mjs';
import {composeFeedback,fromMuse,museSelfCheck,teamReflection,maskedNote,FEEDBACK_REFUSALS} from './feedback-intake.mjs';
import {dataBoardBody,adxBoardBody,shortdramasBoardBody,dataSettingsBody,settingsNotice,topicsBody,catalogTopicsBody,stationDownBody} from './pages/data.mjs';
import {readAdxTopics,optionalTopicRead} from './adx-topic-data.mjs';
import {reserveSchema,mayPick,addPick,removePick,stationReserve,readReserve,workCategory,RESERVE_PLATFORMS,RESERVE_CATEGORY_PLATFORMS,RESERVE_STATES} from './reserve.mjs';
import {reserveBody} from './pages/reserve.mjs';
import {adxNotice} from './pages/adx-connector.mjs';
import {shortdramasNotice,SHORTDRAMAS_WHY,SHORTDRAMAS_REASONS} from './pages/shortdramas-connector.mjs';
import {SHORTDRAMAS_BOARDS,SHORTDRAMAS_FAILURES,isShortdramasBoard,creatorRevision,recoverCreatorView} from './shortdramas.mjs';
import {rankChoice,beijingDay} from './rank-choice.mjs';
import {accountsBody} from './pages/accounts.mjs';
import {peopleSchema,overridesOf,withManagers,peopleLog} from './people.mjs';
import {createAlerts,alertBanner,ALERT_CSS} from './alerts.mjs';
import {placementOf,tree,ROLE_ORDER} from './placement.mjs';
import {feedbackPeople,withPeople} from './feedback-people.mjs';
import {buildGraph} from './graph.mjs';
import {knowledgeSchema} from './knowledge.mjs';
import {examsSchema,addExam,openExam,removeExam,addGrader,removeGrader,listGraders,writeExamFile,examFamilies,heldFor} from './exams.mjs';
import {writeExamGuardFile} from './exam-guard.mjs';
import {examsBody} from './pages/exams.mjs';
import {createKnowledgeRoutes} from './knowledge-routes.mjs';
import {createKnowledgePages} from './knowledge-pages.mjs';
import {visibleSkillPages,METHOD_SOURCE} from './skill-releases.mjs';
import {createCompanyKnowledgeHandler,listenCompanyKnowledge} from './company-knowledge.mjs';
import {createStationMcpHandler} from './station-mcp-handler.mjs';
import {graphInput,viewScope,withinGraph,VIEW_ROLES} from './graph-data.mjs';
import {graphBody,graphPayload} from './pages/graph.mjs';
import {canEditScript,mayShelve,mayAssignClaims,mayWithdrawFinal,claimAssignees,claimDrama,releaseDrama,assignDrama,holdTaskDrama,mayReleaseHold,uploadScriptFor,shelveDrama,finalize,withdrawFinal,editScriptEpisode,
 createTaskRow,editableTaskRow,undoTaskEntries,restoreTaskEntry,changeTag,deleteTaskRow,againTaskRow,saveTaskRow,setScriptKinds,undoScriptTag,mayRegroup,regroupPeople,undoPeopleChange} from './actions.mjs';
import {loadSegments} from './segments.mjs';
import {candidatesSchema,takeCandidate,collectCandidates,candidatesDue,startedOf} from './candidates.mjs';
import {createProductionFolders} from './production-folders.mjs';
import {projectTableSchema,addStartedProject} from './project-table.mjs';
import {originsSchema,tagsOf as scriptTagsOf,tagLog,libraryOptions,stationDue,applyStationWork,guessAll,backfillOrigins,migrateLineage,TAG_KINDS,LINEAGE_KINDS,markOf,choicesOf} from './script-origins.mjs';
import {CATEGORIES,DEFAULT_CATEGORIES,categoryLabels} from './categories.mjs';
import {createConnectorSource,CONNECTORS} from './connectors.mjs';
import {connectorsBody,callsBody} from './pages/connectors.mjs';
import {computersBody} from './pages/computers.mjs';
import {listProjects,projectDetail,assetPreviews,projectCovers,scriptOfProject} from './projects.mjs';
import {projectBody,assetsBody,charactersBody} from './pages/projects.mjs';
import {projectTableOf,searchProjects,projectDays,madeOnDays,addProject,editProjects,newerChangeWords} from './project-data.mjs';
import {stageOfRow,assetShelf,assetUses,readProgress} from './project-view.mjs';
import {createImageSource} from './asset-generate.mjs';
import {createVideoModelSource,madeOf,defaultsWith,sameDefaults,MODEL_ID,RESOLUTION,RATIO,SECONDS} from './video-models.mjs';
import {projectPeople} from './project-people.mjs';
import {projectNewForm,PROJECT_FORM_CSS} from './pages/project-new.mjs';
import {projectCardsBody,projectCardsHref} from './pages/project-cards.mjs';
import {projectHead,projectTabHref} from './pages/project-head.mjs';
import {assetGalleryView,assetView,projectAssetGallery,projectAssetsPage,refChoices} from './pages/project-assets.mjs';
import {projectDeliveryPage} from './pages/project-delivery.mjs';
import {assetLibraryBody,assetNotice} from './pages/asset-library.mjs';
import {openAssetLibraryFile} from './asset-library-file.mjs';
import {assetLibrarySchema,listRecords,recordLog,knownPointers,generatedPictures} from './asset-library-store.mjs';
import * as libraryActions from './asset-library-actions.mjs';
import {jubianConnected,jubianCopiedAt,jubianPeople,jubianProjects,jubianProject} from './jubian.mjs';
import {jubianProjectsBody,jubianProjectBody} from './pages/jubian.mjs';
import {createCharacterSource,createCharacterLibraryReader,characterImageUrl,CHARACTER_PREFIXES} from './characters.mjs';
import {scriptsSchema,createFolderLibrary,listScripts,scriptStats,getScript,getEpisodes,addVersion,refreshDramaSpend,archiveStale,dramaKey,libraryFilters,lineageReader,familyOf,UPLOAD_TEXT_MAX,episodeHeading,reserveIds} from './scripts.mjs';
import {scriptsBody,scriptBody,lineageBody,scriptRow,rowError,SCRIPTS_CSS} from './pages/scripts.mjs';
import {tasksSchema,TAG_SETS,saveTask,getTask,allTasks,logEntries,todayOf,refreshStages,weekName} from './tasks.mjs';
import {projectOpener,projectScope,groupsOf,groupOfReader,rightsOf,factsReader,visibleRows,visibleLog,tagsOf,dramaTasksReader,startedReader,guideReader} from './taskdata.mjs';
import {tasksBody,taskRowHtml,cellChangeText} from './pages/tasks.mjs';
import {TASK_GROUPINGS,TASK_SORTS,DEFAULT_TASK_GROUPING} from './task-presentation.mjs';
import {createDownloadSource} from './download.mjs';
import {createLiveBus,createWatcher,openStream,regionsOf,createFragmentCache,TOPICS} from './live.mjs';
import {releasesSchema} from './releases.mjs';
import {releasesBody,RELEASES_CSS} from './pages/releases.mjs';
import {assetCardsSchema,assetCardsOf,assetLabels} from './asset-cards.mjs';
import {createVideoProjectsSource,workbenchData,videoJob,shotRefs,shotSelection,checkedVideoQuote,assetsByName,pickProject} from './video-workbench.mjs';
import {createDeliverySource,packagePath,noDelivery} from './delivery-source.mjs';
import {DELIVERY_ITEMS,deliveryView,deliveryText} from './delivery-data.mjs';
import {workbenchBody,workbenchHref,WORKBENCH_TABS} from './pages/video-workbench.mjs';
import {loadFeishuSchedule,createFeishuSchedule,openFeishuScheduleJournal} from './feishu-schedule.mjs';
import {renderFeishuTaskPage,saveFeishuTask} from './feishu-task-page.mjs';
import {resolveFeishuProject,feishuProjectHref,renderFeishuProjectDelivery} from './feishu-v2-projects.mjs';
import {feishuScheduleHrefForScript,readFeishuScriptDraft} from './feishu-v2-scripts.mjs';

/** The 401 page's hint, by the site's sign-in method (`config.signIn`). */
const SIGN_IN_TEXT=Object.freeze({feishu:'用飞书登录主站后再打开管理台。',password:'用账号和密码登录后再打开管理台。'});
const HEADERS={'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
 'x-content-type-options':'nosniff','referrer-policy':'same-origin','cache-control':'no-store'};
const CSS=USAGE_CSS+CREDIT_CSS+QUOTA_CSS+SERVER_CSS+SOURCES_CSS+SCRIPTS_CSS+ALERT_CSS+FILTER_CSS+RELEASES_CSS+RECORDS_PEOPLE_CSS;
// Read once at load: the formal Muse spider, used as it is (never redrawn or recoloured).
const LOGO=readFileSync(new URL('./assets/muse-logo.png',import.meta.url));
// The script page's reader: the episode list follows the text (no other page needs a script).
const READER_EPISODES=400,READER_CHARS=3_000_000;
// What 公司图 says it could not read this time.
const GRAPH_SOURCES={projects:'项目',board:'榜单',ledger:'账本'};
const LIBRARY=readFileSync(new URL('./assets/library.js',import.meta.url)),LIBRARY_VERSION=createHash('sha256').update(LIBRARY).digest('hex').slice(0,10),READER=readFileSync(new URL('./assets/reader.js',import.meta.url)),COMPOSER=readFileSync(new URL('./assets/feedback.js',import.meta.url)),LVPAOPAO=readFileSync(new URL('./assets/lvpaopao.js',import.meta.url)),GRAPH_JS=readFileSync(new URL('./assets/graph.js',import.meta.url)),FOLDS=readFileSync(new URL('./assets/accounts.js',import.meta.url));
// 公司图's script, addressed by its content hash like the live script below, so a release never pairs new markup with an old copy.
const GRAPH_VERSION=createHash('sha256').update(GRAPH_JS).digest('hex').slice(0,10);
// Live updates (live.mjs): the page script, addressed by its content hash so a release never runs an old copy.
const LIVE=readFileSync(new URL('./assets/live.js',import.meta.url)),LIVE_VERSION=createHash('sha256').update(LIVE).digest('hex').slice(0,10);
// The shell's phone menu, addressed by content for the same reason.
const NAV=readFileSync(new URL('./assets/nav.js',import.meta.url)),NAV_VERSION=createHash('sha256').update(NAV).digest('hex').slice(0,10);
const QUOTA_SCRIPT=readFileSync(new URL('./assets/quota.js',import.meta.url));
const FEISHU_REFRESH=readFileSync(new URL('./feishu-task-refresh.mjs',import.meta.url));
const DELIVERY=readFileSync(new URL('./assets/delivery.js',import.meta.url)),DELIVERY_VERSION=createHash('sha256').update(DELIVERY).digest('hex').slice(0,10);
const TASK_TABLE=readFileSync(new URL('./assets/task-table.js',import.meta.url)),TASK_TABLE_VERSION=createHash('sha256').update(TASK_TABLE).digest('hex').slice(0,10);
const PROJECT_SCRIPT=readFileSync(new URL('./assets/project.js',import.meta.url)),PROJECT_SCRIPT_VERSION=createHash('sha256').update(PROJECT_SCRIPT).digest('hex').slice(0,10);
const ASSET_LIBRARY_SCRIPT=readFileSync(new URL('./assets/asset-library.js',import.meta.url)),ASSET_LIBRARY_VERSION=createHash('sha256').update(ASSET_LIBRARY_SCRIPT).digest('hex').slice(0,10);
const PROJECT_ASSETS_SCRIPT=readFileSync(new URL('./assets/project-assets.js',import.meta.url)),PROJECT_ASSETS_VERSION=createHash('sha256').update(PROJECT_ASSETS_SCRIPT).digest('hex').slice(0,10);
// The episode column's actions on 视频生成; they go to workbenchEpisodePost.
const EPISODE_OPS=Object.freeze(['ep-add','ep-rename','ep-delete']);
const WORKBENCH_SCRIPT=readFileSync(new URL('./assets/workbench.js',import.meta.url)),WORKBENCH_VERSION=createHash('sha256').update(WORKBENCH_SCRIPT).digest('hex').slice(0,10);
const ASSET_RECORDS_PER_PAGE=60;
const FEISHU_TASK_PATH='/tasks/feishu';
const JUBIAN_PROJECT_ID=/^\d{1,15}$/;
const SCRIPT_PAGE=50,FEEDBACK_PAGE=60;
// The gateway's feedback list takes only offset, limit (≤100), status and view; it has no text search. The console reads
// the whole box once per viewer and searches that copy. 5,000 is the gateway's own ceiling for active entries, and the
// wall-clock budget keeps one slow gateway from holding the page open; what was not read is marked on the page.
const FEEDBACK_SCAN_LIMIT=5_000,FEEDBACK_SCAN_PAGE=100,FEEDBACK_SCAN_BUDGET=15_000;
// The download page is its own document: it runs the page's scripts, still from this site only, and stays out of search.
// The page's promotional videos play from the public object store, the one origin it may load media from.
const DOWNLOAD_HEADERS={'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src https://muse.tos-cn-beijing.volces.com; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
 'x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-robots-tag':'noindex, nofollow','cache-control':'no-store'};
const DOWNLOAD_TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.json':'application/json; charset=utf-8'};
/**
 * Resolve one file of the built download page inside its release directory.
 * @param {string} root Absolute directory holding the built page.
 * @param {string} requested Path below the page's own address.
 * @returns {{path:string, type:string}|null} File to serve, or null for a malformed or escaping path.
 */
const downloadFile=(root,requested)=>{
 const name=requested===''||requested==='/'?'index.html':requested.replace(/^\/+/,'');
 if(!/^[A-Za-z0-9._/-]{1,200}$/.test(name)||name.split('/').some(segment=>segment==='..'||segment===''||segment.startsWith('.')))return null;
 const type=DOWNLOAD_TYPES[name.slice(name.lastIndexOf('.'))];
 if(!type)return null;
 return {name,type,page:name==='index.html'};
};
const status=(code,http)=>Object.assign(Error(code),{status:http});
// 按月的额度写入已停用：额度统一走账本转移（/quota/transfer）。旧表和旧数字照常可读，这六个入口的写一律拒绝。
const RETIRED_QUOTA_WRITES=new Set(['/quota/groups','/quota/people','/quota/person','/quota/department','/quota/members','/leads']);
/** Session cookie that keeps a webview on the embedded pages (嵌入版). */
const EMBED_COOKIE='muse_console_embed';
// Every response of a framed request answers `frame-ancestors 'self'` in place of `'none'`, whatever headers its branch writes.
function allowSameOriginFrame(res){
 const writeHead=res.writeHead.bind(res);
 const allow=headers=>{
  if(!headers||typeof headers!=='object')return headers;
  const out={...headers};
  for(const key of Object.keys(out))if(key.toLowerCase()==='content-security-policy'&&typeof out[key]==='string')out[key]=out[key].replace("frame-ancestors 'none'","frame-ancestors 'self'");
  return out;
 };
 res.writeHead=(code,...rest)=>typeof rest[0]==='string'?writeHead(code,rest[0],allow(rest[1])):writeHead(code,allow(rest[0]));
}
/** The 账号 bar's buttons the gateway carries out (停用, 启用, 退出所有设备). */
const ACCESS_ACTIONS=['disable','enable','signout','novel_on','novel_off'];
/** Why the gateway left a ticked person as they were, by its refusal code. */
const ACCESS_REFUSALS={novels_disabled:'小说服务未开启',novel_unavailable:'小说权限变更未确认，请刷新查看',forbidden:'网关不认你是管理员',administrator_protected:'只有主人能改管理员的账号',account_protected:'只有主人能改主人的账号',last_administrator:'至少要留一个启用的管理员'};
const accessNotice=(action,count)=>({novel_on:'已恢复 '+count+' 人的小说下载权限。',novel_off:'已收回 '+count+' 人的小说下载权限。',disable:`已停用 ${count} 人，他们已经掉线。`,enable:`已启用 ${count} 人，要重新登录才能用。`,signout:`${count} 人已在所有设备上退出，重新登录就能接着用。`})[action];
/** Schemas of the state database. */
const BASE_SCHEMAS=[quotaSchema,patrolSchema,scriptsSchema,originsSchema,tasksSchema,peopleSchema,releasesSchema,candidatesSchema,assetCardsSchema,assetLibrarySchema,knowledgeSchema,examsSchema,reserveSchema,projectTableSchema];
/** Console tables for an installation with the optional Fanqie catalog enabled. */
export const STATE_SCHEMAS=[...BASE_SCHEMAS,catalogSchema,editionsSchema,fanqieReserveSchema];
const hasFanqie=config=>config.fanqieIP==='on'||config.fanqieIP==='read';

/**
 * Who is asking and what they may see.
 * @param {object} viewer Signed-in viewer from the gateway reader.
 * @param {object} deps Console dependencies.
 * @returns {object} Request context shared by pages and JSON answers.
 */
export function contextOf(viewer,deps){
 // The 上级 set on the 账号 page stands in for Feishu's everywhere a name is shown.
 const copy=withManagers(deps.org.current()??{members:[],organization:{departments:[]}},overridesOf(deps.state).managers);
 // Groups (`groups`, by the account each is named by, with its lead or none) and lead links (`leads`) from one reading.
 const names=directory(copy),{groups,leads}=currentPeople({org:deps.org,state:deps.state});
 const scope=scopeOf(viewer.account.id,{roles:deps.config.roles,leads});
 const listed=copy.members.find(member=>member.id===viewer.account.id);
 // The script library is open to everyone signed in (owner 11-29). `readsScripts` stays on the context for the JSON
 // answers and Muse abilities that still read it.
 const readsScripts=true;
 return {...deps,viewer,names,leads,groups,scope,readsScripts,me:{id:viewer.account.id,name:listed?.name||viewer.account.name,role:scope.role},now:deps.now()};
}

/**
 * Whether the viewer may change a script on the web (edit an episode, 定稿): whoever made it or saved a version of it,
 * a lead who sees its maker, and the owner and full administrators.
 * @param {object} ctx Request context.
 * @param {{originRecord:object|null,versions:{account:string|null}[]}} found Script from `getScript`.
 * @returns {boolean} Whether the viewer may change it.
 */
// Whether the viewer may write to a script another account claimed: the owner, an administrator, the claimant's own
 // lead and the script's maker always may; everyone else is told who is doing it.

 // The holder as pages show it (owner 12-03, 组级): who selected it (「人名 · Bot名」 when a Bot did, R55), the task-table
 // group they hold it for, and whether that is one of the viewer's groups. The groups are read once per request.
 const placeOf=new WeakMap();
 function claimShown(ctx,claim){
  if(!claim)return null;
  let seen=placeOf.get(ctx);
  if(!seen){const place=groupsOf(ctx);seen={place,groupOf:groupOfReader(place)};placeOf.set(ctx,seen);}
  const group=claim.group??seen.groupOf(claim.account);
  return {...claim,name:ctx.names.nameOf(claim.account),who:whoFor(ctx).of({account:claim.account,bot:claim.bot??null}),mine:claim.account===ctx.me.id,group,groupName:group?seen.place.groups.get(group)??null:null,ours:!!group&&seen.place.mine.has(group)};
 }

 // 剧本库 rows (owner 12-03): each row's hold as shown, its task rows (numbered for those who see them), its next step and
 // progress (`guideReader`, the same Muse reads), what the viewer may do there, and what a 放回 would withdraw. The
 // readers are made once per request; whether rows started is read only when a held row asks.
 function libraryFacts(ctx){
  const place=groupsOf(ctx),groupOf=groupOfReader(place),rights=rightsOf(ctx,place),tasksOf=dramaTasksReader(ctx),guideOf=guideReader(ctx);
  let started=null;
  const startedOf=task=>(started??=startedReader(ctx))(task);
  const stopped=new Set((ctx.org.current()?.members??[]).filter(member=>member.disabled===true).map(member=>member.id));
  const mine=groupOf(ctx.me.id),select=!!mine&&place.groups.has(mine)&&!ctx.names.isDisabled(ctx.me.id);
  // 考试中 (exams.mjs) is shown to the owner and full administrators only, who keep the list.
  let held=null;
  const examOf=id=>manages(ctx.scope)&&(held??=heldFor(ctx))(id)!==null;
  return row=>{
   if(!row.claim)return {claim:null,hold:null,may:{select,release:false,holdTask:false},release:[],exam:examOf(row.id)};
   const claim={...claimShown(ctx,row.claim),disabled:stopped.has(row.claim.account)};
   const live=tasksOf(row.id).map(task=>({task,started:startedOf(task)}));
   const hold={hideArchived:ctx.config.hideArchivedEntries,tasks:live.map(item=>({id:rights.sees(item.task)?item.task.id:null,started:item.started})),started:live.some(item=>item.started),...guideOf(live.map(item=>item.task),rights.sees)};
   const may={select:false,release:mayReleaseHold(ctx,row.claim),holdTask:!!row.claim.group&&(manages(ctx.scope)||!!place.members.get(row.claim.group)?.has(ctx.me.id))};
   const release=may.release?live.map(({task})=>({id:task.id,title:task.title,groupName:task.group?place.groups.get(task.group)??null:null,editor:task.editor,gens:task.gens,asset:task.asset,start:task.start,due:task.due,weekName:task.week?weekName(task.week):null})):[];
   return {claim,hold,may,release,exam:examOf(row.id)};
  };
 }
 // A library address a form comes back to: the list or a script page of this console, nothing else.
 const LIBRARY_BACK=/^\/scripts(?:\/\d{1,9})?(?:\?[\w%=&.-]{0,600})?$/;
 const withParam=(address,name,value)=>{const at=address.indexOf('?'),search=new URLSearchParams(at<0?'':address.slice(at+1));search.delete('did');search.delete('e');search.set(name,value);return (at<0?address:address.slice(0,at))+'?'+search;};
 const ACTED=/^(select|release|upload|hold-task)\.(\d{1,9})$/,FAILED=/^([a-z_]{1,40})\.(\d{1,9})$/;
 const UPLOAD_REFUSALS={invalid_title:'剧名要写，最多 200 字。',invalid_source:'选一个来源。',drama_required:'来源选了原剧，要写原剧名，最多 200 字。',invalid_rid:'这张表单过期了，刷新页面再传。',text_too_long:'正文太长了，最多 100 万字符（含标点）。',
  no_episodes:'没认出分集：每集要以「第1集」这样的一行开头。',drama_exists:'库里已经有这部剧了。',archived:'这部剧已经归档，先请组长、管理员或主人恢复。',group_required:'选一个组。',
  no_group:'你不在任何组里，不能直接选中。',script_not_found:'要加稿的那部剧找不到了。',claim_row_not_moved:'任务表这一行刚被别人改过，这次没有传成。请再点一次。'};
 function uploadRefusal(ctx,error,entry){
  if(error.message==='duplicate_episode')return `第 ${error.order} 集出现了两次。`;
  if(error.message==='empty_episode')return `第 ${error.order} 集只有标题，没有正文。`;
  if(error.message==='forbidden')return entry==='tasks'?'你不在任何组里，不能上传到任务表。':'你不在任何组里，不能上传。';
  if(error.message==='held_by_other_group'){const shown=claimShown(ctx,error.claim);return `这部剧${shown?.groupName??shown?.name??'别的组'}在做，不能往里加稿。`;}
  return UPLOAD_REFUSALS[error.message]??'没有传成，再试一次。';
 }

// Match only page addresses. Feishu scheduling, asset files and clip playback have their own paths.
const ARCHIVED_PAGES=new Set(['/graph','/tasks','/projects','/project','/assets','/workbench']);
function archivedPage(base,href){
 return href?.startsWith(base+'/')&&ARCHIVED_PAGES.has(href.slice(base.length).split(/[?#]/,1)[0]);
}

/**
 * The navigation one viewer is offered: three untitled groups for the sidebar, and the entries the phone drawer opens on.
 * @param {object} ctx Request context.
 * @returns {{groups:{id:string,items:object[]}[],pinned:object[]}} The groups in sidebar order, every entry always shown,
 *  and the phone's most-read entries.
 */
function navOf(ctx){
 const base=ctx.config.basePath,admin=manages(ctx.scope),member=ctx.scope.role==='member',item=(id,path,label)=>({id,href:base+path,label});
 // The order and the three groups are the owner's (12-04): one column with every entry, no titles, no folding.
 // Console pages live under the base path; a bare `/usage` would leave the console for the gateway, which asks for a computer.
 const work=[
  item('graph','/graph','公司图'),
  // 储备栏 sits under 数据榜 (owner 12-09): its dramas are picked from that board.
  ...(ctx.sources.data||hasFanqie(ctx.config))?[item('data','/data','数据榜'),item('reserve','/reserve','储备栏')]:[],
  ...(ctx.library||ctx.state)?[item('scripts','/scripts','剧本库')]:[],
  // 剧本库 → 任务表 → 项目 → 资产库 (owner 12-11): a drama selected in the library is a row of its group's task table,
  // and a project is made from that row or by itself.
  ...ctx.state?[item('tasks','/tasks','任务表')]:[],
  item('projects','/projects','项目'),
  item('assets','/assets','资产库'),
  ...ctx.sources.feedback?[item('feedback','/feedback','意见箱')]:[],
  item('records','/records','生成记录'),
 ].filter(entry=>!ctx.config.hideArchivedEntries||!archivedPage(base,entry.href));
 const people=[item('usage',member?'/usage/person':'/usage',member?'我的用量':'用量监控'),...admin?[item('accounts','/admin','用户管理')]:[],
  ...member?[]:[item('quota','/quota','额度管理')],item('releases','/releases','放行记录')];
 // 我的电脑 lists this account's signed-in computers: the only way into operating one remotely. The installer download
 // page is a page of its own, full screen in a new tab, for everyone (owner 11-29). 对照考试 (`/exams`, `admin` only)
 // would go last here if the owner wants it in the sidebar, which needs the row height in html.mjs counted for one more.
 const manage=[item('knowledge','/knowledge','知识库'),
  ...ctx.sources.connectors?[item('connectors','/connectors','连接器')]:[],
  ...admin?[item('server','/server','服务器状态')]:[],ctx.sources.computers?item('computers','/computers','我的电脑'):{id:'computers',href:'/computers',label:'我的电脑'},
  {...item('download','/download','下载 Muse'),newTab:true}];
 const all=[...work,...people,...manage];
 return {
  groups:[{id:'work',items:work},{id:'people',items:people},{id:'manage',items:manage}],
  pinned:['graph','scripts','projects','quota','feedback'].map(id=>all.find(entry=>entry.id===id)).filter(Boolean),
 };
}

/**
 * Create the request handler.
 * @param {{config:object,prices:object,gateway:{viewer:Function},records:()=>import('node:sqlite').DatabaseSync,state:import('node:sqlite').DatabaseSync,org:object,secret:Buffer,sources?:object,library?:object|null,door?:object|null,unitStates?:typeof serviceStates,now?:()=>number,live?:ReturnType<typeof createLiveBus>,stream?:object,segments?:ReturnType<typeof loadSegments>,feishuSchedule?:ReturnType<typeof createFeishuSchedule>,knowledgePages?:ReturnType<typeof createKnowledgePages>,audit?:ReturnType<typeof createAuditLog>}} deps Configuration, stores and data sources; `live` is the bus the push streams listen to (main() feeds it from `createWatcher`), `stream` passes heartbeat, lifetime and timer seams to `openStream`, `segments` the 受众分组 (default the configured or bundled file), `feishuSchedule` supplies the optional Feishu task table, `knowledgePages` the markdown sources of the knowledge library (default the configured ones), and `audit` the journal of refused sign-ins and management actions (default standard output).
 * @returns {(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>Promise<void>} Handler.
 */
export function createConsole({config,prices,gateway,records,state,org,secret,sources={},library=null,production=null,door=null,unitStates=serviceStates,now=Date.now,download=createDownloadSource(),live=createLiveBus(),stream={},segments=loadSegments(config.segmentsFile??undefined),feishuSchedule=null,knowledgePages=createKnowledgePages({sources:config.knowledgeSources??[]}),audit=createAuditLog(),pageLog=null}){
 // Each response says how long it waited for the gateway (Server-Timing), and spending totals are reused briefly.
 // `pageLog` takes one line per page with how long it took; main() writes it to the service log.
 const timing=timeGateway(gateway,{now,log:pageLog});
 gateway=timing.gateway;
 const deps={config,prices,gateway,records,state,org,secret,sources,library,production,door,now,download,live,segments,feishuSchedule,knowledgePages,graphFor,buildCandidates:buildCandidatesNow,audit,assetImportRows,fanqieEditionReads:new Map()};
 const base=config.basePath,hideArchived=config.hideArchivedEntries===true;
 // The dev site can have a data origin without a running station. Start on a local page.
 const home=!hideArchived?{href:base+'/graph',label:'回公司图'}:state?{href:base+'/scripts',label:'回剧本库'}:{href:base+'/records',label:'回生成记录'};
 const messagePage=fields=>renderMessage({...fields,home});
 const navScript=base+'/assets/nav.js?v='+NAV_VERSION;
 const assetLibraryScript=base+'/assets/asset-library.js?v='+ASSET_LIBRARY_VERSION;
 const readCharacterLibrary=createCharacterLibraryReader(sources.characters);
 // The team's gallery as rows (the people references of the bucket and the manifest's own): where the first fill of the asset library comes from.
 async function assetImportRows(){const {rows,notice}=await readCharacterLibrary(await sources.assetLibrary?.rows()??[]);return {rows,notice:notice??''};}
 // The line at the top when something stops work: the viewer's broken connectors, and unpaid model lines for managers.
 const alerts=createAlerts({connectors:sources.connectors??null,records,now,warnMs:config.connectorWarnDays*86_400_000});
 const bannerOf=ctx=>alertBanner(base,alerts.of(ctx.viewer,manages(ctx.scope)));
 let overview={at:0,value:null},station={at:0,value:null},units={at:0,value:null};
 const send=(res,code,body,type='text/html; charset=utf-8',extra={})=>{res.writeHead(code,{...HEADERS,'content-type':type,...extra});res.end(body);};
 const redirect=(res,location)=>{res.writeHead(303,{...HEADERS,location});res.end();};
 // The same-origin console address the browser came from, so an error page can offer a working 上一页 without inline script
 // (the response policy carries `script-src 'self'`).
 const backOf=req=>{
  const ref=req.headers.referer;
  if(!ref)return null;
  try{
   const url=new URL(ref);
   if(url.origin!==config.publicOrigin||!url.pathname.startsWith(base+'/'))return null;
   if(hideArchived&&archivedPage(base,url.pathname))return null;
   return url.pathname+url.search;
  }catch{return null;}
 };
 // An account/role comparison for rendered pages, never an authentication or form token; no session value enters it.
 const liveBody=(body,ctx)=>{
  const marker=createHmac('sha256',secret).update('muse-console-page\0').update(JSON.stringify([ctx.me.id,ctx.scope.role])).digest('hex');
  return body.replace(/(<[a-z][^>]*\bdata-live-part="[^"]+"[^>]*)(>)/g,(_,open,end)=>open+' data-live-context="'+marker+'"'+end);
 };
 const page=(res,ctx,{active,title,body,code=200,headers})=>send(res,code,layout({embed:!!ctx.embed,banner:bannerOf(ctx),active,viewer:{id:ctx.me.id,name:ctx.me.name,role:ctx.me.role},nav:navOf(ctx),title,body:liveBody(body,ctx),css:CSS,logo:base+'/assets/muse-logo.png',script:base+'/assets/live.js?v='+LIVE_VERSION,navScript}),undefined,headers);

 const knowledge=createKnowledgeRoutes({base,page,showLink:href=>!hideArchived||!archivedPage(base,href)});

 async function freshFeishuManager(req,ctx){
  const viewer=await gateway.viewer(req.headers.cookie,{fresh:true});
  if(viewer.state!=='signed-in'||viewer.account.id!==ctx.me.id)throw status('administrator_required',403);
  const latest=contextOf(viewer,deps);
  if(!manages(latest.scope))throw status('administrator_required',403);
  return latest;
 }

 function singleFeishuParam(params,key){
  const values=params.getAll(key);
  if(values.length>1)throw status('飞书排期表单含有重复字段。',400);
  return values[0];
 }

 function feishuDraft(ctx,params,idField,versionField){
  const id=singleFeishuParam(params,idField),version=singleFeishuParam(params,versionField);
  return id===undefined&&version===undefined?undefined:readFeishuScriptDraft(ctx,{id,version});
 }

 async function feishuTasks(req,res,ctx,params){
  if(!manages(ctx.scope))throw status('administrator_required',403);
  const writing=req.method==='POST';
  const csrf=formToken(secret,ctx.viewer.session);
  const form=writing?await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin}):undefined;
  let draft,project,projectKey,store;
  const authorize=async()=>{
   if(res.destroyed)throw status('administrator_required',403);
   const latest=await freshFeishuManager(req,ctx);
   if(res.destroyed)throw status('administrator_required',403);
   if(draft)feishuDraft(latest,form,'workshopScriptId','workshopVersion');
   if(project&&resolveFeishuProject(latest,project.href).key!==project.key)throw status('项目访问权限已变更。',409);
  };
  try{
   const edit=singleFeishuParam(params,'edit');
   store=await feishuSchedule.snapshot({actor:ctx.me.id,authorize});
   if(writing){
    draft=feishuDraft(ctx,form,'workshopScriptId','workshopVersion');
    const reference=singleFeishuParam(form,'projectUrl');
    if(reference!==undefined){
     project=reference.trim()?resolveFeishuProject(ctx,reference):null;
     projectKey=project?.key??'';
    }
    await saveFeishuTask(store,form,{draft,projectKey});
    redirect(res,base+FEISHU_TASK_PATH);
    return;
   }
   if(edit!==undefined&&!store.get(edit))throw status('在当前飞书视图中找不到此任务。',404);
   if(params.get('new')==='1')draft=feishuDraft(ctx,params,'scriptId','version');
   page(res,ctx,{active:'tasks',title:'飞书任务表',body:renderFeishuTaskPage({base,hideArchived,store,params,csrf,draft,projectHrefForKey:key=>feishuProjectHref(base,key)})});
  }catch(error){
   if(res.destroyed)return;
   if(![400,404,409,502,504].includes(error?.status))throw error;
   const message=store?error.message:'暂时无法读取飞书排期，请稍后刷新。';
   const body=store?renderFeishuTaskPage({base,hideArchived,store,params,csrf,draft,form,error:message,projectHrefForKey:key=>feishuProjectHref(base,key)}):
    '<div class="head"><h1>飞书任务表</h1></div><p role="alert">'+escape(message)+'</p>'+(hideArchived?'':'<a href="'+escape(base+'/tasks')+'">打开管理台任务</a>');
   page(res,ctx,{active:'tasks',title:'飞书任务表',body,code:error.status});
  }
 }

 async function feishuDelivery(req,res,ctx){
  if(!manages(ctx.scope))throw status('administrator_required',403);
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  const project=resolveFeishuProject(ctx,singleFeishuParam(form,'projectUrl'));
  const id=singleFeishuParam(form,'taskId'),rawRevision=singleFeishuParam(form,'revision'),revision=Number(rawRevision);
  const delivered=singleFeishuParam(form,'delivered');
  if(!/^rec[A-Za-z0-9]{1,128}$/.test(id??'')||!/^[1-9]\d*$/.test(rawRevision??'')||
   !Number.isSafeInteger(revision)||!['0','1'].includes(delivered))throw status('飞书交付表单无效。',400);
  const authorize=async()=>{
   const latest=await freshFeishuManager(req,ctx);
   if(res.destroyed)throw status('administrator_required',403);
   if(resolveFeishuProject(latest,project.href).key!==project.key)throw status('项目访问权限已变更。',409);
  };
  try{
   const store=await feishuSchedule.snapshot({actor:ctx.me.id,authorize});
   await store.setDelivery(project.key,id,revision,delivered==='1');
   redirect(res,project.href+'#feishu-delivery');
  }catch(error){
   if(![400,404,409,502,504].includes(error?.status))throw error;
   page(res,ctx,{active:'projects',title:'飞书交付',code:error.status,
    body:'<h1>飞书交付</h1><p role="alert">'+escape(error.message)+'</p><a href="'+escape(project.href)+'">返回项目</a>'});
  }
 }

 async function feishuProjectPanel(ctx,key,csrf){
  if(!feishuSchedule||!manages(ctx.scope))return '';
  try{
   const store=await feishuSchedule.snapshot({actor:ctx.me.id,authorize:()=>{}});
   return renderFeishuProjectDelivery({base,key,tasks:store.projectTasks(key),csrf});
  }catch(error){
   if(![404,502,504].includes(error?.status))throw error;
   return renderFeishuProjectDelivery({base,key,tasks:[],csrf,error:'暂时无法读取飞书排期。'});
  }
 }
 // A page's live regions alone (`part=a,b`), cut from the body its own renderer makes, so page and fragment never differ.
 // Viewers of one scope asking the same address within a few seconds share one rendering.
 const fragments=createFragmentCache({now});
 // The library's page script, by its content's version so a new build is never read from a stale cache.
 const libraryScript=base+'/assets/library.js?v='+LIBRARY_VERSION;
 const PART=/^[a-z]{1,20}$/;
 function answerParts(res,ctx,url,render){
  const names=[...new Set((url.searchParams.get('part')??'').split(','))].filter(name=>PART.test(name)).slice(0,6);
  if(!names.length)throw status('invalid_part',400);
  const key=(manages(ctx.scope)?'all':ctx.me.id)+'\n'+url.pathname+'?'+[...url.searchParams].sort(([a],[b])=>a<b?-1:a>b?1:0).map(pair=>pair.join('=')).join('&');
  const html=fragments.get(key,()=>regionsOf(render(names),names));
  if(!html){send(res,404,'','text/html; charset=utf-8');return;}
  send(res,200,liveBody(html,ctx));
 }
 // 风格 (owner 12-07): the names on the library and the candidate list are the data station's own (`/api/rank/options`), read again at
 // most every ten minutes and whenever the 数据榜 page reads them; until then, and when the station cannot be asked, the station's defaults.
 let categoryNames=DEFAULT_CATEGORIES,categoryNamesAt=0;
 function refreshCategoryNames(ctx){
  if(!sources.data||ctx.now-categoryNamesAt<600_000)return;
  categoryNamesAt=ctx.now;
  void Promise.resolve().then(()=>sources.data.rankOptions(dataViewer(ctx))).then(options=>{categoryNames=categoryLabels(options.categories);},()=>{categoryNamesAt=0;});
 }
 const libraryBackOf=(value,id)=>typeof value==='string'&&value.startsWith(base)&&LIBRARY_BACK.test(value.slice(base.length))?value:base+'/scripts/'+id;
 // One row of the list as the viewer sees it now, for a page script swapping it in place.
 function libraryRowOf(ctx,id,{back,did=null,error=null}){
  const row=listScripts(state,{only:id}).rows[0];
  if(!row)return null;
  return scriptRow(row,{base,who:whoFor(ctx),nameOf:ctx.names.nameOf,disabledOf:ctx.names.isDisabled,csrf:formToken(secret,ctx.viewer.session),back,categories:categoryNames,...libraryFacts(ctx)(row),did,error});
 }
 // The library list, with what an action on one row just did or why it did not (`did`, `e`), and the upload panel.
 function libraryPage(res,ctx,params,{upload=null,code=200}={}){
  // `status` has no control on the page; older addresses and links still use it. 「我的」 is what the viewer made or saved a
  // version of; 待查 was once written `review`.
  const filter={mine:'mine',final:'final',transcribing:'transcribing',adapting:'adapting',checking:'checking',review:'checking',archived:'archived'}[params.get('status')]??'';
  const sort=['heat','finished','chars'].includes(params.get('sort'))?params.get('sort'):'finished',q=(params.get('q')??'').slice(0,100);
  // `who=free` is 没人做; `who=purchase` was the 商务购本 tab and now means that 来源.
  const free=params.get('who')==='free',filters=libraryFilters(params,segments),place=groupsOf(ctx);
  const from=filters.from??(params.get('who')==='purchase'?'purchase':undefined);
  const acted=ACTED.exec(params.get('did')??''),failed=FAILED.exec(params.get('e')??'');
  const did=acted?{kind:acted[1],id:Number(acted[2])}:null,error=failed?{code:failed[1],id:Number(failed[2])}:null;
  const query={status:filter&&!['mine','archived'].includes(filter)?filter:undefined,mine:filter==='mine'?ctx.me.id:undefined,archived:filter==='archived'?'only':undefined,
   free,q:q||undefined,sort,...filters,from,shelf:'library'};
  delete filters.from;
  const cursor=params.get('cursor')??'';
  const asked=!params.has('page')&&/^\d{1,9}$/.test(cursor)?Math.floor(Number(cursor)/SCRIPT_PAGE)+1:pageOf(params);
  // The script just uploaded comes first on the first page, whatever the sort, so the person sees it arrive.
  const pin=did?.kind==='upload'&&asked===1?did.id:undefined;
  const first=listScripts(state,{...query,pin,limit:SCRIPT_PAGE,cursor:String((asked-1)*SCRIPT_PAGE)});
  const shown=pageAt(asked,first.total,SCRIPT_PAGE);
  const listing=shown.offset===first.offset?first:listScripts(state,{...query,pin,limit:SCRIPT_PAGE,cursor:String(shown.offset)});
  const kept=new URLSearchParams(params);for(const name of ['did','e','part','upload'])kept.delete(name);
  const back=base+'/scripts'+(String(kept)?'?'+kept:'');
  const admin=manages(ctx.scope),mine=groupOfReader(place)(ctx.me.id),entry=params.get('upload')==='tasks'&&rightsOf(ctx,place).create?'tasks':'library';
  const mayUpload=entry==='tasks'||admin||!!mine;
  const panel=mayUpload?{entry,rid:randomBytes(12).toString('hex'),groups:entry==='tasks'&&admin?[...place.groups]:[],...upload??{}}:null;
  refreshCategoryNames(ctx);
  const body=()=>scriptsBody({base,scriptSrc:libraryScript,categories:categoryNames,rows:listing.rows,stats:scriptStats(state,{shelf:'library'}),status:filter,sort,q,page:shown,from:from??'',free,nameOf:ctx.names.nameOf,disabledOf:ctx.names.isDisabled,who:whoFor(ctx),facts:libraryFacts(ctx),
   csrf:formToken(secret,ctx.viewer.session),back,did,error,upload:panel,exams:admin?base+'/exams':null,title:'剧本库',filters,options:libraryOptions(state,{audiences:segments.segments.map(item=>item.name)})});
  if(params.has('part')){answerParts(res,ctx,new URL(base+'/scripts?'+params,'http://console.invalid'),body);return;}
  page(res,ctx,{active:'scripts',title:'剧本库',body:body(),code});
 }
 // The 对照考试 page: every entry with its family, what a form just did, or why it did not with the typed values.
 function examsPage(res,ctx,{done=null,doneId=null,held=null,late=false,error=null,wide=null,values={},code=200}={}){
  if(!manages(ctx.scope))throw status('administrator_required',403);
  const families=examFamilies(state,{records:ctx.records?.()??null}),title=state.prepare('SELECT title FROM scripts WHERE id=?');
  const titles=new Map(),titleOf=id=>{if(!titles.has(id))titles.set(id,title.get(id)?.title??null);return titles.get(id);};
  page(res,ctx,{active:'scripts',title:'对照考试',code,body:examsBody({base,families,graders:listGraders(state),csrf:formToken(secret,ctx.viewer.session),titleOf,nameOf:ctx.names.nameOf,done,doneId,held,late,error,wide,values})});
 }
 // Opening a 剧变 page asks the gateway to read the viewer's own 剧变 data again (with a project the viewer sees, that project in
 // full); the gateway reads with the viewer's own token and allows one ask per two minutes, and the page updates on the next copy.
 const jubianAsked=new Map();
 function askJubian(ctx,project){
  if(!sources.connectors?.refreshJubian)return;
  const key=ctx.me.id+'|'+(project??''),last=jubianAsked.get(key);
  if(last!==undefined&&ctx.now-last<120_000)return;
  jubianAsked.set(key,ctx.now);
  if(jubianAsked.size>5000)for(const [entry,at] of jubianAsked)if(ctx.now-at>=120_000)jubianAsked.delete(entry);
  sources.connectors.refreshJubian(ctx.viewer.session,project?{project}:{},{origin:config.publicOrigin}).catch(error=>{if(error?.name!=='SourceError')console.error(JSON.stringify({level:'warn',code:'jubian_refresh_failed',reason:String(error?.message??'').slice(0,60)}));});
 }
 // Who a stream subscriber is, for the bus to decide what it may hear.
 const listener=ctx=>({account:ctx.me.id,manager:manages(ctx.scope),sees:account=>canSee(ctx.scope,account)});
 /** Serve the public download page, its files and the manifests the page reads. */
 async function downloadPage(req,res,requested,params){
  if(requested==='/download/data.json'){
   const target=params.get('target');
   const answer=await download.read(target==='desktop'||target==='android'?target:'all');
   send(res,200,JSON.stringify(answer),'application/json; charset=utf-8',{'x-robots-tag':'noindex, nofollow','cache-control':'no-store'});
   return;
  }
  if(!config.downloadRoot){send(res,503,messagePage({title:'下载页还没装到这个版本里',text:'管理台这一版没有带上构建好的下载页。'}),'text/html; charset=utf-8',{'x-robots-tag':'noindex, nofollow'});return;}
  const file=downloadFile(config.downloadRoot,requested.slice('/download'.length));
  if(!file){send(res,404,messagePage({title:'找不到页面',text:'',back:backOf(req)}));return;}
  let body;
  try{body=readFileSync(config.downloadRoot+'/'+file.name);}
  catch{send(res,404,messagePage({title:'找不到页面',text:'',back:backOf(req)}));return;}
  // Hashed build assets never change; the page itself and the unhashed images are revalidated.
  const cache=file.page?'no-store':file.name.startsWith('assets/')?'public, max-age=31536000, immutable':'public, max-age=3600';
  res.writeHead(200,{...DOWNLOAD_HEADERS,'content-type':file.type,'cache-control':cache});
  res.end(req.method==='HEAD'?'':body);
 }
 const personHref=id=>base+'/usage/person?id='+encodeURIComponent(id);

 async function serverPage(ctx){
  if(!manages(ctx.scope))throw status('administrator_required',403);
  if(door&&ctx.now-overview.at>30_000)overview={at:ctx.now,value:await safeOverview(door)};
  const told=door?overview.value:{error:'door_not_configured'};
  // Without the door's service list, systemd itself says whether each configured unit runs and when it last started.
  if(!Array.isArray(told?.services)&&ctx.now-units.at>30_000)units={at:ctx.now,value:await unitStates(config.services).catch(()=>null)};
  // Whether the data station answers; its unit's own state comes from the door's service list.
  if(sources.data&&ctx.now-station.at>30_000)station={at:ctx.now,value:await Promise.resolve().then(()=>sources.data.health()).then(()=>({ok:true}),()=>({ok:false}))};
  return evaluate({overview:told,systemd:Array.isArray(told?.services)?null:units.value,dataStation:sources.data?station.value:null,counts:readCounts(state,ctx.now-26*3_600_000),breakdowns:readBreakdowns(state),restarts:readRestarts(state,ctx.now-86_400_000),
   routes:routeHealth(ctx),files:{stopList:fileAge(config.stopListFile,ctx.now),viewers:fileAge(config.viewersFile,ctx.now)},now:ctx.now});
 }

 // One feedback list per viewer for 30 seconds: the gateway answers what that viewer may see, so copies are never shared.
 const feedbackLists=new Map();
 // 公司图 per viewer (key: account and role), rebuilt after five minutes or as soon as a knowledge page arrived, left or
 // changed; the page, its live redraw (/graph/data) and Muse's knowledge.links read one copy.
 const graphs=new Map();
 async function graphFor(ctx){
  const key=ctx.me.id+'\n'+ctx.scope.role,hit=graphs.get(key);
  const audience=ctx.scope.all?null:[...ctx.scope.sees].sort().join('\n'),pages=knowledgePages.version();
  // A new exam hold or a different reader can hide a method without changing any file.
  const methodIds=config.skillReleases?visibleSkillPages(ctx).pages({scope:ctx.scope,org:org.current(),source:METHOD_SOURCE}).map(p=>p.id).join('\n'):null;
  if(hit&&hit.audience===audience&&hit.pages===pages&&hit.methodIds===methodIds&&ctx.now-hit.at<300_000)return hit;
  const input=await graphInput(ctx,{state,records,sources,gateway,scriptOf:scriptsForData()});
  const built={at:ctx.now,audience,pages,methodIds,graph:buildGraph(input),missing:[...new Set(input.missing)]};
  graphs.set(key,built);if(graphs.size>300)for(const [entry,item] of graphs)if(ctx.now-item.at>=300_000)graphs.delete(entry);
  return built;
 }
 // 公司图 as the viewer asked to see it (按谁看, `?as=`): their own graph, or a narrower role's graph cut to what their own
 // graph holds; `status` refuses a role that does not exist (400) or is wider than their own (403).
 async function graphView(ctx,as){
  const view=viewScope(ctx.scope,as);
  if('status' in view)return view;
  const own=await graphFor(ctx),shown=view.narrowed?await graphFor({...ctx,scope:view.scope}):own;
  const graph=view.narrowed?withinGraph(shown.graph,own.graph):own.graph;
  // Only the browser's drawing omits the archived links. Muse reads the original graph.
  const visible=hideArchived?{...graph,nodes:graph.nodes.map(node=>archivedPage(base,node.href)?{...node,href:null}:node)}:graph;
  return {...shown,graph:visible,as:view.scope.role};
 }
 const viewerKey=session=>createHash('sha256').update(session).digest('hex');
 async function feedbackItems(ctx){
  const key=viewerKey(ctx.viewer.session),hit=feedbackLists.get(key);
  if(hit&&ctx.now-hit.at<30_000)return hit.value;
  const items=[],deadline=ctx.now+FEEDBACK_SCAN_BUDGET;let total=0,truncated=false;
  for(let offset=0;offset<FEEDBACK_SCAN_LIMIT;offset+=FEEDBACK_SCAN_PAGE){
   if(now()>=deadline){truncated=true;break;}
   const pageOf=await sources.feedback.list(ctx.viewer.session,{view:'all',offset,limit:FEEDBACK_SCAN_PAGE});
   total=pageOf.total;items.push(...pageOf.items);
   if(!pageOf.items.length||items.length>=pageOf.total)break;
   if(items.length>=FEEDBACK_SCAN_LIMIT){truncated=items.length<pageOf.total;break;}
  }
  if(!truncated&&items.length<total)truncated=true;
  const value={items,total,truncated};
  feedbackLists.set(key,{at:ctx.now,value});
  if(feedbackLists.size>200)for(const [entry,item] of feedbackLists)if(ctx.now-item.at>=30_000)feedbackLists.delete(entry);
  return value;
 }

 async function feedbackPage(ctx,params){
  const cookie=ctx.viewer.session,{items,total,truncated}=await feedbackItems(ctx);
  const people=feedbackPeople(ctx);
  const q=(params.get('q')??'').trim().slice(0,100),needle=q.toLowerCase();
  const says=value=>typeof value==='string'&&value.toLowerCase().includes(needle);
  // The box's own who labels are resolved when a page is marked; the search needs them for every entry, including the ones
  // not on this page, so the submitter's name is read here too.
  const found=needle?items.filter(item=>says(item.title)||says(item.id)||says(item.username)||says(people.person(item.ownerId,item.username).name)||says(item.body)):items;
  const counts={all:found.length};for(const item of found)counts[item.status]=(counts[item.status]??0)+1;
  const filter={status:['new','planned','resolved'].includes(params.get('status'))?params.get('status'):'',kind:['bug','suggestion'].includes(params.get('kind'))?params.get('kind'):''};
  const group={new:['new','reviewing'],planned:['planned'],resolved:['resolved','closed']};
  const shown=found.filter(item=>(!filter.status||group[filter.status].includes(item.status))&&(!filter.kind||item.category===filter.kind));
  const paging=pageAt(pageOf(params),shown.length,FEEDBACK_PAGE),onPage=shown.slice(paging.offset,paging.offset+FEEDBACK_PAGE);
  const id=params.get('id'),selected=id?await sources.feedback.get(cookie,id).catch(()=>null):onPage[0]??null;
  const weekStart=ms=>{const day=new Date(ms+8*3_600_000);const back=(day.getUTCDay()+6)%7;return Date.UTC(day.getUTCFullYear(),day.getUTCMonth(),day.getUTCDate()-back)-8*3_600_000;};
  const weeks=[];for(let index=5;index>=0;index--){const start=weekStart(ctx.now)-index*7*86_400_000;weeks.push({start,label:new Date(start+8*3_600_000).toISOString().slice(5,10).replace('-','/'),bug:0,suggestion:0});}
  for(const item of items){const at=Date.parse(item.createdAt),week=weeks.find(entry=>at>=entry.start&&at<entry.start+7*86_400_000);if(week&&(item.category==='bug'||item.category==='suggestion'))week[item.category]++;}
  // Who wrote and who handled an entry, by name (feedback-people.mjs); an entry Muse wrote says so.
  const mark=item=>{
   if(!item)return item;
   const reflection=teamReflection(item),selfCheck=museSelfCheck(item),muse=reflection||selfCheck||fromMuse(item);
   const named=withPeople(people,item);
   // 「人名 · Bot名」 (who.mjs): what Muse wrote names the account it runs under, then Muse or 改编主编.
   const name=named.who.label;
   return {...named,muse,masked:maskedNote(item)!==null,who:{...named.who,name}};
  };
  return {filter,counts,q,scan:{total,scanned:items.length,truncated},items:onPage.map(mark),paging,selected:mark(selected),weeks,logo:base+'/assets/muse-logo.png',draft:randomBytes(12).toString('hex'),
   attachmentHref:sources.feedback.attachmentPath,notice:FEEDBACK_REFUSALS[params.get('e')]??null};
 }
 // A change to the feedback box made through the console: every viewer's copy is read again and open pages hear of it.
 function feedbackChanged(owner){feedbackLists.clear();fragments.clear();live.publish('feedback',typeof owner==='string'&&owner?owner:null);}
 // One person writes an entry from the box at the bottom of the feedback page. The page script sends JSON-wanting
 // requests and gets `{id}` or `{error,message}`; a page without the script is sent back to the list.
 async function feedbackNew(req,res,ctx){
  const wantsJson=String(req.headers.accept??'').includes('application/json');
  const answer=(code,body)=>wantsJson?send(res,code,JSON.stringify(body),'application/json; charset=utf-8',{'cache-control':'no-store'}):redirect(res,base+'/feedback'+(body.id?'?id='+body.id:'?e='+body.error));
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin,max:MAX_FEEDBACK_FORM_BYTES});
  const files=[0,1,2].filter(index=>form.has('file'+index)).map(index=>({name:form.get('name'+index)??'',data:form.get('file'+index)??''}));
  let composed;
  try{composed=composeFeedback({text:form.get('text')??'',category:form.get('category')??'',files,requestId:form.get('rid')??''});}
  catch(error){if(error?.status!==400)throw error;answer(400,{error:error.code,message:FEEDBACK_REFUSALS[error.code]});return;}
  let item;
  try{item=await sources.feedback.create(ctx.viewer.session,composed.request,{origin:config.publicOrigin});}
  catch(error){
   if(error?.name!=='SourceError')throw error;
   const code={409:'feedback_taken',413:'feedback_file_size',429:'feedback_busy',507:'feedback_full'}[error.upstream]??(error.code==='signin'?'feedback_signin':'feedback_failed');
   // The gateway's own words when it gave them, the console's otherwise; the page keeps the text either way.
   answer(error.upstream===429?429:error.upstream===409?409:502,{error:code,message:error.reason?`没有发出去：${error.reason}。内容还在。`.replace(/。。/g,'。'):FEEDBACK_REFUSALS[code]});return;
  }
  recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'feedback-new',subject:item.id,after:{category:composed.request.category,attachments:composed.request.attachments.length,masked:composed.masked}});
  feedbackChanged(item.ownerId??ctx.me.id);
  answer(201,{id:item.id});
 }

 // The library's copy of each drama (剧壳 official first, then 剧变's, then a transcription; an adaptation made from a drama is
 // not that drama), by station work id and by the one written form of its title.
 function scriptsForData({titleFallback=true}={}){
  const byWork=new Map(),byTitle=new Map();
  for(const row of state.prepare("SELECT id,title,work_id,drama_key,kind,status,episodes,episodes_total,current_version FROM scripts WHERE kind IS NULL OR kind IN ('shell','jubian','transcribe') ORDER BY kind='shell' DESC,kind='jubian' DESC,updated_at DESC").all()){
   const script={id:row.id,state:row.status==='final'?'final':'running',episodes:row.episodes,total:row.episodes_total,version:row.current_version};
   if(row.work_id&&!byWork.has(row.work_id))byWork.set(row.work_id,script);
   const key=row.drama_key??dramaKey(row.title);if(key&&!byTitle.has(key))byTitle.set(key,script);
  }
  return work=>byWork.get(work.id)??(titleFallback?byTitle.get(dramaKey(work.title)):null)??null;
 }
 // Who has started a reserve drama: the task row a 候选 start made for its station work, else the newest task row that
 // carries the drama's name, which the 转写主编 adds when it takes a drama.
 function reserveStarts(ctx){
  const listed=startedOf(state),place=groupsOf(ctx),rights=rightsOf(ctx,place);
  const named=new Map(allTasks(state).map(task=>[dramaKey(task.title),task]));
  return row=>{
   const taken=row.workId?listed.get('A:'+row.workId):undefined,made=taken?getTask(state,taken.task):null;
   const fromList=made&&made.deletedAt===null?made:null,key=dramaKey(row.title);
   const task=fromList??(key?named.get(key):undefined);
   if(!task)return null;
   const who=task.editor?ctx.names.nameOf(task.editor):task.group?place.groups.get(task.group)??null:null;
   return {task:!hideArchived&&rights.sees(task)?task.id:null,who:who??ctx.names.nameOf(fromList?taken.by:task.createdBy)};
  };
 }
 const beijingDate=iso=>new Date(Date.parse(iso)+8*3_600_000).toISOString().slice(0,10);
 const shiftDate=(date,days)=>new Date(Date.parse(date+'T00:00:00Z')+days*86_400_000).toISOString().slice(0,10);

 // 账号 (用户管理): everyone the organization copy knows, 部门 → 组 → 人 with their role, 职位, 上级, this month's quota and
 // spend, the filters, and what the selection bar picks from. The page and its form read people through this one view,
 // so a group's 全选 picks exactly the people the page showed under it.
 const ACCOUNT_STATES=['nogroup','nodept','unallocated','disabled'];
 // `money` is `accountMoney`'s answer: 没收到钱 and each person's 额度 state come from the wallets, unknown (null) while the ledger does not answer.
 function accountsView(ctx,params,money=null){
  const owner=ctx.config.roles.owner,wallets=money?.people??null;
  const placement=placementOf(ctx);
  // 部门, 组 and 人 come from the console's shared filter, like every page that lists people.
  const filter=filterOf(ctx,params),q=(params.get('q')??'').trim().slice(0,60);
  const state=ACCOUNT_STATES.includes(params.get('state'))?params.get('state'):'all',role=ROLE_ORDER.includes(params.get('role'))?params.get('role'):'all';
  const people=ctx.names.members.map(member=>{
   const name=member.name||member.username||member.id,at=placement.of(member.id);
   return {account:member.id,name,username:member.username??'',role:at.role,jobTitle:at.jobTitle,manager:at.manager,department:at.department,group:at.group,
    place:[at.department?.name,at.group?.name].filter(Boolean).join(' · '),
    state:wallets?walletState(wallets.get(member.id)??null):null,disabled:!!member.disabled,fixed:member.id===owner};
  }).sort((a,b)=>ROLE_ORDER.indexOf(a.role)-ROLE_ORDER.indexOf(b.role)||a.name.localeCompare(b.name,'zh-CN'));
  // 未分组 is anyone the page shows under 未分组: in no console group and no Feishu department below the 部门. The owner needs none.
  const loose={nogroup:person=>!person.fixed&&!person.disabled&&!person.group,nodept:person=>!person.fixed&&!person.disabled&&!person.department,
   unallocated:person=>!person.disabled&&person.state==='unallocated',disabled:person=>person.disabled};
  const counts={people:people.filter(person=>!person.disabled).length,leads:people.filter(person=>person.role==='lead').length,
   departments:new Set(people.map(person=>person.department?.id).filter(Boolean)).size,
   ...Object.fromEntries(ACCOUNT_STATES.map(id=>[id,id==='unallocated'&&!wallets?null:people.filter(loose[id]).length]))};
  const matches=person=>!q||[person.name,person.username,person.jobTitle??''].some(text=>text.includes(q));
  // A 停用 account is hidden from the list and from a name search until the 停用 filter asks for it; every other filter
  // already drops it (loose.*).
  const shown=people.filter(person=>matches(person)&&(role==='all'||person.role===role)
   &&filter.covers(person.account)&&(state==='disabled'?person.disabled:state==='all'?!person.disabled:loose[state](person)));
  return {placement,people,shown,counts,filter,filters:{q,dept:filter.dept,group:filter.group,person:filter.person,role,state}};
 }
 const groupKey=person=>(person.department?.id??'')+'|'+(person.group?.id??'');
 const walletsOf=ctx=>taken(path=>gateway.credit(ctx.viewer.session,path),'/api/muse/credit/wallets').catch(()=>null);
 // The 账号 page prints the same wallet figures as 额度 and 用量: 剩, 占着, 收到 and the ledger mode from the wallets, 本月已花
 // from the one spent query (chat included), for the month both pages default to. A gateway that does not answer leaves
 // them unknown (`people` null), never 0.
 async function accountMoney(ctx){
  const read=path=>gateway.credit(ctx.viewer.session,path),span=spanOf('month',ctx.now),quiet=promise=>promise.catch(()=>null);
  const [novels,wallets,spent,total]=await Promise.all([
   ctx.viewer.gatewayAdmin===true&&gateway.novelSummary?gateway.novelSummary(ctx.viewer.session).catch(()=>({unavailable:true})):null,
   walletsOf(ctx),quiet(spentByAccount(read,span)),quiet(spentQuery(read,{who:'all',...span})),
  ]);
  const people=wallets?new Map((wallets.items??[]).filter(item=>item.id.startsWith('p:')).map(item=>{
   const money=spent?.get(item.id.slice(2));
   return [item.id.slice(2),{left:item.left_fen??null,held:item.held_fen??0,received:item.received_fen??0,spent:spent?money??0:null}];
  })):null;
  return {people,novels,mode:wallets?.mode??null,spent:total?.actual??null,unpriced:total?total.byKind.reduce((sum,kind)=>sum+(kind.unpriced??0),0):null};
 }
 function accountsBodyOf(ctx,params,{notice=null,picked=null,figures=null,confirm=null}={}){
  const view=accountsView(ctx,params,figures),{people}=view;
  const accessCount=/^[1-9]\d{0,2}$/.test(params.get('n')??'')?Number(params.get('n')):0;
  notice??=ACCESS_ACTIONS.includes(params.get('access'))&&accessCount?accessNotice(params.get('access'),accessCount):null;
  const {q,role,state:shownState}=view.filters,others=Object.fromEntries(Object.entries({q,role,state:shownState}).filter(([,value])=>value&&value!=='all'));
  const filterHtml=filterBar(view.filter,{action:base+'/admin',href:changes=>base+'/admin?'+new URLSearchParams({...others,...view.filter.query(changes)}),
   keep:[['role',role==='all'?'':role],['state',shownState==='all'?'':shownState]],
   extras:`<input type="search" name="q" value="${escape(q)}" placeholder="搜索" aria-label="搜姓名、登录名或职位">`});
  // Bigger departments and groups first; the unplaced last.
  const bySize=list=>list.map(item=>item.groups?{...item,groups:bySize(item.groups)}:item).sort((a,b)=>(a.id===null)-(b.id===null)||b.total-a.total||a.name.localeCompare(b.name,'zh-CN'));
  const place=groupsOf(ctx);
  const batch=/^\d{1,9}$/.test(params.get('batch')??'')?peopleLog(state,{batch:Number(params.get('batch'))})[0]??null:null;
  const pick=picked??new Set((params.get('pick')??'').split(',').filter(Boolean).slice(0,200));
  return accountsBody({base,csrf:formToken(secret,ctx.viewer.session),tree:bySize(tree(view.shown,person=>person.account,view.placement,{zero:()=>0,add:sum=>sum+1})),filterHtml,...view.filters,counts:view.counts,
   ledger:figures,notice,picked:pick,done:batch,
   targets:[...place.groups].map(([id,name])=>({id,name})),people:people.filter(person=>!person.disabled).map(person=>({id:person.account,name:person.name})).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN')),
   log:peopleLog(state,{limit:30}),nameOf:ctx.names.nameOf,access:ctx.viewer.gatewayAdmin===true,confirm});
 }
 const accountsPage=async(res,ctx,params,options={})=>page(res,ctx,{active:'accounts',title:'用户管理',code:options.code,body:accountsBodyOf(ctx,params,{...options,figures:await accountMoney(ctx)})});
 // The selection bar's form: the people ticked one by one, plus everyone shown under a ticked group or department.
 async function accountsPost(req,res,ctx,path){
  if(!mayRegroup(ctx))throw status('administrator_required',403);
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  const filters=new URLSearchParams([...form].filter(([key])=>['q','dept','group','role','state'].includes(key)&&form.get(key)));
  const back=extra=>{const query=new URLSearchParams([...filters,...Object.entries(extra)]).toString();return base+'/admin'+(query?'?'+query:'');};
  const picks=new Set(form.getAll('pick').slice(0,200));
  const notices={nobody:'先勾选要改的人。',invalid_group:'选一个组。',invalid_manager:'选一个上级。',owner_protected:'主人不进任何组，也不改。',unknown_person:'名单里没有这个人，可能刚同步掉了。',
   superseded:'这条之后又改过了，不能撤回。',one_lead:'一个缺组长的组只能选一个人接手。',undone:'这条已经撤回过了。',not_found:'没有这条记录。'};
  const again=async error=>{const notice=notices[error?.message];if(!notice||![400,403,404,409].includes(error?.status))throw error;await accountsPage(res,ctx,filters,{notice,picked:picks,code:error.status});};
  if(path==='/admin/people/undo'){
   let undone;
   const batch=/^\d{1,9}$/.test(form.get('batch')??'')?Number(form.get('batch')):0;
   try{undone=undoPeopleChange(ctx,{batch});}
   catch(error){audit.action({actor:ctx.me.id,target:'batch:'+batch,action:'people_undo',result:errorResult(error)});await again(error);return;}
   for(const {target,field} of undone.targets)audit.action({actor:ctx.me.id,target,action:'people_undo_'+field,result:'ok'});
   // The page says what came back, quota shares included.
   redirect(res,back({batch:undone.batch}));return;
  }
  const view=accountsView(ctx,filters,filters.get('state')==='unallocated'?await accountMoney(ctx):null),groupsTicked=new Set(form.getAll('all')),departmentsTicked=new Set(form.getAll('alld'));
  for(const person of view.shown)if(!person.fixed&&(groupsTicked.has(groupKey(person))||departmentsTicked.has(person.department?.id??'')))picks.add(person.account);
  const op=form.get('op'),to=form.get('to'),manager=form.get('manager');
  if(ACCESS_ACTIONS.includes(op)){
   if(op.startsWith('novel_')&&(ctx.viewer.gatewayAdmin!==true||!gateway.novelSummary))throw status('administrator_required',403);
   // The first press only shows whom the change reaches; the confirmation sends the list it showed as `roster`, and a list
   // that changed in between (someone joined or left a ticked group) is shown again instead of sent.
   const roster=createHash('sha256').update([...picks].sort().join(',')).digest('hex').slice(0,16);
   if(picks.size&&form.get('roster')!==roster){
    const people=[...picks].map(id=>({id,name:ctx.names.nameOf(id)})).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
    await accountsPage(res,ctx,filters,{picked:picks,confirm:{action:op,roster,people,self:picks.has(ctx.me.id),
     fields:{pick:form.getAll('pick').slice(0,200),all:[...groupsTicked],alld:[...departmentsTicked]},notice:form.has('roster')?'名单刚变了，请再看一眼。':null}});
    return;
   }
   await accessPost(res,ctx,{action:op,picks,filters,back});return;
  }
  const input=op==='group'?{field:'group',value:to==='none'?'':to??null}:op==='lead_on'||op==='lead_off'?{field:'lead',value:op==='lead_on'}
   :op==='manager'?{field:'manager',value:manager==='none'?'':manager??null}:{field:op??'',value:null};
  let made;
  try{
   if(input.value===null&&['group','manager'].includes(input.field))throw Object.assign(Error(input.field==='group'?'invalid_group':'invalid_manager'),{status:400});
   made=regroupPeople(ctx,{accounts:[...picks],...input});
  }catch(error){for(const id of picks)audit.action({actor:ctx.me.id,target:id,action:'people_'+input.field,result:errorResult(error)});await again(error);return;}
  for(const {target,field} of made.targets)audit.action({actor:ctx.me.id,target,action:'people_'+field,result:'ok'});
  if(!made.batch){await accountsPage(res,ctx,filters,{notice:'都已经是这样了，没有改。',picked:picks});return;}
  redirect(res,back({batch:made.batch}));
 }
 // 停用, 启用 and 退出所有设备 go to the gateway one ticked person at a time with the viewer's own login. The gateway decides
 // who may change whom and answers once that person's logins are revoked; a refusal leaves that person as they were.
 async function accessPost(res,ctx,{action,picks,filters,back}){
  if(!picks.size){await accountsPage(res,ctx,filters,{notice:'先勾选要改的人。',picked:picks,code:400});return;}
  const refused=new Map();let changed=0;
  // The viewer goes last: signing themself out first would leave their login unable to change the others.
  for(const id of [...picks].sort((a,b)=>(a===ctx.me.id)-(b===ctx.me.id))){
   const line=result=>audit.action({actor:ctx.me.id,target:id,action:'account_'+action,result});
   let answer;
   try{answer=await gateway.access(ctx.viewer.session,{id,action});}catch(error){line(errorResult(error));throw error;}
   line(answerResult(answer));
   if(answer.status===200){changed++;recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'account-access',subject:id,after:{action}});continue;}
   const code=answer.body?.error?.code;refused.set(id,ACCESS_REFUSALS[code]??(answer.status===400&&id===ctx.me.id?'不能在这里停用或启用自己':'网关没有答应，请刷新后再试'));
  }
  if(!refused.size){redirect(res,back({access:action,n:String(changed)}));return;}
  const reasons=new Map();for(const [id,reason] of refused)reasons.set(reason,[...reasons.get(reason)??[],ctx.names.nameOf(id)]);
  const notice=[changed?accessNotice(action,changed):'',...[...reasons].map(([reason,names])=>`${names.slice(0,5).join('、')}${names.length>5?` 等 ${names.length} 人`:''}没有改：${reason}。`)].filter(Boolean).join(' ');
  await accountsPage(res,ctx,filters,{notice,picked:new Set(refused.keys()),code:403});
 }

 // 榜单: the shared filter bar's choice (rank-choice.mjs) read from the station, with our scripts beside each drama. A
 // board's single day carries the 7-day rank trend; an opened board row its last 30 days, Douyin topic and clips; an
 // opened Douyin row its topic day by day.
 async function dataBoardPage(ctx,params){
  const viewer=dataViewer(ctx),options=await sources.data.rankOptions(viewer),today=beijingDay(ctx.now);
  categoryNames=categoryLabels(options.categories);categoryNamesAt=ctx.now;
  const choice=rankChoice(options,params,today),{platform,category,list,range,q,open}=choice,scriptOf=scriptsForData();
  const page={options,choice,today,shown:range,rows:[],total:0,detail:null,updatedAt:null};
  if(choice.problem)return {...page,empty:'选的日期读不了：'+choice.problem};
  const meta=work=>[...(work.topics??[]).map(topic=>topic.label),...(work.tags??[])].filter((value,index,all)=>value&&all.indexOf(value)===index).slice(0,3).join(' · ');
  const matches=row=>!q||row.title.includes(q);
  const quiet=read=>read.catch(error=>{if(error?.name!=='SourceError')throw error;return null;});
  const douyinDetail=async rows=>open&&rows.some(row=>row.id===open)?quiet(sources.data.douyinDays(viewer,{id:open,days:30})):null;
  if(list.kind==='collected'||list.kind==='douyin-collected'){
   // A search covers every first-collected date, as on the station's own page.
   const query={sort:choice.sort,page:choice.page,limit:50,category,...q?{q}:range??{}};
   if(list.kind==='collected'){
    const answer=await sources.data.collected(viewer,{platform:platform.id,...query});
    return {...page,total:answer.total,rows:answer.items.map(work=>({id:work.id,workId:work.id,category:workCategory(work)??category,title:work.title??'（无标题）',meta:meta(work),metrics:(work.metrics??[]).filter(metric=>metric&&typeof metric.label==='string'),
     script:scriptOf(work),firstCollectedAt:work.firstCollectedAt??null}))};
   }
   const answer=await sources.data.douyinCollection(viewer,query);
   if(!answer)return {...page,empty:'数据站还没接上抖音话题读数'};
   const rows=answer.items.map(item=>({id:item.id,workId:item.work?.id??null,category:(item.work?workCategory(item.work):null)??category,title:item.title,topicName:item.topic?.name??null,mixes:(item.mixes??[]).map(mix=>mix.name).filter(Boolean).join('、'),
    meta:[item.topic?.name?'#'+item.topic.name:null,...(item.mixes??[]).slice(0,1).map(mix=>'合集 '+mix.name),(item.sources??[]).map(source=>({topic:'话题',search:'搜索'})[source]).filter(Boolean).join('、')].filter(Boolean).join(' · '),
    matched:!!item.work,script:item.work?scriptOf(item.work):null,views:item.topic?.views??null,readingDay:item.topic?.day??null,gain:item.topic?.gain??null,rising:!!item.topic?.rising,firstCollectedAt:item.firstCollectedAt}));
   // Topics are read by turns (P-A20), so a row's play count may be days older than the newest reading; the table says which day.
   const latestReadingDay=typeof answer.latestReadingDay==='string'?answer.latestReadingDay:null;
   return {...page,total:answer.total,rows,latestReadingDay,detail:await douyinDetail(rows)};
  }
  if(list.kind==='douyin-gain'){
   const board=await sources.data.douyinGain(viewer,{...range??{},category});
   if(!board)return {...page,empty:range?'这段时间没有抖音话题读数':'还没有抖音话题读数',latest:!!range};
   const daily=board.from===board.to;
   const rows=board.items.slice(0,200).map(item=>({id:item.work.id,workId:item.work.id,category:workCategory(item.work)??category,rank:item.position,title:item.work.title??'（无标题）',topicName:item.topic?.name??null,
    meta:[item.topic?.name?'#'+item.topic.name:null,meta(item.work)].filter(Boolean).join(' · '),script:scriptOf(item.work),gain:item.gain,gainDays:item.gainDays,views:item.views,
    change:daily?item.rankChange??null:null,isNew:daily&&board.previous!==null&&item.rankChange===null})).filter(matches);
   return {...page,shown:{from:board.from,to:board.to},daily,rows,detail:await douyinDetail(rows),notice:board.items.length>200?'只列日增最多的 200 部':null};
  }
  const view=await sources.data.period(viewer,{platform:platform.id,board:list.id,...range??{},category});
  if(!view)return {...page,empty:range?range.from===range.to?'当天未采集':'这段时间未采集':'这个榜单还没有采集记录',latest:!!range};
  const daily=view.period==='day',end=view.end??view.date;
  // The 7-day trend: each row's official rank on the last 7 collected days up to the shown one.
  let trend=new Map();
  if(daily){
   const days=await sources.data.days(viewer,{platform:platform.id,board:list.id}),at=days.findIndex(day=>day.date===view.date);
   const shown=at<0?[{date:view.date}]:days.slice(at,at+7).reverse();
   const views=await Promise.all(shown.map(day=>day.date===view.date?view:sources.data.day(viewer,{platform:platform.id,board:list.id,date:day.date}).catch(()=>null)));
   trend=new Map(view.items.map(item=>[item.work.id,views.map(dayView=>dayView?.items.find(entry=>entry.work.id===item.work.id)?.position??null)]));
  }
  const rows=view.items.slice(0,200).map(item=>({id:item.work.id,workId:item.work.id,category:workCategory(item.work)??category,rank:item.position??null,title:item.work.title??'（无标题）',meta:meta(item.work),
   metrics:(item.work.metrics??[]).filter(metric=>metric&&typeof metric.label==='string'),change:daily?item.work.rankChange??null:null,isNew:daily&&view.previous!==null&&item.work.rankChange===null&&item.position!==null,
   ranks:trend.get(item.work.id)??[],script:scriptOf(item.work),daysOnBoard:item.daysOnBoard,averageRank:item.averageRank??null,bestRank:item.bestRank??null})).filter(matches);
  let detail=null;
  if(open&&rows.some(row=>row.id===open)){
   const work=await sources.data.work(viewer,{id:open,board:list.id});
   if(work){
    const lastOfDay=new Map();for(const observation of work.observations)lastOfDay.set(beijingDate(observation.observedAt),observation.rank??null);
    const series=[];
    for(let date=shiftDate(end,-29);date<=end;date=shiftDate(date,1))series.push({date,rank:lastOfDay.has(date)?lastOfDay.get(date):null});
    const ranks=series.map(day=>day.rank).filter(rank=>rank!==null);
    // 抖音逐日 and 抖音切片 under the curve, when the station reads them; nothing otherwise.
    const [douyin,clips]=await Promise.all([sources.data.douyinDaily?quiet(sources.data.douyinDaily(viewer,{id:open,days:30})):null,
     sources.data.douyinClips?quiet(sources.data.douyinClips(viewer,{id:open})):null]);
    detail={days:series,metrics:work.work.metrics??[],first:work.observations[0]?beijingDate(work.observations[0].observedAt):null,onBoard:ranks.length,best:ranks.length?Math.min(...ranks):null,
     topics:(work.work.topics??[]).map(topic=>topic.label).join('、'),sourceUrl:/^https:\/\//.test(work.work.sourceUrl??'')?work.work.sourceUrl:null,
     douyin:douyin?.points?.length?{topic:douyin.topicName??null,points:douyin.points}:null,
     clips:clips&&(clips.clips.length||clips.audience)?clips:null};
   }
  }
  const last=view.days?.at(-1);
  return {...page,shown:range??{from:view.date,to:view.date},daily,rows,detail,updatedAt:last?.observedAt?Date.parse(last.observedAt):null};
 }

 // The data station is its own process: when it does not answer, the 数据榜 pages say so in the usual frame, with the
 // sidebar, and every other page is unaffected. Returns whether the error was that.
 function stationDown(res,ctx,error){
  if(error?.name!=='SourceError'||!['unreachable','timeout','unavailable'].includes(error.code))return false;
  send(res,503,layout({embed:!!ctx.embed,banner:bannerOf(ctx),active:'data',viewer:{id:ctx.me.id,name:ctx.me.name,role:ctx.me.role},nav:navOf(ctx),title:'数据榜',body:stationDownBody(),css:CSS,logo:base+'/assets/muse-logo.png',navScript}),undefined,{'retry-after':'30'});
  return true;
 }

 // 储备栏 (reserve.mjs). While the station does not answer, the dramas the console knows itself are still listed.
 async function readStationReserve(ctx){
  const down={items:[],generatedAt:null,down:true};
  if(!sources.data.hits)return down;
  try{return {...await stationReserve(sources.data,dataViewer(ctx)),down:false};}
  catch(error){if(error?.name!=='SourceError')throw error;return down;}
 }
 async function reservePage(res,ctx,params){
  refreshCategoryNames(ctx);
  const station=await readStationReserve(ctx),updated=Date.parse(station.generatedAt??'');
  const platform=RESERVE_PLATFORMS.find(([id])=>id===params.get('platform'))?.[0]??null,category=params.get('category'),shown=params.get('state');
  const choice={platform,category:CATEGORIES.includes(category)&&RESERVE_CATEGORY_PLATFORMS.includes(platform)?category:null,
   state:RESERVE_STATES.includes(shown)?shown:'all',q:(params.get('q')??'').trim().slice(0,50),page:pageOf(params),
   work:(params.get('work')??'').slice(0,200)||null,script:/^\d{1,9}$/.test(params.get('script')??'')?Number(params.get('script')):null};
  page(res,ctx,{active:'reserve',title:'储备栏',body:reserveBody({base,csrf:formToken(secret,ctx.viewer.session),mayPick:mayPick(ctx.scope),categories:categoryNames,
   rows:readReserve(ctx,station,choice),choice,startOf:reserveStarts(ctx),nameOf:ctx.names.nameOf,updatedAt:Number.isFinite(updated)?updated:null,
   notice:station.down?'数据站后台在重启，现在只列出手动放进来的和有稿子的剧':null})});
 }
 // Which 数据榜 rows are in the 储备栏 already, and for a viewer who may add one, what the form needs. A row matches by its
 // station work; a drama the reserve knows only by name matches by name.
 async function reserveMarks(ctx,params){
  const works=new Set(),nameOnly=new Set(),names=new Set();
  for(const row of readReserve(ctx,await readStationReserve(ctx))){
   const name=dramaKey(row.title);
   if(row.workId)works.add(row.workId);else nameOnly.add(name);
   names.add(name);
  }
  return {has:row=>row.workId?works.has(row.workId)||nameOnly.has(dramaKey(row.title)):names.has(dramaKey(row.title)),
   add:mayPick(ctx.scope)?{csrf:formToken(secret,ctx.viewer.session),back:base+'/data'+(params.size?'?'+params:'')}:null};
 }
 // 放进储备 and 移出, for administrators and 组长; the form comes back to the 数据榜 or 储备栏 address it was sent from.
 async function reservePost(req,res,ctx,path){
  if(!mayPick(ctx.scope))throw status('administrator_required',403);
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  if(path==='/reserve/add')addPick(state,{workId:form.get('work')||null,platform:form.get('platform')??'',title:form.get('title')??'',category:form.get('category')||null,actor:ctx.me.id,now:ctx.now});
  else removePick(state,{key:form.get('key')??'',actor:ctx.me.id,now:ctx.now});
  const back=form.get('back')??'';
  const ours=/^[\x21-\x7e]+$/.test(back)&&['/data','/reserve'].some(at=>[base+at,base+at+'?',base+at+'#'].some((start,index)=>index?back.startsWith(start):back===start));
  redirect(res,ours?back:base+'/reserve');
 }

 // The ADX section of 数据 → 设置: the station's credential record and its board are read on their own, so one it cannot answer leaves the rest of the page.
 async function adxConnector(ctx,params){
  const viewer=dataViewer(ctx),apart=read=>read.catch(error=>{if(error?.name!=='SourceError')throw error;return {error:error.code};});
  const [credentials,board]=await Promise.all([typeof sources.data.adxCredentials==='function'?apart(sources.data.adxCredentials(viewer)):null,
   typeof sources.data.adxBoard==='function'?apart(sources.data.adxBoard(viewer)):null]);
  const here=params.get('c')==='adx';
  return {credentials,board,notice:here?adxNotice(params):null,focused:here};
 }

 // The data source settings keep a short-lived, account-bound notice; they never retain a credential.
 let shortdramasProbe=null;
 const shortdramasNotices=new Map();
 const shortdramasSyncing=new Set();
 function rememberShortdramasNotice(ctx,notice){
  const now=Date.now();
  for(const [key,value] of shortdramasNotices)if(value.expires<=now)shortdramasNotices.delete(key);
  while(shortdramasNotices.size>=100)shortdramasNotices.delete(shortdramasNotices.keys().next().value);
  const key=randomBytes(18).toString('hex');
  shortdramasNotices.set(key,{account:ctx.me.id,expires:now+600_000,notice});
  return key;
 }
 function takeShortdramasNotice(ctx,params){
  const key=params.get('sync'),entry=shortdramasNotices.get(key);
  if(!entry||entry.account!==ctx.me.id||entry.expires<=Date.now())return null;
  shortdramasNotices.delete(key);return entry.notice;
 }
 async function shortdramasConnector(ctx,params){
  const here=params.get('c')==='shortdramas';
  const status=typeof sources.data.shortdramasStatus==='function'?await sources.data.shortdramasStatus(dataViewer(ctx)).catch(error=>{if(error?.name!=='SourceError')throw error;return {error:error.code};}):null;
  return {status:status??{error:'incompatible'},probe:shortdramasProbe,notice:here?shortdramasNotice(params):null,syncNotice:here?takeShortdramasNotice(ctx,params):null,
   focused:here,now:ctx.now,warnMs:config.connectorWarnDays*86_400_000};
 }

 // Signed links for pictures, asked for with the viewer's own sign-in in pages of 120; a gateway that does not answer
 // leaves the pictures as empty frames and the page as it is.
 async function signed(ctx,refs,size){
  const links=new Map();
  if(!sources.media||!refs.length)return links;
  const unique=[...new Set(refs)];
  try{for(let at=0;at<unique.length;at+=120)for(const [ref,link] of await sources.media.sign(ctx.viewer.session,unique.slice(at,at+120),size,{origin:config.publicOrigin}))links.set(ref,link);}
  catch(error){if(error?.name!=='SourceError')throw error;console.error(JSON.stringify({level:'warn',code:'media_links_unavailable',reason:error.code}));}
  return links;
 }
 // 生成记录 by person; what the shown image and video calls made is signed for the viewer, small and whole.
 async function recordsByPerson(res,ctx,params){
  const data=await peopleRecords(ctx,params),refs=data.calls.flatMap(call=>call.outputs.map(output=>output.ref));
  const [small,files]=await Promise.all([signed(ctx,refs,'thumb'),signed(ctx,refs,'full')]);
  const links={action:base+'/records',href:changes=>base+'/records?'+new URLSearchParams(data.filter.query(changes))};
  // The range sits beside the title as on 用量; the people selects get their own row, where choosing 人 again clears them.
  const times=filterBar({...data.filter,single:true},links),bar=filterBar({...data.filter,range:null,active:false},{...links,keep:[['range',data.range]]});
  page(res,ctx,{active:'records',title:'生成记录',headers:{'content-security-policy':MEDIA_CSP},
   body:recordsPeopleBody({base,data,times,bar,nameOf:ctx.names.nameOf,placeOf:data.filter.placeOf,departmentOf:ctx.names.departmentOf,disabledOf:ctx.names.isDisabled,shots:{small,files},single:data.filter.single})});
 }
 // Whose money a drama shows (`projectScope`): everyone's, the viewer's group's, or the viewer's own.
 const moneyWho=ctx=>manages(ctx.scope)?'':groupsOf(ctx).mine.size||ctx.scope.role==='lead'?'本组':'我';
 const costWord=ctx=>({'':'花费','本组':'本组花费','我':'我的花费'})[moneyWho(ctx)];
 // The records of the asset library as the gallery shows them: a bucket pointer is an address of its own, a gateway output
 // is signed for the viewer, and a record whose pictures cannot be read right now still shows its words.
 async function libraryRows(ctx,found){
  const refs=found.flatMap(({images})=>images.flatMap(image=>[image.pointer,image.thumb]).filter(pointer=>pointer?.startsWith('go:')).map(pointer=>pointer.slice(3)));
  const [full,thumb]=refs.length?await Promise.all([signed(ctx,refs,'full'),signed(ctx,refs,'thumb')]):[new Map(),new Map()];
  const address=(pointer,links)=>!pointer?undefined:pointer.startsWith('tos:')?characterImageUrl(pointer.slice(4)):pointer.startsWith('go:')?links.get(pointer.slice(3))?.url:undefined;
  return found.map(({record,images})=>{
   const shown=images.map(image=>({url:address(image.pointer,full),thumb:address(image.thumb??(image.pointer.startsWith('go:')?image.pointer:null),thumb),label:image.label,role:image.role})).filter(image=>image.url);
   const mayEdit=libraryActions.mayEdit(ctx,record),mayRemove=libraryActions.mayRemove(ctx,record),line=mayEdit||mayRemove?recordLog(state,record.id,1)[0]:undefined;
   const last=line?{seq:line.seq,action:line.action,who:line.actor?ctx.names.nameOf(line.actor):null,undoable:line.before!==null&&line.after!==null&&line.undoes===null&&(line.actor===ctx.me.id||manages(ctx.scope))}:null;
   return {id:record.id,tags:record.tags,text:record.caption,category:record.category,standard:record.standard,project:record.source.project??'',revision:record.revision,
    removed:record.status==='removed',mayEdit,mayRemove,last,images:shown.filter(image=>image.role==='image'),notes:shown.filter(image=>image.role==='note')};
  });
 }
 // Pictures come from the storage host the gateway signs for, so these pages allow https images.
 const picturePage=(res,ctx,{active,title,body,live=false,ranking=false,script=live?base+'/assets/live.js?v='+LIVE_VERSION:null})=>{
  const html=layout({embed:!!ctx.embed,banner:bannerOf(ctx),active,viewer:{id:ctx.me.id,name:ctx.me.name,role:ctx.me.role},nav:navOf(ctx),title,body:ranking?body:liveBody(body,ctx),css:ranking?ALERT_CSS:CSS,logo:base+'/assets/muse-logo.png',navScript,script});
  const policy=ranking
   ?HEADERS['content-security-policy'].replace("img-src 'self'","img-src 'self' data: https:").replace("style-src 'unsafe-inline'","style-src 'self' 'unsafe-inline'")
   :HEADERS['content-security-policy'].replace("img-src 'self'","img-src 'self' https:");
  if(!ranking)return send(res,200,html,undefined,{'content-security-policy':policy});
  // All identity, exam and book visibility checks have finished. Only compress these exact bytes.
  return firstPage(res.req,html,policy).then(output=>{
   if(!res.destroyed&&!res.writableEnded)send(res,200,output.html,undefined,output.headers);
  });
 };

 // Both entry points resolve permissions from the same current directory, never from a caller-supplied role.
 function fanqieContext(viewer){
  const {id,name:username,disabled}=viewer?.account??{};
  if(viewer?.state!=='signed-in'||!id||!username||disabled)return null;
  const snapshot=org.current();
  if(!Array.isArray(snapshot?.members))return null;
  const matches=snapshot.members.filter(member=>member.id===id||member.username===username);
  const [member]=matches;
  if(matches.length!==1||member.id!==id||member.username!==username||member.disabled)return null;
  return contextOf(viewer,{...deps,org:{...org,current:()=>snapshot}});
 }
 const rankingFiles=new Map();
 if(hasFanqie(config))for(const name of ['fanqie.js','fanqie-ranking.js','fanqie-ranking.css']){
  const body=readFileSync(new URL('./pages/'+name,import.meta.url));
  const version=createHash('sha256').update(body).digest('hex').slice(0,12);
  rankingFiles.set(name,{body,version,type:name.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8'});
 }
 const firstPage=rankingTransport(rankingFiles,base);
 const fanqieWeb=hasFanqie(config)&&createFanqieWeb({
  base,secret,send,script:base+'/assets/fanqie.js?v='+rankingFiles.get('fanqie.js').version,
  rankingFiles,
  page:(res,ctx,options)=>picturePage(res,ctx,{...options,active:'data'}),
  intake:createFanqieIntake({base,secret,page,redirect}),
  fresh:async req=>fanqieContext(await gateway.viewer(req.headers.cookie,{fresh:true})),
 });


 // ---- 工作台 ----
 // The gateway's video projects of one drama, read and changed with the viewer's own sign-in (video-workbench.mjs). Videos
 // play from the gateway's signed links, so this page also allows https media. A refusal after a form is kept here for ten
 // minutes for the account that met it and shown once by its key, so no text travels in the address.
 const workbenchNotes=new Map();
 function keepNote(ctx,text,{confirmAgain=false,receiptId=null,receiptRefused=false}={}){
  for(const [key,note] of workbenchNotes)if(ctx.now-note.at>600_000)workbenchNotes.delete(key);
  if(workbenchNotes.size>2000)workbenchNotes.delete(workbenchNotes.keys().next().value);
  const key=randomBytes(8).toString('hex');workbenchNotes.set(key,{account:ctx.me.id,text:String(text).slice(0,300),at:ctx.now,confirmAgain,receiptId,receiptRefused});return key;
 }
 const noteOf=(ctx,key)=>{const note=typeof key==='string'?workbenchNotes.get(key):undefined;return note&&note.account===ctx.me.id&&ctx.now-note.at<=600_000?note:null;};
 const videoConfirmations=new Map();
 function keepVideoConfirmation(ctx,confirmation){
  for(const [id,saved] of videoConfirmations)if(ctx.now-saved.at>600_000)videoConfirmations.delete(id);
  if(videoConfirmations.size>=2000)videoConfirmations.delete(videoConfirmations.keys().next().value);
  const id='wb-'+randomBytes(12).toString('hex');
  // Asset-sync display facts guard confirmation but do not change what is generated or charged.
  const {name,episode,shot,rev,latestClip,previousJob,job,quoteFen}=confirmation;
  const generationRequestId='wg-'+createHash('sha256').update('workbench-generation\n'+JSON.stringify([ctx.me.id,{name,episode,shot,rev,latestClip,previousJob,job,quoteFen}])).digest('hex').slice(0,48);
  videoConfirmations.set(id,{...confirmation,generationRequestId,account:ctx.me.id,at:ctx.now,attempted:false});
  return id;
 }
 const MEDIA_CSP=HEADERS['content-security-policy'].replace("img-src 'self'","img-src 'self' https:; media-src 'self' https:");
 // The workbench re-reads its region every few seconds; a picture keeps the link signed for that viewer for 45 minutes (links
 // last an hour), so a re-read leaves its address alone and the browser does not load it again.
 const workbenchLinks=new Map();
 async function workbenchSign(ctx,refs,size){
  const key=ref=>ctx.me.id+'\n'+size+'\n'+ref,out=new Map(),missing=[];
  for(const ref of new Set(refs)){const hit=workbenchLinks.get(key(ref));if(hit&&ctx.now-hit.at<2_700_000)out.set(ref,hit.link);else missing.push(ref);}
  if(missing.length){
   for(const [ref,link] of await signed(ctx,missing,size)){out.set(ref,link);workbenchLinks.set(key(ref),{link,at:ctx.now});}
   if(workbenchLinks.size>20_000)for(const [entry,hit] of workbenchLinks)if(ctx.now-hit.at>=2_700_000||workbenchLinks.size>10_000)workbenchLinks.delete(entry);
  }
  return out;
 }
 async function workbenchPage(res,ctx,url){
  const params=url.searchParams,original=params.has('check')?params.get('check'):null;
  const projectId=original===null&&params.has('project_id')?params.get('project_id'):null,byId=original!==null||projectId!==null;
  let name=byId?'':(params.get('p')??'').trim().slice(0,100);
  if(!name&&!byId)throw status('not_found',404);
  if(!byId&&params.get('w')==='assets'){redirect(res,projectTabHref(base,name,'assets'));return;}
  const tab=byId?'jobs':WORKBENCH_TABS.includes(params.get('w'))?params.get('w'):'video';
  const partial=params.has('part'),episode=/^\d{1,4}$/.test(params.get('ep')??'')?Number(params.get('ep')):null;
  const note=byId?null:noteOf(ctx,params.get('note')),receiptId=note?.receiptId;
  const confirm=!byId&&!partial&&!receiptId&&/^sh_[0-9a-f]{16}$/.test(params.get('confirm')??'')?params.get('confirm'):null;
  let cards=byId?[]:assetCardsOf(state,{project:name,scope:projectScope(ctx)});
  const seconds=!byId&&params.has('seconds')?Number(params.get('seconds')):undefined;
  const data=await workbenchData({source:sources.videoProjects??null,cookie:ctx.viewer.session,viewer:ctx.me.id,now:ctx.now,name,tab,projectId,original,episode,confirm,seconds,cards,
   sign:(refs,size)=>workbenchSign(ctx,refs,size),origin:config.publicOrigin,saveConfirmation:value=>keepVideoConfirmation(ctx,value),money:!partial});
  if(byId)name=data.name;
  if(projectId&&data.project&&!data.error){cards=assetCardsOf(state,{project:name,scope:projectScope(ctx)});data.assets=assetsByName(cards,data.project.owner);}
  // A drama without a video project says what its overview holds: videos generated outside a project, or none at all.
  if(!data.project&&!data.error){const found=projectDetail(ctx.records(),name,{scope:projectScope(ctx),state,opens:projectOpener(ctx)});data.overviewVideos=found?found.episodes.reduce((sum,entry)=>sum+(entry.done??0)+(entry.running??0),0):0;}
  const saved=videoConfirmations.get(receiptId);
  const receipt=!partial&&receiptId?{
   refused:note.receiptRefused,
   retry:saved&&saved.account===ctx.me.id&&saved.name===name&&saved.episode===episode&&ctx.now-saved.at<=600_000
    ?{episode,shot:saved.shot,rev:saved.rev,requestId:receiptId}:null,
  }:null;
  const row=original===null?projectRowOf(ctx,name):null,edit=partial||original!==null?null:await headEdit(ctx,row,'video',params);
  const projectVisible=!data.error&&!!(data.project||row||cards.length);
  const body=()=>workbenchBody({...data,base,hideArchived,projectVisible,stage:row?stageOfRow(row):null,row,edit,csrf:formToken(secret,ctx.viewer.session),why:partial&&receiptId?null:note?.text,receipt,confirmAgain:note?.confirmAgain,nameOf:ctx.names.nameOf,now:ctx.now});
  if(partial){ownParts(res,ctx,url,body,{'content-security-policy':MEDIA_CSP});return;}
  send(res,200,layout({embed:!!ctx.embed,banner:bannerOf(ctx),active:'projects',viewer:{id:ctx.me.id,name:ctx.me.name,role:ctx.me.role},nav:navOf(ctx),title:projectVisible?(row?.label??name)+' · 视频生成':'视频生成',body:liveBody(body(),ctx)+(tab==='video'?`<script defer src="${escape(base)}/assets/workbench.js?v=${WORKBENCH_VERSION}"></script>`:''),css:CSS,logo:base+'/assets/muse-logo.png',script:base+'/assets/live.js?v='+LIVE_VERSION,navScript}),
   undefined,{'content-security-policy':MEDIA_CSP});
 }
 // A clip without a playback URL falls back to the 剧变 project read with the same viewer's cookie.
 async function clipMedia(res,ctx,params){
  const id=params.get('id')??'',source=sources.videoProjects,cookie=ctx.viewer.session;
  if(!/^cl_[0-9a-f]{16}$/.test(id)||!source)throw status('not_found',404);
  let media,clip;
  try{
   media=await source.media(cookie,id);
   if(!media.url)clip=await source.clip(cookie,id);
  }catch(error){
   if(error?.name!=='SourceError')throw error;
   const missing=error.upstream===404||error.upstream===409;
   send(res,missing?404:502,missing?'这条片子暂时无法播放':'暂时查不到这条片子的播放信息，请稍后再试','text/plain; charset=utf-8');return;
  }
  if(media.url){res.writeHead(302,{...HEADERS,location:media.url,'referrer-policy':'no-referrer'});res.end();return;}
  const script=String(clip?.jubian?.script_id??'');
  if(!JUBIAN_PROJECT_ID.test(script)||Number(script)===0){send(res,404,'剧变暂时没有可播放的链接，也没有可打开的项目页','text/plain; charset=utf-8');return;}
  redirect(res,base+'/jubian/project?id='+script);
 }
 // 换版本, 改提示词 and 出视频: the gateway checks who may change the project; its Chinese refusal is shown as written.
 async function workbenchPost(req,res,ctx){
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  const source=sources.videoProjects,op=form.get('op'),name=(form.get('p')??'').trim().slice(0,100),ep=/^\d{1,4}$/.test(form.get('ep')??'')?Number(form.get('ep')):undefined,shot=form.get('shot')??'';
  if(EPISODE_OPS.includes(op)){await workbenchEpisodePost(form,res,ctx,{op,name,ep});return;}
  if(!source||!name||!/^sh_[0-9a-f]{16}$/.test(shot)||!['choose','edit','generate'].includes(op))throw status('invalid_workbench',400);
  const back=(view={})=>workbenchHref(base,name,{ep,...view});
  if(op==='generate'&&form.get('requote')==='1'){
   redirect(res,back({confirm:shot,seconds:Number(form.get('seconds'))}));return;
  }
  const cookie=ctx.viewer.session,origin={origin:config.publicOrigin};
  const refused=(error,fallback)=>{if(error?.name!=='SourceError')throw error;return error.reason??(error.code==='conflict'?'别人刚改过，这是现在的样子':fallback);};
  const confirmAgain=text=>redirect(res,back({confirm:shot,seconds:checking?.saved.seconds,note:keepNote(ctx,text,{confirmAgain:true})})+'#'+shot);
  let attempted=null,checking=null;
  try{
   if(op==='choose')await source.choose(cookie,shot,form.get('clip')??'',origin);
   else if(op==='edit'){
    const seconds=Number(form.get('seconds'));
    if(!Number.isFinite(seconds)||seconds<=0||seconds>600)throw status('invalid_seconds',400);
    // The editor no longer shows the line (owner 12-16 21:36); a form without one leaves the shot's line as it is.
    const line=form.has('line')?{line:(form.get('line')??'').trim()||null}:{};
    await source.updateShot(cookie,shot,Number(form.get('rev')),{prompt:form.get('prompt')??'',...line,seconds},origin);
   }else{
    const requestId=form.get('request_id')??'';
    if(!/^wb-[0-9a-f]{24}$/.test(requestId))throw status('invalid_request',400);
    const saved=videoConfirmations.get(requestId);
    if(!saved||saved.account!==ctx.me.id||saved.shot!==shot||saved.name!==name||saved.episode!==ep||ctx.now-saved.at>600_000){
     confirmAgain('这份确认已过期，请查看现在的参数和报价');return;
    }
    if(String(saved.rev)!==form.get('rev')){confirmAgain('镜头或出片参数刚改过，请查看新的确认单');return;}
    if(!saved.attempted&&form.has('seconds')&&Number(form.get('seconds'))!==saved.job.duration_sec){
     redirect(res,back({confirm:shot,seconds:Number(form.get('seconds')),note:keepNote(ctx,'时长已更改，请先查看费用再确认')}));return;
    }
    if(!saved.attempted){
     checking={requestId,saved};
     // Check before pricing and again after its wait; no awaited price read may follow the final input/permission read.
     const stillCurrent=async()=>{
      const [full,episode,models]=await Promise.all([source.project(cookie,saved.job.clip.project_id),source.episode(cookie,saved.job.clip.episode_id),source.models(cookie)]);
      if(saved.attempted)return true;
      if(full.owner!==ctx.me.id&&!(full.members??[]).includes(ctx.me.id)){
       videoConfirmations.delete(requestId);confirmAgain('当前不能修改这个项目，请核对权限');return false;
      }
      const target=episode.shots.find(item=>item.id===shot);
      const assets=assetsByName(assetCardsOf(state,{project:name,scope:projectScope(ctx)}),full.owner);
      const selection=target&&shotSelection(target,assets);
      const current=target&&videoJob({project:full,episode,shot:target,models,seconds:saved.seconds,selection,refs:shotRefs(target,assets),replaces:target.chosen_clip??target.latest?.id??null});
      if(!target||target.rev!==saved.rev||(target.latest?.id??null)!==saved.latestClip||JSON.stringify(current)!==JSON.stringify(saved.job)||JSON.stringify(selection)!==JSON.stringify(saved.selection)){
       videoConfirmations.delete(requestId);confirmAgain('镜头或出片参数刚改过，请查看新的确认单并核对资产版本与引用');return false;
      }
      return true;
     };
     if(!await stillCurrent())return;
     const quote=checkedVideoQuote(await source.quote(cookie,saved.job,origin),saved.job.model);
     if(!saved.attempted&&(quote.fen!==saved.quoteFen||(quote.cap_fen??null)!==saved.quoteCapFen)){
      videoConfirmations.delete(requestId);confirmAgain('报价或费用上限已变化，请查看新的确认单');return;
     }
     if(!await stillCurrent())return;
     if(!saved.attempted&&videoConfirmations.get(requestId)!==saved){confirmAgain('这份确认已失效，请查看新的确认单');return;}
    }
    const receiptOnly=saved.attempted;
    saved.attempted=true;
    attempted={requestId,saved,receiptOnly};
    const result=await source.submit(cookie,{...saved.job,request_id:saved.generationRequestId,expected_quote_fen:saved.quoteFen,...receiptOnly?{receipt_only:true}:{}},origin);
    if(result.state==='failed'){redirect(res,back({w:'jobs',note:keepNote(ctx,'这笔原单未出片，请核对失败原因和已记录费用；核对原单不会重新生成')})+'#'+shot);return;}
   }
  }catch(error){
   if(checking&&!checking.saved.attempted&&videoConfirmations.get(checking.requestId)===checking.saved)videoConfirmations.delete(checking.requestId);
   const text=refused(error,op==='generate'?'没能提交，请稍后再试':'没能改，请稍后再试');
   if(op==='generate'&&error.detail==='quote_changed'){if(attempted)videoConfirmations.delete(attempted.requestId);confirmAgain(text);return;}
   if(attempted&&error.detail==='clip_not_recorded'){redirect(res,back({w:'jobs',note:keepNote(ctx,text)})+'#'+shot);return;}
   if(op==='generate'&&error.upstream===429){
    const wait=Number.isSafeInteger(error.retryAfter)&&error.retryAfter>=0?`网关建议等待 ${error.retryAfter} 秒后再操作`:'请稍后再操作';
    if(attempted){
     attempted.saved.at=ctx.now;
     const receiptRefused=!attempted.receiptOnly&&error.detail==='rate_limited';
     const disposition=receiptRefused?'本次提交未受理；如此前提交过，请先核对原单':'原单结果仍待确认';
     redirect(res,back({note:keepNote(ctx,`${disposition}：${text}。${wait}；核对原单只读原号，不会重新生成或新增额度预留`,{receiptId:attempted.requestId,receiptRefused})})+'#'+shot);return;
    }
    redirect(res,back({note:keepNote(ctx,`尚未提交生成请求：${text}。${wait}；再次生成须重新报价并确认`)})+'#'+shot);return;
   }
   if(attempted&&(error.detail==='receipt_missing'||error.upstream>=500||['timeout','unreachable','bad_response'].includes(error.code))){
    attempted.saved.at=ctx.now;
    const note=keepNote(ctx,error.detail==='receipt_missing'?'暂未查到已受理原单，请稍后再核对；这不代表在途请求已被拒绝。重新生成须重新报价后确认':'暂时无法确认是否已提交。核对原单只读原号，不会发起生成或新的额度预留',{receiptId:attempted.requestId});
    redirect(res,back({note})+'#'+shot);return;
   }
   redirect(res,back(op==='generate'?{confirm:shot,seconds:checking?.saved.seconds,note:keepNote(ctx,text)}:{note:keepNote(ctx,text)})+'#'+shot);return;
  }
  redirect(res,back()+'#'+shot);
 }

 // The episode column's plus, and the pen's rename and delete (owner 12-16 21:36). Each goes to the gateway as the viewer
 // with the episode's rev as read; an episode that has had a clip made is not deleted.
 async function workbenchEpisodePost(form,res,ctx,{op,name,ep}){
  const source=sources.videoProjects,cookie=ctx.viewer.session,origin={origin:config.publicOrigin};
  if(!source||!name||ep===undefined||ep<1)throw status('invalid_workbench',400);
  const back=(view={})=>workbenchHref(base,name,view);
  const said=text=>redirect(res,back({ep,note:keepNote(ctx,text)}));
  try{
   const found=pickProject(await source.projects(cookie),{name,viewer:ctx.me.id});
   if(!found){said('当前没有可读取的视频项目');return;}
   const project=await source.project(cookie,found.id);
   if(project.owner!==ctx.me.id&&!(project.members??[]).includes(ctx.me.id)){said('当前不能修改这个项目，请核对权限');return;}
   if(op==='ep-add'){await source.createEpisode(cookie,{project_id:project.id,number:ep},origin);redirect(res,back({ep}));return;}
   const id=form.get('episode')??'',rev=Number(form.get('rev'));
   const episode=(project.episodes??[]).find(item=>item.id===id&&item.number===ep);
   if(!episode){redirect(res,back({note:keepNote(ctx,'这一集已经不在了，这是现在的样子')}));return;}
   if(op==='ep-rename'){
    const title=(form.get('title')??'').trim();
    await source.updateEpisode(cookie,id,rev,{title:title||null},origin);
    redirect(res,back({ep}));return;
   }
   const made=episode.done>0||episode.making>0||episode.failed>0||(await source.clips(cookie,{episode:id})).length>0;
   if(made){said('出过片的集不能删');return;}
   await source.deleteEpisode(cookie,id,rev,origin);
   const rest=(project.episodes??[]).filter(item=>item.id!==id).sort((a,b)=>a.number-b.number);
   const next=rest.find(item=>item.number>ep)??rest.at(-1);
   redirect(res,back(next?{ep:next.number}:{}));
  }catch(error){
   if(error?.name!=='SourceError')throw error;
   said(error.reason??(error.code==='conflict'?'别人刚改过，这是现在的样子':'没能改，请稍后再试'));
  }
 }

 const {page:quotaPage,grantPost,transferPost}=createQuotaRoutes({base,gateway,secret,redirect,audit,
  render:(res,ctx,body,code)=>page(res,ctx,{active:'quota',title:'额度管理',body,code})});
 const quotaHolds=createQuotaHolds({base,gateway,secret,redirect,audit,
  render:(res,ctx,body,code)=>page(res,ctx,{active:'quota',title:'冻住的额度',body,code})});
 // ---- 任务表 ----
 // The page state from a query: 分表, search, 筛选, 分组, 排序, the open row, the record column. Unknown values fall back
 // to none; an older link's `view` opens the table.
 function taskState(ctx,params,{tags}){
  const number=key=>/^\d{1,9}$/.test(params.get(key)??'')?Number(params.get(key)):null;
  const grouping=Object.hasOwn(TASK_GROUPINGS,params.get('grouping'))&&params.get('grouping')!==DEFAULT_TASK_GROUPING?params.get('grouping'):null;
  const sort=Object.hasOwn(TASK_SORTS,params.get('sort'))&&params.get('sort')!=='new'?params.get('sort'):null;
  const tagOf=(key,set)=>tags.sets[set].some(tag=>tag.id===number(key))?number(key):null;
  const sheet=tagOf('sheet','sheet'),style=tagOf('style','style'),rights=tagOf('rights','rights');
  const q=(params.get('q')??'').trim().slice(0,50),stage=/^[0-4]$/.test(params.get('stage')??'')?Number(params.get('stage')):null;
  const alert=['late','soon'].includes(params.get('alert'))?params.get('alert'):null,rail=['log','tags'].includes(params.get('rail'))?params.get('rail'):null;
  const rf=params.get('rf')==='tags'?'tags':number('rf')??'',set=Object.hasOwn(TAG_SETS,params.get('set'))?params.get('set'):'sheet';
  // 部门, 组 and 人 are the shared filter's (filters.mjs); links carry them like the page's own values.
  const filter=filterOf(ctx,params);
  return {sheet,filter,q,stage,style,rights,alert,rail,rf,set,grouping,sort,open:number('open'),new:params.get('new')==='1',peek:number('peek'),paint:number('paint'),drop:number('drop'),
   link:{sheet,...filter.query(),q,stage,style,rights,alert,grouping,sort,rail,rf:rail?rf:null,set:rail==='tags'?set:null}};
 }
 // 选题数据包: built once a day by main()'s timer, or now by an administrator; one build at a time.
 let candidateBuild=null;
 function buildCandidatesNow(){
  candidateBuild??=collectCandidates({state,records,data:sources.data??null,production,now:now(),segments,exams:Boolean(config.examFile),perLine:config.candidatesPerLine})
   .then(result=>{console.log(JSON.stringify({level:'info',code:'candidates_built',day:result.day,rows:result.rows,gaps:result.gaps}));return result;})
   .finally(()=>{candidateBuild=null;});
  return candidateBuild;
 }
 // Everything the task page shows, for the page and for the one row a cell edit sends back.
 async function taskPageData(ctx,params,{form=null,notice=null}={}){
  const place=groupsOf(ctx),rights=rightsOf(ctx,place),tags=tagsOf(state);
  const st=taskState(ctx,params,{tags});
  if(form?.id&&form.id!=='new')st.open=form.id;
  if(form?.id==='new')st.new=true;
  const facts=factsReader(ctx),rows=visibleRows(ctx,{rights,facts}).filter(row=>st.filter.coversTask(row.task));
  const tagCounts=new Map();
  for(const task of rows.map(row=>row.task))for(const id of [task.style,...task.rights,task.sheet])if(id)tagCounts.set(id,(tagCounts.get(id)??0)+1);
  // Script titles are part of the script library: a viewer the department gate keeps out of it gets none here.
  const scripts=state.prepare('SELECT id,title FROM scripts ORDER BY updated_at DESC LIMIT 300').all().map(row=>({id:row.id,title:row.title}));
  const log=st.rail==='log'||st.rail==='tags'&&!rights.tags?visibleLog(ctx,{rights,rf:st.rf,peek:st.peek}):{entries:[],tasksById:new Map()};
  if(st.rail==='tags'&&!rights.tags)st.rail='log';
  return {base,hideArchived,csrf:formToken(secret,ctx.viewer.session),state:st,rows,tags,groups:place.groups,members:place.members,nameOf:ctx.names.nameOf,disabledOf:ctx.names.isDisabled,today:todayOf(ctx.now),
   can:{create:rights.create,tags:rights.tags,allGroups:rights.allGroups,scripts:true},me:ctx.me.id,mine:place.mine,log,tagCounts,scripts,scriptsById:new Map(scripts.map(item=>[item.id,item])),
   costWord:costWord(ctx),notice,form,undo:goneNotice(ctx,rights,params.get('gone'))};
 }
 async function tasksPage(res,ctx,params,{form=null,notice=null,code=200}={}){
  const [data,models]=await Promise.all([taskPageData(ctx,params,{form,notice}),hideArchived?null:videoModelsFor(ctx)]);
  const body=tasksBody({...data,newProject:hideArchived?'':`<style>${PROJECT_FORM_CSS}</style>${projectNewForm({base,csrf:data.csrf,models})}<script src="${base}/assets/project.js?v=${PROJECT_SCRIPT_VERSION}" defer></script>`});
  const taskTableScript=base+'/assets/task-table.js?v='+TASK_TABLE_VERSION;
  send(res,code,layout({embed:!!ctx.embed,banner:bannerOf(ctx),active:'tasks',viewer:{id:ctx.me.id,name:ctx.me.name,role:ctx.me.role},nav:navOf(ctx),title:'任务表',body,css:CSS,logo:base+'/assets/muse-logo.png',navScript,script:taskTableScript}));
 }
 // A cell edit's answer (assets/task-table.js): the row as it is now, numbered as the page numbered it, and what to say.
 async function taskRowReply(res,ctx,back,id,{code=200,toast=null,notice=null}={}){
  const data=await taskPageData(ctx,backParams(back));
  const row=data.rows.find(item=>item.task.id===id);
  send(res,code,JSON.stringify({row:row?taskRowHtml(row,data,0):null,...toast?{toast}:{},...notice?{notice}:{}}),'application/json; charset=utf-8');
 }
 // What a deletion just did (`gone`, its batch), while the row is still deleted and the viewer may undo it.
 function goneNotice(ctx,rights,value){
  if(!/^\d{1,9}$/.test(value??''))return null;
  const entry=state.prepare("SELECT task_id FROM task_log WHERE batch=? AND kind='gone'").get(Number(value)),task=entry?getTask(state,entry.task_id):null;
  if(!task?.deletedAt||!rights.undoes({task:task.id,set:null}))return null;
  const found=task.script?getScript(state,task.script):null,title=`《${task.title}》`;
  return {batch:Number(value),text:!found?`已删掉${title}。`:found.script.archived&&task.via==='upload'?`已删掉${title}和它的剧本。`:`已删掉${title}，剧本还在剧本库。`};
 }
 // The fields a cell edit may change, and what a refused one says.
 const CELL_FIELDS=['title','rename','novel','note','episodes','editor','gens','asset','group','week','start','due','style','rights','script','delivered'];
 const CELL_REFUSALS={invalid_title:'剧名不能空着，没有存。',invalid_due:'交付不能早于开工，没有存。',invalid_episodes:'剧集要是 0 到 10000 的整数，没有存。',invalid_start:'开工日期不对，没有存。'};
 // Where a task form goes back to: a task table address of this console, else the table itself.
 const tasksBack=value=>{const text=String(value??'');return (text===base+'/tasks'||text.startsWith(base+'/tasks?')||text.startsWith(base+'/tasks#'))&&!/[\s\\]/.test(text)?text:base+'/tasks';};
 const backParams=back=>new URL(back,'http://console.invalid').searchParams;
 // The values of the assign form, as saveTask takes them.
 function taskFields(form){
  const fields={};
  for(const key of ['title','rename','note','novel','project','editor','asset','group','week','start','due','script','episodes','style','sheet'])if(form.has(key))fields[key]=form.get(key);
  fields.gens=form.getAll('gens');fields.rights=form.getAll('rights');fields.delivered=form.get('delivered')==='1';
  return fields;
 }
 async function tasksPost(req,res,ctx,path){
  // Rights and changes are actions.mjs's; this turns a form into an action and its refusals into the page again.
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  const back=tasksBack(form.get('back'));
  const done=(anchor='')=>redirect(res,back+anchor);
  // assets/task-table.js asks for JSON: the row as it is now and what to say, instead of the page again.
  const json=(req.headers.accept??'').includes('application/json');
  const answer=(code,body)=>send(res,code,JSON.stringify(body),'application/json; charset=utf-8');
  const rejectDisabled=error=>{
   if(error?.message!=='assignee_disabled')return false;
   send(res,409,messagePage({title:'没有改成',text:'要分派的人里有账号已停用。这次没有保存，请选择仍在使用的账号。',href:back,label:'返回任务表'}));
   return true;
  };
  if(path==='/tasks/new'){
   const fields=Object.fromEntries(['title','group','script','episodes','style','sheet'].filter(key=>form.has(key)).map(key=>[key,form.get(key)]));
   try{
    const made=createTaskRow(ctx,{fields});
    if(json){await taskRowReply(res,ctx,back,made.id,{toast:{text:`已新增《${getTask(state,made.id).title}》`,batches:[made.batch]}});return;}
    redirect(res,base+'/tasks?'+new URLSearchParams([...backParams(back)].filter(([key])=>key!=='new'))+'#t'+made.id);
   }catch(error){
    if(error?.status!==400)throw error;
    if(json){answer(400,{notice:'剧名要写'});return;}
    await tasksPage(res,ctx,backParams(back),{form:{id:'new',values:fields},notice:'剧名要写，其余的照选项选。',code:400});
   }
   return;
  }
  // 候选 (candidates.mjs) has no page since the owner archived it (12-11); Muse reads the list through tasks.candidates.
  // With `config.candidates` false its form routes answer 404 too.
  if(config.candidates===false&&path.startsWith('/tasks/candidates/'))throw status('not_found',404);
  // A candidate becomes a task row (title, and the library base for a C-line one) and is marked started.
  if(path==='/tasks/candidates/start'){
   const day=String(form.get('day')??''),key=String(form.get('key')??'');
   const found=state.prepare('SELECT line,title,data_json FROM candidates WHERE day=? AND key=?').get(day,key);
   if(!found)throw status('not_found',404);
   const data=JSON.parse(found.data_json),fields={title:found.title,...data.scriptId?{script:String(data.scriptId)}:data.base?.id?{script:String(data.base.id)}:{},...data.episodes?{episodes:String(data.episodes)}:{}};
   try{
    const made=transaction(state,()=>{const row=createTaskRow(ctx,{fields});takeCandidate(state,{day,key,actor:ctx.me.id,task:row.id,now:ctx.now});return row;});
    addStartedProject(state,{name:found.title,creator:ctx.me.id,at:ctx.now});
    redirect(res,base+'/tasks#t'+made.id);
   }catch(error){
    if(error?.message!=='taken')throw error;
    await tasksPage(res,ctx,new URLSearchParams(),{notice:`《${found.title}》已经有人开工了。`,code:409});
   }
   return;
  }
  if(path==='/tasks/candidates/build'){
   if(!manages(ctx.scope))throw status('administrator_required',403);
   await buildCandidatesNow();
   done();return;
  }
  if(path==='/tasks/undo'||path==='/tasks/restore'){
   try{
    if(path==='/tasks/undo')undoTaskEntries(ctx,{batches:String(form.get('batches')??'').split(',').filter(item=>/^\d{1,9}$/.test(item)).map(Number).slice(0,50)});
    else restoreTaskEntry(ctx,{batch:Number(form.get('batch')),set:form.get('set')||null,task:form.get('task')});
   }catch(error){
    if(json&&error?.message==='assignee_disabled'){answer(409,{notice:'要放回去的人里有账号已停用，没有撤销。'});return;}
    if(!rejectDisabled(error))throw error;return;
   }
   // The toast's 撤销 gets back the row it undid (gone again when it undid the row's 新增).
   if(json){const task=Number(form.get('task'));if(Number.isSafeInteger(task)&&task>0){await taskRowReply(res,ctx,back,task);return;}answer(200,{});return;}
   done();return;
  }
  const tag=/^\/tasks\/tags\/(?:(new)|(\d{1,9})\/(rename|color|move|drop))$/.exec(path);
  if(tag){
   try{changeTag(ctx,{action:tag[1]?'new':tag[3],id:tag[2]?Number(tag[2]):undefined,set:form.get('set'),name:form.get('name'),color:form.get('color'),to:form.get('to')});}
   catch(error){if(![400,409].includes(error?.status))throw error;await tasksPage(res,ctx,backParams(back),{notice:error.message==='tag_exists'?'这一套里已经有同名的标签了。':'标签名 1–20 个字，颜色从八种里选。',code:error.status});return;}
   done();return;
  }
  const row=/^\/tasks\/(\d{1,9})(?:\/(delete|again))?$/.exec(path);
  if(!row)throw status('not_found',404);
  // A deletion comes back to the table saying what went with the row, and offers to undo it.
  if(row[2]==='delete'){
   const gone=deleteTaskRow(ctx,{id:Number(row[1])});
   if(json){answer(200,{toast:{text:goneNotice(ctx,rightsOf(ctx,groupsOf(ctx)),String(gone.batch))?.text??'已删掉这一行。',batches:[gone.batch]}});return;}
   const to=new URL(back,'http://console.invalid');to.searchParams.set('gone',String(gone.batch));redirect(res,to.pathname+to.search);return;
  }
  if(row[2]==='again'){const made=againTaskRow(ctx,{id:Number(row[1]),style:form.get('style')??''});done('#t'+made.id);return;}
  // One cell (assets/task-table.js): the field, its value (several for 生成 and 小说版权) and the version the page showed.
  const cell=form.get('cell');
  if(cell!==null){
   if(!CELL_FIELDS.includes(cell))throw status('invalid',400);
   const id=Number(row[1]),value=['gens','rights'].includes(cell)?form.getAll('value'):form.get('value')??'';
   try{
    const saved=saveTaskRow(ctx,{id,version:Number(form.get('version')),fields:{[cell]:value}});
    const task=getTask(state,id),script=cell==='script'&&task.script?state.prepare('SELECT id,title FROM scripts WHERE id=?').get(task.script):null;
    const toast=saved.batch?{text:cellChangeText(task,cell,{nameOf:ctx.names.nameOf,tags:tagsOf(state),groups:groupsOf(ctx).groups,scriptsById:new Map(script?[[script.id,script]]:[])}),batches:[saved.batch]}:null;
    await taskRowReply(res,ctx,back,id,{toast});
   }catch(error){
    if(error?.status===409&&error.message==='version_changed'){
     const last=state.prepare('SELECT actor FROM task_log WHERE task_id=? AND actor IS NOT NULL ORDER BY seq DESC LIMIT 1').get(id)?.actor;
     await taskRowReply(res,ctx,back,id,{code:409,notice:`刚被${last?ctx.names.nameOf(last):'别人'}改过，这是现在的样子，这一格没有存。`});return;
    }
    if(error?.message==='assignee_disabled'){await taskRowReply(res,ctx,back,id,{code:409,notice:'这个人的账号已停用，没有存。'});return;}
    if(error?.status!==400)throw error;
    await taskRowReply(res,ctx,back,id,{code:400,notice:CELL_REFUSALS[error.message]??'这一格填得不对，没有存。'});
   }
   return;
  }
  const editDate=form.get('editDate');
  if(editDate!==null&&(!['start','due'].includes(editDate)||!form.has('dateValue')))throw status('invalid',400);
  const fields=editDate?{[editDate]:form.get('dateValue')}:taskFields(form),id=Number(row[1]);
  const newTags=editDate?{}:Object.fromEntries(Object.keys(TAG_SETS).map(set=>[set,{name:form.get('new_'+set)??'',color:form.get('new_'+set+'_color')??''}]));
  try{saveTaskRow(ctx,{id,version:Number(form.get('version')),fields,newTags});done('#t'+id);}
  catch(error){
   if(rejectDisabled(error))return;
   if(error?.status===409&&error.message==='version_changed'){
    const last=state.prepare('SELECT actor FROM task_log WHERE task_id=? AND actor IS NOT NULL ORDER BY seq DESC LIMIT 1').get(id)?.actor;
    await tasksPage(res,ctx,backParams(back),{form:{id,values:getTask(state,id)},notice:`刚被${last?ctx.names.nameOf(last):'别人'}改过，下面是现在的样子，你这次改的没有存，请再改一次。`,code:409});return;
   }
   if([400,409].includes(error?.status)){await tasksPage(res,ctx,backParams(back),{form:{id,values:{...getTask(state,id),...(editDate?{[editDate]:fields[editDate]||null}:formValues(fields))}},notice:error.message==='tag_exists'?'新标签跟已有的重名了。':'有一项填得不对：交付日不能早于开工，集数 0–10000，名字最多 200 字。',code:error.status});return;}
   throw error;
  }
 }
 // Form text back into the shapes the assign window shows.
 const formValues=fields=>({...fields,episodes:fields.episodes===''||fields.episodes===undefined?null:Number(fields.episodes),script:fields.script?Number(fields.script):null,
  style:fields.style?Number(fields.style):null,rights:(fields.rights??[]).map(Number),sheet:fields.sheet?Number(fields.sheet):null,editor:fields.editor||null,asset:fields.asset||null,group:fields.group||null,week:fields.week||null,start:fields.start||null,due:fields.due||null});

 // The data station's figures for a script's drama, read with the viewer's sign-in at most once a day per script: its
 // rank and heat, the platform page and 题材. A slow station does not hold the page: after 3 seconds the page is shown
 // and the answer is written when it comes. True when the figures were written before the page.
 const stationReads=new Map();
 async function stationRefresh(ctx,id){
  const due=sources.data?stationDue(state,id,Date.now()):null;
  if(!due||!['hongguo','lvpaopao','douyin','fanqie','qimao'].includes(due.platform))return false;
  let read=stationReads.get(id);
  if(!read){
   read=(async()=>{
    const {board}=await sources.data.boards(dataViewer(ctx),{platform:due.platform});
    const found=board?await sources.data.work(dataViewer(ctx),{id:due.workId,board}):null;
    applyStationWork(state,{id,work:found?.work??null,now:Date.now(),segments});
   })().catch(error=>{if(!['signin','forbidden'].includes(error?.code))console.warn(JSON.stringify({level:'warn',code:'station_work_failed',script:id,reason:String(error?.code??error?.message??'').slice(0,60)}));})
    .finally(()=>stationReads.delete(id));
   stationReads.set(id,read);
  }
  let timer;
  const waited=await Promise.race([read.then(()=>true),new Promise(resolve=>{timer=setTimeout(resolve,3000,false);})]);
  clearTimeout(timer);
  return waited;
 }

 // The text a script page shows in one go: from `from` on, up to 400 episodes or 3 million characters; `next` is where
 // the rest starts (null when the page holds the end).
 function readerPart(id,version,from){
  const episodes=[];let chars=0,at=from,shown=null;
  for(;;){
   const page=getEpisodes(state,id,version,at,20);
   if(!page)return null;
   shown=page.version;
   for(const episode of page.episodes){
    if(episodes.length>=READER_EPISODES||chars>=READER_CHARS)return {version:shown,episodes,next:episode.order};
    episodes.push(episode);chars+=episode.content.length;
   }
   if(page.episodes.length<20)return {version:shown,episodes,next:null};
   at=page.episodes.at(-1).order+1;
  }
 }

 // One script page; `edit` opens that episode of the current version as a form showing `draft` and `notice`.
 function scriptPage(res,ctx,found,{version=null,from=0,edit=null,draft=null,notice=null,code=200,confirm=null,did=null,error=null}={}){
  const part=readerPart(found.script.id,version,from)??{version:found.script.current_version,total:0,episodes:[],next:null};
  const more=part.next;
  const canEdit=canEditScript(ctx,found),claim=found.script.claim,mine=claim?.account===ctx.me.id,archived=found.script.archived;
  const facts=libraryFacts(ctx)({id:found.script.id,claim}),mayRelease=facts.may.release;
  send(res,code,layout({embed:!!ctx.embed,banner:bannerOf(ctx),active:'scripts',viewer:{id:ctx.me.id,name:ctx.me.name,role:ctx.me.role},nav:navOf(ctx),title:found.script.title,css:CSS,logo:base+'/assets/muse-logo.png',navScript,
   body:scriptBody({base,category:markOf(state,found.script.id,'category'),categories:categoryNames,script:found.script,reserve:reserveIds(state).has(found.script.id),versions:found.versions,related:found.related,children:found.children,lineage:found.lineage,version:part.version,episodes:part.episodes,from,next:more,
    canEdit,scriptSrc:libraryScript,csrf:formToken(secret,ctx.viewer.session),edit:canEdit&&part.version===found.script.current_version?edit:null,draft,notice,
    claim:facts.claim,hold:facts.hold,release:facts.release,mayHoldTask:facts.may.holdTask,did,error,mayClaim:!claim&&!archived&&facts.may.select&&!ctx.names.isDisabled(ctx.me.id),archived,mayArchive:!claim&&!archived&&mayShelve(ctx),mayRestore:!!archived&&mayShelve(ctx),mayRelease,mayAssign:mayAssignClaims(ctx),assignees:claimAssignees(ctx),
    mayWithdraw:found.script.status==='final'&&mayWithdrawFinal(ctx),confirm,
    feishuScheduleHref:feishuSchedule&&manages(ctx.scope)&&part.episodes.length&&(version===null||version===part.version)?feishuScheduleHrefForScript(base,found.script,part.version):null,
    origin:found.originRecord,tags:scriptTagsOf(state,found.script.id),...lineageFacts(found.script.id),tagLog:tagLog(state,found.script.id,{limit:30}),nameOf:ctx.names.nameOf,who:whoFor(ctx),disabledOf:ctx.names.isDisabled})}));
 }

 // 来源 of a script, a reader for its relatives and the common 受众, for the script page.
 function lineageFacts(id){
  const lineageOf=lineageReader(state);
  return {facts:lineageOf(id),lineageOf,audiences:segments.segments.map(item=>item.name)};
 }

 // What the 来源 form changes, as lineage kinds: 原创 and 商务购本 are values of the 来源 kind, 原剧 is the drama's name.
 function fromChange(id,from,name){
  if(from==='original'||from==='purchase')return [['source',from]];
  if(from==='drama'&&!name&&lineageReader(state)(id)?.from.kind!=='drama')throw status('drama_required',400);
  return name?[['drama',name]]:[];
 }

 // Saving an episode edited on the web, or 定稿, by someone who may change the script.
 async function scriptPost(req,res,ctx,match){
  const found=getScript(state,Number(match[1]));
  if(!found)throw status('not_found',404);
  if(!canEditScript(ctx,found))throw status('forbidden',403);
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin,max:match[2]?MAX_EDIT_FORM_BYTES:undefined});
  const here=base+'/scripts/'+found.script.id;
  if(match[3]){
   // 定稿 asks once more (owner 11-28): the first post shows the question, a second one with `confirm` sets it.
   if(form.get('confirm')!=='1'){scriptPage(res,ctx,found,{version:Number(form.get('version'))||found.script.current_version,confirm:'final'});return;}
   try{finalize(ctx,{id:found.script.id,version:Number(form.get('version'))});}
   catch(error){if(error?.message!=='version_changed')throw error;scriptPage(res,ctx,getScript(state,found.script.id),{notice:'这份剧本在你看的时候有了新版本，没有定稿。请先看一下新版本，再点定稿。',code:409});return;}
   redirect(res,here);return;
  }
  const order=Number(match[2]),from=/^\d{1,5}$/.test(form.get('from')??'')?Number(form.get('from')):0,content=form.get('content')??'';
  try{
   editScriptEpisode(ctx,{id:found.script.id,order,content,version:Number(form.get('version'))});
   redirect(res,here+(from?'?from='+from:'')+'#e'+order);
  }catch(error){
   // Not saved: show the form again with what was typed, so nothing is lost; a newer version becomes the one edited.
   // A final script or someone else's drama keeps what was typed on the page too, with why it was not saved.
   const notice={version_changed:'这份剧本在你改的时候有了新版本。下面是你改的这一集，确认后再存。',invalid_content:'这一集不能是空的，也不能超过 10 万字符（含标点）。',
    final_locked:'这份剧本已经定稿，没有存。要改，先请组长、管理员或主人撤回定稿。',claimed_by_other:`这份剧本 ${ctx.names.nameOf(error?.claim?.account)} 在做，没有存。`}[error?.message];
   if(!notice)throw error;
   // The page starts at the edited episode, so the form and the typed text are in view whatever moved in between.
   scriptPage(res,ctx,getScript(state,found.script.id),{from:order,edit:order,draft:content.replace(/\r\n?/g,'\n'),notice,code:error.status});
  }
 }

 /**
  * 数据榜 · 设置 forms that act on the station for an administrator: the Douyin accounts (register, check, resume,
  * remove, repair) and 「发起登录」 for the 绿泡泡 collector. The pasted cookie goes to the station once and is not kept,
  * logged or shown here; the change log records the action and the account, never the cookie. A login check can take
  * the station up to 90 seconds, so it runs after the redirect and the page shows its result on the next read.
  * @param {import('node:http').IncomingMessage} req Request.
  * @param {import('node:http').ServerResponse} res Response.
  * @param {object} ctx Request context.
  * @param {string} path Data source, compatibility, or connector action.
  * @returns {Promise<void>} Redirects back to 设置 (the ADX form: 连接器) with a notice.
  */
 async function stationAdminPost(req,res,ctx,path){
  if(!manages(ctx.scope))throw status('administrator_required',403);
  // A cookie line is up to 16 KB and grows when form-encoded; the ADX form also carries a VPN profile and three PEM files (up to 80 KB).
  const adx=path==='/data/adx'||path==='/connectors/adx';
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin,max:(adx?8:4)*MAX_FORM_BYTES});
  const viewer=dataViewer(ctx),origin={origin:config.publicOrigin},back=(query,anchor)=>redirect(res,base+'/data?'+new URLSearchParams({view:'settings',...query})+'#'+anchor);
  // `/connectors/adx` is the address the form had on 连接器; a page opened before the move still posts there.
  if(adx){
   const here=query=>back({c:'adx',...query},'adx');
   try{await sources.data.saveAdxCredentials(viewer,{cookieJson:String(form.get('cookieJson')??''),vpnUsername:String(form.get('vpnUsername')??''),vpnPassword:String(form.get('vpnPassword')??''),
    vpnConfig:String(form.get('vpnConfig')??''),vpnCa:String(form.get('vpnCa')??''),vpnCert:String(form.get('vpnCert')??''),vpnKey:String(form.get('vpnKey')??'')},origin);}
   catch(error){if(error?.name!=='SourceError')throw error;here({e:String(error.upstream||error.code)});return;}
   recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'connector',subject:'adx',after:{action:'save'}});
   here({n:'adx-saved'});return;
  }
  if(['/connectors/shortdramas','/connectors/shortdramas/settings','/connectors/shortdramas/probe',
   '/data/shortdramas','/data/shortdramas/settings','/data/shortdramas/probe','/data/shortdramas/sync'].includes(path)){
   // The Cookie goes to the station and nowhere else: not into the address, the change record or an error.
   const here=query=>redirect(res,base+'/data?'+new URLSearchParams({view:'settings',c:'shortdramas',...query})+'#shortdramas');
   if(path==='/data/shortdramas/sync'){
    const board=String(form.get('board')??'');
    if(!isShortdramasBoard(board))throw status('invalid_action',400);
    if(shortdramasSyncing.has(board)){
     here({sync:rememberShortdramasNotice(ctx,{text:'该榜正在同步，完成后刷新查看',bad:true})});return;
    }
    let notice;shortdramasSyncing.add(board);
    try{
     if(typeof sources.data.syncShortdramas!=='function')notice={text:'数据站版本不支持单榜同步',bad:true};
     else{
      const answer=await sources.data.syncShortdramas(viewer,board,origin);
      recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'data-shortdramas',subject:board,after:{action:'sync'}});
      notice={text:`${SHORTDRAMAS_BOARDS.find(item=>item.id===board).label}同步完成 · ${answer.returned} 条`,bad:false};
     }
    }catch(error){
     if(error?.name!=='SourceError')throw error;
     const reason=error.sourceReason;
     const text=SHORTDRAMAS_FAILURES.includes(reason)?SHORTDRAMAS_REASONS[reason]
      :error.code==='incompatible'&&error.upstream===404?'数据站版本不支持单榜同步'
      :error.code==='forbidden'?'没有权限同步':'同步结果未确认，请刷新数据页查看';
     notice={text,bad:true};
    }finally{shortdramasSyncing.delete(board);}
    here({sync:rememberShortdramasNotice(ctx,notice)});return;
   }
   try{
    if(path==='/connectors/shortdramas'||path==='/data/shortdramas'){
     const cookie=String(form.get('cookie')??'');
     if(!cookie.trim()){here({n:'shortdramas-nochange'});return;}
     await sources.data.saveShortdramasCredentials(viewer,{cookie},origin);
     recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'connector',subject:'shortdramas',after:{action:'save'}});
     here({n:'shortdramas-saved'});return;
    }
    if(path==='/connectors/shortdramas/settings'||path==='/data/shortdramas/settings'){
     const paused=form.get('paused')==='1';
     await sources.data.setShortdramasPaused(viewer,paused,origin);
     recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'connector',subject:'shortdramas',after:{action:paused?'pause':'resume'}});
     here({n:paused?'shortdramas-paused':'shortdramas-resumed'});return;
    }
    shortdramasProbe=await sources.data.probeShortdramas(viewer,origin);
    recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'connector',subject:'shortdramas',after:{action:'probe'}});
    here({n:'shortdramas-probed'});return;
   }catch(error){
    if(error?.name!=='SourceError')throw error;
    // What the station answered (`upstream`) is what the notice names; a refusal of the Cookie also carries its category sentence.
    here({e:String(error.upstream||error.code),...error.upstream===400&&SHORTDRAMAS_WHY.includes(error.reason)?{w:error.reason}:{}});return;
   }
  }
  if(path==='/data/lvpaopao/login'){
   try{await sources.data.lvpaopaoCommand(viewer,'start-login',origin);}
   catch(error){if(error?.name!=='SourceError')throw error;back({a:'login',e:error.code},'lvpaopao');return;}
   recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'data-lvpaopao',subject:'start-login'});
   back({n:'login'},'lvpaopao');return;
  }
  const action=String(form.get('action')??''),id=form.get('id')||undefined;
  if(!['add','check','resume','remove','repair'].includes(action))throw status('invalid_action',400);
  if(action==='check'){
   sources.data.douyinAccount(viewer,{action,id},origin).catch(error=>console.error(JSON.stringify({level:'warn',code:'douyin_check_failed',reason:String(error?.code??'').slice(0,40)})));
   recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'data-douyin',subject:id??null,after:{action}});
   back({n:'checking'},'douyin');return;
  }
  let answer;
  try{
   answer=await sources.data.douyinAccount(viewer,action==='add'?{action,cookie:String(form.get('cookie')??'').trim(),userAgent:String(form.get('ua')??'').trim()||undefined,label:String(form.get('label')??'').trim()||undefined}:{action,id},origin);
  }catch(error){if(error?.name!=='SourceError')throw error;back({a:action,e:String(error.status||error.code)},'douyin');return;}
  const subject=action==='add'?answer?.added?.id??null:id??null;
  recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'data-douyin',subject,after:{action,...action==='add'&&form.get('label')?{label:String(form.get('label')).trim().slice(0,100)}:{}}});
  if(action==='add')back({n:'added',...typeof answer?.added?.expiresAt==='string'?{until:answer.added.expiresAt}:{}},'douyin');
  else back({n:action==='remove'&&answer?.removed?.dtk!=='deleted'?'unconfirmed':{resume:'resumed',remove:'removed',repair:'repaired'}[action]},'douyin');
 }

 // The asset library's forms (owner 12-08): pick a project's picture in, edit a record, take it out and back, take a change back. The rules
 // are asset-library-actions.mjs's, the same as Muse's; a refusal goes back to the page with `e`, what happened with `did`.
 const ASSET_BACK=/^\/(?:assets|project)(?:\?|$)/;
 const assetsBack=value=>typeof value==='string'&&value.startsWith(base)&&ASSET_BACK.test(value.slice(base.length))?value:base+'/assets';
 const ASSET_WORDS=['forbidden','conflict','not_found','superseded','undone'];
 async function assetsPost(req,res,ctx,path){
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  const back=assetsBack(form.get('back')),words=value=>String(value??''),tagsOf=value=>words(value).split(/[\s,，、]+/).filter(Boolean);
  const to=(name,value)=>{const at=back.indexOf('?'),search=new URLSearchParams(at<0?'':back.slice(at+1));search.delete('did');search.delete('e');search.set(name,value);return (at<0?back:back.slice(0,at))+'?'+search;};
  let did;
  try{
   if(path==='/assets/add'){
    const args={project:words(form.get('project')),refs:form.getAll('refs'),caption:words(form.get('caption')),category:words(form.get('category')),tags:tagsOf(form.get('tags'))};
    const plan=libraryActions.planPick(ctx,args);libraryActions.requireDescribed(args);
    did=libraryActions.pick(ctx,plan,'web').created?'added':'same';
   }else if(path==='/assets/edit'){
    const args={id:words(form.get('id')),revision:Number(form.get('revision')),caption:words(form.get('caption')),category:words(form.get('category')),tags:tagsOf(form.get('tags'))};
    if(form.has('standard_set'))args.standard=form.get('standard')==='1';
    did=libraryActions.edit(ctx,libraryActions.planEdit(ctx,args),'web').changed?'edited':'unchanged';
   }else if(path==='/assets/undo'){
    libraryActions.undo(ctx,libraryActions.planUndo(ctx,{seq:Number(form.get('seq'))}),'web');did='undone';
   }else{
    const remove=path==='/assets/remove';
    libraryActions.setStatus(ctx,libraryActions.planStatus(ctx,{id:words(form.get('id'))},remove),'web');did=remove?'removed':'restored';
   }
  }catch(error){
   const code=typeof error?.code==='string'?error.code:'';
   const why=String(error?.reason??'').endsWith('_required')?'undescribed':ASSET_WORDS.includes(code)?code:/^invalid|^no_image$|^not_undoable$/.test(code)?'invalid':null;
   if(why===null)throw error;
   redirect(res,to('e',why));return;
  }
  redirect(res,to('did',did));
 }
 // ---- 项目 ----
 // The viewer's row of one drama in the project table, or null when they do not see it.
 const projectRowOf=(ctx,name)=>projectTableOf(ctx).rows.find(row=>row.name===name)??null;
 // The viewer's own money for the head of a drama's pages, which show without it when the gateway cannot say.
 async function ownMoney(ctx){
  try{return await sources.videoProjects?.me(ctx.viewer.session)??null;}
  catch(error){if(error?.name!=='SourceError')throw error;return null;}
 }
 // Live regions that hold forms are rendered for this viewer alone, past the shared fragment cache: each form carries the
 // viewer's own form token.
 function ownParts(res,ctx,url,render,headers){
  const names=[...new Set((url.searchParams.get('part')??'').split(','))].filter(item=>/^[a-z]{1,20}$/.test(item)).slice(0,6);
  send(res,200,liveBody(regionsOf(render(),names),ctx),'text/html; charset=utf-8',headers);
 }
 async function projectCardsPage(res,ctx,params){
  const table=projectTableOf(ctx),db=ctx.records();
  const q=(params.get('q')??'').trim().slice(0,100),days=projectDays(params.get('from'),params.get('to'));
  const rows=madeOnDays(searchProjects(table.rows,q),days),stage=/^[1-4]$/.test(params.get('stage')??'')?params.get('stage'):'';
  const covers=projectCovers(db,rows.map(row=>row.name)),links=await workbenchSign(ctx,[...covers.values()],'thumb');
  const models=await videoModelsFor(ctx);
  picturePage(res,ctx,{active:'projects',title:'项目',body:projectCardsBody({base,rows,q,days,stage,covers:new Map([...covers].flatMap(([name,ref])=>links.has(ref)?[[name,links.get(ref)]]:[])),
   csrf:formToken(secret,ctx.viewer.session),models,who:moneyWho(ctx),notice:NEW_PROJECT_WORDS[params.get('e')]??'',connected:table.connected,script:base+'/assets/project.js?v='+PROJECT_SCRIPT_VERSION,now:ctx.now})});
 }
 const NEW_PROJECT_WORDS={exists:'已经有这部剧了',name:'剧名不对，没有新建',video:'视频模型不对，没有新建',params:'清晰度、尺寸或时长不对，没有新建'};
 // The video projects the viewer may read, null when the gateway cannot say.
 async function videoProjectsOf(ctx){
  if(!sources.videoProjects)return null;
  try{return await sources.videoProjects.projects(ctx.viewer.session);}
  catch(error){if(error?.name!=='SourceError')throw error;return null;}
 }
 // 清晰度, 尺寸 and 时长 from a form: a field the form does not have is left out, '' is 未定; null when one is not a value.
 function paramsFrom(form){
  const out={};
  for(const name of ['resolution','ratio','seconds']){
   if(!form.has(name))continue;
   const value=form.get(name)??'';
   if(value===''){out[name]='';continue;}
   if(name==='seconds'){if(!/^\d{1,2}$/.test(value)||Number(value)<SECONDS.min||Number(value)>SECONDS.max)return null;out.seconds=Number(value);continue;}
   if(!(name==='resolution'?RESOLUTION:RATIO).test(value))return null;
   out[name]=value;
  }
  return out;
 }
 // Write what a drama is made with to its video project at the gateway (owner 12-11; the gateway is the one place it is
 // kept): the project its pages show, made for the viewer when there is none. The model, 清晰度, 尺寸 and 时长 are the
 // project's defaults (`defaultsWith`: undefined keeps one, empty makes it 未定).
 async function writeMade(ctx,name,videos,choice){
  const source=sources.videoProjects,cookie=ctx.viewer.session,origin={origin:config.publicOrigin};
  const list=videos??await source.projects(cookie),project=pickProject(list,{name,viewer:ctx.me.id}),made=madeOf(project);
  const defaults=defaultsWith(made.defaults,choice,await videoModelsFor(ctx));
  if(!project){
   if(Object.keys(defaults).length)await source.createProject(cookie,{name,defaults},origin);
   return;
  }
  const fields={};
  if(!sameDefaults(defaults,made.defaults))fields.defaults=defaults;
  if(Object.keys(fields).length)await source.updateProject(cookie,project.id,made.rev,fields,origin);
 }
 // The gateway's video models for the forms that make a drama or change its model, read at most once per viewer every ten
 // minutes; null when the gateway cannot say, and the forms then offer 先不定.
 const videoModelCache=new Map();
 async function videoModelsFor(ctx){
  if(!sources.videoModels)return null;
  const hit=videoModelCache.get(ctx.me.id);
  if(hit&&ctx.now-hit.at<600_000)return hit.models;
  try{
   const models=await sources.videoModels.list(ctx.viewer.session);
   if(videoModelCache.size>=2000)videoModelCache.clear();
   videoModelCache.set(ctx.me.id,{models,at:ctx.now});
   return models;
  }catch(error){if(error?.name!=='SourceError')throw error;return null;}
 }
 // A new drama (owner 12-11): 剧名, its video model, 清晰度, 尺寸 and 时长. The row goes into the project table; the rest goes to
 // the drama's video project at the gateway, and when the gateway cannot take them the drama is made anyway and its page
 // says so. From a 任务表 row (`task`), the row then opens the drama when its 剧名 was changed in the form and the viewer
 // may change the row.
 async function projectNewPost(req,res,ctx){
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  const video=form.get('video')??'',params=paramsFrom(form),videos=await videoProjectsOf(ctx);
  const refuse=why=>redirect(res,projectCardsHref(base,{e:why}));
  if(video&&!MODEL_ID.test(video)){refuse('video');return;}
  if(!params){refuse('params');return;}
  let made;
  try{made=addProject(ctx,{name:form.get('name')??'',via:'web'});}
  catch(error){
   const why={project_exists:'exists',invalid_name:'name'}[error?.message];
   if(!why)throw error;
   refuse(why);
   return;
  }
  const id=Number(form.get('task'));
  if(Number.isSafeInteger(id)&&id>0){
   try{
    const task=editableTaskRow(ctx,id);
    if((task.project||task.title)!==made.name)saveTaskRow(ctx,{id,version:task.version,fields:{project:made.name}});
   }catch(error){if(!error?.status)throw error;}
  }
  let unsaved='';
  if(sources.videoProjects&&(video||Object.values(params).some(value=>value!==''))){
   try{await writeMade(ctx,made.name,videos,{video,...params});}
   catch(error){if(error?.name!=='SourceError')throw error;unsaved=madeRefusal(error);}
  }
  redirect(res,projectTabHref(base,made.name,'assets')+(unsaved?'&pjn='+unsaved:''));
 }
 // A drama's 剧名 (owner 12-11), from its head: JSON for assets/project.js, else back to the page. Only the 剧名 shown
 // changes; the name records, asset cards, video projects and links join on stays.
 const PROJECT_EDIT_FIELDS=['title'];
 const projectBack=value=>{const text=String(value??'');return text.startsWith(base+'/')&&/^\/(assets|workbench|delivery|project)\?p=/.test(text.slice(base.length))&&!/[\s\\]/.test(text)?text:null;};
 async function projectEditPost(req,res,ctx){
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  const name=form.get('name')??'',json=String(req.headers.accept??'').includes('application/json');
  const back=projectBack(form.get('back'))??projectTabHref(base,name,'assets');
  const changes=Object.fromEntries(PROJECT_EDIT_FIELDS.filter(field=>form.has(field)).map(field=>[field,form.get(field)]));
  const answer=(code,body)=>{
   if(json){send(res,code,JSON.stringify(body),'application/json; charset=utf-8',{'cache-control':'no-store'});return;}
   const url=new URL(back,'http://console.invalid');
   if(body.code)url.searchParams.set('pjn',body.code);else url.searchParams.delete('pjn');
   redirect(res,url.pathname+url.search);
  };
  if(!Object.keys(changes).length){answer(400,{code:'invalid',notice:PROJECT_EDIT_WORDS.invalid});return;}
  try{
   const saved=editProjects(ctx,{edits:[{name,version:Number(form.get('version')),changes}],via:'web'}).saved[0];
   const row=projectRowOf(ctx,name);
   answer(200,{version:saved.version,label:row?.label??name});
  }catch(error){
   const code={version_changed:'conflict',title_taken:'taken',forbidden:'forbidden',project_not_found:'missing',invalid_title:'invalid'}[error?.message];
   if(!code)throw error;
   answer(error.status??400,{code,notice:code==='conflict'?newerChangeWords(ctx,name):code==='taken'?`已经有一部叫《${error.title}》的剧，换一个剧名`:PROJECT_EDIT_WORDS[code]});
  }
 }
 // A drama's video model, 清晰度, 尺寸 and 时长, from the line under its head, written to its video project at the gateway.
 async function projectMadePost(req,res,ctx){
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  const name=form.get('name')??'',row=projectRowOf(ctx,name),back=new URL(projectBack(form.get('back'))??projectTabHref(base,name,'assets'),'http://console.invalid');
  const done=code=>{if(code)back.searchParams.set('pjn',code);else back.searchParams.delete('pjn');redirect(res,back.pathname+back.search);};
  if(!row){done('missing');return;}
  if(!row.mayEdit){done('forbidden');return;}
  const video=form.has('video')?form.get('video'):undefined;
  const params=paramsFrom(form);
  if(video&&!MODEL_ID.test(video)||!params||!sources.videoProjects){done('invalid');return;}
  try{await writeMade(ctx,row.name,null,{video,...params});done('');}
  catch(error){if(error?.name!=='SourceError')throw error;done(madeRefusal(error));}
 }
 const madeRefusal=error=>error.upstream===403?'video_forbidden':error.upstream===409?'video_conflict':'unsaved';
 const PROJECT_EDIT_WORDS={conflict:'这部剧刚被别人改过，看一下再改',taken:'已经有一部剧叫这个名字，换一个剧名',forbidden:'你改不了这部剧',missing:'没有这部剧',invalid:'没改成：填的不对',
  unsaved:'视频设置没记上，在剧名下面那行再选一次',video_forbidden:'这部剧的视频项目只有建的人和成员能改',video_conflict:'这部剧的视频设置刚被别人改过，看一下再改'};
 // The outside agents the viewer connected through the gateway's MCP door: null while the door is not on, so 我的电脑 leaves
 // them out; `unread` when the gateway cannot say.
 async function agentsOf(ctx){
  if(!sources.agentConnections)return null;
  try{return await sources.agentConnections.list(ctx.viewer.session);}
  catch(error){if(error?.name!=='SourceError')throw error;return {unread:true};}
 }
 // 「断开」 on 我的电脑: the agent's credentials stop working at once; the page says which agent, or why not.
 async function disconnectAgentPost(req,res,ctx){
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  const done=(text,bad=false)=>redirect(res,base+'/computers?'+new URLSearchParams({n:keepNote(ctx,text),...bad?{b:'1'}:{}}));
  try{
   const gone=await sources.agentConnections.disconnect(ctx.viewer.session,form.get('id')??'',config.publicOrigin);
   done(`已断开 ${gone.agent}，要再连就在它那里重新登录`);
  }catch(error){
   if(error?.name!=='SourceError')throw error;
   done(error.upstream===404||error.code==='invalid'?'这条连接已经没有了':error.upstream===429?'断开得太快了，过一分钟再试':'没断开：网关暂时连不上，过一会儿再试',error.upstream!==404&&error.code!=='invalid');
  }
 }
 // What a drama's head shows of what it is made with and who made it for how much, and — for a viewer who may change the
 // drama — what renaming it and changing what it is made with take.
 async function headEdit(ctx,row,tab,params){
  if(!row)return null;
  const videos=await videoProjectsOf(ctx),made=videos?madeOf(pickProject(videos,{name:row.name,viewer:ctx.me.id})):null;
  const found=projectPeople(ctx.records(),row.name,{scope:ctx.scope});
  const spend=found&&{...found,word:costWord(ctx),records:base+'/project?'+new URLSearchParams({p:row.name,view:'overview'}),people:found.people.map(person=>({...person,name:ctx.names.nameOf(person.account)}))};
  if(!row.mayEdit)return {made,spend};
  return {made,spend,csrf:formToken(secret,ctx.viewer.session),models:await videoModelsFor(ctx),back:projectTabHref(base,row.name,tab),script:base+'/assets/project.js?v='+PROJECT_SCRIPT_VERSION,
   notice:PROJECT_EDIT_WORDS[params.get('pjn')]??''};
 }
 // A drama's 资产 tab at /assets?p= and /project?p=. Muse's /asset-card?p= embeds just the current pictures.
 async function projectAssetsView(res,ctx,url,{below=''}={}){
  const params=url.searchParams,name=(params.get('p')??'').trim().slice(0,100);
  if(!name)throw status('not_found',404);
  const partial=params.has('part'),row=projectRowOf(ctx,name),cards=assetCardsOf(state,{project:name,scope:projectScope(ctx)});
  const galleryOnly=url.pathname===base+'/asset-card';
  // A card's own address opens before there is anything to list; the other two need a drama the viewer sees.
  if(!row&&!cards.length&&!galleryOnly)throw status('not_found',404);
  const found=row?projectDetail(ctx.records(),name,{scope:projectScope(ctx),state,opens:projectOpener(ctx)}):null;
  const shelf=assetShelf({cards,viewer:ctx.me.id,pictures:found?.images.asset??[]});
  if(galleryOnly){
   const view=assetGalleryView(shelf,params.get('a'));
   const [thumbs,fulls]=await Promise.all([workbenchSign(ctx,view.thumbs,'thumb'),workbenchSign(ctx,view.fulls,'full')]);
   const body=()=>projectAssetGallery({base,name,view,thumbs,fulls});
   if(partial){ownParts(res,ctx,url,body);return;}
   picturePage(res,ctx,{active:'projects',title:name+' · 项目图片资产',body:body(),live:true});
   return;
  }
  const view=assetView(shelf,{kind:params.get('k'),key:params.get('a'),version:Number(params.get('v'))||null});
  const item=view.item,named=!!item&&item.kind!=='other';
  const choices=named?refChoices(shelf,item,generatedPictures(state)):[];
  const [thumbs,fulls,uses,me,edit]=await Promise.all([workbenchSign(ctx,[...view.thumbs,...choices.map(choice=>choice.ref)],'thumb'),workbenchSign(ctx,view.fulls,'full'),
   assetUses({source:sources.videoProjects??null,cookie:ctx.viewer.session,viewer:ctx.me.id,name}),partial?null:ownMoney(ctx),headEdit(ctx,row,'assets',params)]);
  const script=scriptOfProject(state,name);
  const flow={episodes:script?.episodes_total??script?.episodes??row?.episodesPlanned??null,read:readProgress(cards,ctx.me.id)};
  const body=()=>projectHead({base,hideArchived,name,tab:'assets',stage:row?stageOfRow(row):null,me,row,edit})+projectAssetsPage({base,hideArchived,name,shelf,view,uses,thumbs,fulls,
   pick:hideArchived?null:{csrf:formToken(secret,ctx.viewer.session),back:projectTabHref(base,name,'assets'),inLibrary:knownPointers(state)},notice:assetNotice(params.get('did')??'',params.get('e')??''),
   flow,list:params.get('l')==='1',gen:named?{choices}:null})+below;
  if(partial){ownParts(res,ctx,url,body);return;}
  picturePage(res,ctx,{active:'projects',title:(row?.label??name)+' · 资产',body:body()+`<script defer src="${escape(base)}/assets/project-assets.js?v=${PROJECT_ASSETS_VERSION}"></script>`,live:true});
 }
 // 交付 (owner 12-11): its files live on the gateway under the drama's video project, every version kept and one counting;
 // the console shows them and passes changes on. Bytes never pass through here: a browser uploads to the storage link the
 // gateway signs (TOS, so the page may connect there) and downloads the package from the gateway.
 const DELIVERY_CSP=HEADERS['content-security-policy'].replace("img-src 'self'","img-src 'self' https:").replace("connect-src 'self'","connect-src 'self' https://*.volces.com");
 const DELIVERY_OPS=new Set(['upload','finish','text','ref','script','choose','remove']);
 async function deliveryOf(ctx,name){
  const source=sources.delivery,videos=sources.videoProjects,cookie=ctx.viewer.session;
  if(!source||!videos)return {project:null,items:null,error:null};
  try{
   const project=pickProject(await videos.projects(cookie),{name,viewer:ctx.me.id});
   if(!project)return {project:null,items:(await source.items(cookie)).map(item=>({...item,files:[]})),error:null};
   return {project,items:(await source.delivery(cookie,project.id)).items,error:null};
  }catch(error){if(error?.name!=='SourceError')throw error;return {project:null,items:null,error:noDelivery(error)?null:error};}
 }
 async function projectDeliveryView(res,ctx,params){
  const name=(params.get('p')??'').trim().slice(0,100),row=name?projectRowOf(ctx,name):null;
  if(!row)throw status('not_found',404);
  const found=projectDetail(ctx.records(),name,{scope:projectScope(ctx),state,opens:projectOpener(ctx)});
  const carded=assetShelf({cards:assetCardsOf(state,{project:name,scope:projectScope(ctx)}),viewer:ctx.me.id,pictures:[]});
  const held=new Set(carded.flatMap(item=>item.versions.map(version=>version.ref)));
  const shelf=[...carded,...(found?.images.poster??[]).filter(item=>item.ref&&!held.has(item.ref)).map(item=>({name:'海报',kind:'poster',ratio:null,picked:1,versions:[{n:1,ref:item.ref}]}))];
  const script=scriptOfProject(state,name);
  const [{project,items,error},me,edit]=await Promise.all([deliveryOf(ctx,name),ownMoney(ctx),headEdit(ctx,row,'delivery',params)]);
  const view=deliveryView({items,episodes:script?.episodes_total??script?.episodes??row.episodesPlanned??null,shelf,script,nameOf:ctx.names.nameOf,admin:manages(ctx.scope),
   canWrite:project?project.owner===ctx.me.id||(Array.isArray(project.members)&&project.members.includes(ctx.me.id)):true});
  const refs=view.items.flatMap(item=>(view.live?item.offers:item.known).map(offer=>offer.ref)).filter(Boolean);
  const [thumbs,fulls]=await Promise.all([workbenchSign(ctx,refs,'thumb'),workbenchSign(ctx,refs,'full')]);
  const body=projectHead({base,hideArchived,name,tab:'delivery',stage:stageOfRow(row),me,row,edit})+projectDeliveryPage({base,name,chosen:params.get('d')??'',view,thumbs,fulls,script,
   pack:view.live&&project&&view.ready?packagePath(project.id):null,csrf:formToken(secret,ctx.viewer.session),notice:noteOf(ctx,params.get('n'))?.text??(error?'交付暂时读不到，过一会儿再刷新':null),unconnected:!view.live&&!error});
  send(res,200,layout({embed:!!ctx.embed,banner:bannerOf(ctx),active:'projects',viewer:{id:ctx.me.id,name:ctx.me.name,role:ctx.me.role},nav:navOf(ctx),title:(row?.label??name)+' · 交付',body,css:CSS,
   logo:base+'/assets/muse-logo.png',navScript,script:base+'/assets/delivery.js?v='+DELIVERY_VERSION}),undefined,{'content-security-policy':DELIVERY_CSP});
 }
 // A change to a drama's 交付. Forms come back to the tab with what went wrong; the page script's upload steps get JSON.
 async function deliveryPost(req,res,ctx){
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  const source=sources.delivery,videos=sources.videoProjects,op=form.get('op')??'',name=(form.get('p')??'').trim().slice(0,100),row=name?projectRowOf(ctx,name):null;
  if(!source||!videos||!row||!DELIVERY_OPS.has(op))throw status('invalid_delivery',400);
  const cookie=ctx.viewer.session,origin=config.publicOrigin,json=String(req.headers.accept??'').includes('application/json');
  const key=DELIVERY_ITEMS.find(item=>item.key===form.get('d'))?.key??null,item=form.get('item')??'',file=form.get('file')??'',said=(form.get('name')??'').trim().slice(0,80);
  const back=text=>base+'/delivery?'+new URLSearchParams({p:name,...key?{d:key}:{},...text?{n:keepNote(ctx,text)}:{}});
  const projectId=async()=>(pickProject(await videos.projects(cookie),{name,viewer:ctx.me.id})??await source.createProject(cookie,name,origin)).id;
  let answer={ok:true};
  try{
   if(op==='upload'){
    const size=Number(form.get('size')),fileId=form.get('file_id');
    if(!Number.isSafeInteger(size)||size<1)throw status('invalid_delivery',400);
    answer=await source.upload(cookie,form.get('company')==='1'?null:await projectId(),{...fileId?{file_id:fileId}:{item,name:said},filename:(form.get('filename')??'').slice(0,200),content_type:(form.get('content_type')??'').slice(0,100),size},origin);
   }else if(op==='finish')await source.finish(cookie,form.get('upload_id')??'',origin);
   else if(op==='text'){
    const script=scriptOfProject(state,name),text=deliveryText(item,said,form.get('text'),script?.episodes_total??script?.episodes??row.episodesPlanned??null);
    if(text===null){redirect(res,back(said==='集数'?'集数要是这部剧里的一集':'简介最多 200 字，不能空着'));return;}
    await source.text(cookie,await projectId(),{item,name:said,text},origin);
   }else if(op==='ref')await source.ref(cookie,await projectId(),{item,name:said,ref:form.get('ref')??''},origin);
   else if(op==='script'){
    const script=scriptOfProject(state,name);
    if(!script)throw status('not_found',404);
    const all=[];for(let from=0;;){const part=getEpisodes(state,script.id,null,from,20);if(!part?.episodes.length)break;all.push(...part.episodes);from=part.episodes.at(-1).order+1;if(all.length>=part.total)break;}
    await source.text(cookie,await projectId(),{item:'script',name:'剧本',text:all.map(episode=>`${episodeHeading(episode)}\n\n${episode.content}`).join('\n\n')},origin);
   }else if(op==='choose')await source.choose(cookie,file,{n:Number(form.get('n')),rev:Number(form.get('rev'))},origin);
   else await source.remove(cookie,file,{rev:Number(form.get('rev'))},origin);
  }catch(error){
   if(error?.name!=='SourceError')throw error;
   const text=error.reason??(error.code==='conflict'?'别人刚改过，这是现在的样子':error.code==='forbidden'?'这部剧的交付只有它的主人和成员能改':'没有成功，过一会儿再试');
   if(json){send(res,error.code==='invalid'?400:error.upstream&&error.upstream<500?error.upstream:502,JSON.stringify({ok:false,error:text}),'application/json; charset=utf-8',{'cache-control':'no-store'});return;}
   redirect(res,back(text));return;
  }
  if(json){send(res,200,JSON.stringify(answer),'application/json; charset=utf-8',{'cache-control':'no-store'});return;}
  redirect(res,back(null));
 }
 async function handlePost(req,res,ctx,path){
  if(RETIRED_QUOTA_WRITES.has(path))throw status('quota_retired',410);
  if(path.startsWith('/tasks/')){await tasksPost(req,res,ctx,path);return;}
  if(path==='/projects/new'){await projectNewPost(req,res,ctx);return;}
  if(path==='/projects/edit'){await projectEditPost(req,res,ctx);return;}
  if(path==='/projects/made'){await projectMadePost(req,res,ctx);return;}
  if(path==='/computers/disconnect'&&sources.agentConnections){await disconnectAgentPost(req,res,ctx);return;}
  if(path==='/assets/add'||path==='/assets/edit'||path==='/assets/remove'||path==='/assets/restore'||path==='/assets/undo'){await assetsPost(req,res,ctx,path);return;}
  if(path==='/workbench'){await workbenchPost(req,res,ctx);return;}
  if(path==='/delivery'){await deliveryPost(req,res,ctx);return;}
  // 选中, 放回, 进任务 and the rest of a drama's hold (owner 12-03). A plain form comes back to the page it was sent from
  // with what happened (`did`, or `e` with why not) and the row's anchor; a page script asking for JSON gets the same
  // answer with the row as it is now, rendered as the list renders it, to swap in place.
  const claimPath=/^\/scripts\/(\d{1,9})\/(claim|release|assign|hold-task|archive|restore)$/.exec(path);
  if(claimPath){
   const id=Number(claimPath[1]),act=claimPath[2],form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
   const wantsJson=String(req.headers.accept??'').includes('application/json'),back=libraryBackOf(form.get('return'),id),toList=!/\/scripts\/\d/.test(back.slice(base.length));
   let failed=null;
   try{
    ({claim:()=>claimDrama(ctx,{id}),release:()=>releaseDrama(ctx,{id}),'hold-task':()=>holdTaskDrama(ctx,{id}),assign:()=>assignDrama(ctx,{id,to:form.get('to')||null}),
     archive:()=>shelveDrama(ctx,{id,archive:true}),restore:()=>shelveDrama(ctx,{id,archive:false})})[act]();
   }catch(error){if(![403,404,409].includes(error?.status))throw error;failed=error;}
   const kind={claim:'select',release:'release','hold-task':'hold-task'}[act]??null;
   const location=withParam(back,failed?'e':'did',failed?failed.message+'.'+id:kind?kind+'.'+id:'')+'#s'+id;
   if(wantsJson){
    const found=getScript(state,id),said=failed&&found?rowError(failed.message,{claim:claimShown(ctx,found.script.claim),hold:libraryFacts(ctx)({id,claim:found.script.claim}).hold,base}):null;
    send(res,failed?failed.status:200,JSON.stringify({ok:!failed,code:failed?.message??null,message:typeof said==='string'?said:said?.html.replace(/<[^>]+>/g,'')??null,
     row:toList&&found?libraryRowOf(ctx,id,{back,did:failed?null:kind,error:failed?.message??null}):null,location}),'application/json; charset=utf-8',{'cache-control':'no-store'});return;
   }
   if(!failed){redirect(res,kind?location:base+'/scripts/'+id);return;}
   if(toList){redirect(res,location);return;}
   const notice={claimed_by_other:`这份剧本 ${ctx.names.nameOf(failed.claim?.account)} 在做，没有改。要换人，让组长或管理员改。`,claimed:'这部剧有人在做，不能归档。'}[failed.message];
   scriptPage(res,ctx,getScript(state,id),notice?{notice,code:failed.status}:{error:failed.message,code:failed.status});return;
  }
  // 上传剧本 (owner 12-03), from 剧本库 or from 任务表 (上传剧本并建任务): the new script appears first in the list, lit; a
  // refused upload shows the panel again with everything typed.
  if(path==='/scripts/upload'){
   const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin,max:MAX_UPLOAD_FORM_BYTES});
   const wantsJson=String(req.headers.accept??'').includes('application/json'),entry=form.get('entry')==='tasks'?'tasks':'library';
   const values={title:form.get('title')??'',text:(form.get('text')??'').slice(0,UPLOAD_TEXT_MAX+1),source:form.get('source')??'',drama:(form.get('drama')??'').slice(0,201),select:form.get('select')==='1',group:form.get('group')||null};
   const rid=form.get('rid')??'',into=/^\d{1,9}$/.test(form.get('into')??'')?Number(form.get('into')):null;
   let made;
   try{made=uploadScriptFor(ctx,{entry,title:values.title,text:values.text,source:values.source,drama:values.drama,rid,into,select:values.select,group:values.group});}
   catch(error){
    if(![400,403,404,409].includes(error?.status))throw error;
    const text=uploadRefusal(ctx,error,entry),same=error.message==='drama_exists'?getScript(state,error.script):null;
    const refusal={text,into:same?{id:same.script.id,title:same.script.title}:null};
    if(wantsJson){send(res,error.status,JSON.stringify({ok:false,code:error.message,message:text,into:refusal.into}),'application/json; charset=utf-8',{'cache-control':'no-store'});return;}
    libraryPage(res,ctx,new URLSearchParams(entry==='tasks'?{upload:'tasks'}:{}),{upload:{values,rid:/^[0-9a-f]{24}$/.test(rid)?rid:randomBytes(12).toString('hex'),error:refusal,open:true},code:error.status});return;
   }
   // An upload from 任务表 goes back there, to its new row.
   const location=entry==='tasks'&&made.task?base+'/tasks?view=table#t'+made.task:base+'/scripts?did=upload.'+made.id+'#s'+made.id;
   if(wantsJson){send(res,200,JSON.stringify({ok:true,id:made.id,task:made.task,episodes:made.episodes,before:made.before,row:libraryRowOf(ctx,made.id,{back:base+'/scripts',did:'upload'}),location}),'application/json; charset=utf-8',{'cache-control':'no-store'});return;}
   redirect(res,location);return;
  }
  const tagPath=/^\/scripts\/(\d{1,9})\/tags(?:\/(undo|restore))?$/.exec(path);
  if(tagPath){
   const id=Number(tagPath[1]),form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
   try{
    if(tagPath[2])undoScriptTag(ctx,{id,entry:Number(form.get('entry')),restore:tagPath[2]==='restore'});
    else{
     // One form holds the tag kinds and the choice kinds; each one whose box was sent is set, and only a changed one is logged.
     // The 受众与题材 form sends the tag kinds, the 来源 form `from`, `drama_name` and the lineage kinds; a 上一版 may be
     // typed 「12@3」, 「12 3」 or 「#12 v3」. Each kind whose box was sent is set, and only a changed one is logged.
     const kinds=TAG_KINDS.filter(kind=>form.has('values_'+kind)),lineage=LINEAGE_KINDS.filter(kind=>form.has('lineage_'+kind));
     // 风格 is one choice; it is set only when it differs from what the script holds, so saving the tags never locks it for the system.
     const styleKind=form.has('choice_category')&&(form.get('choice_category')||null)!==(choicesOf(state,id).category??null)?[['category',form.get('choice_category')||null]]:[];
     const picked=form.has('from')||form.has('drama_name')?fromChange(id,form.get('from'),String(form.get('drama_name')??'').trim()):[];
     if(!kinds.length&&!lineage.length&&!form.has('from')&&!form.has('drama_name')&&!form.has('choice_category'))throw status('invalid_kind',400);
     const typed=kind=>{const value=String(form.get('lineage_'+kind)).trim();if(!value)return null;if(kind!=='parent')return value;const match=/^#?(\d{1,9})\D+?(\d{1,6})$/.exec(value);return match?`${match[1]}@${match[2]}`:value;};
     setScriptKinds(ctx,{id,set:Object.fromEntries([...kinds.map(kind=>[kind,String(form.get('values_'+kind)).split(/[,，、;；\n]/)]),...lineage.map(kind=>[kind,typed(kind)]),...picked,...styleKind])});
    }
   }catch(error){
    const notice={superseded:'这条改动之后又改过了，不能撤回；要回到那时，用「恢复」。',invalid_tags:'标签每个最多 20 个字，不能带逗号。',invalid_category:'风格只能是漫剧、AI 剧、真人剧。',too_many_tags:'一类最多 12 个标签。',invalid_source:'来源选的值不对，没有保存。',invalid_drama:'原剧名最多 200 字，没有保存。',drama_required:'来源选了原剧，要写原剧名，没有保存。',invalid_method:'做法最多 20 个字，不能带逗号，没有保存。',invalid_parent:'上一版要写成「剧本编号@第几版」，而且得是另一本已有的版本、不能是从这本改出来的，没有保存。',invalid_work:'原剧编号要写数据站的作品编号，比如 hongguo:7301928，没有保存。'}[error?.message];
    if(!notice||![400,409].includes(error?.status))throw error;
    const found=getScript(state,id);if(!found)throw status('not_found',404);
    scriptPage(res,ctx,found,{notice,code:error.status});return;
   }
   redirect(res,base+'/scripts/'+id+'#tags');return;
  }
  const unfinal=/^\/scripts\/(\d{1,9})\/unfinal$/.exec(path);
  if(unfinal){
   if(!mayWithdrawFinal(ctx))throw status('forbidden',403);
   await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
   withdrawFinal(ctx,{id:Number(unfinal[1])});
   redirect(res,base+'/scripts/'+Number(unfinal[1]));return;
  }
  const script=/^\/scripts\/(\d{1,9})\/(?:episodes\/(\d{1,5})|(final))$/.exec(path);
  if(script){await scriptPost(req,res,ctx,script);return;}
  if(path==='/quota/transfer'){await transferPost(req,res,ctx);return;}
  if(path==='/quota/grant'){await grantPost(req,res,ctx);return;}
  if(path==='/quota/holds/check'){await quotaHolds.checkPost(req,res,ctx);return;}
  if(path==='/quota/holds/resolve'){await quotaHolds.resolvePost(req,res,ctx);return;}
  if(path==='/feedback/new'&&sources.feedback){await feedbackNew(req,res,ctx);return;}
  if(path==='/admin/people'||path==='/admin/people/undo'){await accountsPost(req,res,ctx,path);return;}
  if((path==='/data/douyin'||path==='/data/adx'||path==='/connectors/adx'||path==='/connectors/shortdramas'||path==='/connectors/shortdramas/settings'||path==='/connectors/shortdramas/probe'||path==='/data/shortdramas'||path==='/data/shortdramas/settings'||path==='/data/shortdramas/probe'||path==='/data/shortdramas/sync'||path==='/data/lvpaopao/login')&&sources.data){await stationAdminPost(req,res,ctx,path);return;}
  if((path==='/reserve/add'||path==='/reserve/remove')&&sources.data){await reservePost(req,res,ctx,path);return;}
  // Everyone keeps their own connector tokens; every other form is for the owner and full administrators.
  const own=sources.connectors&&(path==='/connectors/token'||path==='/connectors/delete');
  if(!own&&!manages(ctx.scope))throw status('administrator_required',403);
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:config.publicOrigin});
  if(own){
   const id=form.get('connector')??'';
   if(!CONNECTORS.some(item=>item.id===id))throw status('invalid_connector',400);
   const back=extra=>base+'/connectors?'+new URLSearchParams({c:id,...extra}).toString()+'#'+id;
   try{
    // The token goes to the gateway with the viewer's own login and is not kept here.
    const done=path==='/connectors/token'?await sources.connectors.save(ctx.viewer.session,id,form.get('token')??'',{origin:config.publicOrigin,user:form.get('user')??''}):(await sources.connectors.remove(ctx.viewer.session,id,{origin:config.publicOrigin}),{state:'none'});
    recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'connector',subject:id,after:{action:path==='/connectors/token'?'save':'delete',state:done.state}});
    redirect(res,back({}));
   }catch(error){if(error?.name!=='SourceError')throw error;redirect(res,back({e:error.detail??error.code}));}
   return;
  }
  if((path==='/data/settings'||path==='/data/collect')&&sources.data)try{
   // The station checks the viewer's own role again; these forms are for the owner and full administrators.
   if(path==='/data/settings'){const hours=Number(form.get('hours'));await sources.data.saveSettings(dataViewer(ctx),{intervalHours:hours},{origin:config.publicOrigin});recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'data-settings',after:{intervalHours:hours}});redirect(res,base+'/data?view=settings&done=1');return;}
   await sources.data.collect(dataViewer(ctx),form.get('platform')??'',{origin:config.publicOrigin});recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'data-collect',subject:form.get('platform')??''});redirect(res,base+'/data?view=settings&done=2');return;
  }catch(error){if(!stationDown(res,ctx,error))throw error;return;}
  if(path==='/feedback/update'&&sources.feedback){
   const id=form.get('id')??'',value={status:form.get('status')||undefined,reply:form.get('reply')??undefined,revision:Number(form.get('revision'))};
   const updated=await sources.feedback.update(ctx.viewer.session,id,value,{origin:config.publicOrigin});
   feedbackChanged(updated?.ownerId);
   recordChange(state,{at:ctx.now,actor:ctx.me.id,kind:'feedback',subject:id,after:{status:value.status??null,replied:!!value.reply}});
   redirect(res,base+'/feedback?id='+encodeURIComponent(id));return;
  }
  // 对照考试名单 (exams.mjs): add an entry, mark a 学习 entry handed in (a 考题 opens only by root's exam-open.mjs), or take
  // one off (`id`); list a grading Bot or take
  // it off (`bot`); then back to the 对照考试 page. The gateway's copy is written at once, and again on the viewers file's
  // schedule when that write fails.
  if(path==='/exams'||path==='/exams/open'||path==='/exams/remove'||path==='/exams/graders'||path==='/exams/graders/remove'){
   const field=name=>form.get(name)??'';
   let done,id,held=null;
   try{
    if(path==='/exams'){
     const made=addExam(ctx,{category:field('category'),hide:field('hide'),shells:field('shell'),names:field('title'),works:field('work'),
      giveShells:field('give_shell'),giveScripts:field('give_script'),note:field('note'),wide:field('wide')==='1'});
     done=made.created?'added':'same';id=made.entry.id;held=made.created?made.held:null;
    }else if(path==='/exams/open'){
     id=Number(field('id'));done=openExam(ctx,{id}).state;
    }else if(path==='/exams/graders'){
     done=addGrader(ctx,{bot:field('bot'),note:field('grader_note')}).created?'grader_added':'grader_same';
    }else if(path==='/exams/graders/remove'){
     done=removeGrader(ctx,{bot:field('bot')}).removed?'grader_removed':'grader_missing';
    }else{
     id=Number(field('id'));done=removeExam(ctx,{id}).removed?'removed':'missing';
    }
   }catch(error){
    const refusals={invalid_category:'选一个类别：学习或考题',invalid_hide:'选藏什么：剧本、剧本和成片，或只藏成片',exam_marks_required:'剧名、剧壳编号、作品编号至少填一个',
     too_many_marks:'每一栏最多 20 个',invalid_shell_id:'剧壳编号只能是字母、数字、下划线和短横线',invalid_work_id:'作品编号写成 平台:编号，比如 hongguo:7301928、douyin_mix:7301928 或 douyin:7301928',
     invalid_title:'剧名每个最多 200 个字，要有字母或汉字',invalid_script_id:'给出的剧本写剧本编号，比如 87 或 剧本87',give_script_not_found:'给出的剧本编号在剧本库里没有',
     give_required:'只藏成片要给出这部剧的剧本编号',give_conflict:'同一个剧壳编号不能既藏又给',invalid_note:'备注最多 200 个字',exam_list_full:'名单最多 500 条，先拿掉考完的',exam_opened_by_root:'考题考完由 root 自动开放，网页上不点；确实不考了就拿掉这一条',
     invalid_bot_id:'Bot 编号只能是字母、数字和 _ . : -，最多 64 个字符',graders_full:'阅卷 Bot 最多 50 个，先拿掉不用的'};
    if((!Object.hasOwn(refusals,error?.message)&&error?.message!=='exam_wide')||error.status===403)throw error;
    const typed=path==='/exams'?['category','hide','title','shell','work','give_shell','give_script','note']:path==='/exams/graders'?['bot','grader_note']:[];
    const values=Object.fromEntries(typed.map(name=>[name,field(name)]));
    if(error?.message==='exam_wide'){examsPage(res,ctx,{wide:{held:error.held,base:error.base},values,code:409});return;}
    examsPage(res,ctx,{error:refusals[error.message],values,code:error.status});return;
   }
   let late=false;
   try{writeExamFile({config,state,records,now:ctx.now});}
   catch(error){console.error(JSON.stringify({level:'error',code:'exam_file_write_failed',reason:String(error?.message??'').slice(0,60)}));late=true;}
   try{writeExamGuardFile({config,state,records,now:ctx.now});}
   catch(error){console.error(JSON.stringify({level:'error',code:'exam_guard_write_failed',reason:String(error?.message??'').slice(0,60)}));late=true;}
   const anchor=done.startsWith('grader_')?'#graders':Number.isSafeInteger(id)&&id>0&&done!=='removed'?'#e'+id:'';
   redirect(res,base+'/exams?'+new URLSearchParams({done,...Number.isSafeInteger(id)&&id>0?{id:String(id)}:{},...held===null?{}:{held:String(held)},...late?{late:'1'}:{}})+anchor);return;
  }
  throw status('not_found',404);
 }

 const handle=async function handle(req,res){await timing.serve(res,()=>respond(req,res));};
 async function respond(req,res){
  try{
   const url=new URL(req.url??'/','http://console.invalid');
   // A frame of this origin (Muse's web client, served through the gateway's relay, holds console pages in its chat cards):
   // its pages may be framed by the same origin, and nothing else may frame any page.
   const framed=req.headers['sec-fetch-dest']==='iframe';
   if(framed)allowSameOriginFrame(res);
   if(url.pathname===base+'/healthz'){send(res,200,'ok','text/plain; charset=utf-8');return;}
   // The formal Muse spider, a byte copy of apps/web/public/muse-med-logo.png; public, so the sign-in page can show it too.
   if(url.pathname===base+'/assets/muse-logo.png'&&req.method==='GET'){res.writeHead(200,{...HEADERS,'content-type':'image/png','cache-control':'public, max-age=86400'});res.end(LOGO);return;}
   if(url.pathname===base+'/assets/library.js'&&req.method==='GET'){res.writeHead(200,{...HEADERS,'content-type':'text/javascript; charset=utf-8','cache-control':url.searchParams.get('v')===LIBRARY_VERSION?'public, max-age=31536000, immutable':'public, max-age=300'});res.end(LIBRARY);return;}
   if(url.pathname===base+'/assets/reader.js'&&req.method==='GET'){res.writeHead(200,{...HEADERS,'content-type':'text/javascript; charset=utf-8','cache-control':'public, max-age=3600'});res.end(READER);return;}
   if(url.pathname===base+'/assets/feedback.js'&&req.method==='GET'){res.writeHead(200,{...HEADERS,'content-type':'text/javascript; charset=utf-8','cache-control':'public, max-age=3600'});res.end(COMPOSER);return;}
   if(url.pathname===base+'/assets/graph.js'&&req.method==='GET'){res.writeHead(200,{...HEADERS,'content-type':'text/javascript; charset=utf-8','cache-control':url.searchParams.get('v')===GRAPH_VERSION?'public, max-age=31536000, immutable':'public, max-age=3600'});res.end(GRAPH_JS);return;}
   if(url.pathname===base+'/assets/lvpaopao.js'&&req.method==='GET'){res.writeHead(200,{...HEADERS,'content-type':'text/javascript; charset=utf-8','cache-control':'public, max-age=3600'});res.end(LVPAOPAO);return;}
   if(url.pathname===base+'/assets/quota.js'&&req.method==='GET'){send(res,200,QUOTA_SCRIPT,'text/javascript; charset=utf-8');return;}
   if(url.pathname===base+'/assets/accounts.js'&&req.method==='GET'){res.writeHead(200,{...HEADERS,'content-type':'text/javascript; charset=utf-8','cache-control':'public, max-age=3600'});res.end(FOLDS);return;}
   if(url.pathname===base+'/assets/live.js'&&req.method==='GET'){res.writeHead(200,{...HEADERS,'content-type':'text/javascript; charset=utf-8','cache-control':url.searchParams.get('v')===LIVE_VERSION?'public, max-age=31536000, immutable':'public, max-age=300'});res.end(LIVE);return;}
   if(url.pathname===base+'/assets/nav.js'&&req.method==='GET'){res.writeHead(200,{...HEADERS,'content-type':'text/javascript; charset=utf-8','cache-control':url.searchParams.get('v')===NAV_VERSION?'public, max-age=31536000, immutable':'public, max-age=300'});res.end(NAV);return;}
   if(url.pathname===base+'/assets/task-table.js'&&req.method==='GET'){send(res,200,TASK_TABLE,'text/javascript; charset=utf-8',{'cache-control':url.searchParams.get('v')===TASK_TABLE_VERSION?'public, max-age=31536000, immutable':'public, max-age=300'});return;}
   if(url.pathname===base+'/assets/project.js'&&req.method==='GET'){send(res,200,PROJECT_SCRIPT,'text/javascript; charset=utf-8',{'cache-control':url.searchParams.get('v')===PROJECT_SCRIPT_VERSION?'public, max-age=31536000, immutable':'public, max-age=300'});return;}
   if(url.pathname===base+'/assets/delivery.js'&&req.method==='GET'){send(res,200,DELIVERY,'text/javascript; charset=utf-8',{'cache-control':url.searchParams.get('v')===DELIVERY_VERSION?'public, max-age=31536000, immutable':'public, max-age=300'});return;}
   if(feishuSchedule&&url.pathname===base+'/assets/feishu-task-refresh.mjs'&&req.method==='GET'){send(res,200,FEISHU_REFRESH,'text/javascript; charset=utf-8');return;}
   if(url.pathname===base+'/assets/asset-library.js'&&req.method==='GET'){send(res,200,ASSET_LIBRARY_SCRIPT,'text/javascript; charset=utf-8',{'cache-control':url.searchParams.get('v')===ASSET_LIBRARY_VERSION?'public, max-age=31536000, immutable':'public, max-age=300'});return;}
   if(url.pathname===base+'/assets/project-assets.js'&&req.method==='GET'){send(res,200,PROJECT_ASSETS_SCRIPT,'text/javascript; charset=utf-8',{'cache-control':url.searchParams.get('v')===PROJECT_ASSETS_VERSION?'public, max-age=31536000, immutable':'public, max-age=300'});return;}
   if(url.pathname===base+'/assets/workbench.js'&&req.method==='GET'){send(res,200,WORKBENCH_SCRIPT,'text/javascript; charset=utf-8',{'cache-control':url.searchParams.get('v')===WORKBENCH_VERSION?'public, max-age=31536000, immutable':'public, max-age=300'});return;}
   if(url.pathname!==base&&!url.pathname.startsWith(base+'/')){send(res,404,messagePage({title:'找不到页面',text:'',back:backOf(req)}));return;}
   if(url.pathname.startsWith(base+'/api/')){await answerApi(req,res,{path:url.pathname.slice(base.length+4),params:url.searchParams,deps,headers:HEADERS});return;}
   const path=url.pathname.slice(base.length)||'/';
   // A retired market URL must never enter sign-in or the administrator form handler.
   if(['/skills','/market'].some(prefix=>path===prefix||path.startsWith(prefix+'/')))throw status('not_found',404);
   // The installer download page is public: the installers themselves are public, and links travel through Feishu.
   if(path==='/download'||path.startsWith('/download/')){if(!['GET','HEAD'].includes(req.method)){send(res,405,'',undefined,{allow:'GET, HEAD'});return;}await downloadPage(req,res,path,url.searchParams);return;}
   if(!['GET','HEAD','POST'].includes(req.method)){send(res,405,'',undefined,{allow:'GET, HEAD, POST'});return;}
   const params=url.searchParams,asset=path.startsWith('/assets/')&&rankingFiles.get(path.slice('/assets/'.length));
   const fanqieRoute=fanqieWeb&&Boolean(asset||path.startsWith('/fanqie/')||
    (path==='/reserve'&&(!params.has('view')||params.get('view')==='fanqie'))||
    (path==='/data'&&(params.get('view')==='fanqie'||[...params.keys()].every(key=>['embed','bookId','fromDate','toDate'].includes(key)))));
   const knowledgePage=path==='/knowledge'||path.startsWith('/knowledge/');
   const fresh=req.method==='POST'||Boolean(fanqieRoute)||knowledgePage||path==='/graph'||path==='/graph/data';
   const viewer=await gateway.viewer(req.headers.cookie,{fresh});
   if(viewer.state==='anonymous'){audit.unauthorized({reason:viewer.reason,path:url.pathname,method:req.method});send(res,401,messagePage({title:'请先登录',text:SIGN_IN_TEXT[config.signIn],href:config.loginPath,label:'去登录'}));return;}
   if(path.startsWith('/asset-library/media/')){
    if(req.method!=='GET'&&req.method!=='HEAD'){send(res,405,'',undefined,{allow:'GET, HEAD'});return;}
    const image=await sources.assetLibrary?.media(url.pathname);
    if(!image){send(res,404,'','text/plain');return;}
    send(res,200,req.method==='HEAD'?null:image.bytes,image.type,{'content-length':image.bytes.length});return;
   }
   const ctx=fanqieRoute?fanqieContext(viewer):contextOf(viewer,deps);
   if(!ctx||(fanqieRoute&&!viewer.session))throw status('forbidden',403);
   // 嵌入版 (Muse's page cards open console pages in a webview): `?embed=card` drops the sidebar and keeps doing so for
   // every later page of that browser session through a session cookie on the console's path, so links, forms and the
   // redirects after a post stay embedded without carrying the parameter; `?embed=off` ends it. A frame is embedded by
   // itself and sets no cookie, which would also embed the person's own console tabs in that browser.
   const embedAsked=params.get('embed');
   ctx.embed=framed||embedAsked==='card'||embedAsked!=='off'&&cookieValue(req.headers.cookie,EMBED_COOKIE)==='card';
   if(!framed&&(embedAsked==='card'||embedAsked==='off'))res.setHeader('set-cookie',`${EMBED_COOKIE}=${embedAsked==='card'?'card':''}; Path=${base}; SameSite=Lax; HttpOnly${config.publicOrigin.startsWith('https:')?'; Secure':''}${embedAsked==='off'?'; Max-Age=0':''}`);
   if(fanqieRoute){
    if(asset){
     if(!['GET','HEAD'].includes(req.method)){send(res,405,'',undefined,{allow:'GET, HEAD'});return;}
     send(res,200,asset.body,asset.type,{'cache-control':'private, no-store',vary:'Cookie'});return;
    }
    await fanqieWeb(req,res,ctx,path,params);return;
   }
   if(feishuSchedule&&path===FEISHU_TASK_PATH){await feishuTasks(req,res,ctx,params);return;}
   if(feishuSchedule&&path===FEISHU_TASK_PATH+'/delivery'&&req.method==='POST'){await feishuDelivery(req,res,ctx);return;}
   if(knowledgePage){
    if(!await knowledge(req,res,ctx,path,params))throw status('not_found',404);
    return;
   }
   if(req.method==='POST'){await handlePost(req,res,ctx,path);return;}
   // The push stream (an EventSource asks for text/event-stream) or, for a page that cannot hold one, what changed since `since`.
   if(path==='/live'){
    const topics=new Set((params.get('topics')??'').split(',').filter(topic=>Object.hasOwn(TOPICS,topic)));
    // A stream the browser reopens names its last event; a new one names the time it last heard of.
    const since=/^\d{1,15}$/.test(req.headers['last-event-id']??'')?Number(req.headers['last-event-id']):/^\d{1,15}$/.test(params.get('since')??'')?Number(params.get('since')):null;
    if(!topics.size||req.method!=='GET')throw status('invalid_topics',400);
    if(!String(req.headers.accept??'').includes('text/event-stream')){
     if(since===null)throw status('invalid_since',400);
     send(res,200,JSON.stringify({at:live.now(),topics:live.changedSince(since,listener(ctx),topics)}),'application/json; charset=utf-8');return;
    }
    // Streams end after about ten minutes (spread so they do not all reconnect at once) and the browser opens a new one.
    openStream(req,res,{bus:live,viewer:listener(ctx),topics,since,headers:HEADERS,lifetimeMs:(8+4*Math.random())*60_000,now:live.now,...stream});return;
   }
   // 公司图's live redraw and 按谁看 (assets/graph.js): the page's own graph as JSON, the same copy under the same viewer's
   // rights, narrowed to the role `as` names.
   if(path==='/graph/data'){
    const built=await graphView(ctx,url.searchParams.get('as'));
    if('status' in built){send(res,built.status,JSON.stringify({error:built.status===400?'unknown_role':'role_too_wide'}),'application/json; charset=utf-8',{'cache-control':'no-store'});return;}
    send(res,200,JSON.stringify(graphPayload(built.graph)),'application/json; charset=utf-8',{'cache-control':'no-store'});return;
   }
   const csrf=formToken(secret,viewer.session);
   // No page waits for the connectors: its banner shows what was last read about them, and they are asked again behind it.
   void alerts.warm(viewer);
   if(path==='/'){res.writeHead(302,{...HEADERS,location:home.href});res.end();return;}
   if(path==='/spend'){res.writeHead(302,{...HEADERS,location:base+(ctx.scope.role==='member'?'/usage/person':'/usage')});res.end();return;}
   if(path==='/graph'){
    // One graph per viewer and role for five minutes: it reads the board lists and, for those who may, the ledger.
    const built=await graphView(ctx,url.searchParams.get('as'));
    if('status' in built)throw status(built.status===400?'unknown_role':'role_too_wide',built.status);
    page(res,ctx,{active:'graph',title:'公司图',body:graphBody({base,graph:built.graph,spend:built.graph.nodes.some(node=>node.fen!==undefined),missing:built.missing.map(name=>GRAPH_SOURCES[name.split(':')[0]]??name),
     as:built.as,roles:VIEW_ROLES.slice(0,VIEW_ROLES.indexOf(ctx.scope.role)+1),script:base+'/assets/graph.js?v='+GRAPH_VERSION})});return;
   }
   if(path==='/services'){res.writeHead(302,{...HEADERS,location:base+'/server'});res.end();return;}
   if(path==='/usage'){
    if(ctx.scope.role==='member'){res.writeHead(302,{...HEADERS,location:base+'/usage/person'});res.end();return;}
    const figures=await ledgerUsageData(ctx,params);
    page(res,ctx,{active:'usage',title:'用量监控',body:usageBody({base,...figures})});return;
   }
   if(path==='/usage/person'){
    const id=params.get('id')||ctx.me.id;
    if(!canSee(ctx.scope,id))throw status('not_allowed',403);
    const figures=await ledgerUsageData(ctx,params,{account:id}),person={id,name:ctx.names.nameOf(id),department:ctx.names.departmentOf(id),disabled:ctx.names.isDisabled(id)};
    page(res,ctx,{active:'usage',title:person.name,body:personBody({base,...figures,person,projectHref:hideArchived?null:undefined,projects:personProjects(ctx,id,figures.span),recordsHref:base+'/records?range='+encodeURIComponent(figures.range)+'&person='+encodeURIComponent(id),quotaHref:ctx.scope.role==='member'?null:base+'/quota?who='+encodeURIComponent(id),backHref:ctx.scope.role==='member'?null:base+'/usage?'+new URLSearchParams({range:figures.range,...figures.data.retired?{state:'disabled'}:{}})})});return;
   }
   // 生成记录 opens by person (owner 12-11); `kind` opens the request and job tables, and `part` is one of their live regions.
   if(path==='/records'&&!params.has('kind')&&!params.has('part')){await recordsByPerson(res,ctx,params);return;}
   if(path==='/records'||path==='/records.csv'){
    if(path==='/records.csv'){
     const data=recordsData(ctx,params,{limit:10_000});
     const jobs=data.filters.kind!=='language',csv=jobs?jobsCsv(ctx,data.rows):recordsCsv(ctx,data.rows);
     send(res,200,'﻿'+csv.lines.join('\n'),'text/csv; charset=utf-8',{'content-disposition':`attachment; filename="muse-records${jobs?'-'+data.filters.kind:''}.csv"`});return;
    }
    // 语言's chat money comes from the ledger, read only when the totals are drawn.
    const spend=!params.has('part')||(params.get('part')??'').split(',').includes('stats')?await recordsSpend(ctx,params):null;
    const body=parts=>{
     const data=recordsData(ctx,params,{limit:100,parts,page:parts||params.get('before')?null:pageOf(params)}),filters=data.filters,filter=data.filter;
     const query=changes=>{const out=new URLSearchParams();const merged={...filters,...filter.query(),before:filters.before?filters.before.startedAt+'.'+filters.before.id:null,...changes};
      for(const key of ['kind','range','dept','group','person','department','provider','model','status','before','page'])if(merged[key])out.set(key,merged[key]);return out.toString();};
     return recordsBody({base,hideArchived,totals:data.totals,spend,filters,filter,
      options:{providers:data.seen.providers,models:data.seen.models},rows:data.rows,next:data.next,paging:data.paging,nameOf:ctx.names.nameOf,placeOf:filter.placeOf,disabledOf:ctx.names.isDisabled,
      bar:({before,extras})=>filterBar(filter,{action:base+'/records',href:changes=>base+'/records?'+query({before:null,...changes}),keep:[['kind',filters.kind],['status',filters.status]],before,extras}),
      exportedAt:data.exportedAt,priceVersion:data.priceVersion,query});
    };
    if(params.has('part')){answerParts(res,ctx,url,body);return;}
    page(res,ctx,{active:'records',title:'生成记录',body:body(null)});return;
   }
   if(path==='/quota'){await quotaPage(res,ctx,{params});return;}
   if(path==='/quota/holds'){await quotaHolds.list(res,ctx,{params});return;}
   if(path.startsWith('/quota/holds/')){await quotaHolds.one(res,ctx,path.slice('/quota/holds/'.length),{params});return;}
   if(path==='/server'){page(res,ctx,{active:'server',title:'服务器状态',body:serverBody(await serverPage(ctx))});return;}
   if(path==='/service-status'){
    const data=await serviceStatusData({...ctx,params});
    page(res,ctx,{active:'records',title:'服务状态',body:serviceStatusBody({base,data})});return;
   }
   if(path==='/service-status/result'){
    const target=await serviceResultUrl(ctx,params.get('ref'));
    if(target){res.writeHead(303,{...HEADERS,'referrer-policy':'no-referrer',location:target});res.end();return;}
    send(res,404,messagePage({title:'无法打开成片',text:'文件可能已过期，或者当前账号没有查看权限。',href:base+'/service-status',label:'返回服务状态'}));return;
   }
   // The ADX and 短剧创作者中心 cards moved from 连接器 to 数据 → 设置; their old links land there.
   if(path==='/connectors'&&(params.get('c')==='shortdramas'||params.get('c')==='adx')&&sources.data){
    if(!manages(ctx.scope))throw status('administrator_required',403);
    const next=new URLSearchParams(params);next.set('view','settings');
    redirect(res,base+'/data?'+next+'#'+params.get('c'));return;
   }
   if(path==='/connectors'&&sources.connectors){
    const focus=CONNECTORS.some(item=>item.id===params.get('c'))?params.get('c'):null,code=params.get('e');
    page(res,ctx,{active:'connectors',title:'连接器',body:connectorsBody({base,csrf,states:await sources.connectors.list(viewer.session),now:ctx.now,warnMs:config.connectorWarnDays*86_400_000,focus,
     error:focus&&code&&/^[a-z_]{1,32}$/.test(code)?{id:focus,code}:null})});return;
   }
   if(path==='/tasks'){await tasksPage(res,ctx,params);return;}
   // 放行记录: read-only; managers see every account's rows, everyone else their own (pages/releases.mjs).
   if(path==='/releases'){
    if(params.has('part')){answerParts(res,ctx,url,()=>releasesBody(ctx,params));return;}
    page(res,ctx,{active:'releases',title:'放行记录',body:releasesBody(ctx,params)});return;
   }
   if(path==='/projects'&&params.get('src')==='jubian'){
    const db=ctx.records(),connected=jubianConnected(db);
    if(connected&&!params.has('part'))askJubian(ctx);
    const body=()=>jubianProjectsBody({base,people:jubianPeople(db,ctx.scope),projects:jubianProjects(db,ctx.scope,{now:ctx.now}),connected,copiedAt:connected?jubianCopiedAt(db):null,now:ctx.now,nameOf:ctx.names.nameOf});
    if(params.has('part')){answerParts(res,ctx,url,body);return;}
    page(res,ctx,{active:'projects',title:'项目 · 剧变',body:body()});return;
   }
   if(path==='/projects'){await projectCardsPage(res,ctx,params);return;}
   if(path==='/jubian/project'){
    const id=JUBIAN_PROJECT_ID.test(params.get('id')??'')?Number(params.get('id')):0,db=ctx.records();
    const body=()=>{const project=jubianProject(db,ctx.scope,id,{now:ctx.now});if(!project)throw status('not_found',404);return jubianProjectBody({base,project,now:ctx.now,nameOf:ctx.names.nameOf});};
    if(params.has('part')){answerParts(res,ctx,url,body);return;}
    const html=body();
    askJubian(ctx,id);
    page(res,ctx,{active:'projects',title:'剧变项目',body:html+await feishuProjectPanel(ctx,'jubian:'+id,csrf)});return;
   }
   if(path==='/workbench/clip'){await clipMedia(res,ctx,params);return;}
   if(path==='/workbench'){await workbenchPage(res,ctx,url);return;}
   if(path==='/delivery'){await projectDeliveryView(res,ctx,params);return;}
   if(path==='/asset-card'||path==='/assets'&&params.has('p')){await projectAssetsView(res,ctx,url);return;}
   if(path==='/project'){
    const project=projectDetail(ctx.records(),(params.get('p')??'').slice(0,100),{scope:projectScope(ctx),state,opens:projectOpener(ctx)});
    const feishu=project?await feishuProjectPanel(ctx,'muse:'+project.name,csrf):'';
    // `view=overview` is the one-page summary, kept for the videos made outside a video project.
    if(params.get('view')!=='overview'){await projectAssetsView(res,ctx,url,{below:feishu});return;}
    if(!project)throw status('not_found',404);
    const kind=['asset','shot','poster'].includes(params.get('kind'))?params.get('kind'):'asset',showAll=params.get('all')==='1';
    const group=project.images[kind].length?kind:['asset','shot','poster'].find(key=>project.images[key].length);
    const pictures=group?project.images[group].map(item=>item.ref):[],strips=(showAll?project.episodes:project.episodes.slice(0,12)).flatMap(entry=>entry.refs);
    const recordRefs=project.records.flatMap(row=>row.refs??[]);
    const [thumbs,fulls]=await Promise.all([signed(ctx,[...pictures,...strips],'thumb'),signed(ctx,[...pictures,...strips,...recordRefs],'full')]);
    picturePage(res,ctx,{active:'projects',title:project.name,body:projectBody({base,hideArchived,project,kind,thumbs,fulls,costWord:costWord(ctx),nameOf:ctx.names.nameOf,departmentOf:ctx.names.departmentOf,showAll,labels:assetLabels(assetCardsOf(state,{project:project.name,scope:ctx.scope}))})+feishu});return;
   }
   if(path==='/assets'&&params.get('tab')==='refs'&&sources.characters){
    const collection=Object.hasOwn(CHARACTER_PREFIXES,params.get('c')??'')?params.get('c'):'ancient',size=24,from=/^\d{1,6}$/.test(params.get('from')??'')?Number(params.get('from')):0;
    // A store that cannot be read is one line in the tab; the rest of the page and the other tab keep working.
    const loaded=await sources.characters.page(collection,{from,limit:size}).catch(error=>{if(error?.name!=='SourceError')throw error;console.error(JSON.stringify({level:'warn',code:'characters_unavailable',reason:error.code}));return null;});
    picturePage(res,ctx,{active:'assets',title:'人物参考',body:charactersBody({base,collection,page:loaded,size})});return;
   }
   if(path==='/assets'&&params.get('tab')==='projects'){
    const data=listProjects(ctx.records(),{scope:projectScope(ctx),state,opens:projectOpener(ctx)});
    const firsts=assetPreviews(ctx.records(),data.projects.filter(project=>project.counts.assets>0).map(project=>project.name));
    const thumbs=await signed(ctx,[...firsts.values()].flat(),'thumb');
    picturePage(res,ctx,{active:'assets',title:'按项目浏览资产',body:assetsBody({base,projects:data.projects,thumbs,firsts,connected:data.connected,withCharacters:!!sources.characters})});return;
   }
   if(path==='/assets'){
    // The library is one gallery for everyone signed in (owner 12-08); what is in it comes from the store, not from the projects.
    const pageNumber=/^[1-9][0-9]{0,5}$/.test(params.get('ap')??'')?Number(params.get('ap')):1;
    const q=(params.get('q')??'').trim().slice(0,100),category=(params.get('category')??'').slice(0,20),removed=params.get('removed')==='1';
    const found=listRecords(state,{q,category,status:removed?'removed':'active',offset:(pageNumber-1)*ASSET_RECORDS_PER_PAGE,limit:ASSET_RECORDS_PER_PAGE});
    const notice=assetNotice(params.get('did')??'',params.get('e')??'');
    const query=new URLSearchParams([...params].filter(([key])=>['q','category','removed','ap'].includes(key)));
    const body=assetLibraryBody({base,rows:await libraryRows(ctx,found.rows),total:found.total,counts:found.counts,filters:{q,category,removed},
     page:{current:pageNumber,pages:Math.max(1,Math.ceil(found.total/ASSET_RECORDS_PER_PAGE))},notice:notice.text,noticeBad:notice.bad,
     edit:{csrf:formToken(secret,ctx.viewer.session),back:base+'/assets'+(query.size?'?'+query:''),admin:manages(ctx.scope)},
     removedCount:removed?found.total:listRecords(state,{status:'removed',limit:1}).total});
    picturePage(res,ctx,{active:'assets',title:'资产库',body,script:assetLibraryScript});return;
   }
   if(path==='/admin'){
    if(!manages(ctx.scope))throw status('administrator_required',403);
    const figures=await accountMoney(ctx);
    if(params.has('part')){answerParts(res,ctx,url,()=>accountsBodyOf(ctx,params,{figures}));return;}
    page(res,ctx,{active:'accounts',title:'用户管理',body:accountsBodyOf(ctx,params,{figures})});return;
   }
   if(path==='/computers'&&sources.computers){
    const [computers,agents]=await Promise.all([sources.computers.list(viewer.session),agentsOf(ctx)]),note=noteOf(ctx,params.get('n'));
    page(res,ctx,{active:'computers',title:'我的电脑',body:computersBody({computers,agents,notice:note&&{text:note.text,bad:params.get('b')==='1'},base,csrf,now:ctx.now})});
    return;
   }
   if(path==='/connectors/calls'&&sources.connectors){
    const data=callsData(ctx,params,{page:pageOf(params)});
    page(res,ctx,{active:'connectors',title:'连接器记录',body:callsBody({base,...data,nameOf:ctx.names.nameOf})});return;
   }
   if(path==='/feedback'&&sources.feedback){
    const body=feedbackBody({base,...await feedbackPage(ctx,params),csrf,canManage:manages(ctx.scope)});
    if(params.has('part')){answerParts(res,ctx,url,()=>body);return;}
    page(res,ctx,{active:'feedback',title:'意见箱',body});return;
   }
   if(path==='/data/lvpaopao/screen'&&sources.data)try{
    // WeChat's login window on the collector Mac, passed through from the station for the administrator who scans it.
    if(!manages(ctx.scope))throw status('administrator_required',403);
    const png=await sources.data.lvpaopaoScreen(dataViewer(ctx));
    if(!png)throw status('not_found',404);
    res.writeHead(200,{...HEADERS,'content-type':'image/png','cache-control':'no-store','content-length':png.length});res.end(png);return;
   }catch(error){if(!stationDown(res,ctx,error))throw error;return;}
   if(path==='/data'&&sources.data)try{
    const view=params.get('view'),admin=manages(ctx.scope);
    if(view==='shortdramas'||recoverCreatorView(params)){
     const board=params.get('board')??'hongguo_hot';
     if(!isShortdramasBoard(board))throw status('invalid_action',400);
     // A 采集日 is the Beijing date of one stored read of the board; without one the newest read is shown.
     const current=Math.min(pageOf(params),4),date=params.get('date')||null;let snapshot,periods=null;
     if(date!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(date))throw status('invalid_action',400);
     try{
      snapshot=typeof sources.data.shortdramasSnapshot==='function'
       ?await sources.data.shortdramasSnapshot(dataViewer(ctx),{board,offset:(current-1)*25,limit:25,...date?{date}:{}}):{state:'incompatible'};
     }catch(error){
      if(error?.name!=='SourceError'||error.code==='invalid')throw error;
      const state=error.code;
      const code=({incompatible:200,signin:401,forbidden:403,rate_limited:429,timeout:503,unreachable:503,unavailable:503})[state]??502;
      page(res,ctx,{active:'data',title:'数据榜 · 创作者中心',code,headers:code===503?{'retry-after':'30'}:undefined,
       body:shortdramasBoardBody({base,admin,board,page:current,snapshot:{state},date})});return;
     }
     // History keeps only the last successful read of each day. Do not splice two revisions.
     if(snapshot.state==='ok'&&date&&params.has('snapshotAt')&&params.get('snapshotAt')!==creatorRevision(snapshot).snapshotAt){
      page(res,ctx,{active:'data',title:'数据榜 · 创作者中心',body:shortdramasBoardBody({base,admin,board,page:current,snapshot:{state:'replaced'},date})});return;
     }
     // The board's 采集日 to choose from; a station that keeps no history, or cannot list it now, leaves the choice out.
     if(snapshot.state!=='incompatible'&&typeof sources.data.shortdramasPeriods==='function')try{periods=(await sources.data.shortdramasPeriods(dataViewer(ctx),{board})).periods;}
     catch(error){if(error?.name!=='SourceError')throw error;}
     if(snapshot.state==='ok'){
      const last=pageAt(current,snapshot.returned,25).number;
      if(last!==current){
       const next=new URLSearchParams({view:'shortdramas',board,...date?{date}:{},...creatorRevision(snapshot),...last===1?{}:{page:String(last)}});
       redirect(res,base+'/data?'+next+'#list');return;
      }
     }
     page(res,ctx,{active:'data',title:'数据榜 · 创作者中心',body:shortdramasBoardBody({base,admin,board,page:current,snapshot,periods,date})});return;
    }
    if(view==='adx'){
     const board=await sources.data.adxBoard(dataViewer(ctx)),q=(params.get('q')??'').slice(0,200).trim(),find=q.toLocaleLowerCase();
     const matches=(board.latest?.entries??[]).filter(item=>!find||item.title.toLocaleLowerCase().includes(find)||item.tags?.some(tag=>tag.toLocaleLowerCase().includes(find)));
     const paging=pageAt(pageOf(params),matches.length,25),rows=matches.slice(paging.offset,paging.offset+25);
     page(res,ctx,{active:'data',title:'数据榜 · ADX 热力',body:adxBoardBody({base,admin,board,rows,paging,q})});return;
    }
    // 储备 was a view of this page; its old address opens the 储备栏.
    if(view==='reserve'){
     const next=new URLSearchParams();
     if(params.get('filter'))next.set('state',params.get('filter'));
     if(params.get('work'))next.set('work',params.get('work'));
     redirect(res,base+'/reserve'+(next.size?'?'+next:''));return;
    }
    if(view==='topics'){
     const platform=['hongguo','lvpaopao','douyin','fanqie','qimao'].includes(params.get('platform'))?params.get('platform'):'hongguo';
     const win=params.get('win')==='30'?30:7,sort=['change','count'].includes(params.get('sort'))?params.get('sort'):'heat';
     const open=(params.get('open')??'').slice(0,platform==='hongguo'?120:100)||null;
     if(platform==='hongguo'){
      const viewer=dataViewer(ctx),endRaw=params.get('endDate')??'',direction=params.get('direction')==='hit'?'hit':null,
       basis=['text','all'].includes(params.get('basis'))?params.get('basis'):'platform';
      const endDate=/^20\d{2}-\d{2}-\d{2}$/.test(endRaw)&&Number.isFinite(Date.parse(endRaw+'T00:00:00Z'))
       &&new Date(endRaw+'T00:00:00Z').toISOString().slice(0,10)===endRaw?endRaw:null;
      if(endRaw&&!endDate)throw status('invalid',400);
      const readPage=name=>{const raw=params.get(name)??'';return /^[1-9]\d{0,4}$/.test(raw)?Number(raw):1;};
      const readTrend=async()=>{
       if(typeof sources.data.themes!=='function')return null;
       try{return await sources.data.themes(viewer,{platform,windowDays:win===7?8:31,fresh:true});}
       catch(error){if(error?.name==='SourceError')return null;throw error;}
      };
      const [answer,adx,trendBoard]=await Promise.all([
       typeof sources.data.catalogThemes==='function'?sources.data.catalogThemes(viewer,{windowDays:win===7?8:31}):null,
       optionalTopicRead(()=>readAdxTopics(sources.data,viewer,{windowDays:win,endDate,direction,summaryPage:readPage('adxTopicsPage')})),readTrend()]);
      const redTopic=answer?.themes.find(item=>item.id===open)??(answer&&open==='unclassified'?{id:'unclassified'}:null);
      const adxTopic=adx?.themes.find(item=>item.id===open&&(!redTopic||item.kind==='dictionary'))??null,topic=redTopic??adxTopic;
      const [detail,adxDetail,topicBooks]=await Promise.all([
       redTopic&&typeof sources.data.catalogThemeWorks==='function'?sources.data.catalogThemeWorks(viewer,{topicId:redTopic.id,page:readPage('topicPage'),limit:50}):null,
       adxTopic&&typeof sources.data.adxThemeWorks==='function'?optionalTopicRead(()=>sources.data.adxThemeWorks(viewer,{topicId:adxTopic.id,windowDays:win,...endDate?{endDate}:{},page:readPage('adxPage'),limit:20})):null,
       topic&&topic.id!=='unclassified'&&(redTopic||adxTopic?.kind==='dictionary')&&typeof sources.data.fanqieTopicWorks==='function'?optionalTopicRead(()=>sources.data.fanqieTopicWorks(viewer,{topicId:topic.id,page:readPage('bookPage'),limit:20})):null]);
      const exactScriptOf=scriptsForData({titleFallback:false});
      // 「我们」 as the board page counts it: the topic's works on the 综合热播榜 in this window that have a finished script.
      // Only when every board topic lists its works; otherwise the column stays 待核. The cached station answer is not changed.
      const boardScriptOf=scriptsForData();
      const ours=trendBoard&&Array.isArray(trendBoard.themes)&&trendBoard.themes.every(item=>Array.isArray(item.works))
       ?new Map(trendBoard.themes.map(item=>[item.id,item.works.filter(work=>boardScriptOf({id:work.id,title:work.title})?.state==='final').length])):null;
      const works=detail?{...detail,items:detail.items.map(work=>({...work,script:exactScriptOf(work)}))}:null;
      const notice=!answer?'红果全部收录的题材数据暂不可用，请稍后再试':open&&!topic?'所选题材目前不在可用结果中':null;
      page(res,ctx,{active:'data',title:'数据榜 · 题材',body:catalogTopicsBody({base,admin,win,sort,open,board:answer,detail:works,notice,adx,adxDetail,topicBooks,trendBoard,direction,endDate,basis,ours})});return;
     }
     const scriptOf=scriptsForData();
     const answer=await sources.data.themes(dataViewer(ctx),{platform,windowDays:win===7?8:31});
     const board=answer?{...answer,themes:answer.themes.map(topic=>{
      const works=topic.works.map(work=>({...work,script:scriptOf({id:work.id,title:work.title})}));
      return {...topic,works,ours:works.filter(work=>work.script?.state==='final').length};
     })}:null;
     page(res,ctx,{active:'data',title:'数据榜 · 题材',body:topicsBody({base,admin,platform,win,sort,open,board,
      reserve:await reserveMarks(ctx,params),notice:board?null:'这个平台还没有榜单记录'})});return;
    }
    if(view==='settings'){
     if(!admin)throw status('administrator_required',403);
     // The accounts and the 绿泡泡 collector are read on their own: one the station cannot answer leaves the rest of the page.
     const apart=read=>read.catch(error=>{if(error?.name!=='SourceError')throw error;return {error:error.code};});
     // Keep healthy sections usable on partial outages. Do not turn a denied read into an editable default.
     const section=read=>read.catch(error=>{
      if(error?.name!=='SourceError'||!['timeout','unavailable','unreachable'].includes(error.code))throw error;
      return null;
     });
     const [settings,collectors,douyin,lvpaopao,adx,shortdramas]=await Promise.all([section(sources.data.settings(dataViewer(ctx))),section(sources.data.collectors(dataViewer(ctx))),
      apart(sources.data.douyinAccounts(dataViewer(ctx))),apart(sources.data.lvpaopao(dataViewer(ctx))),adxConnector(ctx,params),shortdramasConnector(ctx,params)]);
     // A form of the ADX or 短剧创作者中心 section says how it went on its own card, not again at the top.
     const said=params.get('c')==='shortdramas'||params.get('c')==='adx'?null:settingsNotice(params);
     page(res,ctx,{active:'data',title:'数据榜设置',code:!settings&&!collectors?503:200,headers:!settings&&!collectors?{'retry-after':'30'}:undefined,body:dataSettingsBody({base,csrf,settings,collectors,douyin,lvpaopao,adx:{...adx,now:ctx.now,warnMs:config.connectorWarnDays*86_400_000},shortdramas,loginRequested:params.get('n')==='login',notice:said?.text??null,bad:!!said?.bad})});return;
    }
    const board=await dataBoardPage(ctx,params);
    page(res,ctx,{active:'data',title:'数据榜',body:dataBoardBody({base,admin,...board,reserve:await reserveMarks(ctx,params)})});return;
   }catch(error){if(!stationDown(res,ctx,error))throw error;return;}
   if(path==='/reserve'&&sources.data){await reservePage(res,ctx,params);return;}
   if(path==='/exams'){
    const id=Number(params.get('id'));
    const held=/^\d{1,6}$/.test(params.get('held')??'')?Number(params.get('held')):null;
    examsPage(res,ctx,{done:params.get('done'),doneId:Number.isSafeInteger(id)?id:null,held,late:params.get('late')==='1'});return;
   }
   if(path==='/scripts'){
    // 「我的剧本」 and 我们组的 are gone (owner 12-03, 12-09: a drama a group takes is in 任务表): the old address opens the library.
    if(params.get('claimed')==='me'){const next=new URLSearchParams(params);next.delete('claimed');redirect(res,base+'/scripts'+(String(next)?'?'+next:''));return;}
    libraryPage(res,ctx,params);return;
   }
   // 溯源: the whole family of a script as a graph.
   const familyPath=/^\/scripts\/(\d{1,9})\/lineage$/.exec(path);
   if(familyPath){
    const id=Number(familyPath[1]),family=familyOf(state,id);
    if(!family)throw status('not_found',404);
    const shown=family.nodes.find(node=>node.id===id)??{id,title:getScript(state,id)?.script.title??''};
    page(res,ctx,{active:'scripts',title:'溯源 · '+family.nodes[0].title,body:lineageBody({base,script:shown,family,lineageOf:lineageReader(state),who:whoFor(ctx)})});return;
   }
   const scriptPath=/^\/scripts\/(\d{1,9})(?:\/(download|\d{1,4}))?$/.exec(path);
   if(scriptPath){
    let found=getScript(state,Number(scriptPath[1]));
    if(!found)throw status('not_found',404);
    const version=/^\d{1,6}$/.test(params.get('version')??'')?Number(params.get('version')):null;
    if(scriptPath[2]==='download'){
     const all=[];for(let from=0;;){const part=getEpisodes(state,found.script.id,version,from,20);if(!part?.episodes.length)break;all.push(...part.episodes);from=part.episodes.at(-1).order+1;if(all.length>=part.total)break;}
     const text=all.map(episode=>`${episodeHeading(episode)}\n\n${episode.content}`).join('\n\n');
     send(res,200,text,'text/markdown; charset=utf-8',{'content-disposition':`attachment; filename="script-${found.script.id}.md"; filename*=UTF-8''${encodeURIComponent(found.script.title)}.md`});return;
    }
    const from=scriptPath[2]?Number(scriptPath[2]):Number(params.get('from')??0)||0;
    if(await stationRefresh(ctx,found.script.id))found=getScript(state,found.script.id);
    // What an action on this page just did, or why it did not, when a page script came back here (`did`, `e`).
    const acted=ACTED.exec(params.get('did')??''),failed=FAILED.exec(params.get('e')??''),mineOnly=match=>match&&Number(match[2])===found.script.id?match[1]:null;
    scriptPage(res,ctx,found,{version,from,edit:/^\d{1,5}$/.test(params.get('edit')??'')?Number(params.get('edit')):null,did:mineOnly(acted),error:mineOnly(failed)});return;
   }
   send(res,404,messagePage({title:'找不到页面',text:'',back:backOf(req)}));
  }catch(error){
   if(error?.code==='knowledge_read_only'){
    send(res,403,messagePage({title:'公司知识库只读',text:'',href:base+'/knowledge',label:'返回知识库'}));return;
   }
   const code=error?.name==='SourceError'&&(error.code==='forbidden'||error.code==='signin')?403:error?.status??500;
   const text=code===403?'这一页只对管理员或相关的人开放。':code===410?'按月的额度已经停用，加额度和收回请到额度页走账本。':code===502?'后面的服务暂时没有响应，请稍后刷新。':code===400||code===413||code===415?'提交的内容不对，请返回重试。':code===409?'页面上的内容已经变了，请返回刷新再试。':code===404?'':'请稍后刷新；问题持续请联系管理员。';
   send(res,[400,403,404,409,410,413,415,502].includes(code)?code:500,messagePage({title:code===403?'没有权限':code===404?'找不到页面':code===410?'入口已关闭':code===502?'暂时读不到':code===409?'没有改成':'出错了',text,back:backOf(req)}));
   if(code>=500)console.error(JSON.stringify({level:'error',code:String(error?.message??'unknown').slice(0,80)}));
  }
 }
 // main()'s daily timer builds the candidate list through the same single-flight function.
 handle.buildCandidates=buildCandidatesNow;
 // Only the private gateway socket can supply the verified MCP account and username.
 handle.openFanqie=async()=>{
  if(!hasFanqie(config)||!config.fanqieSocket)return null;
  const handler=createFanqieMcpHandler({mode:config.fanqieIP,resolveAuthorizedContext:async(id,name)=>
   fanqieContext({state:'signed-in',account:{id,name},session:null})});
  return listenFanqie({socket:config.fanqieSocket,handler});
 };
 // Only the local socket owns these reads. The public HTTP router never receives a caller-supplied identity.
 handle.openCompanyKnowledge=async()=>{
  if(!config.companyKnowledgeSocket)return null;
  const knowledge=createCompanyKnowledgeHandler({context:account=>contextOf({state:'signed-in',account,session:null},deps),members:()=>org.current()});
  const station=await createStationMcpHandler({socketPath:config.dataSocket,resolveAuthorizedContext:async(id,username)=>{
   const matches=org.current()?.members?.filter(member=>member.id===id);
   if(matches?.length!==1||matches[0].disabled)return null;
   return contextOf({state:'signed-in',account:{id,name:username},session:null},deps);
  }});
  return listenCompanyKnowledge({socket:config.companyKnowledgeSocket,
   handler:(req,res)=>req.url?.startsWith('/v1/station/')?station(req,res):knowledge(req,res)});
 };
 return handle;
}

async function main(){
 const config=loadConfig();
 const feishuConfig=config.feishuScheduleFile?loadFeishuSchedule(config.feishuScheduleFile):null;
 if(feishuConfig&&Object.hasOwn(feishuConfig.mapping,'jingliuProjectId'))throw Error('V2 飞书排期的项目关联须保存在独立的回执数据库中。');
 let feishuJournal=null;
 if(feishuConfig){
  const mask=process.umask(0o077);
  try{feishuJournal=openFeishuScheduleJournal(config.stateDb+'.feishu.sqlite');}
  finally{process.umask(mask);}
 }
 const feishuSchedule=feishuConfig?createFeishuSchedule({...feishuConfig,publicOrigin:config.publicOrigin,journal:feishuJournal}):null;
 const prices=loadPrices(config.pricesFile);
 const state=openState(config.stateDb,{schemas:hasFanqie(config)?STATE_SCHEMAS:BASE_SCHEMAS});
 const org=createOrganizationStore({path:config.organizationFile});
 let db=null;
 const records=()=>db??=openRecords(config.exportDb);
 const viewers=()=>{try{writeViewers({config,org,state,records,now:Date.now()});}catch(error){console.error(JSON.stringify({level:'error',code:'viewers_write_failed',reason:String(error?.message??'').slice(0,60)}));}};
 // A stopped account's claims and task rows go back to the pool. Every snapshot is checked (the first one a deployment
 // sees may already carry hundreds of stopped accounts), and a timer repeats it so the work does not wait for an
 // administrator to open 账号: the organization copy on disk is enough. Failures never stop the refresh or the timer.
 // Claims an earlier build kept for one person become group holds once the groups are known (migrate-holds.mjs); a
 // failure leaves the database as it was, is logged, and the next organization snapshot tries again. It runs before
 // the stopped-account release, so a stopped claimant's drama with a live row keeps its group.
 const holds=()=>{try{const {place,disabled}=holdPeople({state,org,roles:config.roles});const done=migrateHolds(state,{place,disabled,now:Date.now()});if(done.grouped||done.released)console.log(JSON.stringify({level:'info',code:'holds_migrated',grouped:done.grouped,released:done.released,pending:done.pending}));}
  catch(error){console.error(JSON.stringify({level:'error',code:'holds_migration_failed',reason:String(error?.message??'').slice(0,60)}));}};
 const reconcile=()=>{
  try{
   const {claims,tasks,leads}=reconcileDisabledMembers({state,org,now:Date.now()});
   if(claims.length||tasks.length||leads.length)console.error(JSON.stringify({level:'info',code:'disabled_members_reconciled',claims:claims.length,tasks:tasks.length,leads:leads.length}));
  }catch(error){console.error(JSON.stringify({level:'error',code:'disabled_members_reconcile_failed',reason:String(error?.message??'').slice(0,60)}));}
 };
 const gateway=createGatewayReader({origin:config.gatewayOrigin,cookieName:config.cookieName,publicOrigin:config.publicOrigin,onOrganization:(answer,at)=>{
  org.update(answer,at);
  holds();
  reconcile();
  viewers();
 }});
 const sources={
  ...{feedback:createFeedbackSource({origin:config.gatewayOrigin,cookieName:config.cookieName})},
  // The station's socket when configured; the site's /data with the viewer's cookie otherwise (rollback).
  ...config.dataSocket?{data:createDataSource({socketPath:config.dataSocket,cookieName:config.cookieName,selectionEvidenceRoot:config.selectionEvidenceRoot})}
   :config.dataOrigin?{data:createDataSource({origin:config.dataOrigin+'/data',cookieName:config.cookieName})}:{},
  computers:createComputersSource({origin:config.gatewayOrigin,cookieName:config.cookieName}),
  agentConnections:createAgentConnectionsSource({origin:config.gatewayOrigin,cookieName:config.cookieName}),
  media:createMediaSource({origin:config.gatewayOrigin,cookieName:config.cookieName}),
  mediaStatus:createMediaStatusSource({origin:config.gatewayOrigin,cookieName:config.cookieName,capacityEnabled:config.mediaCapacity,timeoutMs:config.mediaStatusTimeoutMs}),
  videoProjects:createVideoProjectsSource({origin:config.gatewayOrigin,cookieName:config.cookieName}),
  delivery:createDeliverySource({origin:config.gatewayOrigin,cookieName:config.cookieName}),
  images:createImageSource({origin:config.gatewayOrigin,cookieName:config.cookieName}),
  videoModels:createVideoModelSource({origin:config.gatewayOrigin,cookieName:config.cookieName}),
  characters:createCharacterSource(),
  ...config.assetLibraryFile?{assetLibrary:await openAssetLibraryFile(config.assetLibraryFile,config.basePath,{cloudBacked:true})}:{},
  ...config.connectors?{connectors:createConnectorSource({origin:config.gatewayOrigin,cookieName:config.cookieName})}:{},
 };
 const library=config.scriptsRoot?createFolderLibrary({root:config.scriptsRoot}):null;
 const production=config.productionRoot?createProductionFolders({root:config.productionRoot}):null;
 const shellLibrary=config.shellImportRoot?createFolderLibrary({root:config.shellImportRoot,shell:true}):null;
 const door=config.patrolSocket?createDoorClient({socketPath:config.patrolSocket}):null;
 const collector=door?createCollector({door,db:state}):null;
 // One bus for the process; the watcher looks for changes every 5 seconds, once for every open page together.
 const live=createLiveBus(),watcher=createWatcher({records,state,org,bus:live});
 // 受众分组: a broken segments file stops the start, like any other misconfiguration.
 const segments=loadSegments(config.segmentsFile??undefined);
 // Knowledge pages: read by the console and watched here, so an open 公司图 redraws when a page arrives, leaves or changes.
 const knowledgePages=createKnowledgePages({sources:config.knowledgeSources??[]});
 let knowledgeSeen=null;
 const knowledgeCheck=()=>{
  try{
   const version=knowledgePages.version();
   if(knowledgeSeen!==null&&version!==knowledgeSeen)live.publish('knowledge');
   knowledgeSeen=version;
  }catch(error){console.error(JSON.stringify({level:'error',code:'knowledge_check_failed',reason:String(error?.message??'').slice(0,60)}));}
 };
 const app=createConsole({config,prices,gateway,records,state,org,secret:formSecret(state),sources,library,production,door,live,segments,feishuSchedule,knowledgePages,pageLog:line=>console.log(line)});
 const server=createServer(app);
 const knowledgeSocket=await app.openCompanyKnowledge();
 let fanqieSocket;
 try{fanqieSocket=await app.openFanqie();}
 catch(error){await knowledgeSocket?.close();throw error;}
 // 选题数据包 at 08:30 Beijing, checked every 10 minutes; a failed build is tried again at the next check.
 const candidates=()=>{if(config.candidates===false||!candidatesDue(state,Date.now()))return;app.buildCandidates().catch(error=>console.error(JSON.stringify({level:'error',code:'candidates_failed',reason:String(error?.message??'').slice(0,60)})));};
 const tick=()=>{try{
  quotaTick({config,org,state,records:records(),now:Date.now()});
 }catch(error){console.error(JSON.stringify({level:'error',code:'quota_tick_failed',reason:String(error?.message??'').slice(0,60)}));}};
 const sync=()=>{
  for(const [lib,shell] of [[library,false],[shellLibrary,true]]){
   if(!lib)continue;
   try{syncFolders({state,library:lib,addVersion,shell,defaultCategory:config.defaultCategory});}catch(error){console.error(JSON.stringify({level:'error',code:'script_sync_failed',reason:String(error?.message??'').slice(0,60)}));}
  }
  // Dramas nobody has held for 30 days leave the list (owner 11-29).
  try{archiveStale(state,{now:Date.now()});}catch(error){console.error(JSON.stringify({level:'error',code:'script_archive_failed',reason:String(error?.message??'').slice(0,60)}));}
  // Origins and 受众 of scripts the sync added, from their own rows and platform.
  try{backfillOrigins(state,Date.now());migrateLineage(state,Date.now());guessAll(state,Date.now(),segments);}catch(error){console.error(JSON.stringify({level:'error',code:'tag_guess_failed',reason:String(error?.message??'').slice(0,60)}));}
  // Spend of each script's original drama, from the copy of the gateway's per-drama table.
  try{refreshDramaSpend(state,records(),Date.now());}catch(error){console.error(JSON.stringify({level:'error',code:'spend_refresh_failed',reason:String(error?.message??'').slice(0,60)}));}
 };
 const timers=[setInterval(tick,60_000),setInterval(viewers,600_000),setInterval(sync,600_000),setInterval(watcher.check,5_000),setInterval(candidates,600_000),setInterval(reconcile,600_000),setInterval(()=>live.publish('video'),4_000),setInterval(knowledgeCheck,60_000)];
 viewers();holds();tick();sync();watcher.check();knowledgeCheck();collector?.start();candidates();reconcile();
 server.listen(config.port,'127.0.0.1',()=>console.log(JSON.stringify({level:'info',listening:config.port,base:config.basePath,prices:prices.version,exportedAt:db?exportedAt(db):null})));
 let stopping=false;
 const stop=async()=>{
  if(stopping)return;
  stopping=true;
  for(const timer of timers)clearInterval(timer);
  live.close();collector?.stop();server.close();server.closeAllConnections();
  await Promise.all([knowledgeSocket?.close(),fanqieSocket?.close()]);
  feishuJournal?.close();db?.close();state.close();
  setTimeout(()=>process.exit(process.exitCode??0),2000).unref();
 };
 if(knowledgeSocket||fanqieSocket)server.once('error',error=>{
  process.exitCode=1;
  console.error(JSON.stringify({level:'fatal',code:error.code??'listen_failed'}));
  void stop();
 });
 process.once('SIGTERM',stop);process.once('SIGINT',stop);
}

// Compare real paths: deployments start the file through the `current` release symlink.
if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href)
 main().catch(error=>{console.error(JSON.stringify({level:'fatal',message:String(error?.message??error).slice(0,300)}));process.exitCode=1;});
