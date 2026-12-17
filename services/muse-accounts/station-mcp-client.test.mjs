import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,chmod,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStationSearch,STATION_STATUS_TTL_MS} from './station-mcp-client.mjs';
import {openLibraryTools} from './library-tools.mjs';
import {EventEmitter} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {createAccountServer,prepareAgentDoor} from './gateway.mjs';
import {createAgentAccessStore} from './agent-access.mjs';
import {createMemorySessionStore} from './session-store.mjs';

const identity={username:'login-alpha',connection:'0123456789ab'};

/** A stand-in for the console's private station socket whose answers the test changes between calls. */
async function fakeConsole(t){
 const directory=await mkdtemp(join(tmpdir(),'msc-')),socket=join(directory,'c.sock');
 const state={status:{version:1,enabled:true},asked:{status:0,board:0},server:null};
 const handle=(req,res)=>{
  let body='';req.on('data',part=>{body+=part;});
  req.on('end',()=>{
   const value=JSON.parse(body||'{}'),operation=req.url.replace('/v1/station/','');
   state.asked[operation]=(state.asked[operation]??0)+1;
   const reply=answer=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(answer));};
   if(operation==='status')return reply(state.status);
   const envelope={version:1,account:value.account,connection:value.connection};
   if(operation==='identity')return reply({...envelope,available:true});
   if(operation==='board'&&state.status.boards===true)return reply({...envelope,result:{tool:value.tool,rows:[]}});
   res.writeHead(404);res.end('{}');
  });
 };
 state.start=async()=>{
  state.server=http.createServer(handle);
  await new Promise(resolve=>state.server.listen(socket,resolve));await chmod(socket,0o600);
 };
 state.stop=()=>new Promise(resolve=>state.server?state.server.close(()=>{state.server=null;resolve();}):resolve());
 t.after(async()=>{await state.stop();await rm(directory,{recursive:true,force:true});});
 return {socket,state};
}

test('a console replaced after the gateway started adds the board reads within the status lifetime, without restarting the gateway',async t=>{
 const {socket,state}=await fakeConsole(t);await state.start();
 let time=1000;const now=()=>time;
 const reader=await openStationSearch({socket,now});
 assert.equal(typeof reader,'function');
 assert.equal(await reader.boards(),false,'an older console without boards keeps the board reads closed');
 await assert.rejects(reader.board('a',{tool:'adx',args:{}},identity));
 assert.equal(state.asked.board,0,'a closed board read does not reach the console');
 state.status={version:1,enabled:true,boards:true};
 time+=STATION_STATUS_TTL_MS-1;
 assert.equal(await reader.boards(),false);assert.equal(state.asked.status,1,'the answer is kept for its lifetime');
 time+=1;
 assert.equal(await reader.boards(),true,'the new console is asked once the answer is old');
 assert.deepEqual(await reader.board('a',{tool:'adx',args:{}},identity),{tool:'adx',rows:[]});
 time+=STATION_STATUS_TTL_MS;
 const before=state.asked.status;
 assert.deepEqual(await Promise.all([reader.boards(),reader.boards(),reader.boards()]),[true,true,true]);
 assert.equal(state.asked.status,before+1,'concurrent readers share one question');
 state.status={version:1,enabled:true};time+=STATION_STATUS_TTL_MS;
 assert.equal(await reader.boards(),false,'a console rolled back to one without boards closes them again');
});

test('the ADX extensions follow console upgrades and rollbacks independently from older board reads',async t=>{
 const {socket,state}=await fakeConsole(t);
 state.status={version:1,enabled:true,boards:true};await state.start();
 let time=0;
 const reader=await openStationSearch({socket,now:()=>time});
 assert.equal(await reader.adxTopics(),false);
 const dated={tool:'adx',args:{date:'2026-12-14'}},topics={tool:'adxThemes',args:{}};
 for(const call of [dated,topics])await assert.rejects(reader.board('a',call,identity));
 assert.equal(state.asked.board,0);
 state.status={...state.status,adxTopics:true};time+=STATION_STATUS_TTL_MS;
 assert.equal(await reader.adxTopics(),true);
 for(const call of [dated,topics])assert.equal((await reader.board('a',call,identity)).tool,call.tool);
 state.status={version:1,enabled:true,boards:true};time+=STATION_STATUS_TTL_MS;
 assert.equal(await reader.adxTopics(),false);
 await assert.rejects(reader.board('a',topics,identity));
 assert.equal(await reader.boards(),true);
 assert.equal(state.asked.board,2);
});

test('data.read is offered before the console first answers and afterwards by its last answer, also while it restarts',async t=>{
 const {socket,state}=await fakeConsole(t);
 let time=0;const now=()=>time;
 const reader=await openStationSearch({socket,now});
 assert.equal(await reader.offered(),true,'only the seconds before the first answer offer it unconfirmed');
 state.status={version:1,enabled:false};await state.start();time+=STATION_STATUS_TTL_MS;
 assert.equal(await reader.offered(),false,'a console without a station withdraws it');
 await state.stop();time+=STATION_STATUS_TTL_MS;
 assert.equal(await reader.offered(),false,'a restarting console does not bring it back');
 state.status={version:1,enabled:true,boards:true};await state.start();time+=STATION_STATUS_TTL_MS;
 assert.equal(await reader.offered(),true,'a console that reports a station again offers it again');
});

test('a console still starting at gateway startup is asked again; one that answers without a station keeps the door closed',async t=>{
 const {socket,state}=await fakeConsole(t);
 let time=0;const now=()=>time;
 const reader=await openStationSearch({socket,now});
 assert.equal(typeof reader,'function','no answer yet is not the same as no station');
 assert.equal(await reader.available('a',identity),false);assert.equal(await reader.boards(),false);
 state.status={version:1,enabled:true,boards:true};await state.start();
 assert.equal(await reader.available('a',identity),false,'still within the lifetime of the failed question');
 time+=STATION_STATUS_TTL_MS;
 assert.equal(await reader.available('a',identity),true);assert.equal(await reader.boards(),true);
 for(const status of [{version:1,enabled:false},{version:2,enabled:true,boards:true}]){
  state.status=status;assert.equal(await openStationSearch({socket,now}),undefined);
 }
 assert.equal(await openStationSearch({socket:'relative.sock'}),undefined);
});

test('the board tools are their own group, listed only while the console offers them and the identity is available',async()=>{
 let boards=false,available=true;
 const search=Object.assign(async()=>({items:[],total:0}),{board:async()=>({}),boards:async()=>boards,available:async()=>available});
 const groups=await openLibraryTools({stationSearch:search});
 assert.deepEqual(groups.scopes,['data.read']);
 assert.deepEqual(groups.contributions.map(group=>group.tools.map(tool=>tool.name)),
  [['data_station_search'],['data_station_board','data_station_adx_board','data_station_shortdramas']]);
 const [searchGroup,boardGroup]=groups.contributions,context={account:{id:'a'},grantId:'g',stationIdentity:{username:'u'}};
 assert.equal(await searchGroup.available(context),true);assert.equal(await boardGroup.available(context),false);
 boards=true;assert.equal(await boardGroup.available(context),true);
 available=false;assert.equal(await boardGroup.available(context),false);assert.equal(await searchGroup.available(context),false);
});

test('the gateway stops advertising data.read while the station reader withdraws it, and keeps generation',async t=>{
 let offered=true;
 const stationSearch=Object.assign(async()=>({items:[],total:0}),{offered:async()=>offered,available:async()=>offered,boards:async()=>offered,board:async()=>({})});
 class Accounts extends EventEmitter{get(){return undefined;}list(){return [];}}
 const gateway=createAccountServer({store:new Accounts(),sessionStore:createMemorySessionStore({}),genRelay:{read:async()=>({status:200,value:{items:[]}})},
  publicOrigin:'https://fixture.invalid',environment:'development'});
 const access=createAgentAccessStore(new DatabaseSync(':memory:'));
 const open=await prepareAgentDoor({accountServer:gateway,env:{},stationSearch});
 assert.equal(open(access).door,true);
 const directory=await mkdtemp(join(tmpdir(),'msg-')),socketPath=join(directory,'g.sock');
 await new Promise(resolve=>gateway.listen(socketPath,resolve));
 t.after(async()=>{gateway.closeAllConnections?.();await new Promise(resolve=>gateway.close(resolve));access.close();await rm(directory,{recursive:true,force:true});});
 const advertised=()=>new Promise((resolve,reject)=>{
  http.get({socketPath,path:'/.well-known/oauth-protected-resource/api/muse/mcp',agent:false},res=>{
   const parts=[];res.on('data',part=>parts.push(part));res.on('end',()=>resolve(JSON.parse(Buffer.concat(parts).toString()).scopes_supported));
  }).on('error',reject);
 });
 assert.deepEqual(await advertised(),['gen.read','data.read']);
 offered=false;assert.deepEqual(await advertised(),['gen.read']);
 offered=true;assert.deepEqual(await advertised(),['gen.read','data.read']);
});

