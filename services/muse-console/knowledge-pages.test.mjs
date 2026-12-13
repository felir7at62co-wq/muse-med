import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {parseFrontmatter,parseKnowledgeSources,loadKnowledgeSources,createKnowledgePages,mayRead,docId,docTarget,linkedPath,ownerCopies,COPY_CHARS,readersOf,PAGES_DEFAULT,PAGES_LIMIT,
 lastAuthors,runGit} from './knowledge-pages.mjs';
import {loadConfig} from './config.mjs';

const owner={role:'owner',id:'u0'},admin={role:'admin',id:'u1'},lead={role:'lead',id:'u2'},member={role:'member',id:'u3'},other={role:'member',id:'u4'};
const org={members:[{id:'u3',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]]},{id:'u4',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d2',name:'二组'}]]}]};
const write=(root,path,text)=>{const file=join(root,...path.split('/'));mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,text);};

test('version changes when a shown page arrives, changes its text or privacy, or leaves, and stays put otherwise',()=>{
 const dir=mkdtempSync(join(tmpdir(),'kb-version-'));
 try{
  write(dir,'a.md','---\ntitle: A\n---\n一');
  const store=createKnowledgePages({sources:parseKnowledgeSources({version:1,sources:[{id:'s',title:'S',path:dir,default:'company'}]}),ttlMs:0});
  const first=store.version();
  assert.equal(typeof first,'string');assert.equal(store.version(),first,'nothing changed');
  write(dir,'b.md','---\ntitle: B\n---\n二');const added=store.version();assert.notEqual(added,first);
  write(dir,'b.md','---\ntitle: B\n---\n三');const changed=store.version();assert.notEqual(changed,added);
  write(dir,'b.md','---\ntitle: B\nprivacy: admins\n---\n三');assert.notEqual(store.version(),changed,'privacy is part of it');
  write(dir,'c.md','---\ntitle: C\nprivacy: nobody-knows\n---\n不显示');const withRefused=store.version();
  rmSync(join(dir,'c.md'));assert.equal(store.version(),withRefused,'a page that is never shown does not count');
  rmSync(join(dir,'b.md'));assert.equal(store.version(),first,'back to the first set');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('frontmatter reads the plain YAML the libraries write and refuses any line it cannot read',()=>{
 const page=parseFrontmatter('---\ntitle: "转写口径"\nprivacy: company\nsources: ["S01", "S02"]\ndepartments:\n  - 一组\n  - "d2"\n# 注释\nempty: \n---\n# 正文\n');
 assert.deepEqual(page.fields,{title:'转写口径',privacy:'company',sources:['S01','S02'],departments:['一组','d2'],empty:[]});
 assert.equal(page.body,'# 正文\n');
 assert.deepEqual(parseFrontmatter('没有 frontmatter').fields,{});
 assert.deepEqual(parseFrontmatter("---\nlist: [a, 'b c']\nquote: 'it''s'\n---\n").fields,{list:['a','b c'],quote:"it's"});
 for(const bad of ['---\ntitle: "x\n---\n','---\n  - orphan\n---\n','---\ntitle: a\ntitle: b\n---\n','---\nnot a pair\n---\n','---\ntitle: x\n','---\nlist: [a\n---\n'])
  assert.equal(parseFrontmatter(bad).fields,null,bad);
});

test('privacy decides who reads a page; departments narrow it, never for the owner and administrators',()=>{
 const page=(privacy,departments=[])=>({privacy,departments});
 const who=[owner,admin,lead,member];
 assert.deepEqual(who.map(scope=>mayRead(scope,page('company'),org)),[true,true,true,true]);
 assert.deepEqual(who.map(scope=>mayRead(scope,page('leads'),org)),[true,true,true,false]);
 assert.deepEqual(who.map(scope=>mayRead(scope,page('admins'),org)),[true,true,false,false]);
 assert.deepEqual(who.map(scope=>mayRead(scope,page('owner'),org)),[true,false,false,false]);
 assert.equal(mayRead(member,page('private-local'),org),false);
 assert.equal(mayRead(member,page('company',['一组']),org),true);
 assert.equal(mayRead(other,page('company',['一组']),org),false);
 assert.equal(mayRead(other,page('company',['d2']),org),true);
 assert.equal(mayRead(admin,page('company',['一组']),org),true);
 assert.equal(mayRead(lead,page('company',['一组']),org),false,'a lead outside the department does not read it');
});

test('page ids round-trip and refuse what they would not make',()=>{
 const id=docId('cloud','转写/口径 v2.md');
 assert.match(id,/^doc-[A-Za-z0-9_-]+$/);
 assert.deepEqual(docTarget(id),{source:'cloud',path:'转写/口径 v2.md'});
 assert.equal(docTarget('doc-'+Buffer.from('Bad:x').toString('base64url')),null);
 assert.equal(docTarget('doc-'+Buffer.from(':x.md').toString('base64url')),null);
 assert.equal(docTarget('drama-1'),null);
 assert.equal(docTarget(id+'='),null);
});

test('relative links resolve inside one source; external, absolute and escaping links do not',()=>{
 assert.equal(linkedPath('转写/a.md','b.md#口径'),'转写/b.md');
 assert.equal(linkedPath('转写/a.md','../观众反应/c.md'),'观众反应/c.md');
 assert.equal(linkedPath('转写/a.md','%E8%AF%84.md'),'转写/评.md');
 for(const target of ['../../x.md','/etc/x.md','https://muse.test/a.md','b.txt','#top','%E0.md'])assert.equal(linkedPath('转写/a.md',target),null,target);
});

test('the sources file is validated at load and a bad one stops the console',()=>{
 const good={version:1,sources:[{id:'company',title:'公司',path:'/srv/kb/company',default:'company'},{id:'owner',title:'主人',path:'/srv/kb/owner',default:null,skip:['草稿']}]};
 assert.deepEqual(parseKnowledgeSources(good).map(source=>[source.id,source.default,source.skip,source.pages]),[['company','company',[],PAGES_DEFAULT],['owner',null,['草稿'],PAGES_DEFAULT]]);
 assert.equal(parseKnowledgeSources({version:1,sources:[{id:'cloud',title:'云上',path:'/srv/kb/cloud',default:'company',pages:PAGES_LIMIT}]})[0].pages,PAGES_LIMIT);
 const bad=[{},{version:2,sources:[]},{version:1,sources:[{id:'A',title:'x',path:'/a',default:null}]},
  {version:1,sources:[{id:'a',title:'x',path:'relative',default:null}]},{version:1,sources:[{id:'a',title:'x',path:'/a'}]},
  {version:1,sources:[{id:'a',title:'x',path:'/a',default:'everyone'}]},{version:1,sources:[{id:'a',title:'x',path:'/a',default:'private-local'}]},
  {version:1,sources:[{id:'a',title:'x',path:'/a',default:null},{id:'a',title:'y',path:'/b',default:null}]},
  {version:1,sources:[{id:'a',title:'x',path:'/a',default:null,skip:['a/b']}]},
  ...[0,1.5,PAGES_LIMIT+1,'10',null].map(pages=>({version:1,sources:[{id:'a',title:'x',path:'/a',default:null,pages}]}))];
 for(const value of bad)assert.throws(()=>parseKnowledgeSources(value),/Invalid knowledge sources/,JSON.stringify(value));
 assert.deepEqual(loadKnowledgeSources(null),[]);
 const dir=mkdtempSync(join(tmpdir(),'muse-kb-config-'));
 try{
  const file=join(dir,'sources.json');writeFileSync(file,JSON.stringify(good));
  const roles=join(dir,'roles.json');writeFileSync(roles,JSON.stringify({owner:'u0',admins:[]}));
  const services=join(dir,'services.json');writeFileSync(services,'[]');
  const env={MUSE_CONSOLE_PORT:'4000',MUSE_CONSOLE_GATEWAY_ORIGIN:'http://127.0.0.1:1',MUSE_CONSOLE_EXPORT_DB:'/x/e',MUSE_CONSOLE_PRICES_FILE:'/x/p',
   MUSE_CONSOLE_SERVICES_FILE:services,MUSE_CONSOLE_PUBLIC_ORIGIN:'https://muse.test',MUSE_CONSOLE_STATE_DB:'/x/s',MUSE_CONSOLE_ROLES_FILE:roles,MUSE_CONSOLE_ORGANIZATION_FILE:'/x/o'};
  const plain=loadConfig(env);
  assert.deepEqual(plain.knowledgeSources,[]);assert.equal(plain.knowledgeReadsDays,180);
  const configured=loadConfig({...env,MUSE_CONSOLE_KNOWLEDGE_SOURCES:file,MUSE_CONSOLE_KNOWLEDGE_READS_DAYS:'30'});
  assert.equal(configured.knowledgeSources.length,2);assert.equal(configured.knowledgeReadsDays,30);
  writeFileSync(file,'{');
  assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_KNOWLEDGE_SOURCES:file}),/readable JSON/);
  assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_KNOWLEDGE_READS_DAYS:'3'}),/7 to 3650/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a source shows only readable, marked pages to the viewers they name, and reports what it could not read',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-kb-pages-'));
 const company=join(dir,'company'),owned=join(dir,'owner');
 write(company,'规矩/平台.md','---\ntitle: 平台规则\nsummary: 每集字数\n---\n正文');
 write(company,'规矩/管理.md','---\nprivacy: admins\n---\n# 只给管理员\n');
 write(company,'一组.md','---\nprivacy: company\ndepartments: [一组]\n---\n一组的页');
 write(company,'坏页.md','---\ntitle: "坏\n---\n');
 write(company,'私人.md','---\nprivacy: private-local\n---\n');
 write(company,'乱写.md','---\nprivacy: everyone\n---\n');
 write(company,'待合并/草稿.md','草稿');
 write(company,'.git/HEAD.md','x');
 write(company,'图.png','x');
 write(company,'大.md','x'.repeat(300));
 symlinkSync(join(company,'规矩','平台.md'),join(company,'链接.md'));
 write(owned,'公开.md','---\nprivacy: company\n---\n主人公开');
 write(owned,'没标.md','---\ntitle: 没标\n---\n');
 writeFileSync(join(owned,'.projection.json'),JSON.stringify({version:1,generated_at:5,from_commit:'abc1234',pages:[{path:'公开.md'}]}));
 let clock=0;
 const store=createKnowledgePages({now:()=>clock,ttlMs:1000,maxBytes:200,sources:parseKnowledgeSources({version:1,sources:[
  {id:'company',title:'公司',path:company,default:'company',skip:['待合并']},{id:'owner',title:'主人',path:owned,default:null},
  {id:'cloud',title:'云上笔记',path:join(dir,'missing'),default:'company'}]})});
 try{
  const titles=scope=>store.pages({scope,org}).map(page=>page.source+':'+page.title);
  assert.deepEqual(titles(member),['company:一组','company:平台规则','owner:公开'],'a page without a title or heading is named by its file');
  assert.deepEqual(titles(other),['company:平台规则','owner:公开']);
  assert.deepEqual(titles(admin),['company:一组','company:平台规则','company:只给管理员','owner:公开']);
  assert.deepEqual(store.pages({scope:member,org,source:'owner'}).map(page=>page.path),['公开.md']);
  const rule=store.page({scope:member,org},'company','规矩/平台.md');
  assert.equal(rule.summary,'每集字数');assert.equal(rule.body,'正文');assert.match(rule.sha256,/^[0-9a-f]{64}$/);assert.equal(rule.id,docId('company','规矩/平台.md'));
  assert.equal(store.page({scope:member,org},'company','规矩/管理.md'),null,'a page the viewer may not read answers as missing');
  for(const path of ['坏页.md','私人.md','乱写.md','待合并/草稿.md','链接.md','大.md'])assert.equal(store.page({scope:owner,org},'company',path),null,path);
  assert.equal(store.page({scope:owner,org},'owner','没标.md'),null,'the owner source needs each page to say its privacy');
  assert.equal(store.page({scope:owner,org},'nope','x.md'),null);
  assert.deepEqual(store.status(),[
   {id:'company',title:'公司',error:null,pages:3,refused:3,copied:0,manifest:null},
   {id:'owner',title:'主人',error:null,pages:1,refused:1,copied:0,manifest:{generatedAt:5,fromCommit:'abc1234',pages:1}},
   {id:'cloud',title:'云上笔记',error:'ENOENT',pages:0,refused:0,copied:0,manifest:null}]);
  write(company,'新页.md','新');
  assert.equal(store.page({scope:member,org},'company','新页.md').title,'新页','a changed source directory refreshes before the time to live');
  clock=1000;
  assert.equal(store.page({scope:member,org},'company','新页.md').title,'新页');
  // Windows keeps no POSIX permission bits, and root reads any file.
  if(process.platform!=='win32'&&process.getuid?.()!==0){
   chmodSync(join(company,'新页.md'),0);clock=2000;
   assert.equal(store.page({scope:member,org},'company','新页.md'),null,'a file that cannot be read is skipped');
   assert.equal(store.page({scope:member,org},'company','规矩/平台.md').title,'平台规则','and the rest of the source still reads');
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a page that repeats an owner page for 80 characters in a row is read only by those who may read that owner page',()=>{
 const root=mkdtempSync(join(tmpdir(),'knowledge-copies-'));
 // 90 characters the owner wrote; a note copies 85 of them with its own spaces and punctuation, another only 40.
 const secret=Array.from({length:90},(_,at)=>String.fromCodePoint(0x4e00+at*7)).join('');
 const spaced=text=>[...text].map((char,at)=>at%10===9?char+'，':char).join(' ');
 try{
  write(root,'owner/想法.md','---\ntitle: 想法\nprivacy: owner\n---\n'+secret);
  write(root,'cloud/抄了.md','---\ntitle: 抄了\n---\n开头'+spaced(secret.slice(3,88))+'结尾');
  write(root,'cloud/引用一点.md','---\ntitle: 引用一点\n---\n'+secret.slice(0,40));
  write(root,'cloud/管理.md','---\ntitle: 管理\nprivacy: admins\n---\n'+secret.slice(0,85));
  const sources=parseKnowledgeSources({version:1,sources:[{id:'owner',title:'主人',path:join(root,'owner'),default:null},{id:'cloud',title:'云上笔记',path:join(root,'cloud'),default:'company'}]});
  const store=createKnowledgePages({sources});
  const titles=scope=>store.pages({scope,org}).map(page=>page.title).sort();
  assert.deepEqual(titles(member),['引用一点'],'a copy of 80 or more is not passed on; a shorter quote is');
  assert.deepEqual(titles(admin),['引用一点'],'an admins page that copies the owner is held from administrators too');
  assert.deepEqual(titles(owner),['想法','引用一点','抄了','管理'].sort());
  const copied=store.page({scope:owner,org},'cloud','抄了.md');
  assert.deepEqual(copied.copies,[docId('owner','想法.md')]);
  assert.equal(store.page({scope:member,org},'cloud','抄了.md'),null,'a held copy answers like a missing page');
  assert.deepEqual(store.status().map(({id,copied})=>[id,copied]),[['owner',0],['cloud',2]]);
  assert.equal(COPY_CHARS,80);
  assert.deepEqual(ownerCopies([{id:'a',privacy:'owner',body:secret},{id:'b',privacy:'company',body:secret.slice(0,79)}]),new Map(),'79 is not a copy');
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('a page about named people without privacy or departments is read by leads and up in those people\'s own departments',()=>{
 const root=mkdtempSync(join(tmpdir(),'knowledge-people-'));
 const people={members:[{id:'u2',name:'一组长',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]]},{id:'u5',name:'二组长',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d2',name:'二组'}]]},
  {id:'u3',name:'丙',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]]}]};
 const lead2={role:'lead',id:'u5'};
 try{
  write(root,'cloud/成绩单.md','---\ntitle: 丙的成绩单\npeople: [丙]\n---\n好');
  write(root,'cloud/认不出.md','---\ntitle: 没这个人\npeople: [谁]\n---\n好');
  write(root,'cloud/写明全员.md','---\ntitle: 写明全员\nprivacy: company\npeople: [u3]\n---\n好');
  write(root,'cloud/写明部门.md','---\ntitle: 写明部门\ndepartments: [二组]\npeople: [u3]\n---\n好');
  const store=createKnowledgePages({sources:parseKnowledgeSources({version:1,sources:[{id:'cloud',title:'云上笔记',path:join(root,'cloud'),default:'company'}]})});
  const titles=scope=>store.pages({scope,org:people}).map(page=>page.title).sort();
  assert.deepEqual(titles(lead),['丙的成绩单','写明全员'].sort(),'the lead of 丙\'s own group, but not a page narrowed to another group');
  assert.deepEqual(titles(lead2),['写明全员','写明部门'].sort(),'another group\'s lead reads neither the default page nor the unknown person\'s');
  assert.deepEqual(titles(member),['写明全员'],'a member reads only what was stated for everyone');
  assert.deepEqual(titles(admin),['丙的成绩单','写明全员','写明部门','没这个人'].sort());
  const page=store.page({scope:admin,org:people},'cloud','成绩单.md');
  assert.equal(page.privacy,'leads');assert.equal(page.peopleDefault,true);assert.equal(readersOf(page),'组长以上可读 · 限写到的人所在部门');
  assert.equal(readersOf(store.page({scope:admin,org:people},'cloud','写明部门.md')),'全员可读 · 限 二组');
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('a source reads at most the pages its entry sets, in file-name order',()=>{
 const root=mkdtempSync(join(tmpdir(),'knowledge-pages-limit-'));
 try{
  for(const name of ['a','b','c'])write(root,'cloud/'+name+'.md','---\ntitle: '+name+'\n---\n');
  const store=createKnowledgePages({sources:parseKnowledgeSources({version:1,sources:[{id:'cloud',title:'云上笔记',path:join(root,'cloud'),default:'company',pages:2}]})});
  assert.deepEqual(store.pages({scope:owner,org}).map(page=>page.title),['a','b']);
  assert.equal(store.status()[0].pages,2);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('the newest commit that touched a path names its author; a blank author names no one',()=>{
 const log='\x1e视频转写主编\0\n转写/第1集.md\0转写/第2集.md\0\0\x1e \0\n草稿.md\0\0\x1e剧本助手\0\nBot/剧本助手/决定.md\0转写/第1集.md\0草稿.md\0';
 assert.deepEqual([...lastAuthors(log)],[['转写/第1集.md','视频转写主编'],['转写/第2集.md','视频转写主编'],['Bot/剧本助手/决定.md','剧本助手']]);
 assert.equal(lastAuthors('').size,0);
});

test('in a git source a page without frontmatter author takes its newest commit\'s author, read again when HEAD moves',()=>{
 const root=mkdtempSync(join(tmpdir(),'knowledge-authors-'));
 try{
  const kb=join(root,'kb'),plain=join(root,'plain');
  mkdirSync(kb);
  // The commit author is the writer; the committer differs so a mix-up would show.
  const git=(args,author='x')=>execFileSync('git',['-C',kb,...args],{stdio:'pipe',env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
   GIT_AUTHOR_NAME:author,GIT_AUTHOR_EMAIL:'a@example.invalid',GIT_COMMITTER_NAME:'技术管理',GIT_COMMITTER_EMAIL:'c@example.invalid'}});
  git(['init','-q','-b','main']);
  write(kb,'Bot/剧本助手/决定.md','---\ntitle: 决定\n---\n');
  write(kb,'转写/第1集.md','---\ntitle: 第1集\n---\n');
  write(kb,'规矩.md','---\ntitle: 规矩\nauthor: 主人\n---\n');
  write(plain,'Bot/剧本助手/笔记.md','---\ntitle: 笔记\n---\n');
  const calls=[];
  const store=createKnowledgePages({ttlMs:0,git:(dir,args)=>{calls.push(args[0]);return runGit(dir,args);},sources:parseKnowledgeSources({version:1,sources:[
   {id:'kb',title:'知识库',path:kb,default:'company'},{id:'plain',title:'拷贝',path:plain,default:'company'}]})});
  const authors=()=>Object.fromEntries(store.pages({scope:owner,org}).map(page=>[page.source+':'+page.path,page.author]));
  // No commit yet: no author, and no log read; a directory without .git never runs git.
  assert.deepEqual(authors(),{'kb:Bot/剧本助手/决定.md':null,'kb:规矩.md':'主人','kb:转写/第1集.md':null,'plain:Bot/剧本助手/笔记.md':null});
  assert.deepEqual(calls,['rev-parse']);
  const empty=store.version();

  git(['add','-A']);git(['commit','-q','-m','one'],'剧本助手');
  assert.deepEqual(authors(),{'kb:Bot/剧本助手/决定.md':'剧本助手','kb:规矩.md':'主人','kb:转写/第1集.md':'剧本助手','plain:Bot/剧本助手/笔记.md':null});
  assert.notEqual(store.version(),empty,'a commit changes the version even when no page text changed');

  write(kb,'转写/第1集.md','---\ntitle: 第1集\n---\n改了\n');
  write(kb,'转写/第2集.md','---\ntitle: 第2集\n---\n');
  git(['add','-A']);git(['commit','-q','-m','two'],'视频转写主编');
  write(kb,'草稿.md','---\ntitle: 草稿\n---\n');
  calls.length=0;
  assert.deepEqual(authors(),{'kb:Bot/剧本助手/决定.md':'剧本助手','kb:规矩.md':'主人','kb:草稿.md':null,'kb:转写/第1集.md':'视频转写主编','kb:转写/第2集.md':'视频转写主编',
   'plain:Bot/剧本助手/笔记.md':null});
  assert.deepEqual(calls,['rev-parse','log']);
  calls.length=0;
  authors();
  assert.deepEqual(calls,['rev-parse'],'the log is read again only when HEAD moved');
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('when git fails on a source that holds .git, its pages are shown without commit authors and one warning is logged per failure',t=>{
 const root=mkdtempSync(join(tmpdir(),'knowledge-authors-fail-'));
 try{
  write(root,'kb/.git/HEAD','ref: refs/heads/main\n');
  write(root,'kb/Bot/剧本助手/决定.md','---\ntitle: 决定\n---\n');
  write(root,'kb/规矩.md','---\ntitle: 规矩\nauthor: 主人\n---\n');
  const warn=t.mock.method(console,'warn',()=>{});
  const refused=Object.assign(Error('Command failed'),{status:128,stderr:'fatal: detected dubious ownership in repository at \'/x\'\nmore\n'});
  let mode='fail';
  const store=createKnowledgePages({ttlMs:0,sources:parseKnowledgeSources({version:1,sources:[{id:'kb',title:'知识库',path:join(root,'kb'),default:'company'}]}),
   git:(dir,args)=>{
    if(mode==='fail')throw refused;
    if(mode==='bug')throw TypeError('not a git outcome');
    return args[0]==='rev-parse'?'a'.repeat(40)+'\n':'\x1e剧本助手\0\nBot/剧本助手/决定.md\0规矩.md\0';
   }});
  const authors=()=>store.pages({scope:owner,org}).map(page=>page.author);
  assert.deepEqual(authors(),[null,'主人']);
  assert.deepEqual(authors(),[null,'主人']);
  assert.equal(warn.mock.callCount(),1);
  assert.deepEqual(JSON.parse(warn.mock.calls[0].arguments[0]),{level:'warn',code:'knowledge_authors_failed',source:'kb',reason:'exit 128',
   detail:'fatal: detected dubious ownership in repository at \'/x\''});
  mode='ok';
  assert.deepEqual(authors(),['剧本助手','主人']);
  mode='fail';
  assert.deepEqual(authors(),[null,'主人']);
  assert.equal(warn.mock.callCount(),2,'a new failure after a good read warns again');
  mode='bug';
  assert.throws(()=>authors(),TypeError);
 }finally{rmSync(root,{recursive:true,force:true});}
});
