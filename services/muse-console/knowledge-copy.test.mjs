import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync,existsSync,statSync} from 'node:fs';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createKnowledgePages,parseKnowledgeSources} from './knowledge-pages.mjs';

const script=fileURLToPath(new URL('./deploy/knowledge-copy.sh',import.meta.url));
const me=userInfo().username;
const posixOnly={skip:process.platform==='win32'&&'requires POSIX shell, user and filesystem semantics'};

// A stand-in for `mv --exchange -T` and `mv -T` where the system mv has neither (macOS, coreutils before 9.5); the swap
// itself is the real mv's job on the server.
const fakeMove=String.raw`#!/usr/bin/env node
const {renameSync}=require('node:fs');
const {spawnSync}=require('node:child_process');
const args=process.argv.slice(2);
if(args[0]==='--exchange'&&args[1]==='-T'){renameSync(args[3],args[2]+'.swap');renameSync(args[2],args[3]);renameSync(args[2]+'.swap',args[2]);}
else if(args[0]==='-T')renameSync(args[1],args[2]);
else process.exit(spawnSync('/bin/mv',args,{stdio:'inherit'}).status??1);
`;

function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'knowledge-copy-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const repo=join(dir,'知识库'),base=join(dir,'console'),copy=join(base,'company'),bin=join(dir,'bin');
 for(const path of [repo,base,bin])mkdirSync(path,{recursive:true});
 const probe=join(dir,'probe');
 mkdirSync(join(probe,'a'),{recursive:true});mkdirSync(join(probe,'b'));
 if(spawnSync('mv',['--exchange','-T',join(probe,'a'),join(probe,'b')]).status!==0)writeFileSync(join(bin,'mv'),fakeMove,{mode:0o755});
 const env={...process.env,PATH:bin+':'+process.env.PATH};
 const git=(args,author='x')=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',env:{...env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
  GIT_AUTHOR_NAME:author,GIT_AUTHOR_EMAIL:'a@example.invalid',GIT_COMMITTER_NAME:'技术管理',GIT_COMMITTER_EMAIL:'c@example.invalid'}}).trim();
 const write=(path,text)=>{const file=join(repo,...path.split('/'));mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,text);};
 const run=(args=[repo,copy,me,me])=>spawnSync('bash',[script,...args],{encoding:'utf8',env});
 const authors=()=>Object.fromEntries(createKnowledgePages({ttlMs:0,sources:parseKnowledgeSources({version:1,sources:[{id:'company',title:'公司',path:copy,default:'company'}]})})
  .pages({scope:{role:'owner',id:'u0'},org:null}).map(page=>[page.path,page.author]));
 return {dir,repo,base,copy,bin,env,git,write,run,authors};
}

test('the copy holds the committed history only, belongs to no configuration of the source, and changes only when HEAD moves',posixOnly,t=>{
 const f=fixture(t);
 f.git(['init','-q','-b','master']);
 let out=f.run();
 assert.equal(out.status,0,out.stderr);
 assert.match(out.stdout,/has no commit yet/);
 assert.equal(existsSync(f.copy),false);

 f.write('Bot/巡查专家/巡查.md','---\ntitle: 巡查\n---\n');
 f.write('转写/第1集.md','---\ntitle: 第1集\n---\n');
 f.git(['add','-A']);f.git(['commit','-q','-m','one'],'巡查专家');
 // What the writers may leave in the source must not travel: a draft, a git setting that runs a command, a hook.
 f.write('草稿.md','---\ntitle: 草稿\n---\n');
 f.git(['config','core.fsmonitor','touch '+join(f.dir,'fsmonitor-ran')]);
 writeFileSync(join(f.repo,'.git/hooks/post-checkout'),'#!/bin/sh\ntouch '+join(f.dir,'hook-ran')+'\n',{mode:0o755});
 out=f.run();
 assert.equal(out.status,0,out.stderr);
 assert.match(out.stdout,new RegExp('^knowledge-copy: '+f.git(['rev-parse','HEAD']).slice(0,10)+' copied, 2 pages$','m'));
 const copied=execFileSync('git',['-C',f.copy,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
 assert.equal(copied,f.git(['rev-parse','HEAD']));
 assert.equal(existsSync(join(f.copy,'草稿.md')),false);
 assert.equal(spawnSync('git',['-C',f.copy,'config','--get','core.fsmonitor']).status,1);
 assert.equal(existsSync(join(f.copy,'.git/hooks/post-checkout')),false);
 assert.equal(existsSync(join(f.dir,'fsmonitor-ran'))||existsSync(join(f.dir,'hook-ran')),false);
 assert.equal(execFileSync('git',['-C',f.copy,'remote'],{encoding:'utf8'}),'');
 assert.deepEqual(f.authors(),{'Bot/巡查专家/巡查.md':'巡查专家','转写/第1集.md':'巡查专家'});

 const first=statSync(f.copy).ino;
 out=f.run();
 assert.match(out.stdout,/^knowledge-copy: unchanged at [0-9a-f]{10}$/m);
 assert.equal(statSync(f.copy).ino,first);

 f.write('转写/第1集.md','---\ntitle: 第1集\n---\n改了\n');
 f.git(['add','转写']);f.git(['commit','-q','-m','two'],'视频转写主编');
 out=f.run();
 assert.equal(out.status,0,out.stderr);
 assert.match(out.stdout,/copied, 2 pages$/m);
 assert.notEqual(statSync(f.copy).ino,first);
 assert.deepEqual(f.authors(),{'Bot/巡查专家/巡查.md':'巡查专家','转写/第1集.md':'视频转写主编'});
 assert.deepEqual(readdirSync(f.base),['company'],'the bundle, the clone and the replaced copy are gone');
});

test('a source that is not a readable repository fails and leaves the copy as it is',posixOnly,t=>{
 const f=fixture(t);
 f.git(['init','-q','-b','master']);
 f.write('a.md','---\ntitle: a\n---\n');
 f.git(['add','-A']);f.git(['commit','-q','-m','one'],'巡查专家');
 assert.equal(f.run().status,0);
 const plain=join(f.dir,'plain');
 mkdirSync(plain);
 const out=f.run([plain,f.copy,me,me]);
 assert.notEqual(out.status,0);
 assert.match(out.stderr,/cannot read HEAD of/);
 assert.equal(readFileSync(join(f.copy,'a.md'),'utf8'),'---\ntitle: a\n---\n');
 const usage=f.run([f.repo,f.copy]);
 assert.equal(usage.status,2);
 assert.match(usage.stderr,/usage:/);
});

test('another user runs git through setpriv with that user\'s ids and a clean environment, and the clone is handed to the console user',posixOnly,t=>{
 const f=fixture(t);
 f.git(['init','-q','-b','master']);
 f.write('a.md','---\ntitle: a\n---\n');
 f.git(['add','-A']);f.git(['commit','-q','-m','one'],'巡查专家');
 const log=join(f.dir,'calls');
 // Stand-ins record the call and run it as this user; switching users needs root.
 writeFileSync(join(f.bin,'setpriv'),'#!/bin/sh\nprintf "setpriv %s\\n" "$*" >> '+log+'\nwhile [ "$1" != -- ]; do shift; done; shift\nexec "$@"\n',{mode:0o755});
 writeFileSync(join(f.bin,'chown'),'#!/bin/sh\nprintf "chown %s\\n" "$*" >> '+log+'\n',{mode:0o755});
 const id=(...args)=>execFileSync('id',args,{encoding:'utf8'}).trim();
 const out=f.run([f.repo,f.copy,'nobody','daemon']);
 assert.equal(out.status,0,out.stderr);
 const calls=readFileSync(log,'utf8').trim().split('\n');
 const owner=`setpriv --reuid=nobody --regid=${id('-g','nobody')} --init-groups -- env -i PATH=${f.env.PATH} HOME=/nonexistent LC_ALL=C git `;
 const reader=`setpriv --reuid=daemon --regid=${id('-g','daemon')} --init-groups -- env -i PATH=${f.env.PATH} HOME=/nonexistent LC_ALL=C git `;
 assert.deepEqual(calls.map(line=>line.replace(/\.knowledge-copy\.\w+/g,'.knowledge-copy.X')),[
  owner+`-C ${f.repo} rev-parse --verify -q HEAD`,
  owner+`-C ${f.repo} bundle create --quiet - HEAD`,
  `chown -R daemon:${id('-gn','daemon')} ${f.base}/.knowledge-copy.X`,
  reader+`-c advice.detachedHead=false clone --quiet ${f.base}/.knowledge-copy.X/repository.bundle ${f.base}/.knowledge-copy.X/copy`,
  reader+`-C ${f.base}/.knowledge-copy.X/copy remote remove origin`,
  reader+`-C ${f.base}/.knowledge-copy.X/copy ls-files -- *.md`,
 ]);
});
