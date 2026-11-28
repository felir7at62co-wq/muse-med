/**
 * Entry point: read the configuration from the environment, open the records, connect TOS, start the runner and listen
 * on loopback. Invalid configuration stops the process at start.
 */
import {isAbsolute,join} from 'node:path';
import {mkdirSync} from 'node:fs';
import {createHongguoAdapter} from './adapters/hongguo.mjs';
import {createIdentity,gatewayLookup} from './identity.mjs';
import {createRunner} from './runner.mjs';
import {createServer,readServiceKey} from './server.mjs';
import {createService} from './service.mjs';
import {openStore} from './store.mjs';
import {createTosStore,readCredentials} from './tos.mjs';
import {createViewers} from './viewers.mjs';

const need=(env,key)=>{const value=env[key];if(!value)throw new Error(`${key} is required`);return value;};
const absolute=(env,key)=>{const value=need(env,key);if(!isAbsolute(value))throw new Error(`${key} must be an absolute path`);return value;};
const integer=(env,key,fallback,min,max)=>{
 const raw=env[key];if(raw===undefined)return fallback;
 const value=Number(raw);
 if(!Number.isInteger(value)||value<min||value>max)throw new Error(`${key} must be an integer from ${min} to ${max}`);
 return value;
};

/**
 * Read and check the configuration.
 * @param {NodeJS.ProcessEnv} env Environment.
 * @returns {object} Validated configuration.
 */
export function readConfig(env){
 const command=need(env,'MUSE_SOURCE_HONGGUO_COMMAND');
 return {
  port:integer(env,'MUSE_SOURCE_PORT',19620,1024,65535),
  stateDir:absolute(env,'MUSE_SOURCE_STATE_DIR'),
  gateway:need(env,'MUSE_SOURCE_GATEWAY'),
  publicHost:need(env,'MUSE_SOURCE_PUBLIC_HOST'),
  tos:{bucket:env.MUSE_SOURCE_TOS_BUCKET??'muse',region:env.MUSE_SOURCE_TOS_REGION??'cn-beijing',endpoint:env.MUSE_SOURCE_TOS_ENDPOINT??'tos-cn-beijing.volces.com',
   credentialsFile:absolute(env,'MUSE_SOURCE_TOS_ENV_FILE'),prefix:env.MUSE_SOURCE_TOS_PREFIX??'muse-source'},
  serviceKeyFile:env.MUSE_SOURCE_SERVICE_KEY_FILE??null,
  viewersFile:env.MUSE_SOURCE_VIEWERS_FILE??null,
  linkSeconds:integer(env,'MUSE_SOURCE_LINK_SECONDS',3600,60,86400),
  retentionDays:integer(env,'MUSE_SOURCE_RETENTION_DAYS',30,1,365),
  danmaku:{cacheMs:integer(env,'MUSE_SOURCE_DANMAKU_CACHE_MINUTES',360,0,10080)*60000,maxEpisodes:integer(env,'MUSE_SOURCE_DANMAKU_MAX_EPISODES',20,1,50),
   concurrency:integer(env,'MUSE_SOURCE_DANMAKU_CONCURRENCY',1,1,4)},
  runTimeoutMs:integer(env,'MUSE_SOURCE_RUN_TIMEOUT_MS',1200000,60000,7200000),
  hongguo:{command:command.startsWith('[')?JSON.parse(command):[command],
   profiles:{default:env.MUSE_SOURCE_HONGGUO_PROFILE??'hongguo',transcribe:env.MUSE_SOURCE_HONGGUO_PROFILE_TRANSCRIBE??null},
   env:env.MUSE_SOURCE_HONGGUO_HOME?{HOME:absolute(env,'MUSE_SOURCE_HONGGUO_HOME')}:{},engineRevision:env.MUSE_SOURCE_ENGINE_REVISION??null},
 };
}

/**
 * Start the service.
 * @param {NodeJS.ProcessEnv} env Environment.
 * @returns {Promise<{close:()=>Promise<void>,port:number}>} Handle for shutdown.
 */
export async function start(env=process.env){
 const config=readConfig(env);
 mkdirSync(config.stateDir,{recursive:true,mode:0o700});
 const log=entry=>console.log(JSON.stringify({at:new Date().toISOString(),...entry}));
 const store=openStore(join(config.stateDir,'source.sqlite'));
 const credentials=await readCredentials(config.tos.credentialsFile);
 const objects=await createTosStore(config.tos,credentials);
 const adapters={hongguo:createHongguoAdapter({...config.hongguo,runTimeoutMs:config.runTimeoutMs})};
 const workDir=join(config.stateDir,'work');
 const runner=createRunner({store,objects,adapters,workDir,keyPrefix:config.tos.prefix,runTimeoutMs:config.runTimeoutMs,retentionDays:config.retentionDays,log});
 const viewers=createViewers(config.viewersFile);
 const service=createService({store,objects,adapters,runner,viewers,workDir,linkSeconds:config.linkSeconds,retentionDays:config.retentionDays,
  danmaku:config.danmaku});
 const identity=createIdentity({lookup:gatewayLookup(config.gateway,config.publicHost,5000),cacheMs:60000});
 const server=createServer({service,identity,serviceKey:config.serviceKeyFile?readServiceKey(config.serviceKeyFile):null,log});
 await runner.start(1000);
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.port,'127.0.0.1',resolve);});
 log({level:'info',event:'listening',port:config.port});
 return {port:config.port,async close(){
  await new Promise(resolve=>server.close(resolve));
  await runner.stop();
  store.close();
 }};
}

if(import.meta.url===`file://${process.argv[1]}`){
 const handle=await start();
 let closing=false;
 for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{if(closing)return;closing=true;handle.close().then(()=>process.exit(0),()=>process.exit(1));});
}
