import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {exportCalls,callQuery,listCalls,callsConnected,createConnectorSource,exportDramaSpend} from './connectors.mjs';
import {SourceError} from './sources.mjs';
import {connectorsBody,callsBody} from './pages/connectors.mjs';

function gatewayCalls(){
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE connector_calls(id TEXT PRIMARY KEY,account_id TEXT,connector TEXT,endpoint TEXT,query_json TEXT,at INTEGER,result TEXT,rows INTEGER,bytes INTEGER,ms INTEGER,cached INTEGER);
  CREATE INDEX connector_calls_at ON connector_calls(at)`);
 return db;
}
function exportDb(){const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT)');return db;}
const add=(db,id,account,at,extra={})=>db.prepare('INSERT INTO connector_calls(id,account_id,connector,endpoint,query_json,at,result,rows,bytes,ms,cached) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
 .run(id,account,extra.connector??'nexus',extra.endpoint??'nexus/day',extra.query??JSON.stringify({date:'2026-11-27'}),at,extra.result??'ok',3,120,40,0);

test('the call copy re-reads two minutes, keeps rows by id, drops old ones and refuses a table missing a column',()=>{
 const source=gatewayCalls(),target=exportDb();
 assert.equal(callsConnected(target),false);
 add(source,'c1','u1',1_000_000);add(source,'c2','u2',1_000_000);
 assert.equal(exportCalls(source,target,{retentionMs:1e12,now:2_000_000}).copied,2);
 assert.equal(callsConnected(target),true);
 add(source,'c3','u1',1_000_000-60_000);
 assert.equal(exportCalls(source,target,{retentionMs:1e12,now:2_100_000}).copied,3,'a row that arrives late within two minutes is still copied');
 assert.equal(target.prepare('SELECT count(*) n FROM connector_calls').get().n,3);
 assert.equal(exportCalls(source,target,{retentionMs:500_000,now:2_000_000}).removed,3);
 const broken=new DatabaseSync(':memory:');broken.exec('CREATE TABLE connector_calls(id TEXT,at INTEGER)');
 assert.throws(()=>exportCalls(broken,target,{retentionMs:1e12,now:1}),/call_columns_missing/);
});

test('call listings check their filters, page newest first and keep to the accounts given',()=>{
 const source=gatewayCalls(),target=exportDb(),now=Date.UTC(2026,10,27,12);
 for(let index=0;index<5;index++)add(source,'c'+index,index%2?'u2':'u1',now-index*1000,{query:JSON.stringify({keyword:'<b>剧</b>',nested:{token:'x'}})});
 add(source,'old','u1',now-40*86_400_000);
 exportCalls(source,target,{retentionMs:1e12,now});
 const query=text=>callQuery(new URLSearchParams(text),now);
 for(const bad of ['who=a%20b','connector=x','result=maybe','limit=0','limit=101','cursor=zz','from=yesterday'])assert.throws(()=>query(bad),{status:400},bad);
 const first=listCalls(target,{...query('limit=2'),accounts:null});
 assert.deepEqual(first.items.map(item=>item.id),['c0','c1']);
 assert.deepEqual(first.items[0].query,{keyword:'<b>剧</b>'},'only plain values of the query are shown');
 const second=listCalls(target,{...query('limit=2&cursor='+first.next),accounts:null});
 assert.deepEqual(second.items.map(item=>item.id),['c2','c3']);
 assert.deepEqual(listCalls(target,{...query(''),accounts:['u2']}).items.map(item=>item.account),['u2','u2']);
 assert.deepEqual(listCalls(target,{...query(''),accounts:[]}).items,[]);
 assert.ok(!listCalls(target,{...query('from=2020-01-01'),accounts:null}).items.some(item=>item.id==='old'),'the window is at most 31 days');
});

test('the connector client sends the viewer\'s own cookie, the site origin on writes, and never puts the token in an error',async()=>{
 const seen=[];
 const fetch=async(url,init)=>{seen.push({url,init});
  if(init.method==='GET')return Response.json({connectors:[{id:'nexus',state:'ready',checked_at:1764237600000,reason:null,expires_at:1765000000000},{id:'other',state:'ready'},{id:'drama-shell',state:'odd',checked_at:null,reason:'x\ny',expires_at:'soon'}]});
  if(init.method==='PUT')return JSON.parse(init.body).token==='bad-token'?Response.json({code:'invalid_request',reason:'请求参数不对'},{status:400}):Response.json({id:'nexus',state:'failed',checked_at:1764237600000,reason:'token 不对'});
  return Response.json({id:'drama-shell',state:'none',checked_at:null,reason:null});};
 const source=createConnectorSource({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',fetch});
 const states=await source.list('sess');
 assert.deepEqual(states.map(item=>[item.id,item.state,item.checkedAt]),[['nexus','ready',1764237600000],['drama-shell','failed',null]]);
 assert.deepEqual(states.map(item=>item.expiresAt),[1765000000000,null],'only a whole positive time is kept as the expiry');
 assert.equal(states[1].reason,'x y');
 assert.equal(seen[0].init.headers.cookie,'__Host-muse=sess');
 assert.deepEqual(await source.save('sess','nexus',' secret-1 ',{origin:'https://muse.test'}),{id:'nexus',state:'failed',checkedAt:1764237600000,reason:'token 不对',expiresAt:null});
 assert.equal(seen[1].url,'http://127.0.0.1:1/api/muse/connectors/nexus/token');assert.equal(seen[1].init.headers.origin,'https://muse.test');assert.equal(JSON.parse(seen[1].init.body).token,'secret-1');
 await assert.rejects(source.save('sess','nexus','bad-token',{origin:'https://muse.test'}),error=>error instanceof SourceError&&error.code==='rejected'&&error.detail==='invalid_request'&&!String(error.message+error.stack).includes('bad-token'));
 await assert.rejects(source.save('sess','nope','t',{origin:'https://muse.test'}),{code:'invalid'});
 await assert.rejects(source.save('sess','nexus','a\nb',{origin:'https://muse.test'}),{code:'invalid'});
 await source.remove('sess','drama-shell',{origin:'https://muse.test'});
 assert.equal(seen.at(-1).init.method,'DELETE');assert.equal(seen.at(-1).url,'http://127.0.0.1:1/api/muse/connectors/drama-shell/token');
});

test('the 剧变 access token goes to the gateway with the 剧变 user id typed beside it, and only its card asks for one',async()=>{
 const seen=[];
 const fetch=async(url,init)=>{seen.push({url,init});return Response.json({id:'jubian-billing',state:'ready',checked_at:1764237600000,reason:null});};
 const source=createConnectorSource({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',fetch});
 assert.equal((await source.save('sess','jubian-billing',' sk-a ',{origin:'https://muse.test',user:' 42 '})).state,'ready');
 assert.equal(seen[0].url,'http://127.0.0.1:1/api/muse/connectors/jubian-billing/token');assert.deepEqual(JSON.parse(seen[0].init.body),{token:'sk-a',user:42});
 for(const user of [undefined,'','0','042','4.2','abc','2147483648','12345678901'])await assert.rejects(source.save('sess','jubian-billing','sk-a',{origin:'https://muse.test',user}),{code:'invalid'},String(user));
 assert.equal(seen.length,1,'nothing is sent without a valid user id');
 await source.save('sess','nexus','t',{origin:'https://muse.test',user:'42'});assert.deepEqual(JSON.parse(seen[1].init.body),{token:'t'});
 const html=connectorsBody({base:'/console',csrf:'t',states:[{id:'nexus',state:'none',checkedAt:null,reason:null},{id:'jubian-billing',state:'expired',checkedAt:1764237600000,reason:'剧变说访问令牌或用户 ID 不对'}],focus:'jubian-billing',error:{id:'jubian-billing',code:'invalid_request'}});
 const card=html.slice(html.indexOf('id="jubian-billing"'));
 assert.equal((html.match(/name="user"/g)??[]).length,1);assert.match(card,/name="user"/);
 assert.match(card,/剧变对账令牌/);assert.match(card,/系统访问令牌/);assert.match(card,/placeholder="访问令牌"/);assert.match(card,/没存上：用户 ID 或令牌格式不对/);assert.match(card,/剧变说访问令牌或用户 ID 不对/);
 assert.doesNotMatch(html.slice(0,html.indexOf('id="jubian-billing"')),/name="user"|用户 ID/);
});

test('a card shows the expiry its token states, says 快到期 within the warning and 已过期 after it',()=>{
 const now=Date.UTC(2026,11,5,2),day=86_400_000;
 const html=connectorsBody({base:'/console',csrf:'t',now,warnMs:3*day,states:[{id:'nexus',state:'ready',checkedAt:null,reason:null,expiresAt:now-1000},{id:'drama-shell',state:'ready',checkedAt:null,reason:null,expiresAt:now+2*day},{id:'jubian',state:'ready',checkedAt:null,reason:null,expiresAt:now+10*day}]});
 const card=id=>{const from=html.indexOf('id="'+id+'"');return html.slice(from,html.indexOf('</div>',from));};
 assert.match(card('nexus'),/已过期/);assert.match(card('drama-shell'),/快到期/);assert.match(card('drama-shell'),/12\/07 10:00:00 到期/);
 assert.match(card('jubian'),/已连接/);assert.match(card('jubian'),/到期/);
 const off=connectorsBody({base:'/console',csrf:'t',now,warnMs:0,states:[{id:'nexus',state:'ready',checkedAt:null,reason:null,expiresAt:now-1000},{id:'drama-shell',state:'ready',checkedAt:null,reason:null,expiresAt:now+2*day}]});
 assert.doesNotMatch(off,/快到期/,'with the warning off a card says nothing before the expiry');assert.match(off,/已过期/);assert.match(off,/12\/07 10:00:00 到期/);
 // The account-token card says it is not the gateway's 剧变 service key, so an empty one does not read as broken generation.
 assert.match(card('jubian'),/剧变账号令牌/);assert.match(card('jubian'),/和网关调剧变模型用的服务密钥是两回事/);assert.doesNotMatch(card('nexus'),/服务密钥/);
});

test('connector pages escape what they show and never echo a token',()=>{
 const html=connectorsBody({base:'/console',csrf:'t',states:[{id:'nexus',state:'failed',checkedAt:null,reason:'<b>连不上</b>'},{id:'drama-shell',state:'ready',checkedAt:1764237600000,reason:null}],focus:'nexus',error:{id:'nexus',code:'rejected'}});
 assert.ok(html.includes('&lt;b&gt;连不上'));assert.ok(!html.includes('<b>连不上'));
 assert.match(html,/class="card cc on" id="nexus"/);assert.ok(html.includes('网关不收这个 token'));
 assert.equal((html.match(/type="password"/g)??[]).length,2,'one card for each connector the gateway keeps');assert.doesNotMatch(html,/剧变/);assert.ok(!/type="password"[^>]*value=/.test(html));
 assert.equal((html.match(/>删除</g)??[]).length,2,'only connectors with a stored token offer 删除');
 const calls=callsBody({base:'/console',items:[{id:'c',at:0,account:'u1',connector:'nexus',endpoint:'nexus/day',query:{keyword:'<i>x</i>'},result:'unauthorized',rows:null,bytes:null,ms:12,cached:false}],next:null,filters:{who:null,connector:null,result:null},people:null,nameOf:()=>'<u>甲</u>',connected:true});
 assert.ok(calls.includes('&lt;i&gt;x')&&calls.includes('&lt;u&gt;甲')&&calls.includes('已过期'));assert.ok(!calls.includes('<i>x'));
 assert.ok(!calls.includes('<select'),'people who only see themselves get no person picker');
});

test('the per-drama spend copy replaces the table when the gateway fetched again, and only then',()=>{
 const source=new DatabaseSync(':memory:'),target=exportDb();
 source.exec('CREATE TABLE drama_spend(drama_title TEXT PRIMARY KEY,online_title TEXT,spend_fen INTEGER,spend_through TEXT,fetched_at INTEGER)');
 const put=source.prepare('INSERT OR REPLACE INTO drama_spend VALUES(?,?,?,?,?)');
 put.run('《盛夏》','盛夏芬德拉',61234550,'2026-11-27',1000);put.run('别的剧',null,100,'2026-11-27',1000);
 assert.deepEqual(exportDramaSpend(source,target),{copied:2,fetchedAt:1000});
 assert.deepEqual(exportDramaSpend(source,target),{skipped:'unchanged'});
 source.exec('DELETE FROM drama_spend');put.run('《盛夏》','盛夏芬德拉',70000000,'2026-11-28',2000);
 assert.equal(exportDramaSpend(source,target).copied,1);
 assert.deepEqual(target.prepare('SELECT drama_title,spend_fen FROM drama_spend').all().map(row=>({...row})),[{drama_title:'《盛夏》',spend_fen:70000000}],'a drama gone from the gateway table is gone here too');
 const broken=new DatabaseSync(':memory:');broken.exec('CREATE TABLE drama_spend(drama_title TEXT)');
 assert.throws(()=>exportDramaSpend(broken,target),/drama_spend_columns_missing/);
});
