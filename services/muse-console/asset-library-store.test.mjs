/**
 * The asset library store: records with pointers to images, filtered listing, a log of every change, and taking changes back.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {assetLibrarySchema,addRecord,getRecord,listRecords,editRecord,recordLog,undoChange,cleanTags} from './asset-library-store.mjs';

const fresh=()=>{const db=new DatabaseSync(':memory:');assetLibrarySchema(db);return db;};
const image=(key,label='')=>({pointer:'tos:assets/reference/characters/'+key+'.png',label});
const add=(db,id,extra={})=>addRecord(db,{id,images:[image(id)],via:'import',now:1000,actor:'u1',...extra});

test('a record keeps its images as pointers, in the order they came, and adding the same picture again changes nothing',()=>{
 const db=fresh();
 const first=add(db,'ref:lin',{caption:'林小满 古装',category:'女频',tags:['古装','主角','古装'],source:{kind:'reference',who:'u1',import:'#393 导入'},standard:true,
  images:[{...image('lin-front'),label:'正面',width:1024,height:1536},{...image('lin-back'),label:'背面'}]});
 assert.deepEqual(first,{id:'ref:lin',created:true,added:2,skipped:0});
 const found=getRecord(db,'ref:lin');
 assert.deepEqual([found.record.caption,found.record.category,found.record.tags,found.record.standard,found.record.status],['林小满 古装','女频',['古装','主角'],true,'active']);
 assert.deepEqual(found.images.map(item=>[item.idx,item.label,item.pointer,item.width]),[[0,'正面','tos:assets/reference/characters/lin-front.png',1024],[1,'背面','tos:assets/reference/characters/lin-back.png',null]]);
 const again=addRecord(db,{id:'ref:lin',images:[image('lin-front')],via:'import',now:2000});
 assert.deepEqual(again,{id:'ref:lin',created:false,added:0,skipped:1},'the same pointer is not added twice');
 const elsewhere=addRecord(db,{id:'ref:other',images:[image('lin-front'),image('new')],via:'import',now:2000});
 assert.deepEqual([elsewhere.created,elsewhere.added,elsewhere.skipped],[true,1,1],'a picture held by another record stays there; the rest goes in');
 assert.throws(()=>addRecord(db,{id:'ref:none',images:[image('lin-back')],via:'import',now:3000}),error=>error.code==='no_image');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM asset_log').get().n,2,'a refused or repeated add writes no log line');
});

test('what cannot be kept is refused before anything is written',()=>{
 const db=fresh();
 for(const [input,code] of [[{id:'bad id',images:[image('a')]},'invalid_id'],[{id:'a',images:[]},'invalid_images'],[{id:'a',images:[{pointer:'https://x/y.png'}]},'invalid_pointer'],
  [{id:'a',images:[image('a')],tags:['一,二']},'invalid_tags'],[{id:'a',images:[image('a')],category:'太长'.repeat(20)},'invalid_category'],
  [{id:'a',images:[image('a')],source:{kind:'bogus'}},'invalid_source'],[{id:'a',images:[image('a')],via:'cron'},'invalid_via']])
  assert.throws(()=>addRecord(db,{via:'import',now:1,...input}),error=>error.code===code,code);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM asset_records').get().n,0);
 assert.deepEqual(cleanTags([' 古装 ','','古装','都市']),['古装','都市']);
});

test('incomplete lists the records missing a caption, one of the categories or a tag',()=>{
 const db=fresh();
 add(db,'ref:whole',{caption:'林小满',category:'角色',tags:['古装']});
 add(db,'ref:silent',{category:'角色',tags:['古装']});
 add(db,'ref:elsewhere',{caption:'苏晚',category:'女频',tags:['古装']});
 add(db,'ref:untagged',{caption:'客厅',category:'场景'});
 assert.deepEqual(listRecords(db,{incomplete:true}).rows.map(row=>row.record.id),['ref:silent','ref:elsewhere','ref:untagged']);
});

test('with any, one word is enough, records holding more come first and each says which',()=>{
 const db=fresh();
 add(db,'ref:rain',{caption:'雨夜的街'});
 add(db,'ref:woman',{caption:'撑伞的女人',tags:['雨夜']});
 add(db,'ref:room',{caption:'客厅',category:'场景'});
 const found=listRecords(db,{q:'雨夜 伞 女人',any:true});
 assert.deepEqual(found.rows.map(row=>[row.record.id,row.matched]),[['ref:woman',['雨夜','伞','女人']],['ref:rain',['雨夜']]]);
 assert.equal(found.total,2);
 assert.deepEqual(listRecords(db,{q:'雨夜 伞 女人'}).rows.map(row=>row.record.id),['ref:woman'],'without it every word has to match');
 assert.deepEqual(listRecords(db,{q:'雨夜 场景',any:true}).rows.map(row=>row.record.id),['ref:rain','ref:woman','ref:room'],'equal hits keep the order they came in');
 assert.deepEqual(listRecords(db,{q:'伞 伞',any:true,limit:1}).rows.map(row=>row.matched),[['伞']]);
 assert.deepEqual(listRecords(db,{any:true}).total,3,'no words, nothing to rank');
});

test('the list filters by word, category, tag, standard, source and project, counts per category, and pages',()=>{
 const db=fresh();
 add(db,'ref:a',{caption:'古装女主',category:'女频',tags:['古装'],standard:true,source:{kind:'reference'}});
 add(db,'ref:b',{caption:'都市男主',category:'男频',tags:['都市'],source:{kind:'reference'}});
 add(db,'proj:c',{caption:'雨夜便利店的人物',category:'女频',tags:['现代'],source:{kind:'project',project:'雨夜便利店'}});
 add(db,'ref:d',{caption:'没分类的',source:{kind:'agent'}});
 const ids=options=>listRecords(db,options).rows.map(row=>row.record.id);
 assert.deepEqual(ids({}),['ref:a','ref:b','proj:c','ref:d'],'in the order they came');
 assert.deepEqual(ids({q:'古装'}),['ref:a']);
 assert.deepEqual(ids({q:'便利店 人物'}),['proj:c'],'every word has to match');
 assert.deepEqual(ids({category:'女频'}),['ref:a','proj:c']);
 assert.deepEqual(ids({category:'unset'}),['ref:d']);
 assert.deepEqual(ids({tag:'都市'}),['ref:b']);
 assert.deepEqual(ids({standard:true}),['ref:a']);
 assert.deepEqual(ids({source:'project'}),['proj:c']);
 assert.deepEqual(ids({project:'雨夜便利店'}),['proj:c']);
 assert.deepEqual(ids({q:'100%'}),[],'a wildcard in the word is just a character');
 const paged=listRecords(db,{limit:2,offset:1});
 assert.deepEqual([paged.rows.map(row=>row.record.id),paged.total],[['ref:b','proj:c'],4]);
 assert.deepEqual(listRecords(db,{q:'主'}).counts,[{category:'女频',count:1},{category:'男频',count:1}],'counts follow the word but not the category chosen');
 assert.deepEqual(listRecords(db,{category:'男频',q:'主'}).counts,[{category:'女频',count:1},{category:'男频',count:1}]);
});

test('a change is a log line with what it replaced; nothing written when nothing changed; a stale revision is refused',()=>{
 const db=fresh();
 add(db,'ref:a',{caption:'古装女主',category:'女频',tags:['古装']});
 const read=getRecord(db,'ref:a').record;
 const tagged=editRecord(db,{id:'ref:a',fields:{tags:['古装','主角']},expected:read.revision,actor:'u2',bot:'Muse',via:'muse',now:2000});
 assert.deepEqual([tagged.changed,tagged.revision],[true,2]);
 assert.deepEqual(editRecord(db,{id:'ref:a',fields:{tags:['古装','主角'],category:'女频'},actor:'u2',via:'muse',now:2100}),{changed:false,revision:2,seq:null});
 assert.throws(()=>editRecord(db,{id:'ref:a',fields:{caption:'x'},expected:1,via:'web',now:2200}),error=>error.code==='conflict');
 assert.throws(()=>editRecord(db,{id:'none',fields:{caption:'x'},via:'web',now:2200}),error=>error.code==='not_found');
 const log=recordLog(db,'ref:a');
 assert.deepEqual(log.map(line=>[line.action,line.actor,line.bot,line.via]),[['tags','u2','Muse','muse'],['add','u1',null,'import']]);
 assert.deepEqual([log[0].before,log[0].after],[{tags:['古装']},{tags:['古装','主角']}]);
 editRecord(db,{id:'ref:a',fields:{status:'removed'},actor:'u2',via:'web',now:3000});
 assert.deepEqual(listRecords(db,{}).rows,[],'a removed record is not listed');
 assert.equal(listRecords(db,{status:'removed'}).rows.length,1);
 assert.equal(recordLog(db,'ref:a')[0].action,'remove');
});

test('taking a change back restores what it replaced, once, and not after a later change touched the same field',()=>{
 const db=fresh();
 add(db,'ref:a',{caption:'旧说明',category:'女频'});
 const one=editRecord(db,{id:'ref:a',fields:{caption:'新说明'},via:'web',actor:'u2',now:2000});
 const undone=undoChange(db,{seq:one.seq,actor:'u2',via:'web',now:3000});
 assert.deepEqual(undone,{id:'ref:a',revision:3});
 assert.equal(getRecord(db,'ref:a').record.caption,'旧说明');
 assert.equal(recordLog(db,'ref:a')[0].action,'undo');
 assert.throws(()=>undoChange(db,{seq:one.seq,via:'web',now:3100}),error=>error.code==='undone');
 const two=editRecord(db,{id:'ref:a',fields:{caption:'甲'},via:'web',now:4000});
 editRecord(db,{id:'ref:a',fields:{caption:'乙'},via:'web',now:4100});
 assert.throws(()=>undoChange(db,{seq:two.seq,via:'web',now:4200}),error=>error.code==='superseded');
 const first=recordLog(db,'ref:a').at(-1).seq;
 assert.throws(()=>undoChange(db,{seq:first,via:'web',now:4300}),error=>error.code==='not_undoable','an add has nothing to put back');
 const removed=editRecord(db,{id:'ref:a',fields:{status:'removed'},via:'web',now:5000});
 undoChange(db,{seq:removed.seq,via:'web',now:5100});
 assert.equal(listRecords(db,{}).rows.length,1,'a removal is taken back too');
});
