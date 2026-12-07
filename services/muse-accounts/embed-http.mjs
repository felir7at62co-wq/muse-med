/**
 * Machine entry for the company knowledge base's meaning search: the console sends texts, the gateway embeds them with the one
 * provider key it holds, books the tokens as an `embedding` charge to the service account `svc-kb-embedding`, and answers the vectors. The
 * provider key stays in the gateway; the console and the Bots never see it.
 *
 * The route is `POST /api/internal/embed`. It is answered before the browser session gate and needs the shared service token in
 * `x-muse-embed-token`: a request without it, or with a wrong one, gets the answer of a path that does not exist (404), because
 * nginx forwards public requests to the gateway from 127.0.0.1, so the address says nothing about who asks. Without the key file
 * and the token file the route does not exist at all.
 */
import {readFile,lstat} from 'node:fs/promises';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {createEmbedder,DEFAULT_ENDPOINT,DEFAULT_MODEL} from './kb-embedding.mjs';

/** The path of the route. */
export const EMBED_PATH='/api/internal/embed';
/** Most texts one request may carry. */
export const EMBED_MAX_TEXTS=16;
/** Longest text, in characters; the provider call cuts at the same length. */
export const EMBED_MAX_CHARS=6000;
/** The service account the charges are booked to unless `MUSE_EMBED_BILL_ACCOUNT` names another; its wallet is `p:svc-kb-embedding`, funded from the company. */
export const DEFAULT_BILL_ACCOUNT='svc-kb-embedding';
const PURPOSES=['index','query'];
const MAX_BODY=512*1024;
// One token is about 1.5 Chinese characters; used only for a text the provider did not count.
const CHARS_PER_TOKEN=1.5;

/**
 * Read a secret from a private regular file. A file inside systemd's credentials directory may show the group read bit.
 * @param {string} file Path of the file.
 * @param {object} [env] Environment holding `CREDENTIALS_DIRECTORY`.
 * @returns {Promise<string>} The trimmed text.
 * @throws {Error} When the file is missing, not a regular file, open to group or others, or empty.
 */
export async function readSecretText(file,env=process.env){
 const info=await lstat(file);
 if(!info.isFile())throw Error('secret file must be a regular file');
 const credentials=typeof env.CREDENTIALS_DIRECTORY==='string'&&env.CREDENTIALS_DIRECTORY.length>0&&file.startsWith(env.CREDENTIALS_DIRECTORY.replace(/\/*$/,'/'));
 if(process.platform!=='win32'&&(info.mode&(credentials?0o037:0o077))!==0)throw Error('secret file must not be readable by group or others');
 const text=(await readFile(file,'utf8')).trim();
 if(!text||/\s/.test(text))throw Error('secret file must hold one value without spaces');
 return text;
}

/**
 * The settings the route is built from.
 * @param {object} env `MUSE_EMBED_KEY_FILE` (the provider key), `MUSE_EMBED_TOKEN_FILE` (the shared service token, 32 characters or more), and optionally `MUSE_EMBED_BILL_ACCOUNT`, `MUSE_EMBED_MODEL`, `MUSE_EMBED_ENDPOINT`, `MUSE_EMBED_DIMENSIONS`.
 * @returns {Promise<{apiKey:string,token:string,billAccount:string,model:string,endpoint:string,dimensions?:number}|undefined>} The settings, or undefined when either file is not set.
 * @throws {Error} When a file is set but unusable, or another setting is malformed.
 */
export async function resolveEmbedConfig(env=process.env){
 const keyFile=env.MUSE_EMBED_KEY_FILE,tokenFile=env.MUSE_EMBED_TOKEN_FILE;
 if(!keyFile||!tokenFile)return undefined;
 const apiKey=await readSecretText(keyFile,env),token=await readSecretText(tokenFile,env);
 if(token.length<32)throw Error('MUSE_EMBED_TOKEN_FILE must hold at least 32 characters');
 const billAccount=env.MUSE_EMBED_BILL_ACCOUNT??DEFAULT_BILL_ACCOUNT;
 if(!/^[A-Za-z0-9_-]{1,64}$/.test(billAccount))throw Error('MUSE_EMBED_BILL_ACCOUNT must be 1–64 of A–Z a–z 0–9 _ -');
 const model=env.MUSE_EMBED_MODEL??DEFAULT_MODEL,endpoint=env.MUSE_EMBED_ENDPOINT??DEFAULT_ENDPOINT;
 if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(model))throw Error('MUSE_EMBED_MODEL is malformed');
 if(!/^https:\/\/[^\s]+$/.test(endpoint))throw Error('MUSE_EMBED_ENDPOINT must be an https address');
 let dimensions;
 if(env.MUSE_EMBED_DIMENSIONS!==undefined){dimensions=Number(env.MUSE_EMBED_DIMENSIONS);if(!Number.isSafeInteger(dimensions)||dimensions<64||dimensions>4096)throw Error('MUSE_EMBED_DIMENSIONS must be 64–4096');}
 return {apiKey,token,billAccount,model,endpoint,...dimensions===undefined?{}:{dimensions}};
}

/**
 * The route's handler.
 * @param {object} options `config` (from {@link resolveEmbedConfig}), `credit` (the money ledger's hooks; `embeddingCharge` books the tokens), and optional `embedder`, `now` and `log` for tests and logging.
 * @returns {{path:string,model:string,handle:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>Promise<void>}} The route.
 */
export function createEmbedHttp({config,credit,embedder=createEmbedder({apiKey:config.apiKey,model:config.model,endpoint:config.endpoint,...config.dimensions===undefined?{}:{dimensions:config.dimensions}}),log=()=>{}}){
 const expected=Buffer.from(config.token);
 const send=(res,status,body)=>{res.writeHead(status,{'cache-control':'no-store','x-content-type-options':'nosniff','content-type':'application/json; charset=utf-8'});res.end(JSON.stringify(body));};
 const allowed=header=>{
  if(typeof header!=='string')return false;
  const given=Buffer.from(header);
  return given.length===expected.length&&timingSafeEqual(given,expected);
 };
 const check=body=>{
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>key!=='texts'&&key!=='purpose'))return 'texts 和 purpose 之外不能有别的字段';
  if(body.purpose!==undefined&&!PURPOSES.includes(body.purpose))return 'purpose 要是 index 或 query';
  if(!Array.isArray(body.texts)||body.texts.length<1||body.texts.length>EMBED_MAX_TEXTS)return `texts 要是 1 到 ${EMBED_MAX_TEXTS} 段`;
  if(body.texts.some(text=>typeof text!=='string'||!text.trim()||text.length>EMBED_MAX_CHARS))return `每段要写 1 到 ${EMBED_MAX_CHARS} 个字`;
  return null;
 };
 async function readBody(req){
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)return null;chunks.push(chunk);}
  return Buffer.concat(chunks).toString('utf8');
 }
 /** Answer one request. */
 async function handle(req,res){
  if(req.method!=='POST'||!allowed(req.headers['x-muse-embed-token'])){send(res,404,{});return;}
  const raw=await readBody(req);
  if(raw===null){send(res,413,{error:'too_large'});return;}
  let body;try{body=JSON.parse(raw);}catch{send(res,400,{error:'invalid_json'});return;}
  const problem=check(body);
  if(problem){send(res,400,{error:'invalid_request',reason:problem});return;}
  // Like a search or a transcription, a call is refused up front when the account has nothing left (the ledger in `enforce` mode only).
  const refused=credit?.check?.(config.billAccount);
  if(refused){log(`embedding refused: ${String(refused.quota_kind??'quota').slice(0,40)}`);send(res,402,{error:'quota_exhausted',...refused.quota_kind?{quota_kind:refused.quota_kind}:{}});return;}
  const requestId=randomBytes(12).toString('hex'),vectors=new Array(body.texts.length);
  let tokens=0,estimated=false,failure;
  // Two texts at a time: the provider answers one text per call.
  let next=0;
  const worker=async()=>{
   for(;;){
    const index=next++;
    if(index>=body.texts.length||failure)return;
    try{
     const answer=await embedder.embedWithUsage(body.texts[index]);
     vectors[index]=answer.vector;
     if(answer.tokens===null){estimated=true;tokens+=Math.ceil(Math.min(body.texts[index].length,EMBED_MAX_CHARS)/CHARS_PER_TOKEN);}
     else tokens+=answer.tokens;
    }catch(error){failure??=error;return;}
   }
  };
  await Promise.all([worker(),worker()]);
  // The provider charged for the texts it answered, so they are booked even when a later text failed.
  if(tokens>0)try{credit?.embeddingCharge(config.billAccount,{requestId,model:embedder.model,tokens});}catch(error){log(`embedding charge was not completed: ${String(error?.code??error?.message??'error').slice(0,80)}`);}
  if(failure){
   log(`embedding failed: ${String(failure.status??failure.message??'error').slice(0,80)}`);
   send(res,failure.status===429?429:502,{error:'provider_failed',...Number.isSafeInteger(failure.status)?{status:failure.status}:{}});
   return;
  }
  send(res,200,{model:embedder.model,dimensions:vectors[0].length,vectors,tokens,...estimated?{tokens_estimated:true}:{},...body.purpose?{purpose:body.purpose}:{}});
 }
 return {path:EMBED_PATH,model:embedder.model,handle};
}
