import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,chmod,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStationSearch,STATION_STATUS_TTL_MS} from './station-mcp-client.mjs';
import {openLibraryTools} from './library-tools.mjs';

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
