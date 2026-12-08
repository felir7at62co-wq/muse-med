/**
 * The first fill of the asset library from the team's gallery rows: pointers, one record per row, idempotent, plan before write.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {CHARACTER_ORIGIN} from './characters.mjs';
import {assetLibrarySchema,getRecord,listRecords} from './asset-library-store.mjs';
import {pointerOf,planImport,applyImport,IMPORT_NOTE} from './asset-library-import.mjs';

const url=key=>CHARACTER_ORIGIN+'/'+key.split('/').map(encodeURIComponent).join('/')+'?v=abc';
const rows=[
 {id:'ancient-lin',tags:['古装','女频'],text:'林小满 · 古装',images:[{url:url('assets/reference/characters/stylized/ancient/ancient/lin/front.png'),label:'正面'},{url:url('assets/reference/characters/stylized/ancient/ancient/lin/back.png'),label:'背面'}],notes:[{url:url('assets/reference/characters/notes/lin.png'),label:'备注图'}]},
 {id:'assets/reference/characters/stylized/urban/urban/zhou/front.png',tags:['都市'],text:'周远',images:[{url:url('assets/reference/characters/stylized/urban/urban/zhou/front.png'),label:'zhou'}],notes:[]},
 {id:'local-only',tags:[],text:'只有本地文件',images:[{url:'/console/asset-library/media/3.png',label:'本地'}],notes:[]},
 {id:'kids-1',tags:['萌宝'],text:'小团子',images:[{url:url('assets/reference/characters/kids/1.png'),label:'1'}],notes:[]},
];

test('a bucket address becomes a pointer and anything else has none',()=>{
 assert.equal(pointerOf(url('assets/reference/角色/c.png')),'tos:assets/reference/角色/c.png');
 assert.equal(pointerOf(url('assets/reference/a b/c.png')),null,'a key with a space is not one the library keeps');
 assert.equal(pointerOf('/console/asset-library/media/1.png'),null);
 assert.equal(pointerOf('https://elsewhere.test/a.png'),null);
 assert.equal(pointerOf(undefined),null);
});

test('a plan counts what an import would do and writes nothing',()=>{
 const plan=planImport(rows);
 assert.deepEqual(plan.report,{rows:4,images:6,newRecords:3,newImages:5,alreadyThere:0,notBucket:1,idsChanged:1});
 assert.deepEqual(plan.records.map(record=>[record.id,record.category,record.standard,record.images.length]),[['ref:ancient-lin','女频',true,3],['ref:assets_reference_characters_stylized_urban_urban_zhou_front.png',null,true,1],['ref:kids-1','萌宝',true,1]]);
 assert.deepEqual(plan.records[0].images.map(image=>[image.role,image.label]),[['image','正面'],['image','背面'],['note','备注图']]);
 assert.deepEqual(plan.records[0].source,{kind:'reference',import:IMPORT_NOTE});
 const again=planImport(rows,new Set(plan.records.flatMap(record=>record.images.map(image=>image.pointer))));
 assert.deepEqual([again.report.newRecords,again.report.newImages,again.report.alreadyThere],[0,0,5],'a pointer the library holds is counted, not planned');
});

test('applying writes the records as standard images, and running it again adds nothing',()=>{
 const db=new DatabaseSync(':memory:');assetLibrarySchema(db);
 const first=applyImport(db,planImport(rows),{actor:'u0',now:1000});
 assert.deepEqual(first,{records:3,images:5,skipped:0});
 const lin=getRecord(db,'ref:ancient-lin');
 assert.deepEqual([lin.record.standard,lin.record.category,lin.record.source.import,lin.record.addedBy],[true,'女频',IMPORT_NOTE,'u0']);
 assert.equal(lin.images[0].pointer,'tos:assets/reference/characters/stylized/ancient/ancient/lin/front.png');
 const known=new Set(db.prepare('SELECT pointer FROM asset_images').all().map(row=>row.pointer));
 assert.deepEqual(planImport(rows,known).report.newImages,0);
 assert.deepEqual(applyImport(db,planImport(rows),{actor:'u0',now:2000}),{records:0,images:0,skipped:5},'the same plan, written again, changes nothing');
 assert.equal(listRecords(db,{standard:true}).total,3);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM asset_log WHERE action='add'").get().n,3);
});
