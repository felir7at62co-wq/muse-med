import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {runImport,plan,parseNdjson,pythonJsonDumps} from './workshop-import.mjs';
import {episodesSha256} from './scripts.mjs';

test('known checksum vector',()=>{
 // json.dumps([{"order":1,"title":"t","content":"a"}],ensure_ascii=False,sort_keys=True,separators=(",",":")) is [{"content":"a","order":1,"title":"t"}]
 assert.equal(pythonJsonDumps([{order:1,title:'t',content:'a'}]),'[{"content":"a","order":1,"title":"t"}]');
 const python=process.platform==='win32'?'python':'python3';
 assert.equal(episodesSha256([{order:1,title:'t',content:'a'}]),execFileSync(python,['-I','-c','import hashlib;print(hashlib.sha256(b\'[{"content":"a","order":1,"title":"t"}]\').hexdigest(),end="")'],{encoding:'utf8'}));
});

function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'muse-wsimport-'));
 const ep1=[{order:1,title:'开端',content:'他说:"走"\n\\好'},{order:2,title:'二',content:'后来😀'}];
 const ep2=[...ep1,{order:3,title:'三',content:'结局'}];
 const ver=(id,entry,number,content,extra={})=>({id,entry_id:entry,number,content,words:0,sha256:episodesSha256(content),session_ref:null,created_by:'u7',created_at:'2026-11-20T10:00:00+08:00',...extra});
 const scripts=[{id:'s1',owner_id:'u7',title:'盛夏',origin_work_id:'hongguo:1',kind:'短剧',style:null,episodes:3,words:1,status:'final',latest_version:2,created_at:'2026-11-19T10:00:00+00:00',updated_at:'2026-11-20T10:00:00+00:00'}];
 const versions=[ver('v1','s1',1,ep1),ver('v2','s1',2,ep2)];
 const w=(name,rows)=>{const path=join(dir,name);writeFileSync(path,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');return path;};
 return {dir,scripts,versions,paths:{scripts:w('s.ndjson',scripts),versions:w('v.ndjson',versions)},w};
}

test('dry run counts and writes nothing; real run keeps numbers and is idempotent',()=>{
 const {dir,paths}=fixture(),state=join(dir,'state.sqlite');
 try{
  const dry=runImport({...paths,dryRun:true});
  assert.equal(dry.totals.scripts,1);assert.equal(dry.totals.episodes,3);assert.equal(dry.totals.versions,2);assert.deepEqual(dry.problems,[]);assert.equal(dry.written,null);assert.equal(dry.expectedMatch,false);
  const run=runImport({...paths,state});assert.equal(run.written,2);
  assert.equal(runImport({...paths,state}).written,0);
  const db=new DatabaseSync(state);
  assert.deepEqual(db.prepare('SELECT number,submitted_by,submitted_at,source FROM script_versions ORDER BY number').all().map(r=>({...r})),[
   {number:1,submitted_by:'workshop-user:u7',submitted_at:Date.parse('2026-11-20T02:00:00Z'),source:'workshop'},
   {number:2,submitted_by:'workshop-user:u7',submitted_at:Date.parse('2026-11-20T02:00:00Z'),source:'workshop'}]);
  const script=db.prepare('SELECT * FROM scripts').get();
  assert.equal(script.current_version,2);assert.equal(script.episodes,3);assert.equal(script.work_id,'hongguo:1');assert.equal(script.status,'final');assert.equal(script.script_key,'workshop:s1');
  db.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a checksum mismatch or orphan version refuses to write',()=>{
 const {dir,scripts,versions,w}=fixture(),state=join(dir,'bad.sqlite');
 try{
  const bad=versions.map((v,i)=>i?{...v,sha256:'0'.repeat(64)}:v);
  const paths={scripts:w('s2.ndjson',scripts),versions:w('v2.ndjson',bad)};
  const out=runImport({...paths,state});
  assert.equal(out.written,null);assert.match(out.problems[0],/checksum mismatch/);
  assert.throws(()=>new DatabaseSync(state,{readOnly:true}));
  assert.equal(plan({scripts,versions:[{...versions[0],entry_id:'zz'}]}).problems.length>0,true);
  assert.deepEqual(parseNdjson('{"a":1}\n\n{"b":2}\n'),[{a:1},{b:2}]);
  assert.throws(()=>parseNdjson('{bad'),/line 1/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('CLI dry run prints totals',()=>{
 const {dir,paths}=fixture();
 try{
  const out=execFileSync(process.execPath,[fileURLToPath(new URL('./workshop-import.mjs',import.meta.url)),'--dry-run','--scripts',paths.scripts,'--versions',paths.versions],{encoding:'utf8'});
  assert.match(out,/scripts 1, episodes 3/);assert.match(out,/checksums: all match/);assert.match(out,/dry run/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
