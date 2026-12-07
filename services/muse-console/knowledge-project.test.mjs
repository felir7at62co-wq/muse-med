import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,readdirSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {decideLibrary,writeProjection,dryReport,main,MANIFEST} from './knowledge-project.mjs';
import {parseKnowledgeSources,createKnowledgePages} from './knowledge-pages.mjs';

const write=(root,path,text)=>{const file=join(root,...path.split('/'));mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,text);};
const SECRET='私人原话不该出去';

// A made-up library in the owner's layout: every page private by default, one page opened to the company.
function library(){
 const dir=mkdtempSync(join(tmpdir(),'muse-kb-project-'));
 const root=join(dir,'库');
 write(root,'AGENTS.md','---\ntitle: "约定"\nprivacy: "private-local"\n---\n'+SECRET);
 write(root,'index.md','---\ntitle: "索引"\n---\n[公开页](wiki/topics/公开.md)');
 write(root,'log.md','---\nprivacy: company\n---\n'+SECRET);
 write(root,'raw/personal/原话.md','---\nprivacy: company\n---\n'+SECRET);
 write(root,'meta/x.md','---\nprivacy: company\n---\n'+SECRET);
 write(root,'企业/公司/回来的页.md','---\nprivacy: company\n---\n回来的');
 write(root,'wiki/topics/公开.md','---\ntitle: "剧本库与版本"\ntype: topic\nprivacy: company\nsources: ["S07"]\nevidence: "'+SECRET+'"\nupdated: "2026-12-03"\nauthor: 主人\ndramas: [雨夜来信]\n---\n# 剧本库\n见[私人页](私人.md)和[组长页](组长.md#一节)，外链[说明](https://muse.test/a)。\n');
 write(root,'wiki/topics/组长.md','---\ntitle: 组长才看\nprivacy: leads\ndepartments: [一组]\n---\n组长的');
 write(root,'wiki/topics/私人.md','---\ntitle: 私人\nprivacy: private-local\n---\n'+SECRET);
 write(root,'wiki/topics/只给主人.md','---\ntitle: 只给主人\nprivacy: owner\n---\n主人的想法');
 write(root,'wiki/topics/乱标.md','---\nprivacy: public\n---\n'+SECRET);
 write(root,'wiki/topics/坏.md','---\ntitle: "坏\n---\n'+SECRET);
 write(root,'.obsidian/x.md','---\nprivacy: company\n---\n'+SECRET);
 symlinkSync(join(root,'wiki','topics','公开.md'),join(root,'wiki','链接.md'));
 return {dir,root};
}

test('only pages marked for people leave the library, with their frontmatter trimmed and private links cut',()=>{
 const {dir,root}=library();
 try{
  const {pages,withheld,problems}=decideLibrary(root);
  assert.deepEqual(pages.map(page=>[page.path,page.privacy]),[['wiki/topics/公开.md','company'],['wiki/topics/只给主人.md','owner'],['wiki/topics/组长.md','leads']],'owner pages go too (owner 12-04)');
  assert.deepEqual(withheld,{excluded:4,hidden:1,link:1,other:0,large:0,frontmatter:1,private:3,unknown:1,more:0});
  assert.deepEqual(problems.map(item=>item.path),['wiki/topics/乱标.md','wiki/topics/坏.md']);
  const open=pages[0].text;
  assert.equal(open,'---\ntitle: "剧本库与版本"\ntype: "topic"\nupdated: "2026-12-03"\nauthor: "主人"\nprivacy: "company"\ndramas: ["雨夜来信"]\n---\n# 剧本库\n见私人页和[组长页](组长.md#一节)，外链[说明](https://muse.test/a)。\n');
  assert.match(pages.find(page=>page.path==='wiki/topics/组长.md').text,/departments: \["一组"\]/);
  for(const page of pages)assert.doesNotMatch(page.text,new RegExp(SECRET));
  assert.doesNotMatch(JSON.stringify(dryReport(decideLibrary(root))),new RegExp(SECRET+'|剧本库\\n'),'a dry run reports paths, never text');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a projection replaces the earlier one, so a page made private again disappears, and the console reads it',()=>{
 const {dir,root}=library(),to=join(dir,'投影');
 try{
  const first=writeProjection({from:root,to,commit:'abc1234',now:10});
  assert.equal(first.written,3);assert.equal(first.removed,0);
  const manifest=JSON.parse(readFileSync(join(to,MANIFEST),'utf8'));
  assert.equal(manifest.from_commit,'abc1234');assert.equal(manifest.generated_at,10);
  assert.deepEqual(manifest.pages.map(page=>page.path),['wiki/topics/公开.md','wiki/topics/只给主人.md','wiki/topics/组长.md']);
  assert.match(manifest.pages[0].sha256,/^[0-9a-f]{64}$/);
  const store=createKnowledgePages({sources:parseKnowledgeSources({version:1,sources:[{id:'owner',title:'主人',path:to,default:null}]})});
  assert.deepEqual(store.pages({scope:{role:'member',id:'u3'},org:null}).map(page=>page.title),['剧本库与版本']);
  assert.deepEqual(store.pages({scope:{role:'owner',id:'u0'},org:null}).map(page=>page.title),['剧本库与版本','只给主人','组长才看'],'only the owner reads the owner page');
  assert.deepEqual(store.status()[0].manifest,{generatedAt:10,fromCommit:'abc1234',pages:3});
  write(root,'wiki/topics/组长.md','---\ntitle: 组长才看\nprivacy: private-local\n---\n收回');
  const second=writeProjection({from:root,to,now:20});
  assert.equal(second.written,2);assert.equal(second.removed,1);
  assert.equal(existsSync(join(to,'wiki','topics','组长.md')),false);
  assert.deepEqual(readdirSync(dir).filter(name=>name.startsWith('.')),[],'no temporary or old copy is left beside it');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('the target must be empty or an earlier projection, outside the library, and nothing is written on refusal',()=>{
 const {dir,root}=library();
 try{
  const busy=join(dir,'别的');write(busy,'x.txt','x');
  assert.throws(()=>writeProjection({from:root,to:busy}),/只接受空目录或以前的投影/);
  assert.deepEqual(readdirSync(busy),['x.txt']);
  assert.throws(()=>writeProjection({from:root,to:join(root,'wiki','out')}),/不能在知识库里面/);
  assert.throws(()=>writeProjection({from:join(root,'wiki'),to:dir}),/不能在知识库里面/);
  writeFileSync(join(dir,'文件'),'x');
  assert.throws(()=>writeProjection({from:root,to:join(dir,'文件')}),/不是目录/);
  assert.throws(()=>writeProjection({from:root,to:join(dir,'空'),commit:'HEAD'}),/提交号/);
  assert.equal(existsSync(join(dir,'空')),false);
  const empty=join(dir,'空目录');mkdirSync(empty);
  assert.equal(writeProjection({from:root,to:empty}).written,3);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('the command dry-runs by default, writes with --to, and explains a wrong call',()=>{
 const {dir,root}=library();
 try{
  let text='';
  assert.equal(main(['--from',root],{write:chunk=>{text+=chunk;}}),0);
  const report=JSON.parse(text);
  assert.deepEqual(report.going,[{path:'wiki/topics/公开.md',privacy:'company'},{path:'wiki/topics/只给主人.md',privacy:'owner'},{path:'wiki/topics/组长.md',privacy:'leads'}]);
  assert.equal(existsSync(join(dir,'投影')),false);
  assert.throws(()=>main(['--to',join(dir,'投影')]),/需要 --from/);
  assert.throws(()=>main(['--from']),/用法/);
  const script=fileURLToPath(new URL('./knowledge-project.mjs',import.meta.url));
  const out=JSON.parse(execFileSync(process.execPath,[script,'--from',root,'--to',join(dir,'投影'),'--commit','abcdef1'],{encoding:'utf8'}));
  assert.equal(out.written,3);assert.equal(out.problems,2);
  assert.throws(()=>execFileSync(process.execPath,[script,'--bogus','x'],{encoding:'utf8',stdio:'pipe'}),/用法/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
