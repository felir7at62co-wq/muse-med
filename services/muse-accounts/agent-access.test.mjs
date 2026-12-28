import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmod,mkdir,mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ACCESS_TTL_MS,AGENT_SCOPES,DEFAULT_SCOPE,IDLE_TTL_MS,MAX_CLIENTS,MAX_CONNECTIONS,REUSE_GRACE_MS,createAgentAccessStore,mayConnectAgents,openAgentAccessStore} from './agent-access.mjs';

// A store on a clock the test moves, two people who may connect agents, and one registered agent.
function fixture(options={}){
 const clock={ms:1_797_000_000_000};
 const person=id=>({id,revision:1,disabled:false,feishuIdentities:[{appId:'cli_test',openId:'ou_'+id}]});
 const people=new Map([['ann',person('ann')],['bob',person('bob')]]),accounts={get:id=>people.get(id)};
 const db=new DatabaseSync(':memory:'),store=createAgentAccessStore(db,{now:()=>clock.ms,...options});
 const agent=store.registerClient({name:'Claude Code',redirectUris:['http://localhost/callback']});
 const connect=(who='ann',scope=DEFAULT_SCOPE)=>store.connect(people.get(who),agent.id,scope);
 return {clock,people,accounts,db,store,agent,connect};
}

test('only a working account with a verified Feishu identity may connect agents',()=>{
 assert.equal(mayConnectAgents(undefined),false);assert.equal(mayConnectAgents(null),false);
 assert.equal(mayConnectAgents({id:'a',disabled:false}),false,'a password-only account');
 assert.equal(mayConnectAgents({id:'a',disabled:false,feishuIdentities:[]}),false);
 assert.equal(mayConnectAgents({id:'a',disabled:true,feishuIdentities:[{appId:'cli_x',openId:'ou_a'}]}),false);
 assert.equal(mayConnectAgents({id:'a',disabled:false,feishuIdentities:[{appId:'cli_x',openId:'ou_a'}]}),true);
 assert.equal(DEFAULT_SCOPE,'gen.read');
 assert.deepEqual(Object.keys(AGENT_SCOPES),['fanqie.read','fanqie.publish','fanqie.reserve','dl.use','novel.use','data.read',DEFAULT_SCOPE,'knowledge.read']);
});

test('a connection issues a credential pair once and the store keeps only digests',()=>{
 const f=fixture(),pair=f.connect();
 assert.match(pair.access,/^maa_[A-Za-z0-9_-]{43}$/);assert.match(pair.refresh,/^mar_[A-Za-z0-9_-]{43}$/);assert.match(pair.grantId,/^[0-9a-f]{12}$/);
 assert.equal(pair.expiresIn,3600);assert.equal(pair.scope,'gen.read');
 const holder=f.store.verify(pair.access,f.accounts);
 assert.equal(holder.account,f.people.get('ann'));assert.equal(holder.grantId,pair.grantId);assert.equal(holder.clientId,f.agent.id);assert.deepEqual([...holder.scopes],['gen.read']);
 assert.equal(f.store.verify(pair.refresh,f.accounts),null,'the refresh credential is not sent to the door');
 for(const junk of [undefined,null,'',42,'maa_short',pair.access+'x',pair.access.replace('maa_','mat_'),pair.access.slice(0,-1)+(pair.access.endsWith('A')?'B':'A')])assert.equal(f.store.verify(junk,f.accounts),null);
 const stored=JSON.stringify(['agent_clients','agent_grants','agent_credentials'].map(table=>f.db.prepare('SELECT * FROM '+table).all()),(key,value)=>value instanceof Uint8Array?Buffer.from(value).toString('base64url'):value);
 assert.ok(!stored.includes(pair.access.slice(4))&&!stored.includes(pair.refresh.slice(4)),'no credential text is stored');
 assert.deepEqual(f.db.prepare('SELECT kind,length(digest) AS bytes FROM agent_credentials ORDER BY kind').all().map(row=>({...row})),[{kind:'a',bytes:32},{kind:'r',bytes:32}]);
});

test('the access credential lasts an hour and the refresh credential buys the next pair',()=>{
 const f=fixture(),first=f.connect();
 f.clock.ms+=ACCESS_TTL_MS-1;assert.ok(f.store.verify(first.access,f.accounts));
 const second=f.store.renew(first.refresh,f.agent.id,f.accounts);
 assert.equal(second.grantId,first.grantId);assert.notEqual(second.access,first.access);assert.notEqual(second.refresh,first.refresh);assert.equal(second.scope,'gen.read');
 assert.ok(f.store.verify(first.access,f.accounts),'an access credential runs to its own end');
 f.clock.ms+=1;assert.equal(f.store.verify(first.access,f.accounts),null,'an hour after it was issued');
 assert.ok(f.store.verify(second.access,f.accounts));
});

test('a replaced refresh credential renews again for a minute; after that presenting it ends the connection',()=>{
 const f=fixture(),first=f.connect(),second=f.store.renew(first.refresh,f.agent.id,f.accounts);
 f.clock.ms+=REUSE_GRACE_MS;
 const twin=f.store.renew(first.refresh,f.agent.id,f.accounts);
 assert.ok(twin&&twin.grantId===first.grantId,'a second process of the same agent renewing at the same time carries on');
 assert.ok(f.store.verify(second.access,f.accounts)&&f.store.verify(twin.access,f.accounts));
 f.clock.ms+=1;
 assert.equal(f.store.renew(first.refresh,f.agent.id,f.accounts),null,'someone else holds a copy');
 for(const credential of [first.access,second.access,twin.access])assert.equal(f.store.verify(credential,f.accounts),null,'the whole connection ended');
 assert.equal(f.store.renew(second.refresh,f.agent.id,f.accounts),null);assert.equal(f.store.renew(twin.refresh,f.agent.id,f.accounts),null);
 assert.equal(f.store.list(f.people.get('ann'))[0].state,'disconnected');
});

test('a refresh credential renews only for its own agent and a person who may still connect',()=>{
 const f=fixture(),pair=f.connect(),other=f.store.registerClient({name:'other',redirectUris:['https://agent.example/cb']});
 assert.equal(f.store.renew(pair.refresh,other.id,f.accounts),null,'another agent presenting it');
 assert.equal(f.store.renew(pair.access,f.agent.id,f.accounts),null,'an access credential does not renew');
 for(const junk of [undefined,null,'','mar_nope',pair.refresh+'x'])assert.equal(f.store.renew(junk,f.agent.id,f.accounts),null);
 assert.ok(f.store.verify(pair.access,f.accounts),'none of those ended the connection');
 const ann=f.people.get('ann');
 ann.feishuIdentities=[];assert.equal(f.store.renew(pair.refresh,f.agent.id,f.accounts),null);assert.equal(f.store.verify(pair.access,f.accounts),null);
 ann.feishuIdentities=[{appId:'cli_test',openId:'ou_ann'}];ann.disabled=true;assert.equal(f.store.renew(pair.refresh,f.agent.id,f.accounts),null);assert.equal(f.store.verify(pair.access,f.accounts),null);
 ann.disabled=false;assert.ok(f.store.verify(pair.access,f.accounts));
 ann.revision++;
 assert.equal(f.store.renew(pair.refresh,f.agent.id,f.accounts),null,'sign out everywhere, a password change or reset');
 assert.equal(f.store.verify(pair.access,f.accounts),null);assert.equal(f.store.list(ann)[0].state,'ended');
 assert.ok(f.store.verify(f.connect().access,f.accounts),'allowing the agent again after that works');
});

test('a connection nobody used for 30 days ends, and each renewal pushes that out',()=>{
 const f=fixture();let pair=f.connect();
 for(let n=0;n<3;n++){f.clock.ms+=IDLE_TTL_MS-1;pair=f.store.renew(pair.refresh,f.agent.id,f.accounts);assert.ok(pair,'renewal '+n);}
 f.clock.ms+=IDLE_TTL_MS;
 assert.equal(f.store.renew(pair.refresh,f.agent.id,f.accounts),null);assert.equal(f.store.list(f.people.get('ann'))[0].state,'expired');
});

test('the agent signing out ends the connection with either credential',()=>{
 const f=fixture(),one=f.connect(),two=f.connect(),three=f.connect();
 assert.equal(f.store.revokeCredential(one.access),true);assert.equal(f.store.revokeCredential(one.access),false,'already ended');
 assert.equal(f.store.verify(one.access,f.accounts),null);assert.equal(f.store.renew(one.refresh,f.agent.id,f.accounts),null);
 assert.equal(f.store.revokeCredential(two.refresh),true);assert.equal(f.store.verify(two.access,f.accounts),null);
 for(const junk of [undefined,'','maa_x',42])assert.equal(f.store.revokeCredential(junk),false);
 assert.ok(f.store.verify(three.access,f.accounts),'other connections of the same person stay');
 assert.equal(f.store.end(three.grantId),true);assert.equal(f.store.end(three.grantId),false);assert.equal(f.store.verify(three.access,f.accounts),null);
});

test('a person lists and ends only their own connections',()=>{
 const f=fixture(),mine=f.connect('ann');f.clock.ms+=1000;const theirs=f.connect('bob');
 f.clock.ms+=120_000;f.store.verify(mine.access,f.accounts);
 const ann=f.people.get('ann'),bob=f.people.get('bob');
 assert.deepEqual(f.store.list(ann),[{id:mine.grantId,agent:'Claude Code',scope:'gen.read',state:'connected',created_at:1_797_000_000_000,last_used_at:1_797_000_121_000,revoked_at:null}]);
 assert.equal(f.store.list(bob).length,1);assert.equal(f.store.list(bob)[0].last_used_at,null);
 assert.equal(f.store.disconnect(ann,theirs.grantId),false,'another person\'s connection');
 for(const junk of [undefined,'','nope',42])assert.equal(f.store.disconnect(ann,junk),false);
 assert.ok(f.store.verify(theirs.access,f.accounts));
 assert.equal(f.store.disconnect(ann,mine.grantId),true);
 assert.equal(f.store.verify(mine.access,f.accounts),null);assert.equal(f.store.list(ann)[0].state,'disconnected');assert.equal(f.store.list(ann)[0].revoked_at,f.clock.ms);
 assert.ok(!JSON.stringify(f.store.list(bob)).includes(theirs.access.slice(4)));
});

test('beyond the per-account limit the connection used longest ago makes room',()=>{
 const f=fixture(),pairs=[];
 for(let n=0;n<MAX_CONNECTIONS;n++){f.clock.ms+=1000;pairs.push(f.connect());}
 f.clock.ms+=120_000;assert.ok(f.store.verify(pairs[0].access,f.accounts),'the oldest was just used');
 f.clock.ms+=1000;const extra=f.connect();
 assert.equal(f.store.verify(pairs[1].access,f.accounts),null,'the one used longest ago ended');
 for(const pair of [pairs[0],pairs[2],pairs.at(-1),extra])assert.ok(f.store.verify(pair.access,f.accounts));
 assert.ok(f.store.verify(f.connect('bob').access,f.accounts),'the limit is per account');
});

test('agents register a name and where the browser may go back to; unused registrations are dropped',()=>{
 const f=fixture();
 assert.match(f.agent.id,/^mac_[A-Za-z0-9_-]{22}$/);
 assert.deepEqual(f.store.client(f.agent.id),{id:f.agent.id,name:'Claude Code',redirectUris:['http://localhost/callback'],created_at:f.clock.ms,last_used_at:null});
 for(const junk of [undefined,null,'','mac_unknown','mac_'+'A'.repeat(22),42])assert.equal(f.store.client(junk),undefined);
 const asked=f.store.registerClient({name:'asked once',redirectUris:['https://a.example/cb']}),idle=f.store.registerClient({name:'never used',redirectUris:['https://b.example/cb']});
 f.store.touchClient(asked.id);const pair=f.connect();
 f.clock.ms+=86_400_000;f.store.prune(true);
 assert.equal(f.store.client(idle.id),undefined,'registered and never used for a day');
 assert.ok(f.store.client(asked.id),'a person was asked about this one');assert.ok(f.store.client(f.agent.id));
 f.clock.ms+=89*86_400_000;f.store.prune(true);
 assert.equal(f.store.client(asked.id),undefined,'unused for 90 days');
 assert.equal(f.store.client(f.agent.id),undefined,'its only connection expired long ago');
 assert.equal(f.store.verify(pair.access,f.accounts),null);assert.deepEqual(f.store.list(f.people.get('ann')),[],'long-expired connections are dropped too');
});

test('a registration with a live connection is kept, and a full store refuses new registrations',()=>{
 const f=fixture();let pair=f.connect();
 for(let day=0;day<120;day+=20){f.clock.ms+=20*86_400_000;pair=f.store.renew(pair.refresh,f.agent.id,f.accounts);f.store.prune(true);}
 assert.ok(pair&&f.store.client(f.agent.id),'renewed every 20 days for 120 days');
 const insert=f.db.prepare('INSERT INTO agent_clients(id,name,redirect_uris,created_at) VALUES(?,?,?,?)');
 f.db.exec('BEGIN');for(let n=1;n<MAX_CLIENTS;n++)insert.run('mac_fill'+String(n).padStart(18,'0'),'fill','[]',f.clock.ms);f.db.exec('COMMIT');
 assert.equal(f.store.registerClient({name:'one too many',redirectUris:['https://c.example/cb']}),null);
 f.clock.ms+=86_400_000;
 assert.ok(f.store.registerClient({name:'after the unused ones were dropped',redirectUris:['https://c.example/cb']}));
});

test('the database opens private, and a newer schema or a shared directory is refused',{skip:process.platform==='win32'},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-agent-access-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'agent-access','agent-access.sqlite');
 const store=await openAgentAccessStore(file);
 assert.equal((await stat(join(dir,'agent-access'))).mode&0o777,0o700);assert.equal((await stat(file)).mode&0o777,0o600);
 const agent=store.registerClient({name:'kept',redirectUris:['https://a.example/cb']});store.close();
 const again=await openAgentAccessStore(file);assert.equal(again.client(agent.id).name,'kept');again.close();
 await assert.rejects(openAgentAccessStore('relative.sqlite'),/absolute/);
 await chmod(file,0o644);await assert.rejects(openAgentAccessStore(file),/file must be private/);await chmod(file,0o600);
 await chmod(join(dir,'agent-access'),0o755);await assert.rejects(openAgentAccessStore(file),/directory must be private/);await chmod(join(dir,'agent-access'),0o700);
 await mkdir(join(dir,'newer'),{mode:0o700});
 const newer=new DatabaseSync(join(dir,'newer','db.sqlite'));newer.exec('PRAGMA user_version=99');newer.close();await chmod(join(dir,'newer','db.sqlite'),0o600);
 await assert.rejects(openAgentAccessStore(join(dir,'newer','db.sqlite')),/newer than this gateway/);
});
