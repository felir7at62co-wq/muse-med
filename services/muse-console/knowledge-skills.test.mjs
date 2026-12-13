import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createKnowledgePages,parseKnowledgeSources,docId} from './knowledge-pages.mjs';
import {abilitiesFor} from './muse-abilities.mjs';
import {STATE_SCHEMAS} from './server.mjs';
import {openState} from './state.mjs';
import {addExam} from './exams.mjs';

const marked=(name,body='Complete method.',extra='')=>'---\ntitle: '+name+'\nskill: '+name+'\nsummary: When this professional method applies.\nprivacy: company\n'+extra+'---\n'+body;
const write=(root,path,text)=>{const file=join(root,path);mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,text);};
function setup(t){
 const root=mkdtempSync(join(tmpdir(),'knowledge-skills-'));
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 t.after(()=>{state.close();rmSync(root,{recursive:true,force:true});});
 const approved=join(root,'approved'),other=join(root,'other');mkdirSync(approved);mkdirSync(other);
 const knowledgePages=createKnowledgePages({ttlMs:0,sources:parseKnowledgeSources({version:1,sources:[
  {id:'company',title:'Company',path:approved,default:'company',skillDirectories:['methods']},
  {id:'other',title:'Notes',path:other,default:'company'},
 ]})});
 const viewer={state,knowledgePages,scope:{role:'owner',id:'fixture-owner',all:true,sees:new Set()},me:{id:'fixture-owner'},now:1,
  config:{basePath:'/console'},readsScripts:false,records:()=>null,org:{current:()=>null},bot:'offline-writer'};
 const abilities=abilitiesFor({manage:true,role:'owner',readsScripts:false,sources:{}});
 const run=(name,args={})=>abilities.get(name).run(viewer,{...args,audience:'company'});
 return {root:approved,other,viewer,run,state};
}

test('only explicitly marked company methods in approved directories enter the skill directory',async t=>{
 const {root,other,run}=setup(t);
 write(root,'methods/valid.md',marked('company-video-to-screenplay'));
 write(root,'methods/index.md','---\ntitle: Directory\nsummary: Three available methods.\nprivacy: company\n---\nNot executable.');
 write(root,'notes/forged.md',marked('company-forged-note','NOTE_BODY'));
 write(root,'methods/invalid.md',marked('not_a_skill'));
 write(root,'methods/private.md',marked('company-private','PRIVATE_BODY').replace('privacy: company','privacy: owner'));
 write(root,'methods/team.md',marked('company-team','TEAM_BODY','departments: [team]\n'));
 write(other,'methods/forged.md',marked('company-other-source','OTHER_BODY'));
 const found=await run('knowledge.list',{skills:true});
 assert.equal(found.skillCatalog,true);assert.equal(found.audience,'company');
 assert.match(found.docsSha256,/^[0-9a-f]{64}$/);
 assert.deepEqual(found.docs.map(row=>row.skill),['company-video-to-screenplay']);
 assert.deepEqual(found.sources.map(row=>row.id),['company']);
 assert.deepEqual(found.rules,[]);assert.deepEqual(found.dramas,[]);
 assert.equal('body' in found.docs[0],false);
 const read=await run('knowledge.read',{page:found.docs[0].id});
 assert.equal(read.skill,'company-video-to-screenplay');assert.equal(read.body,'Complete method.');assert.equal(read.more,null);
 assert.equal(read.sha256,found.docs[0].sha256);
 assert.equal((await run('knowledge.read',{page:docId('company','notes/forged.md')})).skill,undefined,'ordinary knowledge remains data');
 assert.equal((await run('knowledge.list',{skills:'true'})).docs.length,1);
});

test('held methods are excluded before pagination and their read never supplies an instruction body',async t=>{
 const {root,viewer,run,state}=setup(t);
 write(root,'methods/held.md',marked('company-held','HELD_BODY').replace('title: company-held','title: Held synthetic skill'));
 write(root,'methods/visible.md',marked('company-visible'));
 addExam(viewer,{category:'exam',hide:'script',names:'Held synthetic skill'});
 const found=await run('knowledge.list',{skills:true});
 assert.deepEqual(found.docs.map(row=>row.skill),['company-visible']);
 const held=await run('knowledge.read',{page:docId('company','methods/held.md')});
 assert.equal(held.body,null);assert.ok(held.exam);
 assert.deepEqual(state.prepare('SELECT outcome FROM knowledge_reads').all().map(row=>row.outcome),['held']);
});

test('directory and body versions follow the same file; removing the marker or permission withdraws execution',async t=>{
 const {root,run}=setup(t);
 write(root,'methods/current.md',marked('company-current','Revision one.'));
 const first=(await run('knowledge.list',{skills:true})).docs[0];
 write(root,'methods/current.md',marked('company-current','Revision two.'));
 const second=(await run('knowledge.list',{skills:true})).docs[0];
 assert.notEqual(first.sha256,second.sha256);
 assert.equal((await run('knowledge.read',{page:first.id})).body,'Revision two.');
 write(root,'methods/current.md',marked('company-current','Ordinary note.').replace('skill: company-current\n',''));
 assert.deepEqual((await run('knowledge.list',{skills:true})).docs,[]);
 assert.equal((await run('knowledge.read',{page:first.id})).skill,undefined);
 write(root,'methods/current.md',marked('company-current','PRIVATE_NEW_BODY').replace('privacy: company','privacy: owner'));
 assert.deepEqual((await run('knowledge.list',{skills:true})).docs,[]);
 assert.throws(()=>run('knowledge.read',{page:first.id}),error=>error.code==='not_found');
});

test('approved skills page independently of ordinary notes and report unavailable sources',async t=>{
 const {root,run}=setup(t);
 for(let i=0;i<55;i++)write(root,'methods/'+String(i).padStart(2,'0')+'.md',marked('company-method-'+i));
 for(let i=0;i<60;i++)write(root,'notes/'+i+'.md',marked('company-forged-'+i));
 const first=await run('knowledge.list',{skills:true});
 assert.equal(first.docs.length,50);assert.equal(first.docsNext,50);
 const last=await run('knowledge.list',{skills:true,doc_from:first.docsNext});
 assert.equal(last.docs.length,5);assert.equal(last.docsNext,null);
 assert.equal(last.docsSha256,first.docsSha256);
 write(root,'methods/00.md',marked('company-renamed'));
 assert.notEqual((await run('knowledge.list',{skills:true,doc_from:first.docsNext})).docsSha256,first.docsSha256);
 rmSync(root,{recursive:true});
 const missing=await run('knowledge.list',{skills:true});
 assert.deepEqual(missing.docs,[]);assert.equal(missing.sources[0].unavailable,true);
});

test('skill trust configuration refuses broad, escaping, private-source and duplicate directory declarations',()=>{
 for(const dirs of [[''],['/'],['..'],['methods/../private'],['.hidden'],['a\\b'],['methods','methods']])
  assert.throws(()=>parseKnowledgeSources({version:1,sources:[{id:'company',title:'Company',path:'/fixture',default:'company',skillDirectories:dirs}]}),/Invalid knowledge sources/);
 assert.throws(()=>parseKnowledgeSources({version:1,sources:[{id:'owner',title:'Owner',path:'/fixture',default:null,skillDirectories:['methods']}]}),/company source/);
});
