import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdir,mkdtemp,readdir,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {zstdCompressSync} from 'node:zlib';
import {openCreditStore} from './credit-store.mjs';
import {PILES,auditDay,dayWindow,main,readInstruction,renderReport,summaryLine} from './spend-audit.mjs';

const Y=1_000_000,DAY='2026-12-06',{start}=dayWindow(DAY),at=hours=>start+hours*3600_000;
const hash=id=>createHash('sha256').update(id).digest('hex');
const PRIVATE_WORDS=['帮我出图三张，确认','这个视频看起来怎么样','看看再说'];

// A session log as the cloud writes it: one Zstandard frame for the header, then one per event.
async function session(root,id,events,headerId=id){
 const dir=join(root,'--var-lib-muse-cloud-workspace--',id);await mkdir(dir,{recursive:true});
 const rows=[{type:'header',version:4,id:headerId,createdAt:at(0)},...events].map(row=>zstdCompressSync(Buffer.from(JSON.stringify(row)+'\n')));
 await writeFile(join(dir,'session.v4.jsonl.zstd'),Buffer.concat(rows));
}
const said=(time,kind,text)=>({type:'user/message',seq:1,time,data:{role:'user',id:'m',source:{kind},content:[{type:'text',text}]}});

async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'muse-spend-audit-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const ledgerFile=join(dir,'credit.sqlite'),genFile=join(dir,'generations.sqlite'),sessions=join(dir,'sessions');
 (await openCreditStore(ledgerFile,{migrate:true})).close();
 const db=new DatabaseSync(ledgerFile);
 const charge=(key,account,kind,yuan,created,labels={})=>db.prepare(`INSERT INTO charges(key,account,kind,state,held,micros,units_json,bot_id,bot_name,session_key,model_answered,created_at,updated_at)
  VALUES(?,?,?,'estimated',0,?,'{}',?,?,?,?,?,?)`).run(key,account,kind,Math.round(yuan*Y),labels.bot??null,labels.bot??null,labels.session??null,labels.model??null,created,created);
 charge('gen:ann:card','ann','image',0.2,at(1));
 charge('gen:ann:said','ann','image',0.2,at(2),{bot:'Muse',session:hash('sess-said')});
 charge('gen:ann:vague','ann','video',2.33,at(3),{bot:'Muse',session:hash('sess-vague')});
 charge('gen:bob:none','bob','upscale',0.26,at(4),{bot:'剪辑',session:hash('sess-none')});
 charge('gen:bob:dispatch','bob','erase',0.14,at(5),{bot:'转写16',session:hash('sess-dispatch')});
 charge('gen:ann:approved','ann','image',0.4,at(6),{bot:'Muse',session:hash('sess-approved')});
 charge('asr:job-1','ann','asr',0.5,at(7));
 charge('gen:ann:desktop','ann','image',0.2,at(8),{bot:'体验测试',session:hash('sess-desktop')});
 charge('gen:ann:yesterday','ann','image',9,start-1000,{bot:'Muse',session:hash('sess-said')});
 charge('chat:big','ann','chat',6,at(9),{bot:'改编5',model:'deepseek-v4.1-flash-1017',session:hash('sess-elsewhere')});
 for(let i=0;i<20;i++)charge('chat:many-'+i,'bob','chat',6.5,at(10)+i,{bot:'转写13'});
 charge('chat:small','ann','chat',0.1,at(11),{bot:'Muse',session:hash('sess-said')});
 for(let i=0;i<21;i++)charge('chat:unlabelled-'+i,'bob','search',5,at(11)+i);
 charge('embed:kb-1','svc-kb-embedding','embedding',0.3,at(11));
 const transfer=(key,via,actor,yuan,created)=>db.prepare('INSERT INTO transfers(request_key,leg,from_id,to_id,micros,actor,via,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(key,0,'company','p:ann',Math.round(yuan*Y),actor,via,null,created);
 transfer('console:1','console','admin',100,at(12));transfer('opening:ann','opening','system',5000,at(12));transfer('muse:1','muse','ann',10,at(13));
 const correction=(id,reason)=>db.prepare('INSERT INTO corrections(correction_id,charge_key,account,micros,reason,created_at) VALUES(?,?,?,?,?,?)').run(id,'gen:ann:said','ann',200000,reason,at(14));
 correction('p-c29-flare','主人同意补收');correction('supplier-1','剧变 reconciled');
 db.close();
 const gen=new DatabaseSync(genFile);gen.exec('CREATE TABLE generations(account_id TEXT,request_id TEXT,carded INTEGER,created_at INTEGER)');
 for(const [account,request,carded] of [['ann','card',1],['ann','said',0],['ann','vague',0],['bob','none',0]])gen.prepare('INSERT INTO generations VALUES(?,?,?,?)').run(account,request,carded,at(1));
 gen.close();
 await session(sessions,'sess-said',[said(at(2)-120000,'user',PRIVATE_WORDS[0]),{type:'tool/call',seq:2,time:at(2),data:{name:'image_generate'}}]);
 await session(sessions,'sess-vague',[said(at(3)-60000,'user','可以的！')]);
 await session(sessions,'sess-none',[said(at(4)-60000,'user',PRIVATE_WORDS[1]),said(at(4)-30000,'time-context','现在是下午')]);
 await session(sessions,'sess-dispatch',[said(at(5)-90000,'user','早上好'),{type:'agent/inbox/spliced',seq:3,time:at(5)-60000,data:{target:'x',start:0,inserted:[{role:'user',id:'d',source:{kind:'muse-coordination'},content:[{type:'text',text:'派活：擦第 3 集字幕'}]}]}}]);
 await session(sessions,'sess-approved',[said(at(6)-120000,'user',PRIVATE_WORDS[2]),said(at(6)-30000,'user-approval','approved')]);
 // A folder named like the desktop session whose log belongs to another session is not that session.
 await session(sessions,'sess-desktop',[said(at(8)-60000,'user','确认')],'sess-copied');
 return {dir,ledgerFile,genFile,sessions};
}

test('a person\'s last words are read as vague, an explicit instruction to spend, or neither',()=>{
 for(const text of ['可以的','好的！','嗯嗯','OK','继续。'])assert.deepEqual(readInstruction(text),{kind:'vague'},text);
 assert.deepEqual(readInstruction('好的，出图吧'),{kind:'said',word:'出图'});
 assert.deepEqual(readInstruction('Go ahead'),{kind:'said',word:'go'});
 assert.deepEqual(readInstruction('这张图怎么样'),{kind:'none'});
 assert.deepEqual(readInstruction(''),{kind:'none'});
 assert.throws(()=>dayWindow('12-06'),/--day must be YYYY-MM-DD/);
 assert.equal(dayWindow('2026-12-06').start,Date.parse('2026-12-05T16:00:00Z'),'a Shanghai day starts at 16:00 UTC the day before');
});

test('each spending decision of the day lands in one pile, and the report quotes nothing anyone wrote',async t=>{
 const f=await fixture(t);
 const result=auditDay({ledgerFile:f.ledgerFile,genFile:f.genFile,sessionsRoot:f.sessions,day:DAY,names:id=>({ann:'安',bob:'博'})[id]??id});
 const pileOf=kind=>result.rows.filter(row=>row.kind===kind).map(row=>row.pile);
 assert.deepEqual(result.rows.map(row=>[row.kind,row.pile]),[
  ['image','card'],['image','said'],['video','vague'],['upscale','suspicious'],['erase','dispatched'],['image','approval'],['asr','unlabelled'],['image','offserver'],
  ['transfer','console'],['transfer','automatic'],['transfer','unlabelled']]);
 assert.equal(result.rows.find(row=>row.pile==='said').why,'「确认」，2 分钟前');
 assert.equal(result.rows.find(row=>row.pile==='suspicious').why,'人最后一句没有明说要花钱，1 分钟前','injected context is not the person\'s last words');
 assert.equal(result.rows.find(row=>row.pile==='dispatched').why,'muse-coordination，1 分钟前');
 assert.deepEqual(pileOf('asr'),['unlabelled']);
 assert.equal(result.rows.some(row=>row.micros===9*Y),false,'a charge of the day before is not in this day');
 assert.deepEqual([result.piles.card.count,result.piles.suspicious.micros,result.piles.vague.micros],[1,260000,2330000]);
 assert.deepEqual(result.totals.transfer,{count:3,micros:5110*Y});
 assert.deepEqual(result.chat.calls.map(row=>[row.bot,row.micros]),[['改编5',6*Y],...Array.from({length:20},()=>['转写13',6.5*Y])]);
 assert.deepEqual(result.chat.bots,[{bot:'转写13',micros:130*Y}],'calls without a Bot label are not one Bot');
 assert.equal(result.chat.unlabelled,105*Y);
 assert.deepEqual(result.corrections.manual.map(row=>row.reason),['主人同意补收']);assert.equal(result.corrections.supplier,1);
 assert.deepEqual(result.sessions,{wanted:6,found:5,indexed:6,chat:{sessions:2,found:1,bots:[{bot:'Muse',sessions:1,found:1},{bot:'改编5',sessions:1,found:0}]}});
 const report=renderReport({...result,copiesDeleted:true});
 for(const words of PRIVATE_WORDS)assert.ok(!report.includes(words),'no conversation text: '+words);
 for(const label of Object.values(PILES))assert.ok(report.includes(label),label);
 assert.match(report,/\| 04:00 \| 博 \| 剪辑 \| 转高清 \| ¥0\.26 \| 人最后一句没有明说要花钱，1 分钟前 \|/,'times are Shanghai time');
 assert.match(report,/核完已删/);
 assert.match(report,/\| 知识库向量 \| 1 \| ¥0\.30 \|/,'the knowledge base\'s embedding charges are named');
 assert.match(report,/没有 Bot 标签的聊天和搜索当天共 ¥105\.00/);
 assert.match(report,/找会话的检查：当天带会话标签的聊天和搜索涉及 2 个会话，服务器上找到 1 个（50%）。.*按 Bot：Muse 1\/1，改编5 0\/1。/);
 const line=summaryLine({...result,copiesDeleted:true});
 assert.match(line,/^花钱核对 2026-12-06：有确认 6 笔 ¥5100\.94（含自动发放 1 笔 ¥5000\.00）；含糊 1 笔 ¥2\.33；可疑 1 笔 ¥0\.26；对不上 3 笔 ¥10\.70；可疑前几条：04:00 博 剪辑 转高清 ¥0\.26；聊天和搜索 ¥241\.10，异常 22 条；账本和生成库副本已删$/);
});

test('a session log larger than one read is followed across reads, and a frame still being written is not read',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-spend-audit-big-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const ledgerFile=join(dir,'credit.sqlite'),sessions=join(dir,'sessions');
 (await openCreditStore(ledgerFile,{migrate:true})).close();
 const db=new DatabaseSync(ledgerFile);
 db.prepare(`INSERT INTO charges(key,account,kind,state,held,micros,units_json,bot_id,session_key,created_at,updated_at) VALUES('gen:ann:big','ann','image','estimated',0,200000,'{}','Muse',?,?,?)`).run(hash('sess-big'),at(5),at(5));
 db.close();
 const noise=Array.from({length:56},(_,i)=>({type:'assistant/text',seq:i,time:at(1)+i,data:{text:randomBytes(192*1024).toString('base64')}}));
 await session(sessions,'sess-big',[...noise,said(at(4),'user','这张不错')]);
 const file=join(sessions,'--var-lib-muse-cloud-workspace--','sess-big','session.v4.jsonl.zstd');
 const torn=zstdCompressSync(Buffer.from(JSON.stringify(said(at(5)-1000,'user','确认'))+'\n'));
 await writeFile(file,Buffer.concat([await readFile(file),torn.subarray(0,torn.length-3)]));
 assert.ok((await stat(file)).size>9*1024*1024,'the log spans more than one 8 MB read');
 const result=auditDay({ledgerFile,sessionsRoot:sessions,day:DAY});
 assert.deepEqual(result.rows.map(row=>[row.pile,row.why]),[['suspicious','人最后一句没有明说要花钱，60 分钟前']]);
});

test('the command copies the live files privately, writes a private report, deletes the copies and prints one line',async t=>{
 const f=await fixture(t),out=join(f.dir,'reports'),work=join(f.dir,'tmp'),printed=[];
 await mkdir(work);
 const accounts=join(f.dir,'accounts.json');
 await writeFile(accounts,JSON.stringify({version:1,accounts:[{id:'ann',username:'ann01',hash:'h',feishuIdentities:[{name:'安安'}]},{id:'bob',username:'13812345678',hash:'h'}]}));
 assert.equal(main(['--day',DAY,'--ledger',f.ledgerFile,'--gen',f.genFile,'--sessions',f.sessions,'--accounts',accounts,'--out',out,'--tmp',work],line=>printed.push(line)),0);
 assert.match(printed[0],/^\[spend-audit\] 花钱核对 2026-12-06：有确认 6 笔/);assert.match(printed[0],/可疑前几条：04:00 138\*\*\*\*5678 剪辑 转高清 ¥0\.26；/);assert.match(printed[0],/副本已删$/);
 const report=await readFile(join(out,'2026-12-06.md'),'utf8');
 assert.match(report,/\| 03:00 \| 安安 \| Muse \| 出视频 \| ¥2\.33 \|/,'a person is named by their Feishu name');
 assert.ok(!report.includes('13812345678')&&!(await readFile(join(out,'2026-12-06.json'),'utf8')).includes('13812345678'),'a phone number is masked');
 assert.deepEqual(await readdir(work),[],'the private copies are gone');
 assert.deepEqual((await readdir(out)).sort(),['2026-12-06.json','2026-12-06.md']);
 if(process.platform!=='win32')for(const name of ['2026-12-06.json','2026-12-06.md'])assert.equal((await stat(join(out,name))).mode&0o777,0o600,name);
 const saved=JSON.parse(await readFile(join(out,'2026-12-06.json'),'utf8'));assert.equal(saved.copiesDeleted,true);assert.equal(saved.rows.length,11);
 assert.throws(()=>main(['--day',DAY,'--out',out]),/--out and --ledger are required/);
 assert.throws(()=>main(['--day','yesterday','--ledger',f.ledgerFile,'--out',out]),/--day must be YYYY-MM-DD/);
});
