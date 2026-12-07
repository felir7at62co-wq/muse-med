import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {scriptsSchema,addVersion} from './scripts.mjs';
import {originsSchema,setTags,choicesOf,tagLog,undoTagEntry,fillCategory,handInTags,markOf} from './script-origins.mjs';
import {planCategories,applyCategoryPlan,PLAN_VALUE,PLAN_BASIS} from './category-plan.mjs';

const ep=[{order:1,title:'第1集',content:'正文'}];
function library(){
 const db=new DatabaseSync(':memory:');
 scriptsSchema(db);originsSchema(db);
 return db;
}
const script=(db,key,title,kind='transcribe')=>addVersion(db,{scriptKey:key,meta:{title,platform:'hongguo',workId:'hongguo:'+key,status:'final',kind},episodes:ep,submittedBy:'转写1',submittedAt:1,source:'folder'}).id;

test('the plan gives every script that has no 风格 the one we make them all in (AI 剧, owner 12-07) and writes nothing',()=>{
 const db=library();
 const ids=[script(db,'a','甲'),script(db,'b','乙','shell'),script(db,'c','丙','swap'),script(db,'d','丁'),script(db,'e','戊')];
 setTags(db,{id:ids[3],kind:'category',values:'漫剧',actor:'u1',now:2});
 setTags(db,{id:ids[4],kind:'category',values:null,actor:'u1',now:3});
 const plan=planCategories(db);
 assert.deepEqual(plan.rows.map(row=>[row.id,row.title,row.kind,row.value]),[[ids[0],'甲','transcribe','ai'],[ids[1],'乙','shell','ai'],[ids[2],'丙','swap','ai']],'one a person set and one a person cleared are left out');
 assert.deepEqual(plan.counts,{total:5,has:1,locked:1,planned:3});
 assert.equal(PLAN_VALUE,'ai');assert.match(PLAN_BASIS,/主人 12-07：现在管理台里的全部都是仿真人/);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM script_tags WHERE kind='category'").get().n,1,'planning writes nothing');
});

test('applying the plan writes the owner\'s decision, keeps what was set meanwhile, locks the kind, and each one can be taken back on the script',()=>{
 const db=library();
 const a=script(db,'a','甲'),b=script(db,'b','乙'),c=script(db,'c','丙');
 const plan=planCategories(db);
 setTags(db,{id:b,kind:'category',values:'真人剧',actor:'u1',now:7});
 const done=applyCategoryPlan(db,{rows:plan.rows,actor:'u0',now:9});
 assert.deepEqual(done,{written:2,kept:1});
 assert.deepEqual(markOf(db,a,'category'),{value:'ai',by:'u0',inferred:false},'named as the person who confirmed it, not as an inference');
 assert.equal(choicesOf(db,b).category,'real','a 风格 a person set meanwhile stays');
 assert.equal(db.prepare("SELECT COUNT(*) n FROM script_tag_locks WHERE script_id=? AND kind='category'").get(c).n,1,'a decision is a person\'s choice: nothing else writes that kind');
 assert.equal(applyCategoryPlan(db,{rows:plan.rows,actor:'u0',now:10}).written,0,'a second apply writes nothing');
 const entry=tagLog(db,a).find(item=>item.kind==='category');
 assert.deepEqual([entry.actor,entry.action,entry.before,entry.after,entry.canUndo],['u0','decide',[],['ai'],true]);
 undoTagEntry(db,{id:a,entry:entry.id,actor:'u0',now:11});
 assert.equal(choicesOf(db,a).category,null);
 assert.deepEqual(planCategories(db).counts,{total:3,has:2,locked:1,planned:0},'taking one back is a choice too: the plan does not offer it again');
});

test('filling a 风格 never overwrites one a person, Muse\'s hand-in or a description wrote, nor one a person cleared; it takes only the three ids',()=>{
 const db=library();
 const a=script(db,'a','甲'),b=script(db,'b','乙'),c=script(db,'c','丙'),d=script(db,'d','丁');
 handInTags(db,{id:a,tags:{category:'漫剧'},actor:'u3',now:3});
 assert.equal(fillCategory(db,{id:a,value:'ai',actor:'system',action:'default',now:4}),false);
 assert.equal(choicesOf(db,a).category,'manju');
 setTags(db,{id:b,kind:'category',values:null,actor:'u1',now:5});
 assert.equal(fillCategory(db,{id:b,value:'ai',actor:'system',action:'default',now:6}),false,'a cleared 风格 is a person\'s choice too');
 assert.equal(fillCategory(db,{id:c,value:'推文',actor:'system',action:'default',now:6}),false);
 assert.equal(fillCategory(db,{id:c,value:'ai',actor:'system',action:'default',now:6}),true);
 assert.deepEqual(markOf(db,c,'category'),{value:'ai',by:'system',inferred:false});
 assert.equal(db.prepare("SELECT COUNT(*) n FROM script_tag_locks WHERE script_id=? AND kind='category'").get(c).n,0,'a default does not lock: a person\'s later choice replaces it');
 setTags(db,{id:c,kind:'category',values:'real',actor:'u1',now:7});
 assert.equal(choicesOf(db,c).category,'real');
 assert.equal(fillCategory(db,{id:d,value:'real',actor:'转写1',action:'folder',now:8}),true);
 assert.deepEqual(tagLog(db,d).find(item=>item.kind==='category').action,'folder');
 assert.throws(()=>handInTags(db,{id:d,tags:{category:'推文'},actor:'u3',now:9}),/invalid_category/);
 assert.throws(()=>setTags(db,{id:d,kind:'category',values:['real','ai'],actor:'u1',now:9}),/invalid_category/);
});
