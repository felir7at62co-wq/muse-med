// The two routes behind the console's "connected agents" card, against a real connection store on a clock the test moves.
// The gateway has already resolved the person's session when it hands a request over, so the tests hand it over the same way.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {IDLE_TTL_MS,createAgentAccessStore} from './agent-access.mjs';
import {CONNECTIONS_PATH,createAgentConnections} from './agent-connections.mjs';

const ORIGIN='https://muse.example',T0=1_797_000_000_000;

function fixture(){
 const clock={ms:T0},asked=new Map();
 const people=new Map(['ann','bob'].map(id=>[id,{id,revision:1,disabled:false,feishuIdentities:[{appId:'cli_test',openId:'ou_'+id}]}])),accounts={get:id=>people.get(id)};
 const access=createAgentAccessStore(new DatabaseSync(':memory:'),{now:()=>clock.ms});
 const agents=Object.fromEntries(['Claude Code','Codex'].map(name=>[name,access.registerClient({name,redirectUris:['http://127.0.0.1/callback']})]));
 const routes=createAgentConnections({access,publicOrigin:ORIGIN,
  originOK:(req,required=false)=>req.headers.origin?req.headers.origin===ORIGIN:!required,
  rate:(req,type,limit)=>{asked.set(type,(asked.get(type)??0)+1);return asked.get(type)<=limit;},
  reply:(res,status,text,headers)=>{Object.assign(res,{status,headers,body:JSON.parse(text)});}});
 const ask=(who,method,path,headers={})=>{const res={};routes.handle({method,headers},res,{path,session:{id:who,account:people.get(who)}});return res;};
 return {clock,people,accounts,access,agents,ask,
  connect:(who,agent='Claude Code',scope='gen.read')=>access.connect(people.get(who),agents[agent].id,scope),
  seen:who=>ask(who,'GET',CONNECTIONS_PATH),
  disconnect:(who,id,headers={origin:ORIGIN})=>ask(who,'POST',CONNECTIONS_PATH+'/'+id+'/disconnect',headers)};
}

test('a person sees the agents still connected to their own account, the most recently used first',()=>{
 const f=fixture(),first=f.connect('ann');
 f.clock.ms+=1000;const second=f.connect('ann','Codex','gen.read knowledge.read');
 f.clock.ms+=1000;const third=f.connect('ann','Claude Code','knowledge.read'),theirs=f.connect('bob','Codex');
 f.clock.ms+=120_000;assert.ok(f.access.verify(first.access,f.accounts),'the oldest connection is the one used last');
 const seen=f.seen('ann');
 assert.equal(seen.status,200);assert.equal(seen.headers['cache-control'],'no-store');assert.match(seen.headers['content-type'],/^application\/json/);
 assert.deepEqual(seen.body,{items:[
  {id:first.grantId,agent:'Claude Code',connected_at:T0,last_used_at:T0+122_000,scope:'gen.read'},
  {id:third.grantId,agent:'Claude Code',connected_at:T0+2000,last_used_at:null,scope:'knowledge.read'},
  {id:second.grantId,agent:'Codex',connected_at:T0+1000,last_used_at:null,scope:'gen.read knowledge.read'},
 ],mcp_url:ORIGIN+'/api/muse/mcp'},'the same agent on two computers is two connections; one never used counts from when it was made');
 assert.deepEqual(f.seen('bob').body.items.map(item=>item.id),[theirs.grantId],'another person sees only their own');
 const text=JSON.stringify([seen.body,f.seen('bob').body]);
 for(const pair of [first,second,third,theirs])assert.ok(!text.includes(pair.access.slice(4))&&!text.includes(pair.refresh.slice(4)),'no credential in any answer');
});

test('two grants for one client keep their own scope on renewal and only the selected grant ends',()=>{
 const f=fixture(),first=f.connect('ann'),second=f.connect('ann','Claude Code','knowledge.read');
 const renewal=f.access.renew(second.refresh,f.agents['Claude Code'].id,f.accounts);
 assert.equal(renewal.scope,'knowledge.read');
 const known=()=>Object.fromEntries(f.seen('ann').body.items.map(item=>[item.id,item.scope]));
 assert.deepEqual(known(),{[first.grantId]:'gen.read',[second.grantId]:'knowledge.read'});
 assert.equal(f.disconnect('bob',second.grantId).status,404);
 assert.equal(f.access.verify(renewal.access,f.accounts).grantId,second.grantId);
 assert.equal(f.disconnect('ann',second.grantId).status,200);
 assert.deepEqual(known(),{[first.grantId]:'gen.read'});
 assert.equal(f.access.verify(renewal.access,f.accounts),null);
 assert.equal(f.access.verify(first.access,f.accounts).grantId,first.grantId);
});

test('a connection that ended or lapsed is not shown',()=>{
 const f=fixture(),byPerson=f.connect('ann'),byAgent=f.connect('ann','Codex'),unused=f.connect('ann');
 assert.equal(f.access.disconnect(f.people.get('ann'),byPerson.grantId),true);
 assert.equal(f.access.revokeCredential(byAgent.refresh),true);
 f.clock.ms+=IDLE_TTL_MS-1000;const fresh=f.connect('ann','Codex');
 assert.deepEqual(f.seen('ann').body.items.map(item=>item.id),[fresh.grantId,unused.grantId]);
 f.clock.ms+=1000;
 assert.deepEqual(f.seen('ann').body.items.map(item=>item.id),[fresh.grantId],'thirty unused days end a connection');
 f.people.get('ann').revision=2;
 assert.deepEqual(f.seen('ann').body.items,[],'ending every sign-in of the account ends its agents too');
 const theirs=f.connect('bob');
 assert.equal(f.seen('bob').body.items.length,1);
 f.people.get('bob').feishuIdentities=[];
 assert.deepEqual(f.seen('bob').body.items,[],'an account that may not connect agents has none to show');
 assert.equal(f.access.verify(theirs.access,f.accounts),null);
});

test('disconnecting ends that one connection at once and leaves the others',()=>{
 const f=fixture(),first=f.connect('ann'),second=f.connect('ann','Codex'),theirs=f.connect('bob','Codex');
 const ended=f.disconnect('ann',first.grantId);
 assert.equal(ended.status,200);assert.deepEqual(ended.body,{id:first.grantId,agent:'Claude Code'});
 assert.equal(f.access.verify(first.access,f.accounts),null,'the next request with its access credential is refused');
 assert.equal(f.access.renew(first.refresh,f.agents['Claude Code'].id,f.accounts),null,'and it cannot renew');
 assert.ok(f.access.verify(second.access,f.accounts));
 assert.deepEqual(f.seen('ann').body.items.map(item=>item.id),[second.grantId]);
 assert.deepEqual(f.disconnect('ann',first.grantId).body,{id:first.grantId,agent:'Claude Code'},'a second click answers the same');
 // Another person's connection and an id nobody has read the same, and nothing ends.
 const missing={code:'not_found',reason:'没有这条连接'};
 for(const id of [theirs.grantId,'0123456789ab','nope','..','%2e%2e',first.grantId.toUpperCase()]){const res=f.disconnect('ann',id);assert.equal(res.status,404,id);assert.deepEqual(res.body,missing);}
 assert.ok(f.access.verify(theirs.access,f.accounts));
 assert.equal(f.seen('bob').body.items.length,1);
});

test('only the site\'s own page disconnects, with a POST, and not too often',()=>{
 const f=fixture(),pair=f.connect('ann'),path=CONNECTIONS_PATH+'/'+pair.grantId+'/disconnect';
 for(const headers of [{},{origin:'https://elsewhere.example'}]){const res=f.disconnect('ann',pair.grantId,headers);assert.equal(res.status,403);assert.equal(res.body.code,'origin_rejected');}
 for(const method of ['GET','DELETE']){const res=f.ask('ann',method,path,{origin:ORIGIN});assert.equal(res.status,405);assert.equal(res.headers.allow,'POST');}
 const written=f.ask('ann','POST',CONNECTIONS_PATH,{origin:ORIGIN});
 assert.equal(written.status,405);assert.equal(written.headers.allow,'GET');
 for(const other of [CONNECTIONS_PATH+'/',CONNECTIONS_PATH+'/'+pair.grantId,path+'/again'])assert.equal(f.ask('ann','POST',other,{origin:ORIGIN}).status,404,other);
 // A request that brings an Authorization header is not the console's page, whatever else it carries.
 for(const res of [f.ask('ann','GET',CONNECTIONS_PATH,{authorization:'Bearer '+pair.access}),f.disconnect('ann',pair.grantId,{origin:ORIGIN,authorization:'Bearer anything'})]){assert.equal(res.status,403);assert.equal(res.body.code,'browser_only');}
 assert.ok(f.access.verify(pair.access,f.accounts),'none of the refused requests ended the connection');
 for(let i=0;i<30;i++)assert.equal(f.disconnect('ann','0123456789ab').status,404);
 const limited=f.disconnect('ann',pair.grantId);
 assert.equal(limited.status,429);assert.equal(limited.body.code,'rate_limited');assert.equal(limited.headers['retry-after'],'60');
 assert.equal(f.disconnect('bob','0123456789ab').status,404,'the limit is each person\'s own');
});
