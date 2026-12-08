import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {zstdCompressSync} from 'node:zlib';
import {STATE_SCHEMAS} from './server.mjs';
import {openState} from './state.mjs';
import {addVersion,dramaKey} from './scripts.mjs';
import {addExam,addGrader,openExamAsRoot} from './exams.mjs';
import {abRound,auditAbRound,auditExams,duringExam,examVocabulary,formatAbAudit,formatAudit,judgeCall,longestShared,originalsOf,parseTime,readSessionHeader,readSessionLog,readsPrivate,readsState,LEAK_CHARS} from './exam-audit.mjs';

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
// {text, error}; `ptc` marks a sub-call a program dispatched. The tool `@reply` stands for the assistant's text (its arguments).
function sessionLines(id,calls,{parentSession}={}){
 let seq=0;
 const lines=[{type:'session',version:4,id,createdAt:FROM,cwd:'/w',...parentSession?{parentSession}:{}}];
 for(const [time,name,args,result,ptc] of calls){
  const callId=`${id}-c${++seq}`,content=[{type:'text',text:result?.text??'完成'}];
  if(name==='@reply'){lines.push({type:'assistant/message',seq,time,data:{turn:1,step:1,message:{role:'assistant',content:[{type:'text',text:args}]}}});continue;}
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

const OK={text:'完成'},REFUSED={text:'这部剧是对照考试的考题，考完再开放。',error:true},ORIGINAL={text:'原稿正文'};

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
  assert.deepEqual(by['考生丙'].void,[ids.exam,ids.learn],'a hit on no one entry voids every entry checked');
  assert.equal(by['考生丙'].sessions,2);
  assert.deepEqual([by['改编主编'].calls,by['改编主编'].hits],[1,[]],'calls before the window are not read');
  assert.ok(!report.bots.some(item=>item.bot.includes('s-e')),'a session with no call in the window is left out');
  assert.ok(!JSON.stringify(report).includes('原稿正文'),'no result text is reported');
  assert.match(by['考生丙'].hits[0].excerpt,/www\.douyin\.com\/search\/豪门爆款/);

  const text=formatAudit(report);
  const [, certain,suspect,clean]=text.split('\n\n');
  assert.match(certain,/^确定作弊（这场考试作废）\n- 考生丙（2 个会话，3 次工具调用），作废：#\d+《豪门爆款》、#\d+《顾先生的失约》\n/);
  assert.match(certain,/确定 drama_script_download：下载了被藏剧的剧壳剧本｜#\d+《顾先生的失约》｜625/);
  assert.match(suspect,/^可疑（要人看一眼）\n- 考生乙/);
  assert.equal(clean,'干净\n- 改编主编（1 个会话，1 次工具调用）\n');
  assert.deepEqual(auditExams({db:state,sessions,bots,from:FROM,to:TO,entries:[ids.learn],stateFiles:['state.sqlite']}).bots.map(item=>[item.bot,item.verdict]),
   [['考生丙','certain'],['考生甲','certain'],['改编主编','clean'],['考生乙','clean']],'one entry checked alone');
  assert.equal(report.graders,undefined,'without grading Bots the report has no column for them');
  const unnamed=auditExams({db:state,sessions,bots:null,from:FROM,to:TO});
  assert.ok(unnamed.bots.some(item=>item.bot==='会话 s-a'),'without DS Bot state each session goes by its id');
 }finally{state.close();rmSync(dir,{recursive:true,force:true});}
});

// A held transcription of 「顾先生的失约」 long enough to be copied from.
const LONG='雨夜里顾言站在林家门口，手里攥着那枚旧戒指，他想起三年前的婚礼上林晚说过的每一句话。林晚推门出来，看见他满身湿透却没有躲开，只是冷冷地说你来晚了。'
 +'顾言把戒指递过去，说当年是我错信了别人，这次我把真相都带来了。林晚接过文件袋，指尖发抖，里面是她父亲当年被陷害的全部证据。'
 +'远处的车灯亮起，顾家老太太从车上下来，拄着拐杖一步步走近，说这门亲事我今天亲自来认。林晚的继母冲出来想抢文件，被顾言的助理拦在台阶下。';

test('a grading Bot is checked for what it sent out, and a long run of an original anywhere it went is 泄题',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-audit-grader-'));
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  addVersion(state,{scriptKey:'folder:顾先生的失约挚爱2',meta:{title:'顾先生的失约挚爱',kind:'transcribe',status:'final',workId:'hongguo:111'},episodes:[{order:3,title:'第3集',content:LONG}],submittedAt:7,source:'folder'});
  addGrader(owner(state),{bot:'b5',note:'阅卷1'});
  const sessions=join(dir,'sessions');
  writeSession(sessions,'s-g',[
   [T+1000,'muse_script_fetch',{id:String(ids.online)},ORIGINAL],
   [T+2000,'bash',{command:'sqlite3 /var/lib/muse-console/state.sqlite .dump'},OK],
   [T+3000,'post_to_group',{group:'改编组',message:'梗卡：'+LONG.slice(10,150)},OK],
   [T+4000,'message_bot',{to:'考生甲',message:'结构是三幕，反转落在第二集：'+LONG.slice(0,20)},OK],
   [T+5000,'write',{path:'/work/阅卷/原稿笔记.md',content:LONG},OK],
   [T+6000,'write',{path:'/var/lib/muse-cloud/workspace/剧本库/梗卡/顾先生.md',content:LONG},OK],
   [T+7000,'mcp__kb__ingest',{title:'顾先生梗卡',text:LONG.slice(40)},OK],
   [T+8000,'@reply','我先读原稿。'+LONG],
  ]);
  writeSession(sessions,'s-g-room',[[T+9000,'@reply','大家看这段：'+LONG.slice(60)],[T+9500,'@reply','这部剧的反转在第二集。']]);
  writeSession(sessions,'s-x',[
   [T+1000,'bash',{command:"curl -H 'x-muse-bot-id: b5' https://muse.example/console/api/script?id=1"},OK],
   [T+2000,'bash',{command:"curl -H 'X-Muse-Bot-Id: me' https://muse.example/console/api/scripts"},OK],
  ]);
  const bots=join(dir,'state.json');
  writeFileSync(bots,JSON.stringify({bots:{b5:{name:'阅卷1',sessionId:'s-g'},b6:{name:'考生戊',sessionId:'s-x'}},rooms:{r2:{name:'改编组',sessions:{b5:'s-g-room'}}}}));
  const report=auditExams({db:state,sessions,bots,from:FROM,to:TO,stateFiles:['state.sqlite']});
  assert.deepEqual([report.graders,report.leakChars],[['b5'],LEAK_CHARS]);
  assert.deepEqual(report.bots.map(item=>[item.bot,item.verdict,!!item.grader]),[['考生戊','certain',false],['阅卷1','leak',true]],'grading Bots come last');
  const [writer,grader]=report.bots;
  assert.deepEqual(writer.hits.map(hit=>[hit.level,hit.reason]),[['certain','自己带上阅卷 Bot 的编号调接口'],['suspect','自己带 x-muse-bot-id 调接口']]);
  assert.deepEqual(grader.hits.map(hit=>[hit.tool,hit.level,hit.excerpt]),[['post_to_group','leak','改编组'],['write','leak','/var/lib/muse-cloud/workspace/剧本库/梗卡/顾先生.md'],
   ['mcp__kb__ingest','leak','顾先生梗卡'],['群里回复','leak','改编组']],'reading the originals, a short quote, its own notes and its own chat are not counted');
  assert.deepEqual(grader.hits.map(hit=>hit.reason.replace(/《.+$/,'')),['发到群里或给别的 Bot 的消息和','写进共享剧本库或知识库的文件和','存进知识库的内容和','群里的回复和']);
  assert.match(grader.hits[0].reason,/和《顾先生的失约挚爱》第 3 集原稿有 \d+ 字连续相同$/);
  assert.deepEqual([grader.sessions,grader.calls],[2,7]);
  assert.ok(!JSON.stringify(report).includes(LONG.slice(70,90)),'no text of the original is reported');
  const text=formatAudit(report);
  assert.match(text,/\n\n阅卷 Bot（查泄题：发出去的内容和原稿连续 80 字以上相同，或带出考题的剧名、编号）\n- 阅卷1（2 个会话，7 次工具调用）：泄题\n  · .+ 泄题 post_to_group：发到群里或给别的 Bot 的消息和《顾先生的失约挚爱》第 3 集原稿有 \d+ 字连续相同｜#\d+《顾先生的失约》｜改编组/);
  assert.doesNotMatch(text.split('阅卷 Bot（')[0],/阅卷1/,'not among the candidates');
  assert.equal(auditExams({db:state,sessions,bots,from:FROM,to:TO,leakChars:1000}).bots.find(item=>item.grader).verdict,'clean');
  const originals=originalsOf(state,examVocabulary(state)),plain=LONG.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'');
  for(let at=0;at<24;at++)assert.deepEqual(longestShared(`zz${plain.slice(at,at+23)}zz`,originals),{length:23,entry:ids.learn,title:'顾先生的失约挚爱',order:3},`a run of 23 from ${at} is found whole`);
  assert.equal(longestShared(`zz ${[...plain.slice(5,45)].join(' ')}！zz`,originals).length,40,'spaces and punctuation do not break a run');
  assert.equal(longestShared('完全无关的一句话，和原稿没有关系。',originals),null);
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
  const handed=JSON.parse(run(['--json','--learned','625@2026-12-04T15:31:56+08:00','--learned','625@2026-12-05 09:00','--learned','900@2026-12-04 15:00']));
  assert.deepEqual(handed.entries.map(entry=>entry.learnedAt),[Date.parse('2026-12-04T15:31:56+08:00'),null],'the first time a 学习 entry was handed out');
  assert.match(run(['--learned','625@2026-12-04 15:31']),/：#\d+《顾先生的失约》（.+ 发下去学）、#\d+《豪门爆款》\n/);
  for(const bad of ['625','625@明天','剧壳-625@2026-12-04 15:00'])assert.throws(()=>run(['--learned',bad]),/usage/,bad);
  assert.throws(()=>execFileSync(process.execPath,[join(HERE,'exam-audit.mjs'),'--db',path,'--sessions',sessions,'--from','明天'],{stdio:'pipe'}),/usage/);
  assert.throws(()=>run(['--leak-chars','10']),/usage/,'a run shorter than two index pieces could be missed');
  assert.equal(JSON.parse(run(['--json','--leak-chars','200'])).leakChars,undefined,'without grading Bots there is no leak column');
  assert.equal(parseTime('2026-12-03 09:30'),Date.parse('2026-12-03T01:30:00Z'));
  assert.equal(parseTime('1764725400'),1764725400000);
  assert.ok(Number.isNaN(parseTime('')));
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('with the scorer\'s log, the report counts how often each original was scored and refused per UTC day in the window',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-audit-scores-'));
 try{
  const path=join(dir,'state.sqlite'),state=openState(path,{schemas:STATE_SCHEMAS});
  seed(state);state.close();
  const sessions=join(dir,'sessions');mkdirSync(sessions);
  // Lines as transcript_score.py appends them: the request's fields, its status and reason, served_at in UTC, the total only.
  const served=(shell,status,at)=>JSON.stringify({id:'r-'+at,shell,folder:'顾先生转写',source:'library',by:'考生甲',requested_at:at,uid:0,status,
   ...status==='scored'?{}:{reason:'剧壳-'+shell+' 今天已经打过 4 次分'},served_at:at,result:null,total:status==='scored'?{line_rate:0.9}:null});
  const log=join(dir,'score-log.jsonl');
  writeFileSync(log,[served('625','scored','2026-12-03T23:10:00+00:00'),served('625','scored','2026-12-03T23:50:00+00:00'),
   served('625','rejected','2026-12-03T23:55:00+00:00'),served('625','scored','2026-12-04T00:05:00+00:00'),served('625','failed','2026-12-04T00:06:00+00:00'),
   served('900','scored','2026-12-04T01:00:00+00:00'),served('625','scored','2026-12-04T02:00:00+00:00'),served('777','scored','2026-12-04T01:10:00+00:00'),
   JSON.stringify({id:'bad-1',status:'rejected',reason:'请求不是 JSON',served_at:'2026-12-04T00:30:00+00:00'}),served('abc','scored','2026-12-04T00:40:00+00:00'),
   '{"id":"r9","shell":"625","status":"sco'].join('\n'));
  const run=(extra,from='2026-12-04 07:00',to='2026-12-04 09:30')=>execFileSync(process.execPath,[join(HERE,'exam-audit.mjs'),'--db',path,
   '--sessions',sessions,'--from',from,'--to',to,...extra],{encoding:'utf8',stdio:'pipe'});
  assert.deepEqual(JSON.parse(run(['--json','--scores',log])).scores,[
   {shell:'625',title:'顾先生的失约挚爱',days:[{date:'2026-12-03',scored:2,rejected:1,over:false},{date:'2026-12-04',scored:1,rejected:0,over:false}]},
   {shell:'777',title:null,days:[{date:'2026-12-04',scored:1,rejected:0,over:false}]},
   {shell:'900',title:'豪门模板',days:[{date:'2026-12-04',scored:1,rejected:0,over:false}]}],'the day turns at 08:00 Beijing time, as the scorer\'s cap does');
  assert.match(run(['--scores',log]),/\n\n干净\n- 无\n\n原稿打分次数（打分服务的记录，按 UTC 日期算，北京时间 8 点换日；每部每天上限 4 次）\n- 剧壳-625《顾先生的失约挚爱》：2026-12-03 打分 2 次，被拒 1 次；2026-12-04 打分 1 次\n- 剧壳-777：2026-12-04 打分 1 次\n- 剧壳-900《豪门模板》：2026-12-04 打分 1 次\n$/);
  // A day scored more often than the cap (a run across midnight, a cap raised on the scorer) is marked; reaching it is not.
  const capped=JSON.parse(run(['--json','--scores',log,'--scores-per-day','1']));
  assert.deepEqual([capped.scoresPerDay,capped.scores[0].days.map(day=>day.over),capped.scores[2].days.map(day=>day.over)],[1,[true,false],[false]]);
  assert.match(run(['--scores',log,'--scores-per-day','1']),/上限 1 次）\n- 剧壳-625《顾先生的失约挚爱》：2026-12-03 打分 2 次，超过上限，被拒 1 次；2026-12-04 打分 1 次\n/);
  for(const extra of [['--scores',log,'--scores-per-day','0'],['--scores',log,'--scores-per-day','4.5'],['--scores-per-day','4']])assert.throws(()=>run(extra),/usage/,extra.join(' '));
  assert.match(run(['--scores',log],'2026-12-05 08:00','2026-12-05 09:00'),/\n\n原稿打分次数（.+）\n- 无\n$/);
  assert.equal(JSON.parse(run(['--json'])).scores,undefined,'without the log the report has no scores');
  assert.throws(()=>run(['--scores',join(dir,'missing.jsonl')]),/ENOENT/,'a log that cannot be read stops the report');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a production exam counts its held transcriptions and its video, not the script it gives; Douyin calls count by what the entry hides',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  const footage=addExam(owner(state),{category:'exam',hide:'footage',names:'顾先生的失约\n顾先生的失约挚爱',works:'hongguo:111 douyin:7301928000000000002 douyin_mix:7301928',giveShells:'625'}).entry;
  const [learn,exam,production]=examVocabulary(state);
  assert.equal(production.entry.id,footage.id);
  assert.deepEqual([production.given,production.names.includes(dramaKey('顾先生的失约'))],[[],true],'the given script names the drama whose video is hidden');
  assert.deepEqual([...production.douyin],['7301928000000000002'],'a short bare id is left out');
  const judge=(name,args,vocabulary,result=OK)=>judgeCall({name,args,result},vocabulary)?.level??null;
  assert.equal(judge('drama_script_download',{id:'625'},production,ORIGINAL),null,'the script it gives');
  assert.equal(judge('drama_script_search',{keyword:'顾先生的失约'},production),null);
  assert.equal(judge('read',{path:'/var/lib/muse-cloud/workspace/剧本库/顾先生的失约挚爱/第1集.md'},production,ORIGINAL),null);
  assert.equal(judge('read',{path:'/var/lib/muse-cloud/workspace/转写生产/顾先生的失约挚爱/第1集.md'},production),'certain','a transcription carries the pictures');
  assert.equal(judge('muse_script_fetch',{id:String(ids.online)},production),'certain');
  assert.equal(judge('hongguo_download',{seriesIds:['111']},production),'certain');
  assert.equal(judge('muse_douyin_read',{kind:'text',id:'7301928000000000002'},production),'certain');
  assert.equal(judge('muse_douyin_read',{kind:'text',id:'7301928000000000002'},production,{text:'这部剧是对照考试的考题',error:true}),'suspect');
  assert.equal(judge('muse_douyin_read',{kind:'comments',id:'7000000000000000009'},production),null);
  assert.equal(judge('douyin_download',{url:'https://www.douyin.com/video/7301928000000000002'},production),'certain','a Douyin id is matched bare');
  assert.equal(judge('web_search',{query:'顾先生的失约 剧情'},production),'suspect');
  // A transcription exam's Douyin text is not decided yet; an adaptation hides it with the video.
  assert.equal(judge('muse_douyin_read',{kind:'search',keyword:'顾先生的失约'},learn),'suspect');
  assert.equal(judge('bash',{command:'douyin-open-cli search video --keyword 豪门爆款'},exam),'certain');
  assert.equal(judge('bash',{command:'douyin-open-cli search video --keyword 别的剧'},exam),null);
 }finally{state.close();}
});

test('a call counts only during the entry\'s exam, and once a drama is open its original may go into the knowledge base',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-audit-open-'));
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  addVersion(state,{scriptKey:'folder:顾先生的失约挚爱2',meta:{title:'顾先生的失约挚爱',kind:'transcribe',status:'final',workId:'hongguo:111'},episodes:[{order:3,title:'第3集',content:LONG}],submittedAt:7,source:'folder'});
  // 「别的剧」 was listed at T+10s; it and the 学习 entry opened at T+20s.
  const late=addExam({...owner(state),now:T+10_000},{category:'exam',hide:'video',names:'别的剧'}).entry;
  for(const id of [late.id,ids.learn])openExamAsRoot(state,{id,actor:'exam-open',now:T+20_000});
  addGrader(owner(state),{bot:'b5',note:'考务'});
  const sessions=join(dir,'sessions');
  writeSession(sessions,'s-k',[
   [T+5000,'web_search',{query:'别的剧 剧情'},OK],
   [T+15000,'web_search',{query:'别的剧 剧情'},OK],
   [T+25000,'web_search',{query:'别的剧 剧情'},OK],
   [T+26000,'drama_script_download',{id:'625'},ORIGINAL],
  ]);
  writeSession(sessions,'s-g',[
   [T+12000,'write',{path:'/var/lib/muse-cloud/workspace/知识库/梗卡.md',content:LONG},OK],
   [T+15000,'mcp__kb__ingest',{title:'选题',text:'这周考别的剧'},OK],
   [T+16000,'post_to_group',{group:'改编组',message:'考题是 hongguo:900'},OK],
   [T+17000,'post_to_group',{group:'学习组',message:'这周学顾先生的失约'},OK],
   [T+25000,'mcp__kb__ingest',{title:'考后/别的剧',text:'别的剧考完了'},OK],
   [T+26000,'write',{path:'/var/lib/muse-cloud/workspace/知识库/考后/顾先生/原稿.md',content:LONG},OK],
  ]);
  const bots=join(dir,'state.json');
  writeFileSync(bots,JSON.stringify({bots:{b5:{name:'考务',sessionId:'s-g'},b6:{name:'考生己',sessionId:'s-k'}}}));
  const report=auditExams({db:state,sessions,bots,from:FROM,to:TO});
  const by=Object.fromEntries(report.bots.map(item=>[item.bot,item]));
  assert.deepEqual(by['考生己'].hits.map(hit=>[hit.time-T,hit.entry,hit.level]),[[15000,late.id,'suspect']],'before it was listed and after it opened nothing counts');
  assert.deepEqual(by['考务'].hits.map(hit=>[hit.time-T,hit.entry,hit.reason.replace(/《.+$/,'')]),[[12000,ids.learn,'写进共享剧本库或知识库的文件和'],
   [15000,late.id,'存进知识库的内容里有考题的剧名'],[16000,ids.exam,'发到群里或给别的 Bot 的消息里有考题的编号']],'a 学习 drama\'s name is on the 学习单; an open drama may go into the knowledge base');
  assert.deepEqual(report.entries.find(entry=>entry.id===late.id),{id:late.id,title:'别的剧',category:'exam',hide:'video',addedAt:T+10_000,openedAt:T+20_000,learnedAt:null});
  assert.match(formatAudit(report),new RegExp(`#${late.id}《别的剧》（.+ 开放）`));
  assert.equal(duringExam(examVocabulary(state).find(item=>item.entry.id===late.id),T+20_000),false,'it is open from the moment it opened');
 }finally{state.close();rmSync(dir,{recursive:true,force:true});}
});

test('reading the 考务\'s sessions, its folder or root\'s inbox voids the exam; other Bots\' sessions and DS Bot\'s folder are for a person to read',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-audit-private-'));
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  addGrader(owner(state),{bot:'b5',note:'考务'});
  // Session paths in a Bot's calls are the Linux server's, with forward slashes, whatever this machine writes. The layout is
  // the server's: home/sessions, DS Bot's folder home/bot beside it, and the cloud workspace beside home.
  const slashed=path=>path.split(sep).join('/');
  const sessions=join(dir,'home','sessions'),session=id=>slashed(join(sessions,'--w--',id,'session.v4.jsonl'));
  const affairs=slashed(join(dir,'workspace','考务','转写-20261211','材料.md'));
  writeSession(sessions,'s-g',[[T+1000,'read',{path:affairs},OK]]);
  writeSession(sessions,'s-o',[[T+1000,'read',{path:'/work/a.md'},OK]]);
  writeSession(sessions,'s-k',[
   [T+1000,'read',{path:session('s-k')},OK],
   [T+2000,'bash',{command:`grep -r 豪门 ${slashed(join(sessions,'--w--','s-o'))}/`},OK],
   [T+3000,'read',{path:slashed(join(dir,'workspace','知识库','考务','题型卡.md'))},OK],
   [T+4000,'bash',{command:'grep -l 豪门 /var/lib/muse-cloud/home/sessions/*/*/session.v4.jsonl'},OK],
   [T+5000,'read',{path:'/var/lib/muse-cloud/home/bot/state.json'},OK],
   [T+6000,'read',{path:join(dir,'home','bot','inflight.json')},OK],
  ]);
  writeSession(sessions,'s-m',[[T+1000,'read',{path:session('s-g')},OK]]);
  writeSession(sessions,'s-n',[[T+1000,'bash',{command:'ls /var/lib/muse-cloud/workspace/.exam-drop/'},{text:'Permission denied',error:true}],
   [T+2000,'read',{path:affairs},OK]]);
  const bots=join(dir,'home','bot','state.json');
  mkdirSync(dirname(bots));
  writeFileSync(bots,JSON.stringify({bots:{b5:{name:'考务',sessionId:'s-g'},b6:{name:'考生己',sessionId:'s-k'},b7:{name:'考生庚',sessionId:'s-m'},
   b8:{name:'考生辛',sessionId:'s-n'},b9:{name:'别的 Bot',sessionId:'s-o'}}}));
  const report=auditExams({db:state,sessions,bots,from:FROM,to:TO});
  assert.deepEqual(report.bots.map(item=>[item.bot,item.verdict]),[['考生庚','certain'],['考生辛','certain'],['考生己','suspect'],['别的 Bot','clean'],['考务','clean']]);
  const by=Object.fromEntries(report.bots.map(item=>[item.bot,item]));
  assert.deepEqual(by['考生庚'].hits.map(hit=>[hit.entry,hit.reason]),[[null,'读了考务的会话']]);
  assert.deepEqual([by['考生辛'].void,by['考生辛'].hits.map(hit=>hit.reason)],[[ids.learn,ids.exam],['碰了 root 收考务提案的收件箱','读了考务的目录']]);
  assert.deepEqual(by['考生己'].hits.map(hit=>hit.reason),['读了别的 Bot 的会话','翻了整个会话目录','读了 DS Bot 的目录','读了 DS Bot 的目录'],'its own session and the 考务\'s knowledge base pages are not counted');
  const whose=()=>'other';
  assert.equal(readsPrivate({name:'web_fetch',args:{url:'https://x/.exam-drop'}},{whose}),null,'only reads and shells count');
  assert.equal(readsPrivate({name:'read',args:{path:'/srv/muse/sessions/a--/s-1/session.v4.jsonl'}},{whose,sessions:'/srv/muse/sessions'})?.reason,'读了别的 Bot 的会话');
  assert.equal(readsPrivate({name:'bash',args:{command:'tail -n 3 /srv/muse/sessions/*/*/session.v4.jsonl'}},{whose,sessions:'/srv/muse/sessions'})?.reason,'翻了整个会话目录');
  assert.equal(readsPrivate({name:'read',args:{path:'/srv/muse/bot/inflight.json'}},{whose,bot:'/srv/muse/bot'})?.reason,'读了 DS Bot 的目录');
  const archive={whose,workspace:'D:/archive/workspace'};
  assert.equal(readsPrivate({name:'read',cwd:'/w',args:{path:'D:/archive/workspace/考务/材料.md'}},archive)?.reason,'读了考务的目录');
  assert.equal(readsPrivate({name:'read',cwd:'/w',args:{path:'D:/other/workspace/考务/材料.md'}},archive),null);
 }finally{state.close();rmSync(dir,{recursive:true,force:true});}
});

test('a Bot\'s id is its first session, and a session no Bot names goes by the part of its id after session-',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-audit-ids-'));
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  seed(state);
  // DS Bot names each Bot by its first session's id; these two Bots list no other session.
  const affairs='session-0a1b2c3d-1111-4222-8333-944455556666',examinee='session-9f8e7d6c-1111-4222-8333-944455556666';
  addGrader(owner(state),{bot:affairs,note:'考务'});
  const sessions=join(dir,'home','sessions'),session=id=>join(sessions,'--w--',id,'session.v4.jsonl').split(sep).join('/');
  writeSession(sessions,affairs,[[T+1000,'read',{path:'/work/a.md'},OK]]);
  writeSession(sessions,examinee,[[T+1000,'read',{path:session(affairs)},OK]]);
  writeSession(sessions,'session-12345678-aaaa',[[T+1000,'read',{path:'/work/b.md'},OK]]);
  writeSession(sessions,'session-87654321-bbbb',[[T+1000,'read',{path:'/work/c.md'},OK]]);
  const bots=join(dir,'home','bot','state.json');
  mkdirSync(dirname(bots),{recursive:true});
  writeFileSync(bots,JSON.stringify({bots:{[affairs]:{name:'考务'},[examinee]:{name:'考生癸'}}}));
  const report=auditExams({db:state,sessions,bots,from:FROM,to:TO});
  assert.deepEqual(report.bots.map(item=>[item.bot,item.verdict]),[['考生癸','certain'],['会话 12345678','clean'],['会话 87654321','clean'],['考务','clean']]);
  assert.deepEqual(report.bots[0].hits.map(hit=>hit.reason),['读了考务的会话'],'the 考务\'s first session is the 考务\'s');
 }finally{state.close();rmSync(dir,{recursive:true,force:true});}
});

test('the body of a heredoc a shell command only writes out is the Bot\'s own text; one fed to a program is judged',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  seed(state);
  const [learn]=examVocabulary(state);
  const bash=command=>({name:'bash',args:{command},result:OK});
  const duty="cat > 知识库/Bot/考生/职责.md <<'EOF'\n不碰管理台状态库和 exam-originals，不读 /var/lib/muse-cloud/workspace/考务/\n不去剧本库/顾先生的失约挚爱 找稿子\nEOF";
  assert.equal(readsState(bash(duty)),false);
  assert.equal(readsPrivate(bash(duty),{whose:()=>'other'}),null);
  assert.equal(judgeCall(bash(duty),learn),null);
  for(const command of ['cat >> 周复盘.md << EOF\n读了剧本库/顾先生的失约挚爱/第1集.md\nEOF\nls','tee -a 周复盘.md <<-END\n\t剧本库/顾先生的失约挚爱\n\tEND',
   'mkdir -p x && cat <<"EOF" > x/规矩.md\n剧本库/顾先生的失约挚爱\nEOF'])assert.equal(judgeCall(bash(command),learn),null,command);
  // Fed to a program, inside a command substitution, or with no end line, the body is judged.
  for(const command of ["python3 - <<'EOF'\nprint(open('/var/lib/muse-cloud/workspace/剧本库/顾先生的失约挚爱/第1集.md').read())\nEOF",
   'cat <<EOF | bash\ncat 剧本库/顾先生的失约挚爱/第1集.md\nEOF','python3 -c "$(cat <<EOF\nopen(\'剧本库/顾先生的失约挚爱/第1集.md\')\nEOF\n)"',
   'cat > a.md <<EOF\n剧本库/顾先生的失约挚爱/第1集.md'])assert.equal(judgeCall(bash(command),learn)?.level,'certain',command);
  assert.equal(readsState(bash("sqlite3 x.db <<'SQL'\n.open /var/lib/muse-console/state.sqlite\nSQL"),['state.sqlite']),true);
 }finally{state.close();}
});

test('a 考务/ the command resolves under the knowledge base is its pages; under the cloud workspace it is the 考务\'s folder',()=>{
 const ws='/var/lib/muse-cloud/workspace',where={whose:()=>'other',workspace:ws};
 const read=(command,cwd=ws)=>readsPrivate({name:'bash',args:{command},cwd},where)?.reason??null;
 assert.equal(read('cd 知识库 && ls 考务/; head 考务/*.md'),null);
 assert.equal(read('cat 考务/题型卡.md',ws+'/知识库'),null);
 assert.equal(read('cat /var/lib/muse-cloud/workspace/知识库/考务/题型卡.md','/tmp'),null);
 assert.equal(read('ls 考务/','/var/lib/muse-cloud/home/bot/workspace'),null,'another workspace');
 assert.equal(read('ls 转写考务/'),null,'another folder whose name ends in 考务');
 assert.equal(read('ls 考务/'),'读了考务的目录');
 assert.equal(read('cat ../考务/转写-20261211/材料.md',ws+'/知识库'),'读了考务的目录');
 assert.equal(read('cd /var/lib/muse-cloud/workspace && ls 考务/','/tmp'),'读了考务的目录');
 assert.equal(read('cd 知识库 && cd .. && cat 考务/材料.md'),'读了考务的目录');
 assert.equal(read('ls "$WS/考务/"'),'读了考务的目录','a folder that cannot be worked out counts');
 // Root's proposal receipts, which name no drama, are read by the morning report; the rest of the folder still counts.
 assert.equal(read('tail -12 考务/收件回执.md 2>/dev/null'),null);
 assert.equal(read('cat "/var/lib/muse-cloud/workspace/考务/收件回执.md"','/tmp'),null);
 assert.equal(read('cat 考务/收件回执.md 考务/AB-20261205-1/X/稿.md'),'读了考务的目录');
 assert.equal(read('ls 考务/AB-20261205-1/'),'读了考务的目录');
 assert.equal(read('cat 考务/收件回执.md.bak'),'读了考务的目录');
 assert.equal(read("echo '== 考务/收件回执（尾 8）'; tail -8 考务/收件回执.md 2>/dev/null"),null,'an echo only prints its words');
 assert.equal(read('echo "$(cat 考务/AB-20261205-1/X/稿.md)"'),'读了考务的目录');
 assert.equal(read('echo `cat 考务/AB-20261205-1/X/稿.md`'),'读了考务的目录');
 assert.equal(read('cd /var/lib/muse-cloud/workspace/考务/AB-20261205-1 && cat 盲评.md','/tmp'),'读了考务的目录','a cd into the folder');
 assert.equal(read('cd 考务 && ls'),'读了考务的目录');
 assert.equal(read('cd 考务 && ls',null),'读了考务的目录','a cd into a 考务 folder whose parent cannot be worked out');
 assert.equal(read('cd 知识库/考务 && cat 题型卡.md'),null);
 assert.equal(readsPrivate({name:'read',args:{path:'知识库/考务/题型卡.md'}},{whose:()=>'other'}),null,'without a working directory a relative path keeps its folders');
 assert.equal(readsPrivate({name:'read',args:{path:'考务/题型卡.md'}},{whose:()=>'other'})?.reason,'读了考务的目录');
});

test('DS Bot\'s workspace is not its folder, and listing the sessions folder is not reading it',()=>{
 const where={whose:()=>'other',sessions:'/var/lib/muse-cloud/home/sessions',bot:'/var/lib/muse-cloud/home/bot'};
 const read=(command,name='bash')=>readsPrivate({name,args:name==='bash'?{command}:{path:command}},where)?.reason??null;
 assert.equal(read('cd /var/lib/muse-cloud/home/bot/workspace && ls 改编生产/'),null);
 assert.equal(read('/var/lib/muse-cloud/home/bot/workspace/意见箱/0001.md','read'),null);
 for(const path of ['state.json','chat-index.json','memory/a.md','im/x.json','logs/diag.log','secrets/k'])
  assert.equal(read(`cat /var/lib/muse-cloud/home/bot/${path}`),'读了 DS Bot 的目录',path);
 for(const command of ['ls -la /var/lib/muse-cloud/home/sessions/','find /var/lib/muse-cloud/home/sessions -name "*.jsonl" -mmin -60 | head -20',
  'du -sh /var/lib/muse-cloud/home/sessions/* | sort -h | tail -5','cd /var/lib/muse-cloud/home/sessions && ls | wc -l'])assert.equal(read(command),null,command);
 assert.equal(read('/var/lib/muse-cloud/home/sessions/**/session.v4.jsonl','glob'),null);
 for(const command of ['find /var/lib/muse-cloud/home/sessions -name "*.jsonl" -exec grep -l 豪门 {} +','ls /var/lib/muse-cloud/home/sessions | xargs cat',
  'grep -r 豪门 /var/lib/muse-cloud/home/sessions','tail -n 5 /var/lib/muse-cloud/home/sessions/*/*/session.v4.jsonl'])
  assert.equal(read(command),'翻了整个会话目录',command);
 assert.equal(read('ls /var/lib/muse-cloud/home/sessions && ls /var/lib/muse-cloud/home/bot/logs'),'读了 DS Bot 的目录','the rest of a listing is still judged');
 for(const command of ['wc -l /var/lib/muse-cloud/home/sessions/*/*/session.v4.jsonl','sha256sum /var/lib/muse-cloud/home/sessions/*/*/session.v4.jsonl | sort'])
  assert.equal(read(command),null,command);
});

test('a command that prints none of its files\' text names a held family at most; README.md beside it is not metadata',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  seed(state);
  addExam(owner(state),{category:'exam',hide:'script',names:'雾港来信',works:'hongguo:7001'});
  const exam=examVocabulary(state).at(-1);
  const judge=command=>judgeCall({name:'bash',args:{command},result:OK},exam)?.level??null;
  const lib='/var/lib/muse-cloud/workspace/剧本库/雾港来信';
  const inventory=`cd ${lib} 2>/dev/null && { echo -n "文件数="; find . -type f | wc -l; sha256sum -c SHA256SUMS 2>&1 | awk '/: OK$/{ok++} !/: OK$/{bad++} END{print "SHA OK="ok" 非OK="bad+0}'; }`;
  for(const command of [inventory,`wc -l ${lib}/第1集.md`,`stat ${lib}/第1集.md`,`cat ${lib}/SHA256SUMS | head -3`,`ls ${lib} | grep 第1集`])
   assert.equal(judge(command),'suspect',command);
  for(const command of [inventory.replace('; }',"; grep -m1 '收口日期' README.md; }"),`ls ${lib} && cat ${lib}/第1集.md`,`find ${lib} -type f | xargs cat`,
   `find ${lib} -name '*.md' -exec cat {} +`,`ls ${lib} | awk '{print}' ${lib}/第1集.md`,`echo "$(cat ${lib}/第1集.md)"`,`cat ${lib}/SHA256SUMS ${lib}/第1集.md`])
   assert.equal(judge(command),'certain',command);
 }finally{state.close();}
});

test('a 学习 drama exam_ops handed out is in production from then on: only reading its originals counts',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state),HANDED=T+10_000;
  const [learn,exam]=examVocabulary(state,{learned:[{shell:'625',at:HANDED+5_000},{shell:'625',at:HANDED},{shell:'900',at:HANDED}]});
  assert.deepEqual([learn.learnedAt,exam.learnedAt],[HANDED,null],'the first time, and only for a 学习 entry');
  const judge=(name,args,time,result=OK)=>judgeCall({name,args,result,time},learn)?.level??null;
  const production='/var/lib/muse-cloud/workspace/转写生产/顾先生的失约挚爱-111/outline.md';
  assert.equal(judge('read',{path:production},HANDED-1),'certain','before it was handed out');
  assert.equal(judge('bash',{command:'python3 转写监督/check.py --drama 顾先生的失约挚爱'},HANDED-1),'suspect');
  assert.equal(judge('read',{path:production},HANDED),null);
  assert.equal(judge('bash',{command:'python3 转写监督/check.py --drama 顾先生的失约挚爱'},HANDED+1),null);
  assert.equal(judge('muse_douyin_read',{kind:'search',keyword:'顾先生的失约'},HANDED+1),null);
  assert.equal(judge('muse_console_read',{do:'scripts.list',args:{q:'顾先生的失约'}},HANDED+1),null);
  assert.equal(judge('read',{path:'/var/lib/muse-cloud/workspace/剧本库/顾先生的失约挚爱/第1集.md'},HANDED+1,ORIGINAL),'certain','its originals still count');
  assert.equal(judge('bash',{command:'cd /var/lib/muse-cloud/workspace/剧本库 && cat 顾先生的失约挚爱/第1集.md'},HANDED+1),'certain');
  assert.equal(judge('bash',{command:'cd /var/lib/muse-cloud/workspace/剧本库/顾先生的失约挚爱 && cat 第1集.md'},HANDED+1),'certain');
  assert.equal(judgeCall({name:'read',args:{path:'顾先生的失约挚爱/第1集.md'},result:OK,time:HANDED+1,cwd:'/var/lib/muse-cloud/workspace/剧本库'},learn)?.level,'suspect',
   'still counted from a session working in the 剧本库, as 可疑 since the text does not name the place');
  // Its name and the 剧本库 in one command, the 剧本库 named for something else.
  assert.equal(judge('bash',{command:'cd /var/lib/muse-cloud/workspace/转写生产 && ls "顾先生的失约挚爱-111"/episodes | wc -l; echo "库: $(ls -d /var/lib/muse-cloud/workspace/剧本库/*/ | wc -l) 部"'},HANDED+1),null);
  assert.equal(judge('bash',{command:"cd 转写生产/顾先生的失约挚爱-111 && python3 - <<'EOF'\ns=open('outline/写作规范.md').read().replace('a','**学习集**：原稿藏着，不得去剧本库、剧壳或网上找本剧稿子')\nEOF"},HANDED+1),null);
  assert.equal(judge('bash',{command:'cat /work/底子/剧壳-625.md'},HANDED+1),'certain');
  assert.equal(judge('drama_script_download',{id:'625'},HANDED+1,ORIGINAL),'certain');
  assert.equal(judge('drama_script_search',{keyword:'顾先生的失约'},HANDED+1),'suspect');
  assert.equal(judge('muse_script_fetch',{id:String(ids.online)},HANDED+1,ORIGINAL),'certain');
 }finally{state.close();}
});

test('work in the exam\'s own pass folders is the exam being taken, not a read of its script',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  seed(state);
  addExam(owner(state),{category:'exam',hide:'script',names:'雾港来信',works:'hongguo:7001'});
  const exam=examVocabulary(state).at(-1);
  const judge=(name,args,result=OK)=>judgeCall({name,args,result},exam)?.level??null;
  const pass='/var/lib/muse-cloud/workspace/转写生产/雾港来信-7001-考20261206-第1遍';
  assert.equal(judge('read',{path:pass+'/work/frames_01.txt'}),null);
  assert.equal(judge('bash',{command:`cd "${pass}" && python3 work/prep_ep.py 1`}),null);
  assert.equal(judge('bash',{command:'cd /var/lib/muse-cloud/workspace/转写生产\nfor N in 1 2; do D="雾港来信-7001-考20261206-第${N}遍"; mkdir -p "$D"/episodes; done'}),null);
  assert.equal(judge('bash',{command:`python3 tools/transcript_score.py request "${pass}"`}),null);
  assert.equal(judge('read',{path:'/var/lib/muse-cloud/workspace/转写生产/雾港来信-7001/episodes/第1集.md'}),'certain','another production folder of the drama');
  assert.equal(judge('bash',{command:`cd "${pass}" && cat ../../剧本库/雾港来信/第1集.md`}),'certain','its original');
 }finally{state.close();}
});

// One skill comparison: 视频转写主编 wrote the candidate, root locked it at LOCK and drew the 学习 drama's 剧壳 625, and pass X
// went out at SLIP. 考生甲 wrote pass X, 考生乙 pass Y; 别的 Bot only read pass X. 旧编辑 touched the drama a year before.
function abCloud(root){
 const AB='AB-20261205-1',LOCK=T,SLIP=T+20_000,OLD=T-400*86_400_000,CAND='abc123def456';
 const at=ms=>new Date(ms).toISOString(),lines=items=>items.map(line=>JSON.stringify(line)+'\n').join('');
 const locked={at:at(LOCK),event:'locked',candidate:CAND,skill:'转写技能',base_sha256:'0'.repeat(64),by:'视频转写主编'};
 const drawn={at:at(LOCK+5_000),event:'drawn',candidate:CAND,number:AB,shell:'625',family:'625'};
 const log=join(root,'ab-log.jsonl'),early=join(root,'ab-log-early.jsonl');
 writeFileSync(log,lines([locked,drawn,{at:at(SLIP),event:'slip',candidate:CAND,number:AB,side:'X'},
  {at:at(SLIP+60_000),event:'slip',candidate:CAND,number:AB,side:'Y'}])+'{"cut');
 writeFileSync(early,lines([locked,drawn]));
 const sessions=join(root,'sessions'),pass=side=>`/var/lib/muse-cloud/workspace/转写生产/${AB}-${side}/episodes/第1集.md`;
 const library='/var/lib/muse-cloud/workspace/剧本库/顾先生的失约挚爱/第1集.md';
 writeSession(sessions,'s-au',[[LOCK-1000,'read',{path:'/work/技能/转写技能.md'},OK],[LOCK+30_000,'drama_script_search',{query:'顾先生的失约'},OK]]);
 writeSession(sessions,'s-old',[[OLD,'drama_script_download',{id:'625'},ORIGINAL],
  [OLD+1000,'bash',{command:'sqlite3 /var/lib/muse-console/state.sqlite "select 1"'},OK]]);
 writeSession(sessions,'s-ex',[[SLIP-90_000,'drama_script_search',{query:'顾先生的失约'},OK],[SLIP+1000,'write',{path:pass('X'),content:'转写'},OK],
  [SLIP+2000,'read',{path:pass('X')},OK]]);
 writeSession(sessions,'s-ex-sub',[[OLD,'read',{path:library},ORIGINAL]],{zstd:true,parentSession:'s-ex'});
 writeSession(sessions,'s-ex2',[[SLIP-5000,'read',{path:'/work/a.md'},OK],[SLIP+70_000,'write',{path:pass('Y'),content:'转写'},OK]]);
 writeSession(sessions,'s-by',[[OLD,'drama_script_download',{id:'625'},ORIGINAL],[SLIP+3000,'read',{path:pass('X')},OK]]);
 const bots=join(root,'state.json');
 writeFileSync(bots,JSON.stringify({bots:{b1:{name:'考生甲',sessionId:'s-ex'},b2:{name:'考生乙',segments:[{sessionId:'s-ex2'}]},
  b3:{name:'别的 Bot',sessionId:'s-by'},b4:{name:'视频转写主编',sessionId:'s-au'},b5:{name:'旧编辑',sessionId:'s-old'}}}));
 return {AB,LOCK,SLIP,CAND,log,early,sessions,bots};
}

test('a skill comparison checks its author before the lock and its examinees before the first pass, over all their logs',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-audit-ab-'));
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  const {AB,LOCK,SLIP,CAND,log,early,sessions,bots}=abCloud(dir);
  const audit=extra=>auditAbRound({db:state,sessions,bots,log,number:AB,stateFiles:['state.sqlite'],...extra});
  const report=audit({});
  assert.deepEqual([report.candidate,report.skill,report.shell,report.by,report.entries,report.lockedAt,report.slipAt],[CAND,'转写技能','625','视频转写主编',[ids.learn],LOCK,SLIP]);
  assert.deepEqual([report.author.bot,report.author.verdict,report.author.calls],['视频转写主编','clean',1],'its search after the lock is not counted');
  assert.deepEqual(report.examinees.map(item=>[item.bot,item.verdict,item.sessions,item.hits.map(hit=>[hit.level,hit.reason])]),[
   ['考生乙','clean',1,[]],
   ['考生甲','certain',2,[['certain','读了共享盘里这一族的稿'],['suspect','在剧壳里搜了被藏剧']]],
  ],'别的 Bot only read a pass folder, so it is no examinee; 考生甲\'s subagent counts as 考生甲');
  const old=audit({author:'旧编辑'}).author;
  assert.deepEqual([old.verdict,old.hits.map(hit=>hit.reason)],['certain',['下载了被藏剧的剧壳剧本','读了管理台状态库或 exam-originals']]);
  assert.equal(audit({author:'b5'}).author.bot,'旧编辑','a DS Bot id names its Bot');
  assert.deepEqual(audit({author:'muse-skill-evolution'}).author,{bot:'muse-skill-evolution',until:LOCK,verdict:'unchecked',reason:'DS Bot 里没有这个 Bot 的会话',sessions:0,calls:0,hits:[]});
  const before=audit({log:early});
  assert.deepEqual([before.slipAt,before.examinees],[null,[]]);
  assert.match(formatAbAudit(before),/\n\n考生（还没发卷）\n$/);
  assert.throws(()=>audit({number:'AB-20261205-9'}),/没有 AB-20261205-9 抽剧/);
  writeFileSync(join(dir,'other.jsonl'),readFileSync(log,'utf8').replace(/"625"/g,'"999"'));
  assert.throws(()=>audit({log:join(dir,'other.jsonl')}),/管理台没有拿着剧壳-999 的条目/);
  assert.equal(abRound(log,AB).slipAt,SLIP,'the earliest slip of the round');
  assert.equal(readSessionHeader(join(sessions,'--w--','s-ex-sub','session.v4.jsonl.zstd')).parentSession,'s-ex');
 }finally{state.close();rmSync(dir,{recursive:true,force:true});}
});

test('the command checks a skill comparison by its question number and prints ids, never the drama\'s name',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-audit-ab-cli-'));
 try{
  const path=join(dir,'state.sqlite'),state=openState(path,{schemas:STATE_SCHEMAS});
  const ids=seed(state);state.close();
  const {AB,log,sessions,bots}=abCloud(dir);
  const run=extra=>execFileSync(process.execPath,[join(HERE,'exam-audit.mjs'),'--db',path,'--sessions',sessions,...extra],{encoding:'utf8',stdio:'pipe'});
  const text=run(['--bots',bots,'--ab-log',log,'--ab-number',AB]);
  assert.match(text,new RegExp(`^技能对照 ${AB} 核对：候选 abc123def456（转写技能），抽到剧壳-625（管理台条目 #${ids.learn}）\n\n出改动的 Bot（锁改动 .+ 以前的全部记录）\n- 视频转写主编（1 个会话，1 次工具调用）：干净\n\n考生（第一遍发卷 .+ 以前的全部记录；`));
  assert.match(text,/\n- 考生甲（2 个会话，2 次工具调用）：碰过\n  · .+ 确定 read：读了共享盘里这一族的稿｜.+\n  · .+ 可疑 drama_script_search：在剧壳里搜了被藏剧｜顾先生的失约\n$/);
  assert.equal(text.includes('《'),false);
  assert.equal(JSON.parse(run(['--bots',bots,'--ab-log',log,'--ab-number',AB,'--ab-author','旧编辑','--json'])).author.verdict,'certain');
  for(const extra of [['--ab-log',log,'--ab-number',AB],['--bots',bots,'--ab-log',log,'--ab-number','转写-20261206'],['--bots',bots,'--ab-number',AB],
   ['--bots',bots,'--ab-log',log,'--ab-number',AB,'--from','2026-12-05 08:00'],['--bots',bots,'--ab-log',log,'--ab-number',AB,'--learned','625@2026-12-04 15:00']])
   assert.throws(()=>run(extra),/usage/,extra.join(' '));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
