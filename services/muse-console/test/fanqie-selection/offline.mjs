/** Test process only. Keep packaged JavaScript untouched and withhold all private reference data. */
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {Socket} from 'node:net';
import fs from 'node:fs';
import promises from 'node:fs/promises';

const studio=new URL('../../../../integrations/localminidrama/cloud/',import.meta.url);
const wsParent=new URL('../../../muse-accounts/package.json',import.meta.url).href;
const hide=path=>String(path).includes('fanqie-reference/')||/(?:^|\/)(?:\.env(?:\..+)?|snapshots\.json|ranking-facts\.json|lead-facts\.json)$/.test(String(path));
const absent=()=>Object.assign(new Error('Fixture excludes deployment data'),{code:'ENOENT'});
const read=fs.readFileSync,asyncRead=promises.readFile;
fs.readFileSync=function(path,...args){
 if(hide(path))throw absent();
 return read.call(this,path,...args);
};
promises.readFile=async function(path,...args){
 if(hide(path))throw absent();
 return asyncRead.call(this,path,...args);
};
syncBuiltinESMExports();
registerHooks({
 resolve(specifier,context,resolve){
  if(hide(specifier))throw absent();
  if(specifier==='ws')return resolve(specifier,{...context,parentURL:wsParent});
  const match=/^\.\.\/\.\.\/integrations\/localminidrama\/cloud\/(studio-usage|config|runtime|proxy)\.mjs$/.exec(specifier);
  if(match)return resolve(new URL(match[1]+'.mjs',studio).href,context);
  return resolve(specifier,context);
 }
});
const active=new Set();
const connect=Socket.prototype.connect;
Socket.prototype.connect=function(...args){
 const options=Array.isArray(args[0])?args[0][0]:args[0];
 const path=typeof options==='string'?options:options?.path;
 if(!active.has(path))throw Error('Socket is outside the isolated test fixture');
 return connect.apply(this,args);
};
globalThis.fetch=async()=>{throw Error('This test cannot make external requests');};
/** @param {string} socket Temporary socket created by this test. @returns {void} */
export function permit(socket){active.add(socket);}
