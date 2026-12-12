import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {scriptsSchema,addVersion} from './scripts.mjs';
import {originsSchema} from './script-origins.mjs';
import {countScripts} from './scripts-count.mjs';

const episodes=[{order:1,title:'第1集',content:'正文'}];
const put=(db,scriptKey,title,kind)=>addVersion(db,{scriptKey,meta:{title,kind,status:'final'},episodes,submittedAt:1,source:'folder'});
const folder=(name,title=null)=>({folder:name,info:title&&{title},mtime:1});

function library(){
 const db=new DatabaseSync(':memory:');
 scriptsSchema(db);originsSchema(db);
 db.exec('CREATE TABLE folder_sync(folder TEXT PRIMARY KEY,mtime INTEGER NOT NULL)');
 const gone=put(db,'folder:剧D','剧D','adapt');
 put(db,'folder:剧A','剧A','transcribe');
 put(db,'folder:剧B','剧B','adapt');
 put(db,'shell:1','剧壳一','shell');
 put(db,'hand-in:x','交上来的','original');
 return {db,gone};
}

test('the counts follow the shelves, and the records are told apart by where they came from',()=>{
 const {db}=library();
 const result=countScripts(db);
 assert.deepEqual(result.counts,{rows:5,list:5,library:3,reserve:2,archived:0});
 assert.deepEqual(result.bySource,{folder:3,shell:1,jubian:0,console:1});
 assert.equal(result.folders,null);
 assert.match(result.line,/^剧本库 3 部，储备 2 部，清单共 5 部/);
 assert.match(result.line,/没法对账$/,'without the folder copy the line says it cannot compare');
});

test('the folder and the library are compared both ways, each folder without a record with its reason',()=>{
 const {db,gone}=library();
 db.prepare('INSERT INTO folder_sync(folder,mtime) VALUES(?,?)').run('剧C',1);
 const disk=[folder('剧A'),folder('剧B'),folder('剧C','剧C 的名字'),folder('剧E')];
 const {folders,line}=countScripts(db,{library:{list:()=>disk}});
 assert.deepEqual([folders.onDisk,folders.matched],[4,2]);
 assert.deepEqual(folders.missing,{count:2,items:[{folder:'剧C',title:'剧C 的名字',reason:'读过了，里面没有分集稿'},{folder:'剧E',title:null,reason:'还没读进来'}]});
 assert.deepEqual(folders.gone,{count:1,items:[{id:gone.id,title:'剧D',folder:'剧D'}]});
 assert.match(line,/剧本库目录 4 个，对上 2 个，目录有库里没有 2 个，库里有目录没有 1 个$/);
});

test('a long difference is cut to 100 entries and still says how many there are',()=>{
 const {db}=library();
 const disk=Array.from({length:120},(_,index)=>folder('新'+index));
 const {folders}=countScripts(db,{library:{list:()=>disk}});
 assert.equal(folders.missing.count,120);
 assert.equal(folders.missing.items.length,100);
 assert.equal(folders.gone.count,3,'the three folder records are not on that disk');
});

test('a database without the folder sync table still compares',()=>{
 const {db}=library();
 db.exec('DROP TABLE folder_sync');
 const {folders}=countScripts(db,{library:{list:()=>[folder('剧A'),folder('剧Z')]}});
 assert.deepEqual(folders.missing.items.map(item=>[item.folder,item.reason]),[['剧Z','还没读进来']]);
});
