import {createStudioUsageReader} from '../../integrations/localminidrama/cloud/studio-usage.mjs';
import {departureEvent,eventKeys} from './feishu-departure-event.mjs';

import {studioUsageRoute} from './studio-usage-http.mjs';
import {createEmbedHttp,resolveEmbedConfig} from './embed-http.mjs';
import {openKbAssetsHttp,resolveKbAssetsConfig} from './kb-assets-http.mjs';
import {loadStudioConfig} from '../../integrations/localminidrama/cloud/config.mjs';
import {createStudioRuntime} from '../../integrations/localminidrama/cloud/runtime.mjs';
import {studioRoute} from '../../integrations/localminidrama/cloud/proxy.mjs';
import {loadProductionFees} from './production-fees.mjs';
import {productionFeeRoute} from './production-fee-http.mjs';
import {createNativeJubianHttp} from './native-jubian-http.mjs';
import {loadNativeJubianAdmission} from './native-jubian-config.mjs';
import {renderSitePage} from './site-shell.mjs';
import http from 'node:http';
import {createDesktopLogin} from './desktop-login.mjs';
import {createWorkbenchLogin,loadWorkbenchClients} from './workbench-login.mjs';
import {createFeishuLogin,loadFeishuLoginConfig} from './feishu-login.mjs';
import {renderAccountIdentity,renderAdminAccounts,renderAccountDetails,renderAccountGroups} from './account-pages.mjs';
import {resolveFeishuOnlyLogin,resolveKeepPasswordLogin,resolveSelfRegistration} from './auth-policy.mjs';
import {resolveModelFallback} from './model-fallback.mjs';
import {createAdministrators,resolveOwnerId} from './administrators.mjs';
import {createFeishuOrgCoordinator,resolveFeishuDeparturePoll} from './feishu-organization-coordinator.mjs';
import {createHash,randomBytes} from 'node:crypto';
import {readFile,access,stat} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {dirname,join,resolve} from 'node:path';
import {openFeedback} from './feedback.mjs';
import {feedbackRoute} from './feedback-http.mjs';
import {openConnectorStore} from './connector-store.mjs';
import {createConnectorUpstreams} from './connector-upstreams.mjs';
import {connectorRoute,connectorTransportNote,createConnectors,resolveConnectorOptions,upgradeConnectorBases} from './connectors-http.mjs';
import {examFor,parseExamList} from './exam-list.mjs';
import {createJubianReads} from './jubian-reads.mjs';
import {createImageCatalogReader,resolveImageCatalogMinutes} from './gen-image-catalog.mjs';
import {createJubianSync,openJubianDb} from './jubian-sync.mjs';
import {openShellCreates} from './shell-creates.mjs';
import {openAdminAccess} from './admin-access.mjs';
import {openStore,validId} from './store.mjs';
import {scheduleSessionExpiry} from './session-expiry.mjs';
import {createMemorySessionStore,DEFAULT_SESSION_TTL_MS,openSessionStore,resolveSessionFile,resolveSessionTtlMs,SESSION_COOKIE_MAX_AGE_S} from './session-store.mjs';
import {createKbMcp} from './kb-mcp.mjs';
import {createGenMcp,MCP_MAX_BODY} from './gen-mcp.mjs';
import {DEFAULT_SCOPE,openAgentAccessStore} from './agent-access.mjs';
import {createCompanyKnowledgeTools,externalKnowledgeDiscovery} from './company-knowledge-tools.mjs';
import {createDesktopKnowledgeMcp,DESKTOP_KNOWLEDGE_PATH} from './desktop-knowledge-mcp.mjs';
import {openLibraryTools} from './library-tools.mjs';
import {openStationSearch} from './station-mcp-client.mjs';
import {resolveNovelMcpOptions} from './novel-download-tools.mjs';
import {resolveDownloadMcpOptions} from './download-tools.mjs';
import {createFanqieTools} from './fanqie-tools.mjs';
import {createAgentOAuth} from './agent-oauth.mjs';
import {CONNECTIONS_PATH,createAgentConnections} from './agent-connections.mjs';
import {loadDocumentGrants} from './kb-grants.mjs';
import {verifyPersonalRoot} from './kb-personal.mjs';
import {loadPortfolioReaders} from './kb-portfolio-config.mjs';
// Cloud knowledge base endpoint (bearer-token authenticated).
import {AUTH_MARK,AUTH_SESSION,openModelConfig,createModelRelay} from './model-relay.mjs';
import {openGlobalModels,restrictModelSchema} from './global-models.mjs';
import {createDesktopModels} from './desktop-models.mjs';
import {trialError,trialRouteAllowed} from './trial-spend.mjs';
import {SUPPLIER_ACCESS_CONNECTOR,createSupplierCharges,createSupplierSelfLog,createSupplierSource,readSupplierAccess,resolveSupplierChargeOptions,testSupplierAccess} from './supplier-charges.mjs';
import {createModelAvailability} from './model-availability.mjs';
import {openDeepSeekFlashRouting} from './deepseek-flash-routing.mjs';
import {resolvePublicModelCatalog,resolvePublicModelIds,resolvePublicModelRoles,resolveTextOnlyModels,PUBLIC_MODEL_IDS} from './public-model-catalog.mjs';
import {createWebSearch} from './web-search.mjs';
import {openCreditStore} from './credit-store.mjs';
import {createCredit,watchedJson,parseMode,parseMoneyTree,DEFAULT_CREDIT_PRICES} from './credit.mjs';
import {createCreditHttp} from './credit-http.mjs';
import {createFeishuNotifier} from './credit-notify.mjs';
import {createGenPricing} from './gen-pricing.mjs';
import {openGenRelay} from './gen-relay.mjs';
import {openVideoProjectStore} from './video-projects-store.mjs';
import {createJubianClipSync} from './video-projects-jubian.mjs';
import {createVideoProjectsHttp} from './video-projects-http.mjs';
import {createStopList,createViewers,resolveGenAccessOptions} from './gen-access.mjs';
import {createTosClient,loadTosConfig} from './tos-client.mjs';
import {createMediaKit,loadMediaKitConfig} from './volc-mediakit.mjs';
import {openModelUsage,modelUsageQuery} from './model-usage.mjs';
import {renderModelUsage} from './model-usage-pages.mjs';
import {resolveModelKeyPoolPolicy,createModelKeyPool} from './model-key-pool.mjs';
import {createDesktopRelay} from './desktop-relay.mjs';
import {createWorkbench} from './workbench.mjs';
import {desktopRoute,desktopPrefix,validDeviceId} from './desktop-route.mjs';
import {openUsageLedger} from './usage-ledger.mjs';
import {openSessionArchives} from './session-archives.mjs';
import {accountDataRoute,createAccountDataAdmission} from './account-data-http.mjs';
import {accountProfile} from './account-profile.mjs';
import {renderAccountData} from './account-data-page.mjs';
import {desktopPicker} from './desktop-picker.mjs';
import {createVoiceSlots,createJubianVoiceVerifier,resolveVoiceSlotOptions} from './voice-slots.mjs';
import {SystemdListenerError,listenNamed,takeSystemdListeners} from './systemd-listeners.mjs';
import {drainServers,resolveShutdownTimes,runWithDeadline,trackServer} from './shutdown-drain.mjs';

// The former market used the same paths at the gateway root and under a selected desktop.
// Recognize only a valid installation prefix. Other workspace paths must retain their original routes.
function retiredMarketPath(path){
 const mounted=/^\/desktop\/([^/]+)(\/.*)$/.exec(path);
 if(mounted&&validDeviceId(mounted[1]))path=mounted[2];
 return /^\/(?:api\/)?market(?:\/|$)/.test(path);
}

/** Load account Wiki storage and administrator grants without opening legacy vector files.
 * @param {object} environment Gateway environment containing the KB directory and credential-file paths.
 * @returns {Promise<object|undefined>} Wiki configuration, or undefined when disabled or its secret is invalid.
 * @throws {Error} Invalid document grants or portfolio readers, or an unavailable, overlapping, or permissive private root.
 */
export async function loadKnowledgeBase(environment = process.env) {
 if(!environment.MUSE_KB_VAULT||!environment.MUSE_KB_SECRET)return;
 const secret=(await readFile(environment.MUSE_KB_SECRET,'utf8').catch(()=>'')).trim();
 if(secret.length<32){console.error('[muse-kb] 知识库密钥缺失或过短，云端知识库接口已停用');return;}
 const documentGrants=environment.MUSE_KB_DOCUMENT_GRANTS?await loadDocumentGrants(environment.MUSE_KB_DOCUMENT_GRANTS,{vaultRoot:environment.MUSE_KB_VAULT}):new Map();
 await verifyPersonalRoot(environment.MUSE_KB_USER_ROOT,environment.MUSE_KB_VAULT);
 const portfolioReaders=environment.MUSE_KB_PORTFOLIO_READERS?await loadPortfolioReaders(environment.MUSE_KB_PORTFOLIO_READERS,{vaultRoot:environment.MUSE_KB_VAULT,personalRoot:environment.MUSE_KB_USER_ROOT}):new Set();
 return {vaultRoot:environment.MUSE_KB_VAULT,personalRoot:environment.MUSE_KB_USER_ROOT,secret,documentGrants,portfolioReaders};
}

/** Apply the deployment's sign-in organization-scope switch to a loaded Feishu login configuration.
 * Off keeps sign-in asking Feishu for no contact scopes, as production did before; the background organization sync is unaffected.
 * @param {object|undefined} config Loaded Feishu login configuration, or undefined when Feishu login is off.
 * @param {string|undefined} value `on`, `off`, or unset/empty to keep the configuration file's choice.
 * @returns {object|undefined} The configuration with `organizationSync` set when the switch is given.
 * @throws {Error} Any other switch value.
 */
export function applyFeishuOrganizationSync(config,value){
 if(value===undefined||value==='')return config;
 if(value!=='on'&&value!=='off')throw Error('MUSE_FEISHU_ORGANIZATION_SYNC must be on or off');
 return config&&{...config,organizationSync:value==='on'};
}

/**
 * Resolve the optional private console transport before opening the connection store.
 * @param {{accountServer:object,env:object,library?:object}} options Gateway, environment and verified optional contributions.
 * @returns {Function} Open enabled services with the existing connection store.
 */
export function configureAgentDoor({accountServer,env,library}){
 const socket=env.MUSE_COMPANY_KNOWLEDGE_SOCKET?.trim();
 const catalogSocket=env.MUSE_FANQIE_SOCKET?.trim();
 if(socket&&catalogSocket&&resolve(socket)===resolve(catalogSocket))throw Error('Company knowledge and Fanqie require separate sockets');
 const knowledge=socket?createCompanyKnowledgeTools({socket}):undefined;
 const fanqie=catalogSocket?createFanqieTools({socket:catalogSocket}):undefined;
 return access=>accountServer.openAgentDoor({access,knowledge,library,...fanqie&&{fanqie}});
}

/**
 * Discover the shared download service and the console's station reader before advertising scopes.
 * The station reader receives only the identity verified for the current connection.
 * @param {{accountServer:object,env:object,stationSearch?:Function}} options Server-owned dependencies.
 * @returns {Promise<Function>} Opener for the existing connection store.
 */
export async function prepareAgentDoor({accountServer,env,stationSearch}){
 stationSearch??=await openStationSearch({socket:env.MUSE_COMPANY_KNOWLEDGE_SOCKET?.trim()});
 let download,novelDownload=null,dramaDownload,library;
 if(env.MUSE_DOWNLOAD_SOCKET){
  try{download=resolveNovelMcpOptions({MUSE_DOWNLOAD_SOCKET:env.MUSE_DOWNLOAD_SOCKET});}
  catch{console.error('[muse-mcp] download discovery unavailable: invalid MUSE_DOWNLOAD_SOCKET');}
  try{
   const {timeoutMs}=resolveNovelMcpOptions({MUSE_NOVEL_MCP_TIMEOUT_MS:env.MUSE_NOVEL_MCP_TIMEOUT_MS});
   if(download)novelDownload={socket:download.socket,timeoutMs};
  }catch{console.error('[muse-mcp] novel discovery unavailable: MUSE_NOVEL_MCP_TIMEOUT_MS must be 100 to 120000');}
 }
 // Dramas come from their own service when the deployment names one, otherwise from the shared download service.
 dramaDownload=download?{socket:download.socket}:null;
 if(env.MUSE_HONGGUO_DOWNLOAD_SOCKET){
  try{dramaDownload=resolveDownloadMcpOptions({MUSE_HONGGUO_DOWNLOAD_SOCKET:env.MUSE_HONGGUO_DOWNLOAD_SOCKET});}
  catch{dramaDownload=null;console.error('[muse-mcp] Hongguo download discovery unavailable: invalid MUSE_HONGGUO_DOWNLOAD_SOCKET');}
 }
 try{library=await openLibraryTools({download,dramaDownload,novelDownload,stationSearch});}
 catch{
  console.error('[muse-mcp] novel discovery unavailable');
  library=await openLibraryTools({dramaDownload,novelDownload:null,stationSearch});
 }
 // A service the deployment named for dramas is expected to answer; the shared one may run novels only.
 if(env.MUSE_HONGGUO_DOWNLOAD_SOCKET&&dramaDownload&&library.dramaStatus!=='enabled')
  console.error('[muse-mcp] Hongguo download tools are off: the service at MUSE_HONGGUO_DOWNLOAD_SOCKET did not answer with a drama engine');
 return configureAgentDoor({accountServer,env,library});
}

const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function page(title,body,auth=false,context={}){
 const active=context.active??(title==='模型用量'?'usage':title.includes('管理员')||title.includes('模型配置')?'users':title==='选择电脑'?'computers':'account');
 return renderSitePage({title,body,auth,active,admin:context.admin??(active==='users'||active==='usage'),username:context.username,mainClass:'site-panel'});
}
function loginPage(register=false,desktopLogin,feishuEnabled=false,feishuAppType,consent,{selfRegistration,devOnlyAdmin,keepPasswordLogin}){
 const continuation=desktopLogin?`?desktop_login=${encodeURIComponent(desktopLogin)}`:'';
 const passwordForm=`<form action="/${register?'register':'login'}" method="post">${desktopLogin?`<input type="hidden" name="desktop_login" value="${escape(desktopLogin)}">`:''}<label>用户名<input name="username" autocomplete="username" minlength="2" maxlength="32" required${feishuEnabled?'':' autofocus'}></label><label>密码<input name="password" type="password" autocomplete="${register?'new-password':'current-password'}" maxlength="128" required></label><button>${register?'注册并进入工作间':'进入工作间 →'}</button></form>`;
 const issuerConsent=consent?.feeIssuer?`<fieldset><legend>费用确认设备</legend><p>${escape(consent.feeIssuer.deviceName)}</p><small>${escape(consent.feeIssuer.fingerprint)}</small><label><input style="width:auto" type="checkbox" name="fee_issuer_consent" value="approve" required>允许此设备逐次请求付费确认；仍须每笔确认，不会立即扣费，也不授予无限额度。</label></fieldset>`:'';
 const feishuAction=consent?`<p>请核对 MUSE 中的设备码：<strong>${escape(consent.code)}</strong>。仅在你本人发起登录时授权。</p><form action="/auth/feishu/start" method="post"><input type="hidden" name="desktop_login" value="${escape(desktopLogin)}"><input type="hidden" name="desktop_intent" value="${escape(consent.intent)}">${issuerConsent}<button class="feishu-login">使用飞书授权并登录此设备</button></form>`:`<p><a class="feishu-login" href="/auth/feishu/start${continuation}">使用飞书登录</a></p>`;
 const accountLink=register?`<p>已有账号？<a href="/login${continuation}">登录</a></p>`
  :devOnlyAdmin?'<p>开发验证环境 · 管理员登录</p>'
  :selfRegistration?`<p><a href="/register${continuation}">免费注册个人工作间</a></p>`:'';
 const legacy=feishuEnabled&&!keepPasswordLogin?'':passwordForm+accountLink;
 return page('MUSE',`<img src="/assets/muse-logo.png" alt="MUSE" width="56" height="56"><h1>MUSE</h1><p>让灵感成形，让故事发生。</p>${feishuEnabled?`${feishuAction}<small>飞书授权后即可使用，无需另设 MUSE 密码。${feishuAppType==='custom'?'仅限本企业应用可用范围内的成员。':''}</small>`:''}${legacy}<small>每个账号拥有独立的文档与会话。</small>`,true);
}
/** Read `MUSE_CONSOLE_PAGES`, the console's path on this site, to which `/admin` and an administrator's `/feedback` page redirect.
 * @param {string|undefined} value The variable; unset or empty keeps the gateway's own pages.
 * @returns {string|undefined} A path such as `/console`, without a trailing slash.
 */
export function resolveConsolePages(value){
 if(value===undefined||value==='')return undefined;
 if(!/^(?:\/[A-Za-z0-9._-]+)+$/.test(value))throw Error('MUSE_CONSOLE_PAGES must be a path such as /console');
 return value;
}
/** Create the account gateway on a new or supplied HTTP carrier.
 * @param {object} options Account, session, service and deployment options.
 * @param {Function} [options.departureKeys] Read webhook settings on delivery. Without a reader the departure endpoint is disabled.
 * @param {import('node:http').Server} [options.httpServer] Unhandled carrier, optionally already listening; the factory installs gateway handlers and owns their close cleanup.
 * @returns {import('node:http').Server} The supplied carrier or a new HTTP server.
 */
export function createAccountServer({store,departureKeys,connectors,runtime={},workspaceMode='cloud',desktopRelayOptions={},workbenchOptions={},desktopLoginOptions={},feishuLoginOptions={},workbenchClients,feishuOnlyLogin=false,keepPasswordLogin=false,selfRegistration=true,feishuOrgSync,modelConfig,globalModels,flashRouting,modelCatalog='selected',modelForward,embedHttp,kbAssetsHttp,modelUsage,usageLedger,sessionArchives,studioRuntime,studioUsage,productionFees,productionFeeReadRatePerMinute=120,nativeJubianAdmission,nativeJubianApprovals,nativeJubianMaxRequestBytes=262144,nativeJubianRequestRatePerMinute=120,archiveAdmissionOptions={},httpServer,modelKeyPoolPolicy=resolveModelKeyPoolPolicy(),modelKeyPool,feedback,adminAccess,adminHosts={},publicOrigin='https://muse.aigc-pipeline.cn',consolePages,modelAvailability,modelFallback,logoPath,kb,asr,asrStorage,asrRequestRatePerMinute=60,activityRequestRatePerMinute=120,desktopRefusedRatePerMinute=120,publicModelIds=PUBLIC_MODEL_IDS,publicModelRoles=new Map(),voiceSlots,webSearchOptions={},genRelay,credit,creditHttp,videoProjectsHttp,now=Date.now,sessionTtlMs=DEFAULT_SESSION_TTL_MS,sessionStore=createMemorySessionStore({now}),devOnlyAdmin=process.env.MUSE_DEV_ONLY_ADMIN==='true',environment=process.env.MUSE_ENVIRONMENT||(devOnlyAdmin?'development':'production'),maintenanceFile=process.env.MUSE_MAINTENANCE_FILE,cookieName=process.env.MUSE_COOKIE_NAME||'__Host-muse'}){
 if(httpServer&&(httpServer.listenerCount('request')!==0||httpServer.listenerCount('upgrade')!==0))throw Error('Account HTTP carrier must have no request or upgrade handlers');
 if(!Number.isSafeInteger(nativeJubianRequestRatePerMinute)||nativeJubianRequestRatePerMinute<1||nativeJubianRequestRatePerMinute>10000)throw Error('Invalid native Jubian metadata rate');
 if(!Number.isSafeInteger(productionFeeReadRatePerMinute)||productionFeeReadRatePerMinute<1||productionFeeReadRatePerMinute>10000)throw Error('Invalid production fee metadata rate');
 const nativeJubianHttp=createNativeJubianHttp({admission:nativeJubianAdmission,fees:nativeJubianApprovals,maxRequestBytes:nativeJubianMaxRequestBytes});
 const administrators=createAdministrators({store,adminAccess,feishuAppId:feishuLoginOptions.config?.appType==='custom'?feishuLoginOptions.config.appId:undefined,organization:feishuOrgSync,now,enabled:process.env.MUSE_ADMINISTRATOR_ROLES!=='off'});
 if(typeof feishuOnlyLogin!=='boolean')throw Error('Invalid Feishu-only login policy');
 if(feishuOnlyLogin&&!feishuLoginOptions.config)throw Error('Feishu-only login requires configured Feishu login');
 if(feishuOnlyLogin&&keepPasswordLogin)throw Error('Feishu-only login refuses the password form that MUSE_FEISHU_KEEP_PASSWORD_LOGIN=on keeps');

 if(!Number.isSafeInteger(activityRequestRatePerMinute)||activityRequestRatePerMinute<1||activityRequestRatePerMinute>10000)throw Error('Invalid activity request rate');
 if(!Number.isSafeInteger(desktopRefusedRatePerMinute)||desktopRefusedRatePerMinute<1||desktopRefusedRatePerMinute>10000)throw Error('Invalid refused desktop handshake rate');
 if(!['cloud','desktop'].includes(workspaceMode))throw Error('Invalid workspace mode');
 if(!['development','production'].includes(environment))throw Error('Invalid environment');
 if(!/^__Host-[A-Za-z0-9_-]+$/.test(cookieName))throw Error('Invalid secure session cookie name');
 if(!Number.isSafeInteger(sessionTtlMs)||sessionTtlMs<=0)throw Error('Invalid session TTL');
 if(!Number.isSafeInteger(asrRequestRatePerMinute)||asrRequestRatePerMinute<=0)throw Error('Invalid ASR request rate');
  function authorizeKbToken(token){const grant=kbAccessTokens.get(token);if(!grant)return null;const active=sessionStore.get(grant.sessionToken),account=active&&store.get(active.id);if(!active||active.trialOnly||!account||account.disabled||account.revision!==active.revision||active.id!==grant.accountId||active.expiry<=now()||grant.expiry<=now()){kbAccessTokens.delete(token);return null;}return {account,mode:'account'};}
  const kbEndpoint=kb?.vaultRoot&&typeof kb.secret==='string'&&kb.secret.length>=32?createKbMcp({vaultRoot:kb.vaultRoot,personalRoot:kb.personalRoot,accounts:store,secret:kb.secret,documentGrants:kb.documentGrants,portfolioReaders:kb.portfolioReaders,authorize:authorizeKbToken,embedder:kb.embedder,vectors:kb.vectors,semanticWeight:kb.semanticWeight,semanticFloor:kb.semanticFloor,onWarn:message=>console.error('[muse-kb]',message)}):null;
 // The MCP door (gen-mcp.mjs) and the sign-in an agent reaches it by (agent-oauth.mjs): closed until `openAgentDoor` is given the connection store.
 let genMcp=null,agentOAuth=null,novelControls=null;
 // What a signed-in person asks about their own connected agents (agent-connections.mjs): there only while the door is.
 let agentConnections=null;
 async function maintenance(){if(!maintenanceFile)return false;try{await access(maintenanceFile);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
 function workspaceMutation(path){return /^\/api\/workspace[./](create|delete|rename|update|change|insertBefore)(?:\/|$)/.test(decodeURIComponent(path));}
 function validLogin(s,trialOnly=false){
  const current=sessionStore.get(s.token),account=current&&store.get(current.id);
  return !!current&&!!current.trialOnly===trialOnly&&current.id===s.id&&current.expiry>now()&&!!account&&!account.disabled&&account.revision===current.revision;
 }
 const webSearch=createWebSearch({...webSearchOptions,credit,globalModels,now,validSession:s=>validLogin(s)});
 const validTrialSession=s=>validLogin(s,true);
 const desktopModels=createDesktopModels({credit,validSession:validTrialSession,globalModels,flashRouting,modelCatalog,publicModelIds,publicModelRoles,modelConfig,forward:modelForward,now,keyPoolPolicy:modelKeyPoolPolicy,keyPool:modelKeyPool,modelUsage,usageLedger,availability:modelAvailability,fallback:modelFallback});
 const archiveAdmission=createAccountDataAdmission(archiveAdmissionOptions);

 publicOrigin=new URL(publicOrigin).origin;const rates=new Map(),connections=new Map(),cookies=new Map(),httpStreams=new Map(),kbAccessTokens=new Map(),activeTokens=new Map(),accountRevocations=new Map();
 let desktopRelay,admissionStopped=false;
 function disconnect(token){desktopRelay?.revoke(token);desktopModels.revoke(token);webSearch.revoke(token);activeTokens.delete(token);for(const [key,grant] of kbAccessTokens)if(grant.sessionToken===token)kbAccessTokens.delete(key);adminAccess?.revoke(token);for(const socket of connections.get(token)||[])socket.destroy();connections.delete(token);for(const stream of httpStreams.get(token)||[])stream.destroy();httpStreams.delete(token);}
 async function revoke(token,reason){disconnect(token);await sessionStore.revoke(token,reason);}
 function sessionWriteFailed(){console.error('[muse-accounts] Session revocation persistence failed');}
 function revokeSoon(token,reason){void revoke(token,reason).catch(sessionWriteFailed);}
 // A login lasts sessionTtlMs from its last use. A use renews it once the remaining time has dropped by a renewal step
 // (a thirtieth of the lifetime, at least a minute), so a busy session writes the session file at most once per step.
 const renewStepMs=Math.max(60_000,Math.floor(sessionTtlMs/30));
 function renew(token){const current=sessionStore.get(token);if(!current)return;const expiry=now()+sessionTtlMs;if(expiry-current.expiry<renewStepMs)return;
  sessionStore.extend(token,expiry).catch(error=>{void error;console.error('[muse-accounts] Session renewal persistence failed');});}
 const latestExpiry=token=>sessionStore.get(token)?.expiry;
 function touchAccount(id){try{Promise.resolve(runtime.touch?.(id)).catch(()=>{});}catch{}}
 const changed=id=>{for(const [token,accountId] of activeTokens)if(accountId===id)disconnect(token);cookies.delete(id);const account=store.get(id),pending=sessionStore.revokeAccount(id,!account?'account_missing':account.disabled?'account_disabled':'session_revoked');pending.catch(sessionWriteFailed);accountRevocations.set(id,pending);};store.on('change',changed);
 // Why session() refused a request, kept with the request: `reason` for logRefused, `code` for the 401 body's `error.reason`.
 const refusals=new WeakMap(),refusedClients=new Map();
 // One line per refused client (token fingerprint, else address) per hour and at most 1000 clients an hour, so a client polling with a dead sign-in can be found.
 function logRefused(req,path,why='unknown'){
  const time=now();for(const [key,at] of refusedClients)if(time-at>=3_600_000)refusedClients.delete(key);
  const {token,reason=why}=refusals.get(req)??{},printable=(value,max)=>String(value??'-').replace(/[^\x20-\x7e]/g,'?').slice(0,max);
  const client=token?createHash('sha256').update(token).digest('hex').slice(0,10):null,from=printable(req.headers['x-real-ip']||req.socket.remoteAddress,64),key=client??'address '+from;
  if(refusedClients.has(key)||refusedClients.size>=1000)return;
  refusedClients.set(key,time);
  console.error(`[muse-accounts] refused ${printable(path,80)} (${reason}) for ${client?'client '+client:'a client without a sign-in'} from ${from}, agent "${printable(req.headers['user-agent'],120)}"; next line for this client in an hour at most`);
 }
 const bearerOf=req=>req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1];
 const cookieOf=req=>req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);
 // Consent handlers run before the general session gate. Both native transports refer to authenticated logins.
 const trialLogin=s=>s.trialOnly===true||credit?.trialSpend?.managed(s);
 function restricted(req){
  const cookie=cookieOf(req),bearer=bearerOf(req);
  for(const token of [cookie,bearer]){
   if(!token)continue;
   const current=sessionStore.get(token);
   if(current&&trialLogin({token,...current}))return true;
  }
  return false;
 }
 function trialPath(req,mount,path){
  const cookie=cookieOf(req),bearer=bearerOf(req);
  return !mount&&!(cookie&&bearer&&cookie!==bearer)&&trialRouteAllowed(req,path,workspaceMode);
 }
 // Reject unused consents that point to a login now restricted to a trial.
 const consentSessions={
  issue:options=>sessionStore.issue(options),
  revoke:(token,reason)=>sessionStore.revoke(token,reason),
  get(token){
   const current=sessionStore.get(token);
   return current&&trialLogin({token,...current})?undefined:current;
  },
 };
 function authorizingSession(req){
  const current=session(req);
  return current&&trialLogin(current)?null:current;
 }
 const rejectTrial=res=>reply(res,402,JSON.stringify({error:trialError('route')}),{'content-type':'application/json','cache-control':'no-store'});
 function session(req){const token=((req.url?.split('?')[0]==='/studio'||req.url?.startsWith('/studio/')||req.url?.startsWith('/api/desktop-models/')||req.url?.startsWith('/api/jubian/voice-slots')||req.url?.startsWith('/api/muse/')||req.url?.startsWith('/api/admin/usage')||req.url?.startsWith('/api/admin/accounts')||req.url?.startsWith('/api/admin/studio-usage'))?bearerOf(req):undefined)??cookieOf(req);const s=sessionStore.get(token),a=s&&store.get(s.id);if(s&&a&&!a.disabled&&a.revision===s.revision&&(!devOnlyAdmin||a.admin)){activeTokens.set(token,s.id);renew(token);return {token,...s,account:a};}
  const code=!token?'no_token':!s?sessionStore.ended(token)??'no_session':!a?'account_missing':a.disabled?'account_disabled':a.revision!==s.revision?'session_revoked':'not_admin';
  if(token)revokeSoon(token,code);refusals.set(req,{token,code,reason:!token?'no sign-in':!s?'unknown or expired sign-in':!a?'account missing':a.disabled?'account disabled':a.revision!==s.revision?'sign-in ended by an account change':'not an administrator'});return null;}
 function originOK(req,required=false){return req.headers.origin?req.headers.origin===publicOrigin:!required&&req.headers['sec-fetch-site']!=='cross-site';}
 desktopRelay=createDesktopRelay({...desktopRelayOptions,store,publicOrigin,now,sessionExpiry:s=>latestExpiry(s.token),validSession:s=>validLogin(s)});
 const workbench=createWorkbench({store,desktopRelay,orgSnapshot:()=>feishuOrgSync?.getSnapshot(),usage:modelUsage,now,cloudDeviceId:workbenchOptions.cloudDeviceId});
 // What the account page says when the account store refuses who may change an account; undefined for any other failure.
 function accountRefusal(error){return {ADMINISTRATOR_PROTECTED:'只有主人能改管理员的账号',ACCOUNT_PROTECTED:'只有主人能改主人的账号',LAST_ADMINISTRATOR:'至少要留一个启用的管理员'}[error?.code];}
 // Disable, enable, or sign one account out on every device, and wait until its sessions are revoked and its connections
 // closed. The account store decides who may change whom and throws its coded refusal (see accountRefusal).
 async function changeAccess(actorId,id,action){
  if(action==='signout')await store.signOutEverywhere(id,{actorId});
  else{await store.setDisabled(id,action==='disable',{actorId});if(workspaceMode==='cloud'&&action==='disable')await runtime.stop?.(id);}
  await accountRevocations.get(id);
  console.log(`[muse-accounts] account ${id.slice(0,6)}: ${action} by ${actorId.slice(0,6)}`);
 }
 // The console's people page changes access through this JSON route with the viewer's own session; you cannot disable yourself.
 async function accessRoute(req,res,s){
  const json=(status,value)=>reply(res,status,JSON.stringify(value),{'content-type':'application/json; charset=utf-8'});
  if(req.method!=='POST'){json(405,{error:{code:'method_not_allowed'}});return;}
  if(!s.account.admin){json(403,{error:{code:'forbidden'}});return;}
  const f=await form(req),id=f.get('id'),action=f.get('action');
  const novel=action==='novel_off'||action==='novel_on';
  if(novel||action==='novel_summary'){
   if(!novelControls){json(404,{error:{code:'novels_disabled'}});return;}
   if(!originOK(req,true)||session(req)?.token!==s.token){json(403,{error:{code:'forbidden'}});return;}
   if(action==='novel_summary'){
    let data;
    try{data=await novelControls.summary();}
    catch(error){void error;json(503,{error:{code:'novel_unavailable'}});return;}
    if(session(req)?.token!==s.token){json(403,{error:{code:'forbidden'}});return;}
    json(200,{version:1,...data});return;
   }
  }
  if(!validId(id)||!store.get(id)||(!novel&&!['disable','enable','signout'].includes(action))||(action!=='signout'&&id===s.id)){json(400,{error:{code:'invalid_request'}});return;}
  try{
   if(novel){
    store.checkManagedAccess(s.id,id);
    try{await novelControls.set(id,action==='novel_on');}
    catch(error){void error;json(503,{error:{code:'novel_unavailable'}});return;}
    json(200,{version:1,id,action,allowed:action==='novel_on'});return;
   }
   await changeAccess(s.id,id,action);
  }
  catch(error){const code={ADMINISTRATOR_REQUIRED:'forbidden',ADMINISTRATOR_PROTECTED:'administrator_protected',ACCOUNT_PROTECTED:'account_protected',LAST_ADMINISTRATOR:'last_administrator'}[error?.code];
   if(!code)console.error('[muse-accounts] Account access change failed');json(code?403:500,{error:{code:code??'failed'}});return;}
  json(200,{version:1,id,action,disabled:store.get(id)?.disabled===true});
 }
 function reply(res,status,text='',extra={}){res.writeHead(status,{'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',...extra});res.end(text);}
 // Same-origin form navigation retains Origin for the CSRF check.
 function html(res,status,text,{feishuForm=false,accountData=false}={}){const formAction=feishuForm&&feishuLoginOptions.config?"'self' https://accounts.feishu.cn":"'self'";reply(res,status,text,{'referrer-policy':'same-origin','content-type':'text/html; charset=utf-8','content-security-policy':`default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; ${accountData?"script-src 'self'; connect-src 'self'; ":''}form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`});}
 function appendAccountData(document,admin){if(!document.includes('</main>'))throw Error('Account document has no main region');return document.replace('</main>',renderAccountData({admin,escape})+'</main>');}
 function accountDataPage(admin){return (title,body,...options)=>page(title,body+renderAccountData({admin,escape}),...options);}

 function rate(req,type,limit){const time=now();for(const[k,v]of rates)if(time-v.start>=60000)rates.delete(k);const key=type+':'+(req.headers['x-real-ip']||req.socket.remoteAddress);if(!rates.has(key)&&rates.size>=10000)return false;const entry=rates.get(key)||{start:time,count:0};rates.set(key,entry);return ++entry.count<=limit;}
 async function form(req,maxBytes=8192){let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>maxBytes){const e=Error('请求内容过大');e.status=413;throw e;}chunks.push(chunk);}return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));}
 async function newSession(res,a,location='/'){
  const token=await sessionStore.issue({id:a.id,revision:a.revision,expiry:now()+sessionTtlMs});
  try{
   const loginValid=()=>{const current=store.get(a.id),issued=sessionStore.get(token);return !res.destroyed&&!!current&&!current.disabled&&current.revision===a.revision&&!!issued&&issued.id===a.id&&issued.revision===a.revision;};
   await store.recordLogin(a.id,{at:new Date(now()).toISOString(),expectedRevision:a.revision,validateLogin:loginValid});
   const current=store.get(a.id);if(!current||current.disabled||current.revision!==a.revision)throw Error('Account authorization changed');
   activeTokens.set(token,a.id);for(const active of activeTokens.keys())if(!sessionStore.get(active))disconnect(active);
   reply(res,303,'',{location,'set-cookie':`${cookieName}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${SESSION_COOKIE_MAX_AGE_S}`});
  }catch(error){await revoke(token);throw error;}
 }
 async function backend(id){if(!validId(id)&&!adminHosts[id])throw Error('Invalid account');const config=adminHosts[id]||await runtime.ensure(id);const target=new URL(config.upstream);if(target.protocol!=='http:'||target.hostname!=='127.0.0.1'||target.username||target.password)throw Error('Invalid backend');const url=(await readFile(config.bootstrapPath,'utf8')).trim();if(new URL(url).origin!==target.origin)throw Error('Invalid bootstrap');let cached=cookies.get(id);if(!cached||cached.url!==url){const promise=(async()=>{const r=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(10000)});const c=r.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');if(r.status>=400||!c)throw Error('Bootstrap failed');return c;})();cached={url,promise};cookies.set(id,cached);promise.catch(()=>{if(cookies.get(id)===cached)cookies.delete(id);});while(cookies.size>1000)cookies.delete(cookies.keys().next().value);}return {target,cookie:await cached.promise};}
 function scope(req,s){const value=new URL(req.url,publicOrigin).searchParams.get('muse_admin');if(value===null)return null;if(!adminAccess)throw Object.assign(Error('管理员完整版未开启'),{status:403});return {...adminAccess.resolve(s.account,s.token,value),token:value};}
 function cleanUrl(req){return req.url.replace(/([?&])muse_admin=[a-f0-9]{64}(?=&|$)/g,(_m,sep)=>sep==='?'?'?':'').replace('?&','?').replace(/\?$/,'');}
 function scopeValid(req,s){try{const current=session(req);if(!current||current.token!==s.token||current.trialOnly)return false;scope(req,current);return true;}catch{return false;}}
 function headers(req,backend){const h={...req.headers};for(const k of Object.keys(h))if(['cookie','authorization','host','forwarded','x-real-ip'].includes(k)||k.startsWith('x-forwarded-')||k.startsWith('x-muse-')||k==='x-account-id')delete h[k];h.host=backend.target.host;h.cookie=backend.cookie;if(h.origin)h.origin=backend.target.origin;return h;}
 function fetchHeaders(req,b){const h=headers(req,b);for(const k of ['connection','upgrade','keep-alive','transfer-encoding','te','trailer','proxy-authorization','proxy-authenticate','content-length'])delete h[k];return h;}
 function responseHeaders(h,target){const result={...h};delete result['set-cookie'];if(result.location){const u=new URL(result.location,target);if(u.origin===target.origin)result.location=u.pathname+u.search+u.hash;}return result;}
 const renderLoginPage=(register,continuation,consent)=>loginPage(register,continuation,!!feishuLoginOptions.config,feishuLoginOptions.config?.appType,consent,{selfRegistration,devOnlyAdmin,keepPasswordLogin});
 const desktopLogin=createDesktopLogin({...desktopLoginOptions,publicOrigin,store,sessionStore:consentSessions,sessionTtlMs,cookieName,session:authorizingSession,originOK,rate,form,reply,html,page,loginPage:renderLoginPage,escape,feishuEnabled:!!feishuLoginOptions.config,feeIssuers:productionFees,now});
 const feishuLogin=createFeishuLogin({...feishuLoginOptions,publicOrigin,environment,store,session:authorizingSession,sessionStore:consentSessions,sessionTtlMs,cookieName,originOK,rate,form,reply,page,returnPath:id=>agentOAuth?.returnPath(id)??desktopLogin.returnPath(id),desktopConsent:desktopLogin,now,allowAccount:account=>!devOnlyAdmin||account.admin});
 const workbenchLogin=createWorkbenchLogin({clients:workbenchClients,publicOrigin,session:authorizingSession,sessionStore:consentSessions,store,now,rate,form,reply,page,escape,cookieName});
 const server=httpServer??http.createServer();
 const desktopKnowledge=createDesktopKnowledgeMcp({
  accounts:store,sessionStore,trialLogin,devOnlyAdmin,publicOrigin,now,rate,reply,
  enabled:()=>!!genMcp&&!admissionStopped&&server.listening,
 });
 server.on('request',async(req,res)=>{try{
  if(!req.url.startsWith('/')||req.url.startsWith('//')){reply(res,400);return;}
  const mount=workspaceMode==='desktop'?desktopRoute(req.url):null,path=new URL(mount?.path??req.url,'http://localhost').pathname;
  // Retired market paths must stop here, including on hosts with historical proxy settings.
  if(retiredMarketPath(path)){
   req.resume();reply(res,404,JSON.stringify({error:'market-disabled'}),{'content-type':'application/json'});return;
  }
  if(!mount&&path==='/auth/feishu/departure'){if(admissionStopped){reply(res,503);return;}await departureEvent(req,res,{config:feishuLoginOptions.config,store,keys:departureKeys,clock:now});return;}
  if(!mount&&path===DESKTOP_KNOWLEDGE_PATH){await desktopKnowledge.handle(req,res);return;}
  if(restricted(req)&&!trialPath(req,mount,path)){rejectTrial(res);return;}
  if(!mount&&await workbenchLogin(req,res,path))return;
  // Bot task proposals and the production board were retired (owner 12-07). An old client still calling them gets an answer that says so.
  if(!mount&&(path.startsWith('/api/bot-team/')||path==='/api/production'||path.startsWith('/api/production/'))){reply(res,410,JSON.stringify({ok:false,error:'Bot task proposals and the production board were retired'}),{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});return;}
  if(await feishuLogin.handle(req,res,path))return;
  if(await desktopLogin.handle(req,res,path))return;
  // An agent's sign-in to the MCP door: its discovery documents, registration, the allow page and the credential exchange.
  if(!mount&&agentOAuth&&await agentOAuth.handle(req,res,path))return;
  if(asrStorage&&await asrStorage.handle(req,res))return;
  // The formal Muse spider for the site header, a byte copy of apps/web/public/muse-med-logo.png.
  if(path==='/assets/muse-logo.png'&&['GET','HEAD'].includes(req.method)){const content=await readFile(new URL('./assets/muse-logo.png',import.meta.url));reply(res,200,req.method==='HEAD'?'':content,{'content-type':'image/png','content-length':String(content.byteLength),'cache-control':'public, max-age=86400'});return;}
  if(['/assets/admin-accounts.css','/assets/site-shell.css'].includes(path)){
   if(!['GET','HEAD'].includes(req.method)){reply(res,405,'',{allow:'GET, HEAD'});return;}
   const content=await readFile(new URL(path.endsWith('site-shell.css')?'./site-shell.css':'./admin-accounts.css',import.meta.url));
   reply(res,200,req.method==='HEAD'?'':content,{'content-type':'text/css; charset=utf-8','content-length':String(content.byteLength),'cache-control':'no-cache'});return;
  }
  if(path==='/register'&&devOnlyAdmin){reply(res,403,'开发环境仅供管理员使用');return;}
  if(path==='/register'&&!selfRegistration){reply(res,403,'不开放自助注册，请使用飞书登录或联系管理员');return;}
  if(['/login','/register'].includes(path)&&req.method==='GET'){const requested=new URL(req.url,publicOrigin).searchParams.get('desktop_login'),continuation=desktopLogin.returnPath(requested)==='/'?undefined:requested;let content=renderLoginPage(path==='/register',continuation);if(environment==='development')content=content.replace('<h1>MUSE</h1>','<h1>MUSE</h1><div class="eyebrow">开发验证环境</div>');html(res,200,content);return;}
  if(['/spider.png','/favicon.ico'].includes(path)&&req.method==='GET'){if(logoPath)reply(res,200,await readFile(logoPath),{'content-type':'image/png'});else reply(res,204);return;}
  if(['/login','/register'].includes(path)&&req.method==='POST'){
   if(!originOK(req,true)){reply(res,403);return;}if(!rate(req,path,path==='/login'?10:5)){reply(res,429,'请稍后再试',{'retry-after':'60'});return;}
   if(feishuOnlyLogin){reply(res,409,JSON.stringify({error:'请更新 Muse 并使用飞书登录',error_code:'feishu_login_required'}),{'content-type':'application/json; charset=utf-8'});return;}
   const f=await form(req);let a;if(path==='/register'){try{a=await store.create(f.get('username'),f.get('password'));}catch(e){html(res,400,page('注册失败',`<p>${escape(e.message)}</p><a href="/register?desktop_login=${encodeURIComponent(f.get('desktop_login')||'')}">返回注册</a>`,true));return;}}else a=await store.authenticate(f.get('username'),f.get('password'));
   if(!a||devOnlyAdmin&&!a.admin){html(res,401,page('登录失败',`<p>用户名或密码不正确，或账号不可用。</p><a href="/login?desktop_login=${encodeURIComponent(f.get('desktop_login')||'')}">返回登录</a>`,true));return;}await newSession(res,a,desktopLogin.returnPath(f.get('desktop_login')));return;
  }
  // Machine entry point for the knowledge base's meaning search (embed-http.mjs): the service token is its only gate, so it too is
  // answered before the browser session gate.
  if(embedHttp&&path===embedHttp.path){
   if(!rate(req,'embed',3000)){reply(res,429,JSON.stringify({error:'rate_limited'}),{'content-type':'application/json','retry-after':'60'});return;}
   await embedHttp.handle(req,res);return;
  }
  // Machine entry point for the knowledge base's own copy of a picture (kb-assets-http.mjs), gated by its service token alone.
  if(kbAssetsHttp&&path.startsWith(kbAssetsHttp.prefix)){
   if(!rate(req,'kb-assets',3000)){reply(res,429,JSON.stringify({error:'rate_limited'}),{'content-type':'application/json','retry-after':'60'});return;}
   await kbAssetsHttp.handle(req,res);return;
  }
  // Machine entry point for the cloud knowledge base. It must be answered before
  // the browser session gate: a local agent has a bearer token, not a cookie.
  if(path==='/api/kb/mcp'){
   if(!kbEndpoint){reply(res,503,JSON.stringify({error:'云端知识库未配置'}),{'content-type':'application/json'});return;}
   if(!rate(req,'kb',300)){reply(res,429,JSON.stringify({error:'请求过于频繁，请稍后再试'}),{'content-type':'application/json','retry-after':'60'});return;}
   const chunks=[];let size=0,tooLarge=false;
   for await(const chunk of req){size+=chunk.length;if(size>2*1024*1024+1){tooLarge=true;break;}chunks.push(chunk);}
   const result=tooLarge?{status:413,headers:{'content-type':'application/json'},body:null}:await kbEndpoint({method:req.method,headers:req.headers,body:Buffer.concat(chunks).toString('utf8')});
   reply(res,result.status,result.body??'',result.headers);
   return;
  }
  // Machine entry point for generation over MCP (gen-mcp.mjs). Like the knowledge base's it is answered before the session gate:
  // an agent presents the credential its sign-in issued (agent-access.mjs), which is not a session and is never looked up as one.
  if(!mount&&path==='/api/muse/mcp'){
   if(!genMcp){reply(res,503,JSON.stringify({code:'mcp_not_configured',reason:'这个环境还没有开 MCP 的门'}),{'content-type':'application/json; charset=utf-8'});return;}
   if(!rate(req,'mcp',300)){reply(res,429,JSON.stringify({code:'rate_limited',reason:'请稍后再试'}),{'content-type':'application/json; charset=utf-8','retry-after':'60'});return;}
   const chunks=[];let size=0,tooLarge=false;
   for await(const chunk of req){size+=chunk.length;if(size>MCP_MAX_BODY){tooLarge=true;break;}chunks.push(chunk);}
   const prepared=await genMcp({method:req.method,headers:req.headers,body:tooLarge?null:Buffer.concat(chunks).toString('utf8')});
   const result=prepared.beforeReply?.()??prepared;
   reply(res,result.status,result.body??'',result.headers);
   return;
  }
  const s=session(req);if(!s){if(path.startsWith('/api/muse/gen/')||path.startsWith('/api/muse/video-projects/')){reply(res,401,JSON.stringify({code:'account_session_expired',reason:'登录已失效，请重新登录'}),{'content-type':'application/json; charset=utf-8'});return;}if(path==='/studio'||path.startsWith('/studio/')||path.startsWith('/api/muse/')||path==='/api/admin/usage'||path==='/api/admin/accounts'||path==='/api/admin/studio-usage'){reply(res,401,JSON.stringify({error:{code:'account_session_expired',reason:refusals.get(req).code}}),{'content-type':'application/json','cache-control':'no-store'});return;}if(path==='/api/web/search'||path==='/api/muse.activity'||path==='/api/workbench'||path==='/api/admin/model-usage'||path.startsWith('/api/jubian/voice-slots')){reply(res,401,JSON.stringify({error:'Please sign in to Muse',error_code:'account_session_expired'}),{'content-type':'application/json'});}else if(path.startsWith('/api/desktop-models/')){logRefused(req,path);reply(res,401,JSON.stringify({error:{message:'请先登录 Muse'}}),{'content-type':'application/json',[AUTH_MARK]:AUTH_SESSION});}else reply(res,303,'',{location:'/login'});return;}if(!originOK(req,!['GET','HEAD','OPTIONS'].includes(req.method))){reply(res,403);return;}if(workspaceMode==='cloud')touchAccount(s.id);
  // A trusted controller may have bound this login while an earlier async handler was running.
  if(trialLogin(s)&&!trialPath(req,mount,path)){rejectTrial(res);return;}
  if(!mount&&(path==='/api/muse/credit'||path.startsWith('/api/muse/credit/'))){
   if(!creditHttp){reply(res,503,JSON.stringify({code:'credit_not_configured',reason:'额度服务还没配置好'}),{'content-type':'application/json; charset=utf-8'});return;}
   if(req.method==='POST'&&!rate(req,'credit-transfer:'+s.id,60)){reply(res,429,JSON.stringify({code:'rate_limited',reason:'请稍后再试'}),{'content-type':'application/json; charset=utf-8','retry-after':'60'});return;}
   await creditHttp.handle(req,res,{path,session:s});return;
  }
  if(!mount&&(path===CONNECTIONS_PATH||path.startsWith(CONNECTIONS_PATH+'/'))){
   if(!agentConnections){reply(res,503,JSON.stringify({code:'mcp_not_configured',reason:'这个环境还没有开 MCP 的门'}),{'content-type':'application/json; charset=utf-8'});return;}
   agentConnections.handle(req,res,{path,session:s});return;
  }
  if(!mount&&path.startsWith('/api/muse/video-projects/')){
   if(!videoProjectsHttp){reply(res,503,JSON.stringify({code:'video_projects_not_configured',reason:'视频项目服务还没配置好'}),{'content-type':'application/json; charset=utf-8'});return;}
   if(req.method!=='GET'&&!rate(req,'video-projects:'+s.id,600)){reply(res,429,JSON.stringify({code:'rate_limited',reason:'请稍后再试'}),{'content-type':'application/json; charset=utf-8','retry-after':'60'});return;}
   await videoProjectsHttp.handle(req,res,{path,session:s});return;
  }
  if(!mount&&path.startsWith('/api/muse/gen/')){
   if(!genRelay){reply(res,503,JSON.stringify({code:'gen_not_configured',reason:'生成服务还没配置好'}),{'content-type':'application/json; charset=utf-8'});return;}
   await genRelay.handle(req,res,{path,session:s,currentSession:()=>session(req)});return;
  }
  if(!mount&&(path==='/api/muse/native-jubian'||path.startsWith('/api/muse/native-jubian/'))){
   if(admissionStopped){reply(res,503,JSON.stringify({code:'native_jubian_draining'}),{'content-type':'application/json; charset=utf-8'});return;}
   if(await nativeJubianHttp.route(req,res,{path,session:s,currentSession:()=>session(req),publicOrigin,rate:()=>rate(req,'native-jubian:'+s.id,nativeJubianRequestRatePerMinute)}))return;
  }
  if(!mount&&await productionFeeRoute(req,res,{path,session:s,fees:productionFees,reply,rate:()=>rate(req,'production-fee:'+s.id,productionFeeReadRatePerMinute)}))return;
  if(!mount&&await connectorRoute(req,res,{path,session:s,currentSession:()=>session(req),connectors}))return;
  if(!mount&&await administrators.route(req,res,{path,session:s,currentSession:()=>session(req),rate:()=>rate(req,'administrators:'+s.id,20)}))return;
  if(!mount&&(path==='/studio'||path.startsWith('/studio/'))){
   const controller=new AbortController(),stream={destroy:()=>controller.abort()};
   if(!httpStreams.has(s.token))httpStreams.set(s.token,new Set());httpStreams.get(s.token).add(stream);
   const cancelExpiry=scheduleSessionExpiry(s.expiry,()=>controller.abort(),{now,current:()=>latestExpiry(s.token)});
   try{await studioRoute(req,res,{runtime:studioRuntime,session:s,isAuthorized:()=>{const current=session(req);return current?.token===s.token&&current.id===s.id;},publicOrigin,signal:controller.signal});}
   finally{cancelExpiry();controller.abort();const active=httpStreams.get(s.token);active?.delete(stream);if(active?.size===0)httpStreams.delete(s.token);}
   return;
  }
  if(!mount&&await studioUsageRoute(req,res,{path,session:s,currentSession:()=>session(req),store,reader:studioUsage,publicOrigin}))return;
  if(!mount&&path==='/api/muse/profile'){
   if(req.method!=='GET'){reply(res,405,'',{allow:'GET'});return;}
   if(new URL(req.url,publicOrigin).search){reply(res,400);return;}
   const profile=accountProfile(s.account,{organizationSnapshot:feishuOrgSync?.getSnapshot()});
   if(session(req)?.token!==s.token){reply(res,401);return;}
   reply(res,200,JSON.stringify(profile),{'content-type':'application/json; charset=utf-8'});return;
  }
  if(!mount&&path==='/api/admin/accounts/access'){await accessRoute(req,res,s);return;}
  if(!mount&&await accountDataRoute(req,res,{path,publicOrigin,session:s,currentSession:()=>session(req),usageLedger,sessionArchives,store,admission:archiveAdmission}))return;
  if(['/account-data-client.js','/account-data.css'].includes(path)&&req.method==='GET'){reply(res,200,await readFile(new URL('.'+path,import.meta.url)),{'content-type':path.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8'});return;}
  // The organization overview page (/workbench) is retired (owner 12-07): its address leads to the console home. The JSON
  // /api/workbench stays, the console and the Muse host read accounts, departments and usage from it.
  if(!mount&&workspaceMode==='desktop'&&['/workbench','/api/workbench'].includes(path)){
   if(req.method!=='GET'){reply(res,405,'',{allow:'GET'});return;}
   if(path==='/workbench'){reply(res,303,'',{location:'/console/'});return;}
   let model;try{model=workbench.read(s,Object.fromEntries(new URL(req.url,publicOrigin).searchParams));}
   catch(error){reply(res,error.status??500,JSON.stringify({error:error.status===403?'Administrator access required':error.status===400?'Invalid workbench filters':'Workbench temporarily unavailable'}),{'content-type':'application/json; charset=utf-8'});return;}
   reply(res,200,JSON.stringify(model),{'content-type':'application/json; charset=utf-8'});
   return;
  }
  if(path==='/api/admin/model-usage'||path==='/admin/usage'){
   const answer=(status,value)=>reply(res,status,JSON.stringify(value),{'content-type':'application/json; charset=utf-8'});
   if(!s.account.admin){answer(403,{error:'Administrator access required'});return;}
   if(req.method!=='GET'){reply(res,405,'',{allow:'GET'});return;}
   if(!modelUsage){answer(503,{error:'Model usage recording is not configured'});return;}
   const params=new URL(req.url,publicOrigin).searchParams;let filters;
   try{filters=modelUsageQuery(Object.fromEntries(['from','to','accountId','provider','model'].filter(key=>params.has(key)).map(key=>[key,params.get(key)])),now());}
   catch(error){answer(400,{error:'Invalid model usage filters; use a range of 1 to 366 Beijing calendar days'});return;}
   const summary=modelUsage.summary(filters);
   const accounts=store.list().map(account=>({id:account.id,username:account.username,feishuIdentities:(account.feishuIdentities??[]).map(identity=>({name:identity.name}))}));
   if(path==='/api/admin/model-usage'){const labels=new Map(accounts.map(account=>[account.id,account]));answer(200,{...summary,users:summary.users.map(row=>({...row,username:labels.get(row.accountId)?.username??null,feishuNames:labels.get(row.accountId)?.feishuIdentities.map(identity=>identity.name)??[]}))});}
   else html(res,200,renderModelUsage({summary,accounts,escape,page:(title,body)=>page(title,body,false,{active:'usage',admin:s.account.admin,username:s.account.username})}));
   return;
  }
  if(path==='/api/web/search'){await webSearch.handle(req,res,s);return;}

  if(path==='/api/muse.activity'){
   if(req.method!=='POST'){reply(res,405,'',{allow:'POST'});return;}
   if(req.headers['content-type']?.split(';')[0].trim()!=='application/json'){reply(res,415);return;}
   if(!rate(req,'activity:'+s.id,activityRequestRatePerMinute)){reply(res,429,'',{'retry-after':'60'});return;}
   const chunks=[];let size=0;
   for await(const chunk of req){size+=chunk.length;if(size>1024){reply(res,413);return;}chunks.push(chunk);}
   let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch(_error){reply(res,400);return;}
   if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==1||value.activity!=='task-start'){reply(res,400);return;}
   const current=session(req);if(!current||current.token!==s.token){reply(res,401);return;}
   await store.recordActivity(s.id,{at:new Date(now()).toISOString()});reply(res,204);return;
  }
  if(mount){
   if(!store.desktopDevices(s.id).some(device=>device.id===mount.deviceId)){reply(res,404,'电脑不存在');return;}
   if(new URL(req.url,publicOrigin).searchParams.has('muse_admin')){reply(res,400,'请从管理员中心打开管理目标');return;}
   if(new URL(req.url,publicOrigin).pathname===mount.prefix.slice(0,-1)){if(req.method==='GET'||req.method==='HEAD')reply(res,303,'',{location:mount.prefix+new URL(req.url,publicOrigin).search});else reply(res,400);return;}
  }
  if(['/api/desktop/status','/api/desktop/devices'].includes(path)&&workspaceMode==='desktop'){if(req.method!=='GET'){reply(res,405,'',{allow:'GET'});return;}reply(res,200,JSON.stringify(path.endsWith('/devices')?{devices:desktopRelay.devices(s)}:desktopRelay.status(s,mount?.deviceId)),{'content-type':'application/json; charset=utf-8'});return;}
  if(['/desktop-offline.js','/desktop-presence.js','/desktop-picker.js'].includes(path)&&workspaceMode==='desktop'&&req.method==='GET'){reply(res,200,await readFile(new URL('.'+path,import.meta.url)),{'content-type':'text/javascript; charset=utf-8'});return;}
  if(path.startsWith('/api/desktop-models/')){await desktopModels.handle(req,res,s,path);return;}
  if(path==='/api/jubian/voice-slots'){
   const answer=(status,value)=>reply(res,status,JSON.stringify(value),{'content-type':'application/json; charset=utf-8'});
   if(!voiceSlots){answer(503,{error:'Shared voice registration is not configured',error_code:'coordination_unavailable'});return;}
   if(req.method!=='POST'){answer(405,{error:'Expected POST voice reservation request',error_code:'invalid_request'});return;}
   if(req.headers['content-type']!=='application/json'){answer(415,{error:'Expected JSON voice reservation request',error_code:'invalid_request'});return;}
   let value;
   try{const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>16384){answer(413,{error:'Voice reservation request is too large',error_code:'invalid_request'});return;}chunks.push(chunk);}value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
   catch(_error){answer(400,{error:'Unreadable voice reservation request',error_code:'invalid_request'});return;}
   try{const result=await voiceSlots.request(s.id,req.headers['x-jubian-token'],value,{isAuthorized:()=>session(req)?.token===s.token});answer(200,result);}
   catch(error){answer(error.status||503,{error:error.status?error.message:'Shared voice registration is temporarily unavailable',error_code:error.status?error.code:'coordination_unavailable'});}
   return;
  }
  if(path==='/api/kb/access'){
   if(req.method!=='POST'){reply(res,405,'',{allow:'POST'});return;}
   if(!kbEndpoint){reply(res,503,JSON.stringify({error:'云端知识库未配置'}),{'content-type':'application/json'});return;}
   if(!rate(req,'kb-access:'+s.id,30)){reply(res,429,'请求过于频繁',{'retry-after':'60'});return;}
   while(kbAccessTokens.size>=10000)kbAccessTokens.delete(kbAccessTokens.keys().next().value);
   const token=randomBytes(32).toString('base64url'),expiresAt=Math.min(s.expiry,now()+15*60_000);
   kbAccessTokens.set(token,{sessionToken:s.token,accountId:s.id,expiry:expiresAt});
   reply(res,200,JSON.stringify({url:publicOrigin+'/api/kb/mcp',token,expiresAt}),{'content-type':'application/json; charset=utf-8'});return;
  }
  if(path==='/api/admin/asr/diagnostics'){
   const answer=(status,value)=>reply(res,status,JSON.stringify(value),{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
   if(req.method!=='GET'){answer(405,{error:'Unsupported ASR diagnostics method'});return;}
   if(!s.account.admin){answer(403,{error:'Administrator access required'});return;}
   if(!adminAccess||!adminAccess.elevated(s.account,s.token)){answer(403,{error:'Elevated administrator access required'});return;}
   if(!asr){answer(503,{error:'Muse cloud transcription is not configured on this server'});return;}
   if(!rate(req,'asr-diagnostics:'+s.id,12)){answer(429,{error:'ASR diagnostics request rate exceeded'});return;}
   await adminAccess.record(s.account,'GET /api/admin/asr/diagnostics','server');
   if(res.destroyed)return;
   const current=session(req);
   if(!current||current.token!==s.token||!current.account.admin||!adminAccess.elevated(current.account,current.token)){answer(403,{error:'Elevated administrator access required'});return;}
   answer(200,asr.diagnostics());return;
  }
  // The transcription services a client may pick with `x-muse-asr-service`, with the list price the ledger charges per audio hour.
  if(path==='/api/asr/services'){
   const answer=(status,value)=>reply(res,status,JSON.stringify(value),{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
   if(req.method!=='GET'){answer(405,{error:'Unsupported ASR method or path'});return;}
   if(!asr){answer(503,{error:'Muse cloud transcription is not configured on this server'});return;}
   answer(200,asr.services());return;
  }
  if(path==='/api/asr/jobs'||path.startsWith('/api/asr/jobs/')){
   const answer=(status,value,retryAfter)=>reply(res,status,JSON.stringify(value),{'content-type':'application/json; charset=utf-8',...retryAfter?{'retry-after':String(retryAfter)}:{}});
   if(!asr){answer(503,{error:'Muse cloud transcription is not configured on this server'});return;}
   if(!rate(req,'asr:'+s.id,asrRequestRatePerMinute)){answer(429,{error:'Cloud transcription request rate exceeded',error_code:'request_rate',retry_after:60},60);return;}
   try{
    if(path==='/api/asr/jobs'&&req.method==='POST'){
     if(admissionStopped){req.resume();answer(503,{error:'Cloud transcription is draining',error_code:'server_draining',retry_after:2},2);return;}
     if(!['audio/mpeg','audio/wav'].includes(req.headers['content-type'])){answer(415,{error:'Expected MP3 or PCM WAV audio'});return;}
     // The money ledger refuses a new transcription when nothing is left; the finished job is charged by its verified length.
     const refused=credit?.check(s.id);
     if(refused){req.resume();answer(402,{error:refused.reason,error_code:'quota_exhausted',quota_kind:refused.quota_kind,left_fen:refused.left_fen,...refused.lead_name?{lead_name:refused.lead_name}:{}});return;}
     const job=await asr.submit(s.id,req.headers['idempotency-key'],req.headers['x-audio-sha256'],req.headers['x-audio-language'],req,req.headers['x-muse-asr-purpose'],req.headers['x-muse-asr-service'],req.headers['x-muse-session']);
     answer(202,job);return;
    }
    const match=/^\/api\/asr\/jobs\/([0-9a-f-]{36})$/i.exec(path);
    if(match&&req.method==='GET'){answer(200,await asr.get(s.id,match[1]));return;}
    answer(405,{error:'Unsupported ASR method or path'});return;
   }catch(error){
    const code=['queue_full','upload_busy','daily_quota','provider_rate','invalid_request','idempotency_conflict'].includes(error.code)?error.code:undefined;
    const retryAfter=Number.isSafeInteger(error.retryAfter)&&error.retryAfter>0?error.retryAfter:undefined;
    answer(error.status||503,{error:error.status?error.message:'Cloud transcription is temporarily unavailable; retry the same job ID',...code?{error_code:code}:{},...retryAfter?{retry_after:retryAfter}:{},...code==='daily_quota'&&error.quota?{quota:error.quota}:{}},
     // A used-up day is not a wait to sit out: its seconds are in the body only, with no Retry-After header for a client to act on.
     code==='daily_quota'?undefined:retryAfter);return;
   }
  }
  let context;try{context=scope(req,s);}catch(error){reply(res,error.status||403,'管理授权已失效，请返回管理员中心重新验证。');return;}
  const targetId=context?.target.id||s.id;
  // An administrator lands in their own workroom; machine and account contexts are
  // entered deliberately from the administrator center.
  if(context&&validId(targetId)&&!store.get(targetId)){reply(res,404,'账户不存在');return;}
  if(path==='/admin/context-client.js'&&req.method==='GET'){if(!s.account.admin){reply(res,403);return;}reply(res,200,await readFile(new URL('./admin-context-client.js',import.meta.url)),{'content-type':'text/javascript; charset=utf-8'});return;}
  if(path==='/admin/control'||path.startsWith('/admin/control/')){
   if(!s.account.admin){reply(res,403);return;}if(!adminAccess){reply(res,503,'管理员完整版尚未配置');return;}
   if(path==='/admin/control'&&req.method==='GET'){
    const elevated=adminAccess.elevated(s.account,s.token),button=(id,label)=>`<form action="/admin/control/open" method="post" target="_blank"><input type="hidden" name="target" value="${escape(id)}"><button>${escape(label)} ↗</button></form>`;
    const targets=Object.keys(adminHosts).map(id=>button(id,id==='server'?'服务器 · 完整 DSH':'本机 Windows · 完整 DSH')).join('');
    html(res,200,page('管理员完整版',`<div class="eyebrow">MUSE / ADMIN · ${environment==='development'?'开发版':'正式版'}</div><h1>管理员完整版</h1><nav><a href="/">我的工作间</a><a href="/admin">账户管理</a></nav><p>整机入口保留原生工作间选择、会话管理和工具。每个管理标签页绑定一个目标，不影响其他标签页；编辑的会话与私人文稿不在管理页面展示。</p>${elevated?`<div class="notice">短时授权已开启，15 分钟后需重新验证。目标中的改动即时生效，请谨慎操作。</div><h2>机器</h2>${targets}${adminHosts.local?'':'<p>本机 Windows 尚未连接，不能访问本机文件。</p>'}<p>需要进入某个编辑的工作间时，请在 <a href="/admin">账户管理</a> 里对该账号使用“进入其工作间”。</p><form action="/admin/control/lock" method="post"><button>锁定并退出全部管理标签页</button></form>`:`<p>访问整机前，请输入独立管理员口令。连续错误 5 次锁定 15 分钟。</p><form action="/admin/control/unlock" method="post"><label>独立管理员口令<input type="password" name="password" autocomplete="current-password" maxlength="128" required></label><button>验证并解锁</button></form>`}`));return;
   }
   if(['/admin/control/unlock','/admin/control/lock','/admin/control/open'].includes(path)&&['GET','HEAD'].includes(req.method)){reply(res,303,'',{location:'/admin/control'});return;}
   if(req.method!=='POST'){reply(res,405,'',{allow:'POST'});return;}
   if(!rate(req,'admin-control:'+s.id,12)){reply(res,429,'请稍后再试');return;}
   const f=await form(req);
   try{
    if(path==='/admin/control/unlock'){await adminAccess.unlock(s.account,s.token,f.get('password'));reply(res,303,'',{location:adminHosts.server?'/':'/admin/control'});return;}
    if(path==='/admin/control/lock'){await revoke(s.token,'session_signed_out');reply(res,303,'',{location:'/login'});return;}
    if(path==='/admin/control/open'){const id=f.get('target'),user=validId(id)?store.get(id):null;if(!user&&!adminHosts[id]){reply(res,404,'目标不存在');return;}const sessionId=f.get('sessionId');if(sessionId&&!/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)){reply(res,400);return;}const grant=await adminAccess.create(s.account,s.token,{id,label:user?user.username:id==='server'?'服务器':'本机 Windows'});reply(res,303,'',{location:'/?muse_admin='+grant.token+(sessionId?'&muse_session='+encodeURIComponent(sessionId):'')});return;}
    reply(res,404);return;
   }catch(error){html(res,error.status||500,page('管理员验证',`<p>${escape(error.status?error.message:'操作失败，请重试')}</p><a href="/admin/control">返回管理员中心</a>`));return;}
  }
  if(context){touchAccount(targetId);await adminAccess.record(s.account,req.method+' '+path,context.target.id);}
  if(consolePages&&path==='/feedback'&&s.account.admin&&['GET','HEAD'].includes(req.method)){reply(res,302,'',{location:consolePages+'/feedback'});return;}
  if(await feedbackRoute({req,res,path,actor:s.account,environment,feedback,rate}))return;
  if(workspaceMode==='cloud'&&!s.account.admin&&/^\/api\/(settings[/.]|credentials[/.]|llm[/.](?:discoverModels|listConfigurableProviders)(?:\/|$))/.test(decodeURIComponent(path))){reply(res,403,'模型配置仅管理员可修改');return;}
  let bufferedBody;
  const rpcMethod=decodeURIComponent(path).replace(/^\/api\//,'').replace(/\./g,'/');
  if(workspaceMode==='cloud'&&globalModels&&['settings/describe','settings/mutate','settings/update','settings/replace','credentials/describe','credentials/set','credentials/unset','llm/listProviders','llm/listConfigurableProviders','llm/discoverModels'].includes(rpcMethod)){
   if(req.method!=='POST'){reply(res,405,'',{allow:'POST'});return;}
   let size=0,chunks=[];for await(const chunk of req){size+=chunk.length;if(size>1024*1024){reply(res,413);return;}chunks.push(chunk);}bufferedBody=Buffer.concat(chunks);
   let envelope;try{envelope=JSON.parse(bufferedBody.toString('utf8'));}catch{reply(res,400);return;}
   if(envelope?.type!=='client-request'||envelope.method!==rpcMethod||!['string','number'].includes(typeof envelope.rpcId)||!envelope.payload?.args||typeof envelope.payload.args!=='object'){reply(res,400);return;}
   const args=envelope.payload.args;
   const respond=result=>reply(res,200,JSON.stringify({type:'server-response',rpcId:envelope.rpcId,result}),{'content-type':'application/json; charset=utf-8'});
   if(!rpcMethod.startsWith('settings/')||rpcMethod==='settings/describe'||['llm-pi-ai','llm-deepseek'].includes(args.ns)){
    try{let value;
     if(rpcMethod==='settings/describe'){
      value=globalModels.describe();
      // Keep unrelated native settings visible. Tenant startup failure must not block central administration.
      try{const b=await backend(targetId);const response=await fetch(new URL('/api/settings/describe',b.target),{method:'POST',headers:fetchHeaders(req,b),body:bufferedBody,signal:AbortSignal.timeout(10000)});const upstream=await response.json();if(upstream.result?.ok&&Array.isArray(upstream.result.value?.namespaces)){const owned=value.namespaces;value={...upstream.result.value,namespaces:[...upstream.result.value.namespaces.filter(n=>!owned.some(g=>g.ns===n.ns)),...owned]};}}catch{}
     }else if(rpcMethod==='settings/mutate')value=await globalModels.mutate(args);
     else if(rpcMethod==='settings/update'||rpcMethod==='settings/replace')throw Object.assign(Error('请使用原生模型页面的路径编辑保存配置'),{code:'settings/rejected'});
     else if(rpcMethod==='credentials/describe')value=globalModels.describeCredentials(args.refs);
     else if(rpcMethod==='credentials/set')await globalModels.setCredential(args.ref,args.value);
     else if(rpcMethod==='credentials/unset')await globalModels.unsetCredential(args.ref);
     else if(rpcMethod==='llm/listProviders')value=globalModels.listProviders();
     else if(rpcMethod==='llm/listConfigurableProviders')value=globalModels.listConfigurableProviders();
     else if(rpcMethod==='llm/discoverModels')value=await globalModels.discoverModels(args);
     else throw Object.assign(Error('此环境暂不支持自动发现，请手动添加供应商模型 ID。'),{code:'llm/discovery-unsupported'});
     respond({ok:true,...value===undefined?{}:{value}});
    }catch(error){const discovered=rpcMethod==='llm/discoverModels';respond({ok:false,error:{code:error.code||(discovered?'llm/discovery-rejected':'settings/rejected'),message:error.code||discovered?error.message:'配置保存失败，请检查输入或稍后重试。',details:discovered?{settingsNs:args.settingsNs}:{}}});}return;
   }
  }
  if(path==='/logout'){if(req.method!=='POST'){reply(res,405,'',{allow:'POST'});return;}await revoke(s.token,'session_signed_out');reply(res,303,'',{location:'/login','set-cookie':`${cookieName}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`});return;}
  if(path==='/api/muse.account'&&req.method==='GET'){reply(res,200,JSON.stringify({username:s.account.username,admin:s.account.admin,environment,workspace:'/workspace',workspaceLabel:context?.target.label||s.account.username,fullAdmin:!!context,targetId:context?.target.id,targetLabel:context?.target.label,accountId:s.account.id,accountUrl:'/account',adminUrl:s.account.admin?'/admin':null}),{'content-type':'application/json; charset=utf-8'});return;}
  if(path==='/account'&&req.method==='GET'){html(res,200,accountDataPage(false)('我的账户',`<h1>我的账户</h1>${devOnlyAdmin?'<p>开发验证环境</p>':''}<p>${escape(s.account.username)}</p><nav><a href="/">进入工作间</a>${s.account.admin?'<a href="/admin">管理账户</a>':''}<form action="/logout" method="post"><button>退出登录</button></form></nav>${renderAccountDetails({profile:accountProfile(s.account,{organizationSnapshot:feishuOrgSync?.getSnapshot()}),escape})}${renderAccountIdentity({account:s.account,feishuEnabled:feishuLogin.enabled,feishuAppType:feishuLogin.appType,escape})}${s.account.passwordLogin&&!feishuOnlyLogin?`<section aria-label="修改密码"><h2>修改密码</h2><form action="/account/password" method="post"><label>原密码<input name="originalPassword" type="password" autocomplete="current-password" maxlength="128" required></label><label>新密码<input name="password" type="password" autocomplete="new-password" maxlength="128" required></label><button>修改密码</button></form><small>修改后需要重新登录。</small></section>`:'<p>此账号使用飞书登录，无需 Muse 密码。</p>'}`,false,{active:'account',admin:s.account.admin,username:s.account.username}),{feishuForm:feishuLogin.enabled,accountData:true});return;}

  if(path==='/account/password'){
   if(feishuOnlyLogin){reply(res,409,'当前仅开放飞书登录，账号密码操作已关闭');return;}
   if(req.method!=='POST'){reply(res,405,'',{allow:'POST'});return;}
   if(!rate(req,'password:'+s.id,5)){reply(res,429,'请稍后再试',{'retry-after':'60'});return;}
   const f=await form(req);try{await store.changePassword(s.id,f.get('originalPassword'),f.get('password'));}catch{html(res,400,page('修改密码失败','<p>原密码不正确，或新密码不符合要求。</p><a href="/account">返回我的账户</a>',true));return;}await accountRevocations.get(s.id);
   reply(res,303,'',{location:'/login','set-cookie':`${cookieName}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`});return;
  }
  if(path==='/admin'||path.startsWith('/admin/')){
   if(!s.account.admin){reply(res,403);return;}
   if(consolePages&&path==='/admin'&&['GET','HEAD'].includes(req.method)){reply(res,302,'',{location:consolePages+'/admin'});return;}
   if(path==='/admin/groups'){
    if(req.method==='GET'){
     const account=store.get(new URL(req.url,publicOrigin).searchParams.get('id'));
     if(!account){reply(res,404);return;}html(res,200,renderAccountGroups({account,escape,page:(title,body)=>page(title,body,false,{active:'users',admin:true,username:s.account.username})}));return;
    }
    if(req.method!=='POST'){reply(res,405,'',{allow:'GET, POST'});return;}
    const fields=await form(req,131072),id=fields.get('id'),names=fields.getAll('groupName'),descriptions=fields.getAll('groupDescription');
    if(!validId(id)||!store.get(id)||names.length!==descriptions.length){reply(res,400);return;}
    const authorized=()=>{const current=session(req);return current?.token===s.token&&current.account.admin;};
    if(!authorized()){reply(res,403);return;}
    try{await store.setGroups(id,names.map((name,index)=>({name,description:descriptions[index]})).filter(group=>group.name.trim()!==''),{validateAssignment:authorized,actorId:s.id});}
    catch(error){const refused=accountRefusal(error);reply(res,refused?403:400,refused??'分组名称或说明无效，请返回检查');return;}
    reply(res,303,'',{location:'/admin'});return;
   }
   if(path==='/admin/models'&&globalModels){if(req.method==='GET')html(res,200,page('模型配置',`<h1>模型配置已移至设置</h1><p>请进入工作间的“设置 → 模型”管理当前环境所有编辑共用的供应商、模型与思考档位。</p><p>当前支持 OpenAI Chat Completions；请手动填写模型 ID。</p><a href="/">进入工作间</a>`));else reply(res,409,'请在工作间的设置 → 模型保存统一配置');return;}
   if(path==='/admin/models'&&modelConfig){
    if(req.method==='POST'){
     const fields=Object.fromEntries(await form(req));
     try{await modelConfig.update(fields);}catch(error){html(res,400,page('配置未保存',`<h1>配置未保存</h1><p>${escape(error.message)}</p><a href="/admin/models">返回模型设置</a>`,true));return;}
     reply(res,303,'',{location:'/admin/models?saved=1'});return;
    }
    if(req.method==='GET'){
     const value=modelConfig.view(),input=(label,key,type='text')=>`<label>${label}<input name="${key}" type="${type}" value="${escape(value[key])}" required></label>`;
     html(res,200,page('统一模型配置',`<div class="eyebrow">MUSE / ADMIN</div><h1>统一模型配置</h1><nav><a href="/">返回工作间</a><a href="/admin">用户管理</a></nav><p>${environment==='development'?'开发':'正式'}环境 · 所有编辑共用，另一环境不受影响。</p>${new URL(req.url,publicOrigin).searchParams.get('saved')==='1'?'<div class="notice">已保存。后续统一模型请求使用新配置，进行中的请求不会切换。</div>':''}<form class="model-form" action="/admin/models" method="post"><input type="hidden" name="revision" value="${value.revision}">${input('显示名称','name')}${input('服务地址（OpenAI 兼容 Chat Completions，例如 https://api.example.com/v1）','baseURL','url')}${input('供应商模型 ID','model')}<label>API Key · ${value.keyConfigured?'已配置，留空保持原值':'尚未配置'}<input name="apiKey" type="password" autocomplete="new-password" maxlength="4096" ${value.keyConfigured?'':'required'} placeholder="不回显已保存密钥"></label><div class="form-grid">${input('上下文容量（tokens）','contextWindow','number')}${input('单次最大输出（tokens）','maxTokens','number')}</div><button>保存统一配置</button></form><small>目前接入 OpenAI 兼容 Chat Completions；不支持把 Responses 或 Anthropic 地址直接填入。API Key 不下发到编辑工作间。新会话默认使用统一模型；旧会话需在模型选择器切换到“编辑部统一模型”。首次配置后请先做小规模验证。</small>`));return;
    }
    reply(res,405);return;
   }
   if(path==='/admin/organization/refresh'&&req.method==='POST'){
    if(!feishuOrgSync){reply(res,503,'组织信息同步尚未配置');return;}
    if(!rate(req,'organization-refresh:'+s.id,5)){reply(res,429,'请稍后再试',{'retry-after':'60'});return;}
    void feishuOrgSync.refresh().catch(()=>console.error('MUSE organization synchronization failed'));
    reply(res,303,'',{location:'/admin?org_refresh=started'});return;
   }
   if(path==='/admin'&&req.method==='GET'){const accounts=store.list(),adminCentre=!!adminAccess&&Object.keys(adminHosts).length>0;html(res,200,appendAccountData(renderAdminAccounts({accounts,session:s,devicesOf:id=>desktopRelay.devices({id}),adminCentre,adminHosts,now:now(),feishuEnabled:feishuLogin.enabled,passwordAuthEnabled:!feishuOnlyLogin,orgData:feishuOrgSync?.getSnapshot(),filters:Object.fromEntries(new URL(req.url,publicOrigin).searchParams),escape,page,environment,modelUsageEnabled:!!modelUsage}),true),{accountData:true});return;}
   // Sign one person out on every device (their own included); the account store applies the same rules as disabling.
   if(req.method==='POST'&&path==='/admin/signout'){const f=await form(req),id=f.get('id');if(!validId(id)||!store.get(id)){reply(res,400,'操作不可用');return;}
    try{await changeAccess(s.id,id,'signout');}catch(error){const refused=accountRefusal(error);reply(res,refused?403:400,refused??'操作失败');return;}
    reply(res,303,'',{location:id===s.id?'/login':`/admin?signed_out=${encodeURIComponent(id)}`});return;}
   if(req.method==='POST'&&['/admin/disable','/admin/reset'].includes(path)){if(path==='/admin/reset'&&feishuOnlyLogin){reply(res,409,'当前仅开放飞书登录，账号密码操作已关闭');return;}const f=await form(req),id=f.get('id');if(!validId(id)||!store.get(id)||id===s.id){reply(res,400,'操作不可用');return;}try{if(path==='/admin/disable')await changeAccess(s.id,id,f.get('disabled')==='true'?'disable':'enable');else{await store.resetPassword(id,f.get('password'),{actorId:s.id});await accountRevocations.get(id);}}catch(error){const refused=accountRefusal(error);reply(res,refused?403:400,refused??'操作失败');return;}reply(res,303,'',{location:'/admin'});return;}

   reply(res,404);return;
  }
  if(workspaceMode==='desktop'&&!context){
   if(!mount&&path==='/'&&req.method==='GET'){reply(res,303,'',{location:'/console/'});return;}
   if(await maintenance()){reply(res,503,'Muse 正在维护，请稍后重试。',{'retry-after':'30'});return;}
   const devices=desktopRelay.devices(s),available=devices.filter(device=>device.state==='online'),mobile=new URL(req.url,publicOrigin).searchParams.get('mobile')==='1';
   if(!mount&&path==='/computers'&&req.method==='GET'){
    reply(res,200,page('选择电脑',desktopPicker(devices,undefined,{mobile}),false,{active:'computers',admin:s.account.admin,username:s.account.username}),{'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"});return;
   }
   if(await desktopRelay.forward(req,res,s))return;
   if(path==='/'&&req.method==='GET'){
    reply(res,200,page('选择电脑',desktopPicker(devices,mount?.deviceId,{mobile}),false,{active:'computers',admin:s.account.admin,username:s.account.username}),{'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"});
   }else reply(res,503,JSON.stringify({error:!mount&&available.length>1?'desktop-selection-required':'desktop-offline',message:!mount&&available.length>1?'请先选择要操作的电脑':'您的电脑上的 Muse 未启动'}),{'content-type':'application/json; charset=utf-8','retry-after':'5'});
   return;
  }
  if(workspaceMutation(path)&&!context){reply(res,403,'每个账户仅使用自己的工作间');return;}
  if(await maintenance()){reply(res,503,'工作间维护中，请稍后刷新。',{'retry-after':'30'});return;}
  const b=await backend(targetId);if(!scopeValid(req,s)){reply(res,403,'管理授权或登录已失效');return;}
  if(context&&path==='/'&&req.method==='GET'){
   const response=await fetch(new URL('/',b.target),{headers:{...fetchHeaders(req,b),'accept-encoding':'identity'},redirect:'manual',signal:AbortSignal.timeout(15000)});const body=await response.text();if(!scopeValid(req,s)){reply(res,403);return;}
   const script=`<script src="/admin/context-client.js" data-context="${context.token}" data-label="${escape(context.target.label)}" data-expiry="${context.expiry}"></script>`;
   const scopedBody=body.replace(/\b(src|href)=(['"])(\/[^'"]*)\2/g,(match,key,quote,path)=>{if(path.startsWith('//'))return match;const value=path.replaceAll('&amp;','&');return key+'='+quote+escape(value+(value.includes('?')?'&':'?')+'muse_admin='+context.token)+quote;});
   reply(res,response.status,scopedBody.replace(/<head([^>]*)>/i,match=>match+script),{'content-type':'text/html; charset=utf-8'});return;
  }
  let upstreamResponse;
  const proxy=http.request({hostname:b.target.hostname,port:b.target.port,path:cleanUrl(req),method:req.method,headers:headers(req,b)},out=>{upstreamResponse=out;if(!scopeValid(req,s)||res.destroyed){out.destroy();res.destroy();return;}out.on('error',()=>res.destroy());res.writeHead(out.statusCode,responseHeaders(out.headers,b.target));out.pipe(res);});
  const stream={destroy(){upstreamResponse?.destroy();proxy.destroy();res.destroy();}};
  if(!httpStreams.has(s.token))httpStreams.set(s.token,new Set());httpStreams.get(s.token).add(stream);
  const cancelExpiry=scheduleSessionExpiry(Math.min(s.expiry,context?.expiry??Infinity),()=>context?stream.destroy():revokeSoon(s.token,'session_expired'),{now,current:()=>Math.min(latestExpiry(s.token)??0,context?.expiry??Infinity)});
  // An open workroom page counts as use: it renews the login while it stays open.
  const activity=setInterval(()=>{touchAccount(targetId);renew(s.token);},30000);activity.unref();
  proxy.on('error',()=>{if(res.destroyed)return;if(!res.headersSent)reply(res,503,'工作间暂时不可用，请稍后刷新。');else res.destroy();});req.on('aborted',()=>stream.destroy());res.on('close',()=>{cancelExpiry();clearInterval(activity);const active=httpStreams.get(s.token);active?.delete(stream);if(active?.size===0)httpStreams.delete(s.token);upstreamResponse?.destroy();proxy.destroy();});if(bufferedBody)proxy.end(bufferedBody);else req.pipe(proxy);
 }catch(e){if(!res.headersSent)reply(res,e.status||503,e.status===413?'请求内容过大':'工作间正在准备或暂时繁忙，请稍后刷新。',{'content-type':'text/plain; charset=utf-8','retry-after':'10'});else res.destroy();}});
 server.on('upgrade',async(req,socket,head)=>{
  // A write to a peer that has already gone (EPIPE, ECONNRESET) is an 'error' event; with no listener it ends the whole gateway (12-11 09:28).
  socket.on('error',()=>socket.destroy());
  const reject=code=>socket.end(`HTTP/1.1 ${code} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);const s=session(req);
  try{if(restricted(req)){reject(403);return;}}catch(error){reject(503);return;}
  // A refused upgrade leaves one line per client an hour, as a refused request does: a desktop told to stop is otherwise invisible here.
  const upgradePath=()=>{try{return new URL(req.url,publicOrigin).pathname;}catch{return '-';}};
  if(!s)logRefused(req,upgradePath());
  // Without a login: at most desktopRefusedRatePerMinute refusals per source address, then 429. A desktop's connection is told `rejected`, which pauses its reconnecting.
  if(!s){if(!rate(req,'refused-upgrade',desktopRefusedRatePerMinute)){socket.end('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 60\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');return;}if(workspaceMode==='desktop'&&originOK(req,true)&&new URL(req.url,publicOrigin).pathname==='/api/desktop/connect'){desktopRelay.refuse(req,socket,head,'login-invalid');return;}reject(401);return;}if(!originOK(req,true)){logRefused(req,upgradePath(),'origin not allowed');reject(403);return;}if(!req.url.startsWith('/')||req.url.startsWith('//')){reject(400);return;}
  if(retiredMarketPath(upgradePath())){reject(404);return;}
  if(workspaceMode==='desktop'&&new URL(req.url,publicOrigin).pathname==='/api/desktop/connect'){desktopRelay.control(req,socket,head,s);return;}
  if(workspaceMode==='desktop'&&!new URL(req.url,publicOrigin).searchParams.has('muse_admin')){
   let mount;try{mount=desktopRoute(req.url);}catch(error){reject(400);return;}
   if(mount&&!store.desktopDevices(s.id).some(device=>device.id===mount.deviceId)){reject(404);return;}
   if(!desktopRelay.upgrade(req,socket,head,s))reject(503);return;
  }
  try{const context=scope(req,s),targetId=context?.target.id||s.id;if(workspaceMutation(new URL(req.url,'http://localhost').pathname)&&!context){reject(403);return;}if(await maintenance()){reject(503);return;}const b=await backend(targetId);if(!scopeValid(req,s)){reject(401);return;}touchAccount(targetId);const proxy=http.request({hostname:b.target.hostname,port:b.target.port,path:cleanUrl(req),headers:headers(req,b)});
   proxy.on('upgrade',(response,upstream,backendHead)=>{if(!scopeValid(req,s)){upstream.destroy();reject(401);return;}if(!connections.has(s.token))connections.set(s.token,new Set());connections.get(s.token).add(socket);const cancelExpiry=scheduleSessionExpiry(Math.min(s.expiry,context?.expiry??Infinity),()=>context?socket.destroy():revokeSoon(s.token,'session_expired'),{now,current:()=>Math.min(latestExpiry(s.token)??0,context?.expiry??Infinity)});const touch=setInterval(()=>{touchAccount(targetId);renew(s.token);},30000);touch.unref();socket.on('close',()=>{cancelExpiry();clearInterval(touch);connections.get(s.token)?.delete(socket);upstream.destroy();});socket.on('error',()=>upstream.destroy());upstream.on('error',()=>socket.destroy());upstream.on('close',()=>socket.destroy());socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(responseHeaders(response.headers,b.target)).map(([k,v])=>`${k}: ${v}\r\n`).join('')}\r\n`);if(head.length)upstream.write(head);if(backendHead.length)socket.write(backendHead);upstream.pipe(socket);socket.pipe(upstream);});proxy.on('response',r=>{r.resume();reject(502);});proxy.on('error',()=>reject(503));proxy.end();
  }catch{reject(503);}
 });
 server.on('close',()=>{desktopRelay.close();desktopModels.close();void webSearch.close();store.off('change',changed);for(const token of activeTokens.keys())disconnect(token);});
 /**
  * Open the site sign-in and MCP together for the enabled services. Each contribution requires its own permission.
  * @param {{access:object,knowledge?:object,library?:object,fanqie?:object}} options Connection store and enabled services.
  * @returns {{door:boolean}} Whether any service is available.
  */
 server.openAgentDoor=({access,knowledge,library,fanqie})=>{
  if(genMcp)throw Error('MCP is already open');
  const contributions=knowledge?[externalKnowledgeDiscovery(knowledge)]:[];
  if(library)contributions.push(...library.contributions);
  if(fanqie)contributions.push(...fanqie.contributions);
  const scopes=[...genRelay?.read?[DEFAULT_SCOPE]:[],...contributions.map(service=>service.scope)];
  if(!scopes.length)return {door:false};
  const mcp=createGenMcp({access,accounts:store,relay:genRelay,credit:creditHttp,publicOrigin,contributions,now,onWarn:message=>console.error('[muse-mcp]',message)});
  // A scope stays offered while any of its services has no `offered` check or its check answers true.
  const scopeOffered=async(scope,checks,principal)=>{
   if(scope===DEFAULT_SCOPE)return Boolean(genRelay?.read);
   for(const service of contributions){
    if(service.scope!==scope)continue;
    if(service.oauthOffered?await service.oauthOffered(checks,principal):
      typeof service.offered!=='function'||await service.offered())return true;
   }
   return false;
  };
  agentOAuth=createAgentOAuth({access,accounts:store,publicOrigin,scopes,scopeOffered,offerDownloads:library?.dramaStatus==='enabled',session:authorizingSession,originOK,rate,form,reply,page,escape,feishuEnabled:feishuLogin.enabled,now});
  novelControls=library?.novelControls??null;
  if(knowledge)desktopKnowledge.open(knowledge);
  genMcp=mcp;
  agentConnections=createAgentConnections({access,publicOrigin,originOK,rate,reply});
  return {door:true};
 };
 /**
  * Check a trusted launcher's existing dedicated login before it is handed to a trial. No request can select a grant.
  * @param {object} selected Authenticated server-side session.
  * @param {object} assignment Approved scope from the same server-side controller.
  * @returns {Promise<object>} Only a positive decision for this exact binding permits handoff.
  */
 server.prepareTrial=async(selected,assignment)=>{
  const denied=reason=>({ready:false,reason});
  if(!credit?.trialSpend||admissionStopped)return denied('disabled');
  if(!selected?.token||!assignment)return denied('unselected');
  const login=sessionStore.get(selected.token),account=login&&store.get(login.id);
  if(!login||login.id!==selected.id||login.revision!==selected.revision||!account||account.disabled||
    account.revision!==login.revision||devOnlyAdmin&&!account.admin)return denied('login');
  const token=selected.token,session={token,...login};
  if(desktopModels.busy(token)||connections.has(token)||httpStreams.has(token)||desktopRelay?.devices(session).some(device=>
    desktopRelay.authorizeDevice({session,deviceId:device.id})))return denied('in_use');
  try{
   if(login.trialOnly&&!credit.trialSpend.managed(session))return denied('source_missing');
   credit.trialSpend.select(session,assignment);
   if(!login.trialOnly&&!await sessionStore.restrictTrial(token))return denied('login');
   if(admissionStopped||!validTrialSession(session))return denied('login');
   return desktopModels.prepareTrial({token,...sessionStore.get(token)},assignment);
  }
  catch(error){return denied('unavailable');}
 };
 server.stopAdmission=()=>{admissionStopped=true;genRelay?.stopAdmission();};server.closeFeishuLogin=()=>feishuLogin.close();server.closeWebSearch=()=>webSearch.close();server.closeFeishuOrganization=()=>feishuOrgSync?.close();server.closeNativeJubian=()=>nativeJubianHttp.close();return server;
}

/**
 * Stop accepting on the gateway and model relay listeners and stop task admission, let in-flight requests finish for up to `times.drainMs`, then destroy the remaining connections, upgraded sockets included, while owned services and stores close in order.
 * The first SIGTERM or SIGINT also arms the deadline: the process exits `times.deadlineMs` after it even when cleanup has not finished.
 * @param options Gateway and model relay servers that have not accepted a connection yet, provider services, owned stores, and `times` (`drainMs`, `deadlineMs`) from resolveShutdownTimes, by default its defaults.
 * @returns An idempotent close operation rejecting only after cleanup completes.
 */
export function installGatewayShutdown({creditStore,accountServer,asr,modelRelay,modelKeyPool,flashRouting,modelUsage,usageLedger,sessionArchives,studioRuntime,productionFees,nativeJubianAdmission,genRelay,connectorStore,shellCreates,jubianDb,jubianSync,videoProjects,times=resolveShutdownTimes({}),exit=code=>process.exit(code),stopSweep=()=>{},signals=process,onError=()=>console.error('MUSE gateway shutdown failed')}){

 const tracked=[accountServer,...modelRelay?[modelRelay]:[]].map(trackServer);let completion,deadline;
 function close(){
  if(completion)return completion;
  accountServer.stopAdmission();stopSweep();
  completion=(async()=>{
   let failure;
   const drained=drainServers(tracked,times);drained.catch(()=>{});// Its rejection is reported with the other close results below.
   const jubianClosed=Promise.resolve().then(()=>jubianSync?.close()).catch(error=>{failure??=error;});
   try{await accountServer.closeFeishuLogin?.();}catch(error){failure??=error;}
   try{await accountServer.closeFeishuOrganization?.();}catch(error){failure??=error;}
   try{await accountServer.closeWebSearch?.();}catch(error){failure??=error;}
   try{await asr?.close();}catch(error){failure??=error;}
   let nativeDrained=false;
   const closed=await Promise.allSettled([Promise.resolve().then(()=>studioRuntime?.close()),Promise.resolve().then(async()=>{await accountServer.closeNativeJubian?.();nativeDrained=true;}),drained]);
   const stored=await Promise.allSettled([usageLedger?.flush(),sessionArchives?.flush(),flashRouting?.flush()]);
   if(nativeDrained){try{await nativeJubianAdmission?.close();}catch(error){failure??=error;}try{await productionFees?.close();}catch(error){failure??=error;}}
   modelKeyPool?.close();try{await modelUsage?.close();}catch(error){failure??=error;}try{await genRelay?.close();}catch(error){failure??=error;}try{creditStore?.close();}catch(error){failure??=error;}await jubianClosed;try{videoProjects?.close();}catch(error){failure??=error;}try{await connectorStore?.close();}catch(error){failure??=error;}try{shellCreates?.close();}catch(error){failure??=error;}try{jubianDb?.close();}catch(error){failure??=error;}for(const entry of tracked)entry.dispose();

   signals.off('SIGTERM',signal);signals.off('SIGINT',signal);
   if(failure)throw failure;for(const result of [...closed,...stored])if(result.status==='rejected')throw result.reason;
  })();
  return completion;
 }
 function signal(){deadline??=runWithDeadline(close,{deadlineMs:times.deadlineMs,exit,onExpired:()=>console.error('MUSE gateway shutdown passed its '+times.deadlineMs+' ms deadline; exiting')});void deadline.catch(()=>{process.exitCode=1;onError();});}
 signals.on('SIGTERM',signal);signals.on('SIGINT',signal);
 return {close};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
 // Socket activation first, so no child process inherits LISTEN_*; both settings fail before any store opens.
 const systemdListeners=takeSystemdListeners(),shutdownTimes=resolveShutdownTimes();
 for(const name of systemdListeners.keys())if(name!=='web'&&name!=='model')throw new SystemdListenerError(`systemd passed a socket named ${name}; the gateway listens only on sockets named web and model`);
 if(process.env.MUSE_DESKTOP_MODEL_TRANSPORT!==undefined&&process.env.MUSE_DESKTOP_MODEL_TRANSPORT!=='relay')throw Error('MUSE_DESKTOP_MODEL_TRANSPORT only accepts relay: Desktop direct model access was removed and supplier credentials never leave the gateway. Remove the setting and rotate every supplier key that direct access distributed');
 for(const name of ['MUSE_DESKTOP_MODEL_MAX_ACTIVE','MUSE_DESKTOP_MODEL_MAX_TOTAL'])if(process.env[name]!==undefined)throw Error(name+' is no longer supported; remove it to use unrestricted model relay concurrency');
 for(const name of ['MUSE_ZHIPU_DIRECT_TOKEN_MS','MUSE_ZHIPU_DIRECT_REQUEST_MS','MUSE_ZHIPU_DIRECT_CHECK_MS','MUSE_ZHIPU_DIRECT_GRACE_MS','MUSE_USAGE_RATE_PER_MINUTE'])if(process.env[name]!==undefined)throw Error(name+' is no longer supported; Desktop direct model access and its usage reports were removed');
 const modelCatalog=resolvePublicModelCatalog(process.env),publicModelIds=resolvePublicModelIds(process.env),publicModelRoles=resolvePublicModelRoles(process.env),textOnlyModels=resolveTextOnlyModels(process.env);
 const modelFallback=resolveModelFallback(process.env);
 if(modelFallback)console.log(`[muse-accounts] model chain: ${modelFallback.chain.map(entry=>entry.id).join(' > ')}; ${modelFallback.retired.length} retired model(s) answer from it`);
 const desktopRelayOptions=process.env.MUSE_DESKTOP_MAX_DEVICES===undefined?{}:{maxDevices:Number(process.env.MUSE_DESKTOP_MAX_DEVICES)};
 // With both the owner account and the cloud computer configured, only the owner may connect or open that computer.
 if(process.env.MUSE_OWNER_ACCOUNT_ID!==undefined&&process.env.MUSE_CLOUD_BOT_DEVICE_ID!==undefined)desktopRelayOptions.cloudDevice={deviceId:process.env.MUSE_CLOUD_BOT_DEVICE_ID,ownerAccountId:process.env.MUSE_OWNER_ACCOUNT_ID};
 const workspaceMode=process.env.MUSE_WORKSPACE_MODE||'desktop';
 const studioConfig=await loadStudioConfig(process.env.MUSE_STUDIO_CONFIG);
 const studioRuntime=studioConfig?await createStudioRuntime(studioConfig,{publicOrigin:process.env.MUSE_PUBLIC_ORIGIN||'https://muse.aigc-pipeline.cn'}):undefined;
 const studioUsage=studioConfig?createStudioUsageReader(studioConfig):undefined;
 const accountFile=resolve(process.env.MUSE_ACCOUNTS_FILE||'/var/lib/muse/accounts.json');
 const sessionStore=await openSessionStore(resolveSessionFile(accountFile,process.env.MUSE_SESSIONS_FILE));
 const sessionTtlMs=resolveSessionTtlMs();
 const activityRequestRatePerMinute=process.env.MUSE_ACTIVITY_RATE_PER_MINUTE===undefined?120:Number(process.env.MUSE_ACTIVITY_RATE_PER_MINUTE);
 const desktopRefusedRatePerMinute=process.env.MUSE_DESKTOP_REFUSED_RATE_PER_MINUTE===undefined?120:Number(process.env.MUSE_DESKTOP_REFUSED_RATE_PER_MINUTE);
 const feishuConfig=applyFeishuOrganizationSync(await loadFeishuLoginConfig(process.env.MUSE_FEISHU_LOGIN_CONFIG,{publicOrigin:process.env.MUSE_PUBLIC_ORIGIN||'https://muse.aigc-pipeline.cn',environment:process.env.MUSE_ENVIRONMENT||(process.env.MUSE_DEV_ONLY_ADMIN==='true'?'development':'production')}),process.env.MUSE_FEISHU_ORGANIZATION_SYNC);
 const feishuOnlyLogin=resolveFeishuOnlyLogin(process.env.MUSE_FEISHU_ONLY_LOGIN,!!feishuConfig);
 const keepPasswordLogin=resolveKeepPasswordLogin(process.env.MUSE_FEISHU_KEEP_PASSWORD_LOGIN);
 if(keepPasswordLogin)console.log('[muse-accounts] the password form stays next to Feishu login');
 const selfRegistration=resolveSelfRegistration(process.env.MUSE_SELF_REGISTRATION);
 if(!selfRegistration)console.log('[muse-accounts] self-registration closed: /register answers 403');
 const workbenchClients=await loadWorkbenchClients(process.env.MUSE_WORKBENCH_LOGIN_CONFIG);
 const {createRuntime}=await import('./runtime.mjs');const ownerId=resolveOwnerId(process.env.MUSE_OWNER_ACCOUNT_ID);const store=await openStore(accountFile,ownerId===undefined?{}:{ownerId});const runtime=await createRuntime();
 const productionFees=await loadProductionFees(process.env.MUSE_PRODUCTION_APPROVAL_CONFIG,{accounts:store,publicOrigin:process.env.MUSE_PUBLIC_ORIGIN||'https://muse.aigc-pipeline.cn'});
 let nativeJubianAdmission;
 try{nativeJubianAdmission=await loadNativeJubianAdmission(process.env.MUSE_NATIVE_JUBIAN_ADMISSION_CONFIG,{accounts:store,nativeApprovals:productionFees?{verify:productionFees.verifyNativeJubian.bind(productionFees),verifyObservation:productionFees.verifyNativeJubianObservation.bind(productionFees),verifyBudget:productionFees.verifyNativeJubianBudget.bind(productionFees),verifySourceConsent:productionFees.verifyNativeJubianSourceConsent.bind(productionFees),verifySourceManaged:productionFees.verifyNativeJubianSourceManaged.bind(productionFees)}:undefined});}
 catch(error){productionFees?.close();throw error;}
 const usageLedger=await openUsageLedger(process.env.MUSE_USAGE_ROOT||join(dirname(accountFile),'usage'),{maxQueryDays:process.env.MUSE_USAGE_QUERY_DAYS===undefined?366:Number(process.env.MUSE_USAGE_QUERY_DAYS),...process.env.MUSE_USAGE_ALL_ACCOUNTS_DAYS===undefined?{}:{maxAllAccountsDays:Number(process.env.MUSE_USAGE_ALL_ACCOUNTS_DAYS)}});
 const sessionArchives=await openSessionArchives(process.env.MUSE_SESSION_ARCHIVES_ROOT||join(dirname(accountFile),'session-archives'),{
  ...process.env.MUSE_ARCHIVE_REVISION_BYTES===undefined?{}:{maxRevisionBytes:Number(process.env.MUSE_ARCHIVE_REVISION_BYTES)},
  ...process.env.MUSE_ARCHIVE_ATTACHMENT_BYTES===undefined?{}:{maxAttachmentBytes:Number(process.env.MUSE_ARCHIVE_ATTACHMENT_BYTES)},
  ...process.env.MUSE_ARCHIVE_EVENT_LIMIT===undefined?{}:{maxEvents:Number(process.env.MUSE_ARCHIVE_EVENT_LIMIT)},
  ...process.env.MUSE_ARCHIVE_ATTACHMENT_LIMIT===undefined?{}:{maxAttachmentsPerRevision:Number(process.env.MUSE_ARCHIVE_ATTACHMENT_LIMIT)},
  ...process.env.MUSE_ARCHIVE_REVISION_LIMIT===undefined?{}:{maxRevisionsPerSession:Number(process.env.MUSE_ARCHIVE_REVISION_LIMIT)},
  ...process.env.MUSE_ARCHIVE_ACCOUNT_BYTES===undefined?{}:{maxAccountBytes:Number(process.env.MUSE_ARCHIVE_ACCOUNT_BYTES)},
 });
 const archiveAdmissionOptions={
  ...process.env.MUSE_ARCHIVE_UPLOADS_PER_ACCOUNT===undefined?{}:{maxUploadsPerAccount:Number(process.env.MUSE_ARCHIVE_UPLOADS_PER_ACCOUNT)},
  ...process.env.MUSE_ARCHIVE_UPLOADS_TOTAL===undefined?{}:{maxUploadsTotal:Number(process.env.MUSE_ARCHIVE_UPLOADS_TOTAL)},
 };
 const orgInterval=Number(process.env.MUSE_FEISHU_ORG_SYNC_INTERVAL_MS??900000);
 if(!Number.isSafeInteger(orgInterval)||orgInterval<60000||orgInterval>86400000)throw Error('Invalid Feishu organization sync interval');
 const departurePoll=resolveFeishuDeparturePoll(process.env.MUSE_FEISHU_DEPARTURE_POLL);
 const feishuOrgSync=feishuConfig?.appType==='custom'?createFeishuOrgCoordinator({config:feishuConfig,store,departurePoll}):undefined;
 // Money ledger (owner 12-01): every paid call is held, charged and limited per person. An empty MUSE_CREDIT_DB turns it off;
 // the mode file (off|record|enforce) switches it without a restart, and a missing mode file means off.
 let credit,creditHttp,creditStore,supplierOptions=null;
 // The generation relay opens later; until then, and when it is unavailable, 剧变's settled amounts reach only the ledger.
 // 剧变's call log opens after it; its request-to-task memory is what the relay's hold check asks it about (gen-hold-check.mjs).
 let genRelay,supplierTaskOf;
 if(process.env.MUSE_CREDIT_DB!==''){
  const creditDir=join(dirname(accountFile),'credit');
  // The gateway is the ledger's only migrating opener; other processes that load this module open it without writing.
  creditStore=await openCreditStore(process.env.MUSE_CREDIT_DB||join(creditDir,'credit.sqlite'),{migrate:true});
  const creditPricing=createGenPricing({onWarn:()=>console.error('[muse-credit] 剧变 price list refresh failed; the last good list stays')});
  const creditPrices=process.env.MUSE_CREDIT_PRICES_FILE?{...DEFAULT_CREDIT_PRICES,...JSON.parse(await readFile(process.env.MUSE_CREDIT_PRICES_FILE,'utf8'))}:DEFAULT_CREDIT_PRICES;
  const consoleOrigin=(process.env.MUSE_PUBLIC_ORIGIN||'https://muse.aigc-pipeline.cn')+(process.env.MUSE_CONSOLE_PAGES||'/console');
  supplierOptions=resolveSupplierChargeOptions(process.env);
  credit=createCredit({store:creditStore,pricing:creditPricing,prices:creditPrices,mode:watchedJson(process.env.MUSE_CREDIT_MODE_FILE||join(creditDir,'mode.json'),parseMode),
   tree:watchedJson(process.env.MUSE_MONEY_TREE_FILE,parseMoneyTree),organization:feishuOrgSync,accounts:store,
   notify:feishuConfig?.appType==='custom'?createFeishuNotifier({config:feishuConfig,accounts:store}):async()=>{throw Error('no Feishu app');},
   link:id=>consoleOrigin+'/quota?who='+encodeURIComponent(id),openingBefore:Date.parse(process.env.MUSE_CREDIT_OPENING_BEFORE??''),
   supplierUnmatchedMs:supplierOptions?.unmatchedMs??null,supplierImageWaitMs:supplierOptions?.imageWaitMs,supplierCatchUpMs:supplierOptions?.catchUpMs,supplierCatchUpEveryMs:supplierOptions?.catchUpEveryMs,onSupplierSettled:charge=>genRelay?.supplierSettled(charge),
   onSupplierQuoted:charge=>genRelay?.supplierQuoted(charge)});
  creditHttp=createCreditHttp({credit,store:creditStore,accounts:store,holds:()=>genRelay?.holds?.()});
  // While charging, startup waits at most 3 s for 剧变's keyless price list, so the first calls are priced; off waits for nothing.
  if(credit.mode()!=='off')await Promise.race([creditPricing.ready(),new Promise(resolve=>setTimeout(resolve,3000).unref())]);
  console.log('[muse-credit] ready; mode '+credit.mode());
 }

 const modelConfig=process.env.MUSE_MODEL_CONFIG?await openModelConfig(process.env.MUSE_MODEL_CONFIG):undefined;
 if(systemdListeners.has('model')&&!modelConfig)throw new SystemdListenerError('systemd passed the model socket, but MUSE_MODEL_CONFIG is unset; remove that socket from Sockets= or configure the model relay');
 let globalModels,modelRelay,modelSecret;
 if(modelConfig){const {Config,discoverModels}=await import('../node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js');globalModels=await openGlobalModels(process.env.MUSE_MODEL_CONFIG+'.native',{legacyConfig:modelConfig,schema:restrictModelSchema(Config.toJSON()),discover:discoverModels,textOnly:textOnlyModels});modelSecret=(await readFile(process.env.MUSE_MODEL_SECRET,'utf8')).trim();if(modelSecret.length<32)throw Error('Invalid model relay secret');}
 // 剧变's address and key for its logs: the route/model MUSE_CREDIT_SUPPLIER_LOG names. The readers start after the connector store
 // opens, because the owner's 剧变 access token lives there, and so after the generation relay, whose image jobs 剧变's amounts settle.
 const supplierTarget=credit&&supplierOptions?globalModels?.resolve(supplierOptions.route,supplierOptions.model):undefined;
 if(credit&&supplierOptions&&(!supplierTarget||typeof supplierTarget.baseURL!=='string'||typeof supplierTarget.apiKey!=='string'||!supplierTarget.apiKey))throw Error('MUSE_CREDIT_SUPPLIER_LOG names no model route with an address and a key');
 const supplierOrigin=supplierTarget?new URL(supplierTarget.baseURL).origin:undefined;
 if(globalModels&&process.env.MUSE_YUNYING_BOOTSTRAP_FILE){
  try{const {bootstrapRelease}=await import('./yunying-bootstrap.mjs');const result=await bootstrapRelease({models:globalModels,keyPath:process.env.MUSE_YUNYING_BOOTSTRAP_FILE});console.log('[muse-yunying-bootstrap] '+result.status);}
  catch{console.error('[muse-yunying-bootstrap] unavailable');}
 }
 const flashRouting=await openDeepSeekFlashRouting({configFile:process.env.MUSE_DEEPSEEK_FLASH_ROUTING,
  affinityFile:join(dirname(accountFile),'deepseek-flash-affinity.json'),globalModels});
 const modelUsage=await openModelUsage(process.env.MUSE_MODEL_USAGE_FILE??join(dirname(accountFile),'model-usage','requests.sqlite'));
 // Generation relay and quota stop: the stop list guards generation submits only (chat never checks it); any generation failure at startup leaves the gateway running with `/api/muse/gen/*` answering 503.
 const genAccess=resolveGenAccessOptions(process.env);
 const quotaStop=createStopList({file:genAccess.blockedFile,staleOpen:genAccess.staleOpen}),genViewers=createViewers({file:genAccess.viewersFile});
 // Video projects (owner 12-01, video workbench): projects, episodes, shots and clips for the console workbench and the cut card.
 // An empty MUSE_VIDEO_PROJECTS_DB turns them off; a store that does not open leaves the gateway running with the routes answering 503.
 let videoProjects,videoProjectsHttp;
 if(process.env.MUSE_VIDEO_PROJECTS_DB!==''){
  try{videoProjects=await openVideoProjectStore(process.env.MUSE_VIDEO_PROJECTS_DB||join(dirname(accountFile),'video-projects','video-projects.sqlite'));}
  catch(error){console.error('[muse-video-projects] store is unavailable ('+String(error?.message??'error').slice(0,200)+')');}
 }
 try{genRelay=await openGenRelay({env:process.env,accountFile,globalModels,stopList:quotaStop,credit,viewers:genViewers,videoProjects,taskOfRequest:requestId=>supplierTaskOf?.(requestId),tosModule:{createTosClient,loadTosConfig},mediaKitModule:{createMediaKit,loadMediaKitConfig}});}
 catch(error){console.error('[muse-gen] Generation relay is unavailable ('+String(error?.message??'error').slice(0,200)+'); check MUSE_GEN_DB and MUSE_GEN_MODELS_FILE');}
 // Connector tokens need MUSE_CONNECTOR_KEY_FILE; without a usable key `/api/muse/connectors*` answers 503 connector_not_configured.
 const connectorOptions=resolveConnectorOptions(process.env,dirname(accountFile));
 const connectorStore=await openConnectorStore({dir:connectorOptions.dir,keyFile:connectorOptions.keyFile});
 // 剧壳 create requests live beside the connector databases, in the private directory a configured store makes.
 const shellCreates=connectorStore.configured?await openShellCreates({dir:connectorOptions.dir}):undefined;
 const connectorBases={nexus:connectorOptions.nexusBase,'drama-shell':connectorOptions.shellBase,jubian:connectorOptions.jubianBase,...supplierOrigin?{[SUPPLIER_ACCESS_CONNECTOR]:supplierOrigin}:{}};
 // The owner's 剧变 access token: only with the owner account, the connector store and 剧变's call log configured.
 const billing=supplierOrigin&&ownerId!==undefined&&connectorStore.configured?{owner:ownerId,test:({user,token})=>testSupplierAccess({origin:supplierOrigin,user,token,timeoutMs:connectorOptions.timeoutMs})}:undefined;
 const transport=connectorTransportNote({bases:connectorBases,plaintextAllowed:connectorOptions.plaintextAllowed});
 console.error(connectorStore.configured?'[muse-connectors] ready'+(transport?'; '+transport:''):'[muse-connectors] not configured: '+connectorStore.reason);
 // 剧变: one reader (one request at a time for the whole gateway); the sync runs only with MUSE_JUBIAN_SYNC=on.
 const jubianReads=connectorStore.configured?createJubianReads({base:connectorOptions.jubianBase,timeoutMs:connectorOptions.timeoutMs,minIntervalMs:connectorOptions.jubianIntervalMs}):undefined;
 const jubianDb=jubianReads&&connectorOptions.jubianSync?await openJubianDb(connectorOptions.dir):undefined;
 const jubianSync=jubianDb?createJubianSync({store:connectorStore,reads:jubianReads,db:jubianDb,root:connectorOptions.jubianImportRoot,
  secure:()=>String(connectorBases.jubian).startsWith('https://')||connectorOptions.plaintextAllowed.includes('jubian'),log:line=>console.error('[jubian-sync] '+line)}):undefined;
 const jubian=jubianReads?{reads:jubianReads,sync:jubianSync}:undefined;
 // 剧变's image catalogue, read with the owner's saved 剧变 sign-in, opens the GPT image sizes beyond the built-in 1:1 and 2:3 (owner 12-07).
 const imageCatalogMinutes=resolveImageCatalogMinutes(process.env);
 if(genRelay&&jubianReads&&ownerId!==undefined)createImageCatalogReader({store:connectorStore,reads:jubianReads,owner:ownerId,onCatalog:result=>genRelay.setImageCatalog(result),
  intervalMs:imageCatalogMinutes*60000,log:line=>console.error('[muse-gen] '+line)});
 else if(genRelay)console.error('[muse-gen] 剧变 image catalogue is not read (needs the connector store and the owner account); GPT images keep their built-in sizes');
 // The console's 对照考试名单 (MUSE_EXAM_FILE, written by the console as MUSE_CONSOLE_EXAM_FILE): re-read when it changes.
 const examList=watchedJson(process.env.MUSE_EXAM_FILE,parseExamList);
 console.error(process.env.MUSE_EXAM_FILE?'[muse-connectors] exam list from '+process.env.MUSE_EXAM_FILE:'[muse-connectors] no exam list (MUSE_EXAM_FILE unset): no 剧壳 drama is held');
 const connectors=createConnectors({store:connectorStore,upstreams:createConnectorUpstreams({bases:connectorBases,timeoutMs:connectorOptions.timeoutMs}),
  bases:connectorBases,plaintextAllowed:connectorOptions.plaintextAllowed,creates:shellCreates,jubian,billing,exams:bot=>examFor(examList(),bot),readsPerMinute:connectorOptions.readsPerMinute,writesPerMinute:connectorOptions.writesPerMinute,todayCacheMs:connectorOptions.todayCacheMs,pastCacheMs:connectorOptions.pastCacheMs});
 // 剧变's own charge per call (owner 12-04): each chat or image charge stays estimated until 剧变's amount settles it, also across a
 // restart. 剧变's amounts come from the owner's personal log while the owner's access token works, else from the key's call log.
 if(credit&&supplierOptions){
  const onEntries=entries=>credit.supplierCharges(entries),onTick=()=>credit.supplierSweep();
  const tokenLog=createSupplierCharges({origin:supplierOrigin,apiKey:supplierTarget.apiKey,maxIntervalMs:supplierOptions.maxIntervalMs,reads:supplierOptions.reads,windowMs:supplierOptions.windowMs,quotaPerYuan:supplierOptions.quotaPerYuan,onEntries,onTick});
  supplierTaskOf=requestId=>tokenLog.taskOf(requestId);
  const access=()=>readSupplierAccess(connectorStore,billing?.owner);
  const recordRead=(result,read)=>{try{connectorStore.record({account:billing.owner,connector:SUPPLIER_ACCESS_CONNECTOR,endpoint:'jubian-billing/log',query:{pages:read.pages},at:Date.now()-read.ms,result,rows:read.entries,bytes:read.bytes,ms:read.ms});}
   catch(error){console.error('[muse-credit] personal log read record failed: '+String(error?.message??error).slice(0,200));}};
  const selfLog=billing?createSupplierSelfLog({origin:supplierOrigin,credential:access,quotaPerYuan:supplierOptions.quotaPerYuan,onEntries,onTick,
   intervalMs:supplierOptions.selfIntervalMs,overlapMs:supplierOptions.selfOverlapMs,backMs:supplierOptions.unmatchedMs,lookups:()=>credit.supplierLookups(),lookupPages:supplierOptions.selfLookupPages,pagesPerMinute:supplierOptions.selfPagesPerMinute,maxPages:supplierOptions.selfMaxPages,
   onUnauthorized:revision=>{connectorStore.setStateIfRevision(billing.owner,SUPPLIER_ACCESS_CONNECTOR,revision,'expired','剧变说访问令牌或用户 ID 不对');recordRead('unauthorized',{pages:0,entries:0,bytes:0,ms:0});},
   onRead:read=>{recordRead('ok',read);if(access()?.state!=='ready')connectorStore.setStateIfRevision(billing.owner,SUPPLIER_ACCESS_CONNECTOR,read.revision,'ready');}}):null;
  const waiting=credit.supplierResume();
  createSupplierSource({tokenLog,selfLog,useSelf:()=>access()!==null}).start();
  console.log(`[muse-credit] 剧变 charges on (${supplierOptions.route}); call log at most ${supplierOptions.reads} reads per ${supplierOptions.windowMs} ms and ${supplierOptions.maxIntervalMs} ms between reads; personal log ${billing?`with the owner's access token, every ${supplierOptions.selfIntervalMs} ms, at most ${supplierOptions.selfPagesPerMinute} pages per minute`:'off (needs MUSE_OWNER_ACCOUNT_ID and connectors)'}; ${waiting} charges from before this start wait again, unmatched charges are reported after ${supplierOptions.unmatchedMs} ms`);
 }
 // A host that gains a valid certificate is used over https from the next start; the probe carries no token.
 if(jubianSync){jubianSync.start();console.error('[jubian-sync] on'+(connectorOptions.jubianImportRoot?'; manuscripts to '+connectorOptions.jubianImportRoot:'; manuscripts not imported'));}
 // 剧变 clips of the video projects follow the 剧变 copy (state, charge, clips started on the 剧变 website); no 剧变 call of their own.
 const jubianClips=videoProjects&&jubianDb?createJubianClipSync({videoProjects,db:jubianDb}):null;
 jubianClips?.start();
 if(connectorStore.configured)void upgradeConnectorBases({bases:connectorBases}).catch(error=>console.error('[muse-connectors] https check failed: '+String(error?.message??error).slice(0,120)));
 const modelKeyPoolPolicy=resolveModelKeyPoolPolicy(process.env);
 const modelKeyPool=createModelKeyPool({keys:()=>globalModels?.credentialPool?.('zhipu-official')??[],...modelKeyPoolPolicy});
 const feedbackRoot=join(dirname(accountFile),'feedback');
 const feedback=await openFeedback(feedbackRoot);
 const adminAccess=process.env.MUSE_ADMIN_ROOT?await openAdminAccess(process.env.MUSE_ADMIN_ROOT):undefined;
 const adminHosts=process.env.MUSE_ADMIN_HOSTS?JSON.parse(await readFile(process.env.MUSE_ADMIN_HOSTS,'utf8')):{};
 const kb=await loadKnowledgeBase();
 // The knowledge base's meaning search needs the provider key and the service token; a bad file turns the route off and says why.
 let embedHttp;
 try{
  const embedConfig=await resolveEmbedConfig(process.env);
  if(embedConfig){embedHttp=createEmbedHttp({config:embedConfig,credit,log:line=>console.error('[muse-embed] '+line)});console.error(`[muse-embed] ${embedHttp.path} is on (model ${embedHttp.model})`);}
 }catch(error){console.error('[muse-embed] the embedding route is off: '+String(error?.message??'error').slice(0,160));}
 // The asset library's copies need the service token and storage; a bad setting turns the routes off and says why.
 let kbAssetsHttp;
 try{
  const kbAssetsConfig=await resolveKbAssetsConfig(process.env,{accountFile});
  if(kbAssetsConfig){
   kbAssetsHttp=await openKbAssetsHttp({config:kbAssetsConfig,outputOf:genRelay?ref=>genRelay.outputObject(ref):undefined,log:line=>console.error('[muse-kb-assets] '+line)});
   console.error(`[muse-kb-assets] ${kbAssetsHttp.prefix} is on (copies go to bucket ${kbAssetsConfig.bucket})`);
  }
 }catch(error){console.error('[muse-kb-assets] the asset routes are off: '+String(error?.message??'error').slice(0,160));}
 // Asset versions show generated pictures through the relay and keep uploads through the asset routes.
 if(videoProjects)videoProjectsHttp=createVideoProjectsHttp({store:videoProjects,viewers:genViewers,presign:genRelay?.presignOutput,videoModels:genRelay?.videoModels(),pictures:genRelay&&{
  owner:ref=>genRelay.imageOutput(ref)?.account,
  link:ref=>ref.startsWith('kb:')?kbAssetsHttp?.link(ref.slice(3)):genRelay.presignImage(ref),
  async keep(bytes,account){if(!kbAssetsHttp)throw Object.assign(Error('the asset routes are off'),{status:503,code:'storage_unavailable'});return 'kb:'+(await kbAssetsHttp.keepUpload(bytes,account)).key;},
 }});
 // Shared voice registration needs only a private directory; an empty MUSE_VOICE_SLOTS_DIR disables it.
 const voiceSlotOptions=resolveVoiceSlotOptions({MUSE_VOICE_SLOTS_DIR:join(dirname(accountFile),'voice-slots'),...process.env});
 const voiceSlots=voiceSlotOptions?createVoiceSlots({...voiceSlotOptions,...createJubianVoiceVerifier({timeoutMs:voiceSlotOptions.timeoutMs})}):undefined;
 if(voiceSlots)await voiceSlots.ready();
 let asr,asrStorage,asrSweepIntervalSeconds,asrRequestRatePerMinute;
 if(process.env.MUSE_ASR_CONFIG){
  const metadata=await stat(process.env.MUSE_ASR_CONFIG);
  if(!metadata.isFile()||(process.platform!=='win32'&&(metadata.mode&0o077)!==0))throw Error('MUSE ASR configuration file must be private');
  const {createAsrService,resolveAsrConfig}=await import('./asr-service.mjs');
  const config=resolveAsrConfig(JSON.parse(await readFile(process.env.MUSE_ASR_CONFIG,'utf8')));
  const {submitAsr,queryAsr,recognizeFlashAsr}=await import('./asr-provider.mjs');
  let storage;
  if(config.resources.some(row=>row.serviceVersion!=='flash')&&config.storageKind==='gateway'){
   const {createGatewayAudioStore}=await import('./asr-gateway-storage.mjs');
   storage=createGatewayAudioStore({...config.gatewayStorage,signedUrlTtlSeconds:config.signedUrlTtlSeconds,timeoutMs:config.timeoutMs});
   await storage.ready();asrStorage=storage;
  }else if(config.resources.some(row=>row.serviceVersion!=='flash')||config.accessKeyId){
   const {createTosAudioStore}=await import('./asr-storage.mjs');const sdk=await import('@volcengine/tos-sdk');
   storage=createTosAudioStore(config,sdk.default??sdk);
  }
  const resources=config.resources.map(resource=>{
   const credentials={appId:resource.appId,accessToken:resource.accessToken,resourceId:resource.resourceId,timeoutMs:config.timeoutMs,speakerDiarization:config.speakerDiarization,speakerDiarizationVersion:config.speakerDiarizationVersion,speakerLongAudioSeconds:config.speakerLongAudioSeconds};
   return {...resource,provider:{submit:input=>submitAsr(credentials,input),query:id=>queryAsr(credentials,id),recognize:input=>recognizeFlashAsr(credentials,input)}};
  });
  asr=createAsrService({
   readAsrCharge:creditStore?key=>creditStore.asrUncorrected(key):undefined,
   onSettled:credit?(account,job)=>credit.asrSettle(account,job):undefined,asrRate:credit?version=>credit.asrRate(version):undefined,root:config.root,storage,storageKind:config.storageKind,resources,quotaGroups:config.quotaGroups,defaultPoolId:config.defaultPoolId,legacyAppId:config.legacyAppId,routes:config.routes,providerKind:config.providerKind,autoStart:false,pollIntervalMs:config.pollIntervalMs,queryBackoffMaxMs:config.queryBackoffMaxMs,queryBlockedRetryMs:config.queryBlockedRetryMs,terminalQueryConfirmations:config.terminalQueryConfirmations,maxProcessingSeconds:config.maxProcessingSeconds,maxConcurrentJobs:config.maxConcurrentJobs,maxQueuedJobs:config.maxQueuedJobs,maxPendingUploadsPerAccount:config.maxPendingUploadsPerAccount,probe:file=>import('./asr-service.mjs').then(module=>module.probeAudio(file,config.ffprobePath)),maxAudioBytes:config.maxAudioBytes,maxDurationSeconds:config.maxDurationSeconds,maxDailySeconds:config.maxDailySeconds,maxDailyJobs:config.maxDailyJobs,maxActiveJobs:config.maxActiveJobs,retentionSeconds:config.retentionSeconds});
  await asr.ready();
  asrSweepIntervalSeconds=config.sweepIntervalSeconds;asrRequestRatePerMinute=config.requestRatePerMinute;
 }
 const consolePages=resolveConsolePages(process.env.MUSE_CONSOLE_PAGES);
 if(consolePages)console.error('[muse-accounts] /admin and administrators\' /feedback pages go to '+consolePages);
 const accountServer=createAccountServer({store,departureKeys:()=>eventKeys(process.env.MUSE_FEISHU_DEPARTURE_CONFIG),connectors,runtime,workspaceMode,embedHttp,kbAssetsHttp,desktopRelayOptions,workbenchOptions:{cloudDeviceId:process.env.MUSE_CLOUD_BOT_DEVICE_ID},feishuLoginOptions:{config:feishuConfig},workbenchClients,feishuOnlyLogin,keepPasswordLogin,selfRegistration,feishuOrgSync,modelConfig,globalModels,flashRouting,modelCatalog,publicModelIds,publicModelRoles,modelUsage,usageLedger,genRelay,sessionArchives,studioRuntime,studioUsage,productionFees,nativeJubianAdmission,nativeJubianApprovals:productionFees,nativeJubianMaxRequestBytes:process.env.MUSE_NATIVE_JUBIAN_REQUEST_BYTES===undefined?262144:Number(process.env.MUSE_NATIVE_JUBIAN_REQUEST_BYTES),nativeJubianRequestRatePerMinute:process.env.MUSE_NATIVE_JUBIAN_RATE_PER_MINUTE===undefined?120:Number(process.env.MUSE_NATIVE_JUBIAN_RATE_PER_MINUTE),productionFeeReadRatePerMinute:process.env.MUSE_FEE_READ_RATE_PER_MINUTE===undefined?120:Number(process.env.MUSE_FEE_READ_RATE_PER_MINUTE),archiveAdmissionOptions,modelKeyPoolPolicy,modelKeyPool,feedback,adminAccess,adminHosts,consolePages,modelAvailability:createModelAvailability(),modelFallback,kb,asr,asrStorage,asrRequestRatePerMinute,activityRequestRatePerMinute,desktopRefusedRatePerMinute,voiceSlots,credit,creditHttp,videoProjectsHttp,sessionStore,sessionTtlMs,publicOrigin:process.env.MUSE_PUBLIC_ORIGIN,logoPath:process.env.MUSE_LOGO_PATH});
 // The MCP door and the sign-in agents reach it by open only with MUSE_MCP_DOOR=on. A connection store
 // that does not open leaves the gateway running with `/api/muse/mcp` answering 503.
 if(!['on','off',undefined].includes(process.env.MUSE_MCP_DOOR))throw Error('Invalid MUSE_MCP_DOOR; use on or off');
 if(process.env.MUSE_MCP_DOOR==='on'){
  const openAgentDoor=await prepareAgentDoor({accountServer,env:process.env});
  try{
   const agentAccess=await openAgentAccessStore(process.env.MUSE_AGENT_ACCESS_DB||join(dirname(accountFile),'agent-access','agent-access.sqlite'));
   process.once('exit',()=>{try{agentAccess.close();}catch{/* the process is ending */}});
   console.log('[muse-mcp] agent connections ready; the MCP door is '+(openAgentDoor(agentAccess).door?'open':'closed: no service is enabled'));
  }catch(error){console.error('[muse-mcp] agent connection store is unavailable ('+String(error?.message??'error').slice(0,200)+')');}
 }
 if(modelConfig)modelRelay=createModelRelay({config:modelConfig,credit,fallback:modelFallback,globalModels,flashRouting,modelCatalog,publicModelIds,publicModelRoles,secret:modelSecret,accounts:store,keyPool:modelKeyPool,keyPoolPolicy:modelKeyPoolPolicy,modelUsage,usageLedger});
 let sweepInterval,orgTimer;
 installGatewayShutdown({creditStore,accountServer,asr,modelRelay,modelKeyPool,flashRouting,modelUsage,usageLedger,sessionArchives,studioRuntime,productionFees,nativeJubianAdmission,genRelay,connectorStore,shellCreates,jubianDb,jubianSync,videoProjects,times:shutdownTimes,stopSweep:()=>{clearInterval(sweepInterval);clearInterval(orgTimer);jubianClips?.stop();}});
 // Each listener uses its systemd socket (web, model) when one was passed, otherwise its own port. A listen failure exits
 // explicitly: Node 24.23 drops an exception thrown from a tick queued after `await fs.promises.realpath()`, as startup does here.
 const listenFailed=listener=>error=>{console.error('MUSE accounts gateway cannot listen ('+listener+'): '+error.message);process.exit(1);};
 const modelSource=modelRelay&&listenNamed(modelRelay,systemdListeners,'model',{port:Number(process.env.MUSE_MODEL_PORT),host:process.env.MUSE_MODEL_HOST},{onFailure:listenFailed('model relay')});
 const webSource=listenNamed(accountServer,systemdListeners,'web',{port:Number(process.env.MUSE_PORT||19388),host:'127.0.0.1'},{onFailure:listenFailed('web'),onListening:()=>{
  console.log('MUSE accounts gateway (web '+webSource+(modelSource?', model relay '+modelSource:'')+') listening on loopback:'+accountServer.address().port);
  if(asr)void asr.start().catch(()=>console.error('MUSE ASR startup failed'));
  if(feishuOrgSync){const sync=()=>void feishuOrgSync.refresh().catch(()=>console.error('MUSE organization synchronization failed'));sync();orgTimer=setInterval(sync,orgInterval);orgTimer.unref();}
 }});
 if(credit){
  // One-time opening grant (owner 12-01): accounts created before MUSE_CREDIT_OPENING_BEFORE get it once, booked through their
  // department; it waits for the first organization sync and runs again later for anyone missed. Newcomers get nothing from it.
  const openingBefore=Date.parse(process.env.MUSE_CREDIT_OPENING_BEFORE??'');
  const open=()=>{try{const result=credit.opening({before:openingBefore});if(result.granted)console.log('[muse-credit] opening grants: '+result.granted);}catch(error){console.error('[muse-credit] opening grants failed: '+String(error?.code??error?.message??'error').slice(0,80));}};
  if(Number.isFinite(openingBefore)){setTimeout(open,120000).unref();setTimeout(open,600000).unref();}
  // Charges written under an older 部门 rule get today's department label once the organization snapshot is in.
  const restamp=()=>{try{const changed=credit.restampDepartments();if(changed!==null)console.log('[muse-credit] department labels re-stamped: '+changed);}catch(error){console.error('[muse-credit] department re-stamp failed: '+String(error?.code??error?.message??'error').slice(0,80));}};
  setTimeout(restamp,120000).unref();setTimeout(restamp,600000).unref();
  // Correction runs (refunds as append-only entries) from MUSE_CREDIT_CORRECTIONS_FILE, each applied once; a dry run only logs.
  if(process.env.MUSE_CREDIT_CORRECTIONS_FILE){
   try{
    const runs=JSON.parse(await readFile(process.env.MUSE_CREDIT_CORRECTIONS_FILE,'utf8'));
    for(const result of credit.applyCorrections(Array.isArray(runs)?runs:[]))
     console.log('[muse-credit] correction '+result.id+(result.dryRun?' (dry run)':' applied')+': '+result.charges+' charges, '+(result.micros/1e6).toFixed(2)+' yuan; per person '+JSON.stringify(result.people.map(item=>[item.account,item.charges,(item.micros/1e6).toFixed(2)])));
   }catch(error){console.error('[muse-credit] corrections failed: '+String(error?.code??error?.message??'error').slice(0,80));}
  }
  // A chat hold whose request never finished (the process stopped mid-answer) is released after 30 minutes.
  const sweepHolds=()=>{try{let released=0;for(const charge of creditStore.staleHolds(Date.now()-1800000))if(charge.kind==='chat'&&creditStore.release(charge.key))released++;if(released)console.error('[muse-credit] released '+released+' unfinished chat holds');}catch(error){void error;console.error('[muse-credit] hold sweep failed');}};
  setInterval(sweepHolds,600000).unref();
 }

 if(asr){
  const sweep=()=>void asr.sweep().catch(()=>console.error('MUSE ASR retention cleanup failed'));
  sweep();sweepInterval=setInterval(sweep,asrSweepIntervalSeconds*1000);sweepInterval.unref();
 }
}
