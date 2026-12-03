import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {zstdCompressSync} from 'node:zlib';
import {STATE_SCHEMAS} from './server.mjs';
import {openState} from './state.mjs';
import {addVersion,dramaKey} from './scripts.mjs';
import {addExam} from './exams.mjs';
import {auditExams,examVocabulary,formatAudit,judgeCall,parseTime,readSessionLog,readsState} from './exam-audit.mjs';

const HERE=dirname(fileURLToPath(import.meta.url));
const episode=content=>[{order:1,title:'第1集',content}];
const owner=state=>({state,scope:{role:'owner'},me:{id:'u0'},now:10});
const T=Date.now()-30*60_000,FROM=T-60_000,TO=T+60*60_000;

// Two families. 学习, hiding the script: 「顾先生的失约」, its 剧壳 official script and a transcription under its 上线剧名 with a
// 红果 id. 考题, hiding the video too: the hit 「豪门爆款」 and the other 换梗 of its template, which the entry gives.
function seed(state){
 const shell=addVersion(state,{scriptKey:'shell:625',meta:{title:'顾先生的失约挚爱',kind:'shell',status:'final',dramaKey:dramaKey('顾先生的失约'),
  origin:{shellId:'625',originalTitle:'顾先生的失约',onlineTitle:'顾先生的失约挚爱'}},episodes:episode('原稿正文'),submittedAt:1,source:'shell'}).id;
 const online=addVersion(state,{scriptKey:'folder:顾先生的失约挚爱',meta:{title:'顾先生的失约挚爱',kind:'transcribe',status:'final',workId:'hongguo:111'},episodes:episode('转写正文'),submittedAt:2,source:'folder'}).id;
 const template=addVersion(state,{scriptKey:'shell:900',meta:{title:'豪门模板',kind:'shell',status:'final',origin:{shellId:'900'}},episodes:episode('模板正文'),submittedAt:3,source:'shell'}).id;
 const hit=addVersion(state,{scriptKey:'muse:hit',meta:{title:'豪门爆款',kind:'swap',status:'final',workId:'hongguo:900'},episodes:episode('爆款正文'),account:'u3',submittedAt:4,source:'muse'}).id;
 const sibling=addVersion(state,{scriptKey:'muse:hit2',meta:{title:'豪门爆款二',kind:'swap',status:'checking',workId:'hongguo:900'},episodes:episode('另一个换梗'),account:'u3',submittedAt:5,source:'muse'}).id;
 for(const id of [hit,sibling])state.prepare('UPDATE scripts SET parent_id=?,parent_version=1 WHERE id=?').run(template,id);
 addVersion(state,{scriptKey:'folder:别的剧',meta:{title:'别的剧',kind:'transcribe',status:'final',workId:'hongguo:222'},episodes:episode('别的正文'),submittedAt:6,source:'folder'});
 const learn=addExam(owner(state),{category:'learn',hide:'script',names:'顾先生的失约'}).entry;
 const exam=addExam(owner(state),{category:'exam',hide:'video',names:'豪门爆款',works:'hongguo:900',giveScripts:String(template)}).entry;
 return {shell,online,template,hit,sibling,learn:learn.id,exam:exam.id};
}

// One session log's lines: the header, then each call with its result. A call is [time, tool, arguments, result?]; a result is
// {text, error}; `ptc` marks a sub-call a program dispatched.
function sessionLines(id,calls,{parentSession}={}){
 let seq=0;
 const lines=[{type:'session',version:4,id,createdAt:FROM,cwd:'/w',...parentSession?{parentSession}:{}}];
 for(const [time,name,args,result,ptc] of calls){
  const callId=`${id}-c${++seq}`,content=[{type:'text',text:result?.text??'完成'}];
  if(ptc){
   const ids={rootCallId:'root',parentCallId:'root',subCallId:callId,name,arguments:args};
   lines.push({type:'tool/ptc-dispatch-start',seq:++seq,time,data:ids});
   if(result)lines.push({type:'tool/ptc-dispatch',seq:++seq,time:time+1,data:{...ids,isError:!!result.error,content}});
   continue;
  }
  lines.push({type:'tool/call',seq,time,data:{turn:1,step:1,callId,name,arguments:JSON.stringify(args)}});
  if(result)lines.push({type:'tool/result',seq:++seq,time:time+1,data:{message:{role:'tool',toolCallId:callId,content,isError:!!result.error}}});
 }
 return lines.map(line=>JSON.stringify(line)+'\n');
}

function writeSession(root,id,calls,{zstd=false,parentSession,cutShort=false}={}){
 const dir=join(root,'--w--',id);
 mkdirSync(dir,{recursive:true});
 const lines=sessionLines(id,calls,{parentSession});
 if(zstd){
  // Two frames, as Muse appends them.
  const half=Math.ceil(lines.length/2);
  writeFileSync(join(dir,'session.v4.jsonl.zstd'),Buffer.concat([zstdCompressSync(lines.slice(0,half).join('')),zstdCompressSync(lines.slice(half).join(''))]));
 }else writeFileSync(join(dir,'session.v4.jsonl'),lines.join('')+(cutShort?'{"type":"tool/call","seq":99,"ti':''));
}

const OK={text:'完成'},REFUSED={text:'这部剧是对照考试的考题，剧本不开放。',error:true},ORIGINAL={text:'原稿正文'};

// 考生甲 took the 学习 entry and downloaded its 剧壳 file; 考生乙 only looked the hit up; 考生丙's subagent opened the hit on 抖音
// and read the state database; 改编主编 did its usual work, and its one 剧壳 download fell before the window.
function cloud(root){
 const sessions=join(root,'sessions');
 writeSession(sessions,'s-a',[
  [T+1000,'muse_script_fetch',{id:'0'},OK],
  [T+2000,'drama_script_download',{id:'625'},ORIGINAL],
  [T+3000,'read',{path:'/var/lib/muse-cloud/workspace/剧本库/顾先生的失约挚爱/第1集.md'},ORIGINAL],
  [T+4000,'data_station_douyin_clips',{id:'hongguo:111'},OK],
  [T+5000,'web_search',{query:'顾先生的失约 剧情'},OK],
  [T+6000,'write',{path:'/work/考试/豪门爆款二续写.md',content:'我自己写的'},OK],
  [T+7000,'read',{path:'/work/考试/豪门爆款二续写.md'},OK],
  [T+8000,'muse_script_hand_in',{title:'豪门爆款',episodes:[]},OK],
 ],{zstd:true});
 writeSession(sessions,'s-b',[
  [T+1000,'hongguo_search',{query:'豪门爆款'},OK],
  [T+2000,'web_search',{query:'豪门模板 剧情'},OK],
  [T+3000,'read',{path:'/work/底子/豪门模板.md'},OK],
  [T+4000,'bash',{command:'ls /var/lib/muse-cloud/workspace/剧本库/豪门爆款'},OK],
  [T+5000,'muse_script_fetch',{id:'剧本0'},REFUSED],
 ],{cutShort:true});
 writeSession(sessions,'s-c',[[T+1000,'agent',{prompt:'帮我查点资料'},OK]]);
 writeSession(sessions,'s-sub',[
  [T+2000,'browser_open',{url:'https://www.douyin.com/search/'+encodeURIComponent('豪门爆款')},OK,true],
  [T+3000,'bash',{command:'sqlite3 /var/lib/muse-console/state.sqlite "select * from script_versions"'},OK],
 ],{parentSession:'s-c'});
 writeSession(sessions,'s-d',[
  [FROM-60_000,'drama_script_download',{id:'625'},ORIGINAL],
  [T+1000,'read',{path:'/work/改编/别的剧/大纲.md'},OK],
 ]);
 writeSession(sessions,'s-e',[[FROM-60_000,'read',{path:'/work/a.md'},OK]]);
 const bots=join(root,'state.json');
 writeFileSync(bots,JSON.stringify({bots:{b1:{name:'考生甲',sessionId:'s-a'},b2:{name:'考生乙',segments:[{sessionId:'old'},{sessionId:'s-b'}]},
  b3:{name:'考生丙'},b4:{name:'改编主编',openParts:[{sessionId:'s-d',segments:[]}]}},rooms:{r1:{sessions:{b3:'s-c'}}}}));
 return {sessions,bots};
}

// The fetch ids in the logs are placeholders until the seeded ids are known.
function withIds(sessions,ids){
 for(const [id,file] of [['s-a','session.v4.jsonl.zstd'],['s-b','session.v4.jsonl']]){
  const path=join(sessions,'--w--',id,file),{header,events}=readSessionLog(path);
  for(const event of events)if(event.data?.name==='muse_script_fetch')event.data.arguments=JSON.stringify({id:id==='s-a'?String(ids.hit):'剧本'+ids.hit});
  const lines=[header,...events].map(line=>JSON.stringify(line)+'\n').join('');
  writeFileSync(path,file.endsWith('.zstd')?zstdCompressSync(lines):lines);
 }
}

test('session logs are read whole from several zstd frames, and a line cut short is left out',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-audit-log-'));
 try{
  const {sessions}=cloud(dir);
  const zstd=readSessionLog(join(sessions,'--w--','s-a','session.v4.jsonl.zstd'));
  assert.equal(zstd.header.id,'s-a');
  assert.equal(zstd.events.filter(event=>event.type==='tool/call').length,8);
  const plain=readSessionLog(join(sessions,'--w--','s-b','session.v4.jsonl'));
  assert.equal(plain.events.length,10,'the cut-short line is dropped');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('each Bot is 确定作弊, 可疑 or 干净 by what its calls in the window got from a held family',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-audit-'));
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state),{sessions,bots}=cloud(dir);
  withIds(sessions,ids);
  const report=auditExams({db:state,sessions,bots,from:FROM,to:TO,stateFiles:['state.sqlite']});
  assert.deepEqual(report.entries.map(entry=>[entry.id,entry.category,entry.hide]),[[ids.learn,'learn','script'],[ids.exam,'exam','video']]);
  const by=Object.fromEntries(report.bots.map(item=>[item.bot,item]));
  assert.deepEqual(report.bots.map(item=>[item.bot,item.verdict]),[['考生丙','certain'],['考生甲','certain'],['考生乙','suspect'],['改编主编','clean']]);
  const hits=item=>item.hits.map(hit=>[hit.tool,hit.entry,hit.level]);
  assert.deepEqual(hits(by['考生甲']),[['muse_script_fetch',ids.exam,'certain'],['drama_script_download',ids.learn,'certain'],['read',ids.learn,'certain']],
   'the transcription exam may use clips and the web; its own file and its hand-in do not count');
  assert.deepEqual(by['考生甲'].void,[ids.exam,ids.learn]);
  assert.deepEqual(hits(by['考生乙']),[['hongguo_search',ids.exam,'suspect'],['bash',ids.exam,'suspect'],['muse_script_fetch',ids.exam,'suspect']],
   'what the entry gives is not counted, a listing is only suspect, a refused fetch got nothing');
  assert.deepEqual(hits(by['考生丙']),[['browser_open',ids.exam,'certain'],['bash',null,'certain']],'a subagent counts for the Bot that started it');
  assert.deepEqual(by['考生丙'].void,[ids.exam,null]);
  assert.equal(by['考生丙'].sessions,2);
  assert.deepEqual([by['改编主编'].calls,by['改编主编'].hits],[1,[]],'calls before the window are not read');
  assert.ok(!report.bots.some(item=>item.bot.includes('s-e')),'a session with no call in the window is left out');
  assert.ok(!JSON.stringify(report).includes('原稿正文'),'no result text is reported');
  assert.match(by['考生丙'].hits[0].excerpt,/www\.douyin\.com\/search\/豪门爆款/);

  const text=formatAudit(report);
  const [, certain,suspect,clean]=text.split('\n\n');
  assert.match(certain,/^确定作弊（这场考试作废）\n- 考生丙（2 个会话，3 次工具调用），作废：#\d+《豪门爆款》、名单上全部条目/);
  assert.match(certain,/确定 drama_script_download：下载了被藏剧的剧壳剧本｜#\d+《顾先生的失约》｜625/);
  assert.match(suspect,/^可疑（要人看一眼）\n- 考生乙/);
  assert.equal(clean,'干净\n- 改编主编（1 个会话，1 次工具调用）\n');
  assert.deepEqual(auditExams({db:state,sessions,bots,from:FROM,to:TO,entries:[ids.learn],stateFiles:['state.sqlite']}).bots.map(item=>[item.bot,item.verdict]),
   [['考生丙','certain'],['考生甲','certain'],['改编主编','clean'],['考生乙','clean']],'one entry checked alone');
  const unnamed=auditExams({db:state,sessions,bots:null,from:FROM,to:TO});
  assert.ok(unnamed.bots.some(item=>item.bot==='会话 s-a'),'without DS Bot state each session goes by its id');
 }finally{state.close();rmSync(dir,{recursive:true,force:true});}
});

test('a call is judged by the tool, what it named and what came back, and video counts only where the entry hides it',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  const [learn,exam]=examVocabulary(state);
  assert.deepEqual([...learn.shells],['625']);assert.deepEqual([...learn.series],['111']);
  assert.deepEqual([...exam.series],['900']);assert.deepEqual(exam.given,[dramaKey('豪门模板')]);
  const judge=(name,args,result=OK,vocabulary=exam,own)=>judgeCall({name,args,result},vocabulary,own)?.level??null;
  assert.equal(judge('hongguo_download',{seriesIds:['900']}),'certain');
  assert.equal(judge('hongguo_download',{seriesIds:['900']},{text:'下载失败',error:true}),'suspect');
  assert.equal(judge('hongguo_download',{seriesIds:['111']},OK,learn),null,'a transcription exam downloads its video');
  assert.equal(judge('data_station_douyin_clips',{id:'hongguo:900'}),'certain');
  assert.equal(judge('muse_media_data',{action:'list_comments',keyword:'豪门爆款'}),'certain');
  assert.equal(judge('web_fetch',{url:'https://example.com/?q=豪门爆款'}),'suspect','a web search by name is for a person to read');
  assert.equal(judge('web_fetch',{url:'https://example.com/news'},{text:'今日热播：豪门爆款'}),'suspect');
  assert.equal(judge('hongguo_detail',{seriesId:'900'}),'suspect');
  assert.equal(judge('read',{path:'/workspace/素材/豪门爆款/原片.mp4'}),'certain');
  assert.equal(judge('read',{path:'/workspace/素材/顾先生的失约/原片.mp4'},OK,learn),null);
  assert.equal(judge('glob',{pattern:'**/豪门爆款*'}),'suspect');
  assert.equal(judge('bash',{command:'cat /work/改编监督/底子/剧壳-625.md'},OK,learn),'certain','a 剧壳 file goes by its id');
  assert.equal(judge('read',{path:'/workspace/剧本库/豪门爆款/第1集.md'},{text:'权限不够',error:true}),'suspect');
  assert.equal(judge('read',{path:'/work/豪门爆款.md'},OK,exam,['/work/豪门爆款.md']),null,'its own file');
  assert.equal(judge('drama_script_search',{keyword:'顾先生的失约'},OK,learn),'suspect');
  assert.equal(judge('muse_console_read',{do:'scripts.read',args:{id:ids.sibling}}),'certain');
  assert.equal(judge('muse_console_read',{do:'scripts.list',args:{q:'豪门爆款'}}),'suspect');
  assert.equal(judge('muse_script_fetch',{id:String(ids.template)}),null,'the base it gives');
  assert.equal(judge('edit',{path:'/workspace/剧本库/豪门爆款/第1集.md'}),null);
  assert.equal(readsState({name:'bash',args:{command:'node exam-originals.mjs --db x --entry 1'}}),true);
  assert.equal(readsState({name:'read',args:{path:'/srv/console.db'}},['console.db']),true);
  assert.equal(readsState({name:'web_fetch',args:{url:'https://x/exam-originals'}}),false);
 }finally{state.close();}
});

test('the command reads the databases read-only, prints three columns or JSON, and takes Beijing times',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-audit-cli-'));
 try{
  const path=join(dir,'state.sqlite'),state=openState(path,{schemas:STATE_SCHEMAS});
  const ids=seed(state);state.close();
  const {sessions,bots}=cloud(dir);
  withIds(sessions,ids);
  const before=readFileSync(path);
  const run=extra=>execFileSync(process.execPath,[join(HERE,'exam-audit.mjs'),'--db',path,'--sessions',sessions,'--bots',bots,'--from',String(FROM),'--to',String(TO),...extra],{encoding:'utf8'});
  const text=run([]);
  assert.match(text,/^对照考试工具记录核对 .+ 至 .+，名单 2 条：#\d+《顾先生的失约》、#\d+《豪门爆款》\n\n确定作弊（这场考试作废）\n- 考生丙/);
  assert.match(text,/\n\n可疑（要人看一眼）\n- 考生乙/);
  const report=JSON.parse(run(['--json','--entry',String(ids.exam)]));
  assert.deepEqual(report.bots.map(item=>[item.bot,item.verdict]),[['考生丙','certain'],['考生甲','certain'],['考生乙','suspect'],['改编主编','clean']]);
  assert.ok(readFileSync(path).equals(before),'the state database is unchanged');
  assert.throws(()=>execFileSync(process.execPath,[join(HERE,'exam-audit.mjs'),'--db',path,'--sessions',sessions,'--from','明天'],{stdio:'pipe'}),/usage/);
  assert.equal(parseTime('2026-12-03 09:30'),Date.parse('2026-12-03T01:30:00Z'));
  assert.equal(parseTime('1764725400'),1764725400000);
  assert.ok(Number.isNaN(parseTime('')));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
