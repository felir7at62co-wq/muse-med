import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProductionFolders} from './production-folders.mjs';

const byTitle=rows=>[...rows].sort((a,b)=>a.title<b.title?-1:1);

test('the folders named <剧名>-<作品号> are the dramas in 转写生产; other entries are left out',()=>{
 const root=mkdtempSync(join(tmpdir(),'production-'));
 try{
  for(const name of ['怪她太会撒娇-7562061259307224088','改过名字的剧-7410653023845747774','剧-名-7455610074791169049','.hidden-7455610074791169049','没有作品号','太短-123'])mkdirSync(join(root,name));
  writeFileSync(join(root,'文件-7455610074791169049'),'x');
  symlinkSync(join(root,'没有作品号'),join(root,'链接-7455610074791169049'));
  assert.deepEqual(byTitle(createProductionFolders({root}).list()),byTitle([
   {title:'怪她太会撒娇',workId:'7562061259307224088'},{title:'改过名字的剧',workId:'7410653023845747774'},{title:'剧-名',workId:'7455610074791169049'}]));
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('the list is read again after its lifetime, and a folder that cannot be read is an empty list',()=>{
 const root=mkdtempSync(join(tmpdir(),'production-'));
 let clock=1000;
 try{
  const folders=createProductionFolders({root,now:()=>clock,ttlMs:60_000});
  assert.deepEqual(folders.list(),[]);
  mkdirSync(join(root,'新剧-7000000000000000001'));
  clock+=59_000;
  assert.deepEqual(folders.list(),[],'kept for a minute');
  clock+=2000;
  assert.deepEqual(folders.list(),[{title:'新剧',workId:'7000000000000000001'}]);
 }finally{rmSync(root,{recursive:true,force:true});}
 assert.deepEqual(createProductionFolders({root:join(root,'nothing-here')}).list(),[]);
});
