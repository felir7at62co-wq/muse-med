/**
 * The inbox command the processor runs: what it may do, what it never does, and what it records.
 *
 * Every request is answered by a stub, so these tests read like the command's own contract: only inbox routes, the
 * token never in an answer, one write per decision, and a results file that says done, already, conflict and the rest.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {invoke} from './muse-feedback-cli.mjs';

const TOKEN='T'.repeat(43);
const ID='a'.repeat(32);
const OTHER='b'.repeat(32);
const ORIGIN='https://muse.test';

/** One saved sign-in, written where the command reads it. */
async function session(dir){
  const file=join(dir,'session.json');
  await writeFile(file,JSON.stringify({baseUrl:ORIGIN,username:'ylk',revision:'r1',cookie:`__Host-muse=${TOKEN}`}),{mode:0o600});
  return file;
}

const entry=over=>({id:ID,ownerId:'u1',username:'员工',title:'导出太慢',body:'导出要等很久',category:'bug',
  status:'new',reply:'',revision:3,createdAt:'2026-11-28T01:00:00.000Z',updatedAt:'2026-11-28T01:00:00.000Z',
  attachments:[{name:'a.png',type:'image/png',size:10}],history:[{at:'2026-11-28T01:00:00.000Z',by:'员工',status:'new',reply:''}],...over});

/** A gateway/console stub that answers the Muse interface and records every call. */
function stub({entries=entry(),fail}={}){
  const calls=[];
  const fetch=async(url,init={})=>{
    const at=String(url),method=init.method??'GET';
    calls.push({url:at,method,headers:init.headers??{},body:init.body?JSON.parse(init.body):null});
    const reply=(status,value)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json; charset=utf-8'}});
    if(fail){const answer=fail({at,method,body:init.body?JSON.parse(init.body):null});if(answer)return answer;}
    if(at.includes('/muse/abilities/feedback.list')){
      const page=new URL(at).searchParams;
      return reply(200,{version:2,at:1,do:'feedback.list',result:{total:1,next:null,items:[entries]}});
    }
    if(at.includes('/muse/abilities/feedback.get'))return reply(200,{version:2,at:1,do:'feedback.get',result:entries});
    if(at.endsWith('/muse/prepare')){
      const body=JSON.parse(init.body);
      return reply(200,{state:'prepared',token:'plan',ability:body.ability,card:'处理意见：导出太慢',expiresInMs:600_000});
    }
    if(at.endsWith('/muse/commit'))return reply(200,{state:'done',at:2,ability:'feedback.handle',
      result:{item:entry({status:'resolved',reply:'修好了',revision:4})}});
    return reply(404,{error:'not_found'});
  };
  return {fetch,calls};
}

const noSleep=async()=>{};
/** A fresh folder for one test: the handover folder the person configured, as the command reads it. */
const dirOf=async()=>{
  const dir=await mkdtemp(join(tmpdir(),'muse-feedback-cli-'));
  process.env.MUSE_FEEDBACK_INBOX=dir;
  return dir;
};

test('every command works against one saved sign-in and never prints the token',async()=>{
  const dir=await dirOf();
  try{
    const file=await session(dir);
    const s=stub();
    const listed=await invoke(['list','--session',file,'--inbox',dir,'--status','unresolved','--limit','5','--pace','0'],{fetch:s.fetch,sleep:noSleep});
    assert.equal(listed.code,0);
    assert.equal(listed.value.items.length,1);
    assert.match(s.calls[0].url,/abilities\/feedback\.list\?status=unresolved&limit=5/u);
    assert.equal(s.calls[0].headers['x-muse-account-token'],TOKEN);
    assert.equal(JSON.stringify(listed.value).includes(TOKEN),false);

    const got=await invoke(['get',ID,'--session',file,'--inbox',dir,'--pace','0'],{fetch:s.fetch,sleep:noSleep});
    assert.equal(got.value.item.id,ID);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a missing or unusable sign-in stops before any request and names the file',async()=>{
  const dir=await dirOf();
  try{
    const s=stub();
    const missing=await invoke(['list','--session',join(dir,'nope.json'),'--inbox',dir],{fetch:s.fetch,sleep:noSleep});
    assert.equal(missing.code,2);
    assert.match(missing.value.message,/nope\.json/u);
    const wrong=join(dir,'wrong.json');
    await writeFile(wrong,JSON.stringify({baseUrl:ORIGIN,cookie:'other=1'}));
    const bad=await invoke(['list','--session',wrong,'--inbox',dir],{fetch:s.fetch,sleep:noSleep});
    assert.equal(bad.code,2);
    assert.equal(s.calls.length,0);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('an update prepares and performs at once, with no question to answer',async()=>{
  const dir=await dirOf();
  try{
    const file=await session(dir),s=stub();
    const done=await invoke(['update',ID,'--revision','3','--status','resolved','--reply','修好了，提交 1234abc。','--session',file,'--inbox',dir,'--pace','0'],{fetch:s.fetch,sleep:noSleep});
    assert.equal(done.code,0);
    const prepare=s.calls.find(call=>call.url.endsWith('/muse/prepare'));
    assert.deepEqual(prepare.body,{ability:'feedback.handle',id:ID,revision:3,status:'resolved',reply:'修好了，提交 1234abc。',archive:false});
    assert.ok(s.calls.some(call=>call.url.endsWith('/muse/commit')));
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a reply alone keeps the status the entry has now',async()=>{
  const dir=await dirOf();
  try{
    const file=await session(dir),s=stub({entries:entry({status:'planned',revision:5})});
    const done=await invoke(['reply',ID,'--revision','5','--reply-file',await replyFile(dir),'--session',file,'--inbox',dir,'--pace','0'],{fetch:s.fetch,sleep:noSleep});
    assert.equal(done.code,0);
    const prepare=s.calls.find(call=>call.url.endsWith('/muse/prepare'));
    assert.equal(prepare.body.status,'planned');
    assert.equal(prepare.body.reply,'补充一句');
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('bad arguments are refused before anything is sent',async()=>{
  const dir=await dirOf();
  try{
    const file=await session(dir),s=stub();
    for(const argv of [['update','not-an-id','--revision','1','--reply','x'],['update',ID,'--revision','0','--reply','x'],
      ['update',ID,'--revision','2','--reply',''],['list','--status','waiting'],['list','--limit','500'],['archive',ID],
      ['nope']]){
      const answer=await invoke([...argv,'--session',file,'--inbox',dir,'--pace','0'],{fetch:s.fetch,sleep:noSleep});
      assert.equal(answer.code,2,argv.join(' '));
    }
    assert.equal(s.calls.length,0);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a decisions file is worked through, one write per entry, results written as it goes',async()=>{
  const dir=await dirOf();
  try{
    const file=await session(dir);
    const decisions=join(dir,'decisions-f002.json');
    await writeFile(decisions,JSON.stringify({version:1,batch:'f002',items:[
      {id:ID,revision:3,status:'resolved',reply:'修好了，提交 1234abc。'},
      {id:OTHER,revision:7,status:'closed',reply:'不处理：重复。'},
    ]}));
    let n=0;
    const s=stub({fail:({at})=>{
      if(!at.endsWith('/muse/commit'))return undefined;
      n+=1;
      // The second entry reads back as already in the state the file asked for.
      if(n===2)return new Response(JSON.stringify({error:'conflict'}),{status:409,headers:{'content-type':'application/json'}});
      return undefined;
    }});
    // The conflict path reads the entry back; it already matches the second decision.
    const inner=s.fetch;
    const fetch=async(url,init)=>{
      const at=String(url);
      if(at.includes('feedback.get'))return new Response(JSON.stringify({version:2,at:1,do:'feedback.get',
        result:entry({id:OTHER,status:'closed',reply:'不处理：重复。',revision:8})}),{status:200,headers:{'content-type':'application/json'}});
      return await inner(url,init);
    };
    const answer=await invoke(['apply','--decisions',decisions,'--session',file,'--inbox',dir,'--pace','0'],{fetch,sleep:noSleep});
    assert.equal(answer.code,0);
    assert.equal(answer.value.counts.done,1);
    assert.equal(answer.value.counts.already,1);
    const written=JSON.parse(await readFile(join(dir,'results-f002.json'),'utf8'));
    assert.equal(written.items.length,2);
    assert.deepEqual(written.items.map(item=>item.result),['done','already']);
    assert.equal(JSON.stringify(written).includes(TOKEN),false);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('each failure has its own word in the results file, and a run that partly failed says so',async()=>{
  const dir=await dirOf();
  try{
    const file=await session(dir);
    const decisions=join(dir,'decisions-f003.json');
    await writeFile(decisions,JSON.stringify({batch:'f003',items:[
      {id:ID,revision:1,status:'resolved',reply:'甲'},
      {id:OTHER,revision:1,status:'resolved',reply:'乙'},
    ]}));
    let n=0;
    const s=stub({fail:({at})=>{
      if(at.endsWith('/muse/commit')&&n++===0)return new Response(JSON.stringify({error:'forbidden'}),{status:403,headers:{'content-type':'application/json'}});
      return undefined;
    }});
    const answer=await invoke(['apply','--decisions',decisions,'--session',file,'--inbox',dir,'--pace','0'],{fetch:s.fetch,sleep:noSleep});
    assert.equal(answer.code,1);
    assert.equal(answer.value.state,'partial');
    assert.deepEqual(answer.value.counts,{done:1,already:0,conflict:0,forbidden:1,not_found:0,invalid:0,unknown:0});
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a conflict whose entry now matches is already; one that does not stays a conflict',async()=>{
  const dir=await dirOf();
  try{
    const file=await session(dir);
    const decisions=join(dir,'decisions-f004.json');
    await writeFile(decisions,JSON.stringify({batch:'f004',items:[{id:ID,revision:2,status:'resolved',reply:'修好了'}]}));
    const s=stub({fail:({at})=>at.endsWith('/muse/commit')
      ? new Response(JSON.stringify({error:'conflict'}),{status:409,headers:{'content-type':'application/json'}}):undefined});
    const fetch=async(url,init)=>{
      if(String(url).includes('feedback.get'))return new Response(JSON.stringify({version:2,at:1,do:'feedback.get',
        result:entry({status:'planned',reply:'别人写的',revision:9})}),{status:200,headers:{'content-type':'application/json'}});
      return await s.fetch(url,init);
    };
    const answer=await invoke(['apply','--decisions',decisions,'--session',file,'--inbox',dir,'--pace','0'],{fetch,sleep:noSleep});
    assert.equal(answer.code,1);
    const written=JSON.parse(await readFile(join(dir,'results-f004.json'),'utf8'));
    assert.equal(written.items[0].result,'conflict');
    assert.equal(written.items[0].revision,9);
    assert.equal(written.items[0].status,'planned');
    assert.equal(written.items[0].reply,'别人写的');
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a dry run writes nothing and still says what it would do',async()=>{
  const dir=await dirOf();
  try{
    const file=await session(dir);
    const decisions=join(dir,'decisions-f005.json');
    await writeFile(decisions,JSON.stringify({batch:'f005',items:[{id:ID,revision:3,status:'resolved',reply:'甲'}]}));
    const s=stub();
    const answer=await invoke(['apply','--decisions',decisions,'--dry-run','--session',file,'--inbox',dir,'--pace','0'],{fetch:s.fetch,sleep:noSleep});
    assert.equal(answer.code,0);
    assert.equal(answer.value.dry,true);
    assert.equal(s.calls.length,0);
    assert.equal(await readFile(join(dir,'results-f005.json'),'utf8').catch(()=>null),null);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a rate limit is waited out, then the write goes through',async()=>{
  const dir=await dirOf();
  try{
    const file=await session(dir);
    let first=true;
    const slept=[];
    const s=stub({fail:({at})=>{
      if(at.endsWith('/muse/prepare')&&first){first=false;return new Response(JSON.stringify({error:'rate_limited'}),{status:429,headers:{'content-type':'application/json'}});}
      return undefined;
    }});
    const done=await invoke(['update',ID,'--revision','3','--status','resolved','--reply','甲','--session',file,'--inbox',dir,'--pace','0'],
      {fetch:s.fetch,sleep:async ms=>{slept.push(ms);}});
    assert.equal(done.code,0);
    assert.ok(slept.includes(60_000),JSON.stringify(slept));
  }finally{await rm(dir,{recursive:true,force:true});}
});

/** A reply file beside the session, for the reply-alone test. */
async function replyFile(dir){
  const file=join(dir,'reply.txt');
  await writeFile(file,'补充一句\n');
  return file;
}

test('a reply file outside the handover folder is refused, including the saved sign-in', async () => {
  const dir = await dirOf()
  try {
    const file = await session(dir)
    const s = stub()
    // The sign-in itself is the dangerous one: read as a reply, its token would reach the person who wrote in.
    for (const attempt of [file, join(dir, '..', 'session.json'), '~/x.txt', '/etc/passwd']) {
      const answer = await invoke(['reply', ID, '--revision', '3', '--reply-file', attempt, '--session', file, '--inbox', dir, '--pace', '0'],
        { fetch: s.fetch, sleep: noSleep })
      assert.equal(answer.code, 2, attempt)
    }
    assert.equal(s.calls.length, 0)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('the handover folder is the one the person configured: --inbox may only repeat it', async () => {
  const dir = await dirOf()
  const other = await mkdtemp(join(tmpdir(), 'muse-feedback-other-'))
  try {
    const file = await session(dir)
    const s = stub()
    // A folder of the caller's choosing is refused: the boundary is the configured folder, not whatever the caller names.
    const moved = await invoke(['reply', ID, '--revision', '3', '--reply-file', 'reply.txt', '--session', file, '--inbox', other, '--pace', '0'],
      { fetch: s.fetch, sleep: noSleep })
    assert.equal(moved.code, 2)
    assert.match(moved.value.message, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'), moved.value.message)
    // Without a configured folder there is nothing to compare against, so a file option is refused rather than guessed at.
    delete process.env.MUSE_FEEDBACK_INBOX
    const unnamed = await invoke(['reply', ID, '--revision', '3', '--reply-file', 'reply.txt', '--session', file, '--inbox', dir, '--pace', '0'],
      { fetch: s.fetch, sleep: noSleep })
    assert.equal(unnamed.code, 2)
    assert.match(unnamed.value.message, /MUSE_FEEDBACK_INBOX/u)
    assert.equal(s.calls.length, 0)
  } finally {
    process.env.MUSE_FEEDBACK_INBOX = dir
    await rm(other, { recursive: true, force: true })
    await rm(dir, { recursive: true, force: true })
  }
})

test('a symbolic link or a .. out of the handover folder is refused, however local the name looks', async () => {
  const dir = await dirOf()
  const outside = await mkdtemp(join(tmpdir(), 'muse-feedback-outside-'))
  try {
    const file = await session(dir)
    const s = stub()
    await writeFile(join(outside, 'secret.txt'), `${TOKEN}\n`)
    await symlink(join(outside, 'secret.txt'), join(dir, 'link.txt'))
    await symlink(outside, join(dir, 'sub'))
    await writeFile(join(dir, 'decisions-f101.json'), JSON.stringify({ batch: 'f101', items: [{ id: ID, revision: 3, status: 'resolved', reply: '甲' }] }))
    const attempts = [
      ['reply', ID, '--revision', '3', '--reply-file', 'link.txt'],
      ['apply', '--decisions', 'decisions-f101.json', '--results', 'sub/results.json'],
      ['apply', '--decisions', 'decisions-f101.json', '--results', 'sub/nested/results.json'],
      ['apply', '--decisions', join('..', 'decisions-f101.json')],
      ['attachment', ID, '0', '--out', join(homedir(), '.muse', 'x.png')],
      ['attachment', ID, '0', '--out', join('..', 'x.png')],
    ]
    for (const argv of attempts) {
      const answer = await invoke([...argv, '--session', file, '--inbox', dir, '--pace', '0'], { fetch: s.fetch, sleep: noSleep })
      assert.equal(answer.code, 2, argv.join(' '))
    }
    assert.equal(s.calls.length, 0)
  } finally {
    await rm(outside, { recursive: true, force: true })
    await rm(dir, { recursive: true, force: true })
  }
})

test('a reply the console would send back carrying the sign-in never leaves this computer', async () => {
  const dir = await dirOf()
  try {
    const file = await session(dir)
    const s = stub()
    const answer = await invoke(['update', ID, '--revision', '3', '--status', 'resolved', '--reply', `看这里 ${TOKEN}`,
      '--session', file, '--inbox', dir, '--pace', '0'], { fetch: s.fetch, sleep: noSleep })
    assert.equal(answer.code, 2)
    assert.equal(s.calls.length, 0)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('the address comes from the sign-in alone: no option and no plain http origin can move it', async () => {
  const dir = await dirOf()
  try {
    const file = await session(dir)
    const s = stub()
    // `--base` is not an option any more; an unknown one changes nothing.
    const moved = await invoke(['list', '--base', 'http://evil.example', '--session', file, '--inbox', dir, '--pace', '0'],
      { fetch: s.fetch, sleep: noSleep })
    assert.equal(moved.code, 0)
    assert.ok(s.calls.every((call) => call.url.startsWith(ORIGIN)), JSON.stringify(s.calls.map((call) => call.url)))
    // A sign-in naming a plain http origin is refused, unless a test hands in its own loopback hook.
    const insecure = join(dir, 'insecure.json')
    await writeFile(insecure, JSON.stringify({ baseUrl: 'http://evil.example', cookie: `__Host-muse=${TOKEN}` }))
    const refused = await invoke(['list', '--session', insecure, '--inbox', dir], { fetch: s.fetch, sleep: noSleep })
    assert.equal(refused.code, 2)
    const loopback = await invoke(['list', '--session', insecure, '--inbox', dir, '--pace', '0'], { fetch: s.fetch, sleep: noSleep, loopback: true })
    assert.equal(loopback.code, 2, 'loopback is http://127.0.0.1 only; a named host is still refused')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('archive and restore send the revision they were read at', async () => {
  const dir = await dirOf()
  try {
    const file = await session(dir)
    for (const command of ['archive', 'restore']) {
      const s = stub()
      const done = await invoke([command, ID, '--revision', '3', '--session', file, '--inbox', dir, '--pace', '0'],
        { fetch: s.fetch, sleep: noSleep })
      assert.equal(done.code, 0)
      const prepare = s.calls.find((call) => call.url.endsWith('/muse/prepare'))
      assert.deepEqual(prepare.body, { ability: 'feedback.archive', id: ID, revision: 3, archived: command === 'archive' })
    }
  } finally { await rm(dir, { recursive: true, force: true }) }
})
