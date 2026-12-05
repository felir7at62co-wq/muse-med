import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {STATE_SCHEMAS} from './server.mjs';
import {openState} from './state.mjs';
import {examGuardDocument,guardFold,pieceHashes,runCaught,writeExamGuardFile,GRAM,RUN} from './exam-guard.mjs';
import {seedVectors,ORIGINAL,SALT} from './test/exam-guard-vectors.mjs';

const HERE=dirname(fileURLToPath(import.meta.url));
const FIXTURE=JSON.parse(readFileSync(join(HERE,'fixtures','exam-guard.json'),'utf8'));

function withState(run){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-guard-'));
 try{
  const path=join(dir,'state.sqlite'),state=openState(path,{schemas:STATE_SCHEMAS});
  try{return run({dir,path,state,...seedVectors(state)});}finally{if(state.isOpen)state.close();}
 }finally{rmSync(dir,{recursive:true,force:true});}
}

test('the fingerprints hold only the 考题 entries not yet opened, hashed, as the shared fixture pins them',()=>withState(({state,exam})=>{
 const document=examGuardDocument(state,{now:1,salt:SALT});
 assert.deepEqual(document,FIXTURE.document,'every checker is tested against this document');
 assert.deepEqual(document.entries.map(entry=>entry.id),[exam],'the 学习 entry and the opened 考题 are left out');
 assert.equal(FIXTURE.entry,exam);
 const [entry]=document.entries;
 assert.equal(Buffer.from(entry.texts[0],'base64').compare(pieceHashes(SALT,guardFold(ORIGINAL.join('\n')))),0,'the original, its episodes folded together');
 assert.deepEqual(Object.keys(entry.names),['7'],'「约定」 is too short to look for');
 assert.equal(entry.ids.length,3,'剧壳 0625 as written and without its zero, and the 红果 id');
 const text=JSON.stringify(document);
 for(const plain of ['星河','0625','625','7400000000000000001',guardFold(ORIGINAL[0]).slice(0,GRAM)])assert.ok(!text.includes(plain),plain);
}));

test('a copy long enough is always caught and a short quotation never is, by the folded length of the shared run',()=>{
 assert.equal(runCaught(),71);
 const original=guardFold(ORIGINAL.join(''));
 for(const {about,text,hits} of FIXTURE.cases){
  const folded=guardFold(text);
  // The longest folded run the case shares with the original.
  let longest=0;
  for(let from=0;from<folded.length;from++)for(let at=0;at<original.length;at++){
   let length=0;while(folded[from+length]!==undefined&&folded[from+length]===original[at+length])length++;
   longest=Math.max(longest,length);
  }
  if(hits.includes('text'))assert.ok(longest>=runCaught(),about);
  else assert.ok(longest<GRAM*RUN,about);
 }
});

test('the file keeps its salt, is readable by its group only, and changes salt only when it is gone',()=>withState(({dir,state})=>{
 const file=join(dir,'exam-guard.json'),config={examGuardFile:file},records=()=>null;
 assert.equal(writeExamGuardFile({config:{examGuardFile:null},state,records,now:1}),false);
 assert.equal(writeExamGuardFile({config,state,records,now:2}),true);
 const first=JSON.parse(readFileSync(file,'utf8'));
 assert.equal(Buffer.from(first.salt,'base64').length,16);
 if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o640);
 writeExamGuardFile({config,state,records,now:3});
 const second=JSON.parse(readFileSync(file,'utf8'));
 assert.deepEqual([second.salt,second.generated_at,second.entries],[first.salt,3,first.entries],'a check that loaded the file keeps matching');
 rmSync(file);
 writeExamGuardFile({config,state,records,now:4});
 assert.notEqual(JSON.parse(readFileSync(file,'utf8')).salt,first.salt);
 writeFileSync(file,'not json');
 writeExamGuardFile({config,state,records,now:5});
 assert.equal(Buffer.from(JSON.parse(readFileSync(file,'utf8')).salt,'base64').length,16,'an unreadable file gets a new salt');
}));

test('root opening a 考题 writes the fingerprints at once, so the knowledge base takes its pages',()=>withState(({dir,path,state,exam})=>{
 const file=join(dir,'exam-guard.json'),records=join(dir,'export.sqlite');
 writeExamGuardFile({config:{examGuardFile:file},state,records:()=>null,now:1});
 assert.equal(JSON.parse(readFileSync(file,'utf8')).entries.length,1);
 state.close();new DatabaseSync(records).close();
 // exam-open takes its files as absolute paths from / (it runs as root on the Linux server).
 const rooted=value=>process.platform==='win32'?value.slice(value.indexOf(':')+1).replaceAll('\\','/'):value;
 const run=args=>{
  try{return {code:0,out:execFileSync(process.execPath,[join(HERE,'exam-open.mjs'),'--db',path,...args],{encoding:'utf8',stdio:'pipe',cwd:dir})};}
  catch(error){return {code:error.status,err:String(error.stderr)};}
 };
 assert.equal(run(['--entry',String(exam),'--guard-file','exam-guard.json','--records',records]).code,2,'a relative path is a usage error');
 assert.equal(run(['--entry',String(exam),'--guard-file',rooted(file)]).code,2,'the file needs the export database');
 const opened=run(['--entry',String(exam),'--guard-file',rooted(file),'--records',records,'--actor','root:exam_ops']);
 assert.equal(opened.code,0,opened.err);
 assert.deepEqual(JSON.parse(opened.out).wroteGuard,true);
 assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).entries,[]);
}));
