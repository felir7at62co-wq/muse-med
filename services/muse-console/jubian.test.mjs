import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openExport} from './export.mjs';
import {exportJubian,jubianConnected,jubianCopiedAt,jubianPeople,jubianProject,jubianProjects} from './jubian.mjs';
// The gateway's own schema, so a column the gateway renames fails here.
import {openJubianDb} from '../muse-accounts/jubian-sync.mjs';
import {jubianProjectsBody} from './pages/jubian.mjs';

const DAY=86_400_000,NOW=Date.UTC(2026,10,30,4,0,0);
const A='aaaaaaaaaaaaaaaa',B='bbbbbbbbbbbbbbbb',C='cccccccccccccccc';
const day=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);

async function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-jubian-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const source=await openJubianDb(join(dir,'connectors'));t.after(()=>source.close());
 const target=openExport(join(dir,'export.sqlite'));t.after(()=>target.close());
 const person=(account,user,name,available)=>source.prepare(`INSERT INTO jubian_people(account_id,jubian_user_id,nick_name,total,remaining,withheld,available,balance_source,balance_at,synced_at)
  VALUES(?,?,?,?,?,?,?,?,?,?)`).run(account,user,name,1000,available+10,10,available,'listUser',NOW-60000,NOW-60000);
 person(A,7,'甲',300);person(B,8,'乙',50);person(C,9,'丙',5);
 const project=(id,creator,active,updated)=>source.prepare(`INSERT INTO jubian_projects(script_id,name,creator_id,creator_name,storyboard_total,task_total,active_at,updated_at,listed_at)
  VALUES(?,?,?,?,?,?,?,?,?)`).run(id,'项目'+id,creator,'u'+creator,2,3,active,updated,NOW);
 project(9,7,NOW-DAY,NOW-DAY);project(10,8,NOW-5*DAY,NOW-2*DAY);project(11,99,null,NOW);
 const sees=(id,account)=>source.prepare('INSERT INTO jubian_project_viewers(script_id,account_id,seen_at) VALUES(?,?,?)').run(id,account,NOW);
 sees(9,A);sees(9,B);sees(10,B);sees(11,C);
 source.prepare('INSERT INTO jubian_project_days(script_id,day,storyboards,tasks,new_tasks,new_cost) VALUES(?,?,?,?,?,?)').run(9,day(NOW),2,3,2,6.5);
 source.prepare('INSERT INTO jubian_project_days(script_id,day,storyboards,tasks,new_tasks,new_cost) VALUES(?,?,?,?,?,?)').run(9,day(NOW-10*DAY),1,1,1,1);
 source.prepare('INSERT INTO jubian_tasks(task_id,script_id,name,status,real_cost,created_at,seen_at) VALUES(?,?,?,?,?,?,?)').run(501,9,'镜1','succeeded',2.5,NOW-DAY,NOW);
 source.prepare('INSERT INTO jubian_tasks(task_id,script_id,name,status,real_cost,created_at,seen_at) VALUES(?,?,?,?,?,?,?)').run(400,9,'旧镜','succeeded',1,NOW-200*DAY,NOW-200*DAY);
 source.prepare('INSERT INTO jubian_episodes(episode_id,script_id,number,name,seen_at) VALUES(?,?,?,?,?)').run(31,9,1,'第1集',NOW);
 source.prepare('INSERT INTO jubian_storyboards(storyboard_id,script_id,episode_id,name,sort,seen_at) VALUES(?,?,?,?,?,?)').run(601,9,31,'EP1-P1',0,NOW);
 return {source,target};
}

test('the 剧变 tables are copied whole, and again only when they changed', async t=>{
 const {source,target}=await fixture(t);
 assert.equal(jubianConnected(target),false);
 const first=exportJubian(source,target,{now:NOW});
 assert.ok(first.copied>0);
 assert.equal(jubianCopiedAt(target),NOW);
 // A task older than the retention is not copied.
 assert.deepEqual(target.prepare('SELECT task_id FROM jubian_tasks').all().map(row=>row.task_id),[501]);
 assert.deepEqual(exportJubian(source,target,{now:NOW}),{skipped:'unchanged'});
 source.prepare('UPDATE jubian_people SET synced_at=? WHERE account_id=?').run(NOW,A);
 assert.ok(exportJubian(source,target,{now:NOW}).copied>0);
 source.prepare('DELETE FROM jubian_project_viewers WHERE script_id=11').run();
 exportJubian(source,target,{now:NOW});
 assert.equal(target.prepare('SELECT count(*) n FROM jubian_project_viewers WHERE script_id=11').get().n,0);
});

test('a gateway table missing a column stops the copy', async t=>{
 const {source,target}=await fixture(t);
 source.exec('ALTER TABLE jubian_people DROP COLUMN available');
 assert.throws(()=>exportJubian(source,target,{now:NOW}),/jubian_columns_missing:jubian_people:available/);
});

test('project assets and their reads are copied, and a changed asset copies again', async t=>{
 const {source,target}=await fixture(t);
 const asset=source.prepare(`INSERT INTO jubian_assets(asset_id,script_id,asset_type,name,status,failed,is_local,created_at,first_seen_at,seen_at) VALUES(?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(asset_id) DO UPDATE SET status=excluded.status,failed=excluded.failed,seen_at=excluded.seen_at`);
 asset.run(71,9,1,'林夏','Active',0,0,NOW-DAY,NOW-DAY,NOW-DAY);
 source.prepare('INSERT INTO jubian_asset_reads(script_id,asset_type,read_at,total,complete) VALUES(?,?,?,?,?)').run(9,1,NOW-DAY,1,1);
 exportJubian(source,target,{now:NOW});
 assert.deepEqual({...target.prepare('SELECT asset_id,script_id,asset_type,name,status,failed FROM jubian_assets').get()},
  {asset_id:71,script_id:9,asset_type:1,name:'林夏',status:'Active',failed:0});
 assert.deepEqual({...target.prepare('SELECT total,complete FROM jubian_asset_reads WHERE script_id=9 AND asset_type=1').get()},{total:1,complete:1});
 asset.run(71,9,1,'林夏','Failed',1,0,NOW-DAY,NOW-DAY,NOW);
 assert.ok(exportJubian(source,target,{now:NOW}).copied>0);
 assert.equal(target.prepare('SELECT status FROM jubian_assets WHERE asset_id=71').get().status,'Failed');
});

test('a gateway without the asset tables still copies the rest; an asset table missing a column stops the copy', async t=>{
 const {source,target}=await fixture(t);
 source.exec('DROP TABLE jubian_assets;DROP TABLE jubian_asset_reads');
 assert.ok(exportJubian(source,target,{now:NOW}).copied>0);
 assert.equal(target.prepare('SELECT count(*) n FROM jubian_assets').get().n,0);
 assert.equal(target.prepare('SELECT count(*) n FROM jubian_people').get().n,3);
 assert.deepEqual(exportJubian(source,target,{now:NOW}),{skipped:'unchanged'});
 source.exec('CREATE TABLE jubian_asset_reads(script_id INTEGER,asset_type INTEGER,read_at INTEGER,total INTEGER)');
 assert.throws(()=>exportJubian(source,target,{now:NOW}),/jubian_columns_missing:jubian_asset_reads:complete/);
});

test('balances and projects follow the scope: all, a lead with members, a person alone', async t=>{
 const {source,target}=await fixture(t);
 exportJubian(source,target,{now:NOW});
 const all={all:true,sees:null},lead={all:false,sees:new Set([A,B])},alone={all:false,sees:new Set([B])};
 assert.deepEqual(new Map(jubianPeople(target,all).map(row=>[row.name,row.available])),new Map([['甲',300],['乙',50],['丙',5]]));
 assert.deepEqual(jubianPeople(target,alone).map(row=>row.account),[B]);
 assert.deepEqual(jubianProjects(target,all,{now:NOW}).map(row=>row.id),[9,11,10]);
 assert.deepEqual(jubianProjects(target,lead,{now:NOW}).map(row=>row.id),[9,10]);
 const own=jubianProjects(target,alone,{now:NOW});
 assert.deepEqual(own.map(row=>row.id),[9,10]);
 // Project 9 was made by 甲 (A), whom B does not see: the name is shown, the account is not.
 const nine=own.find(row=>row.id===9);
 assert.equal(nine.owner,null);assert.equal(nine.ownerName,'甲');assert.deepEqual(nine.seenBy,[B]);
 assert.equal(nine.active,true);assert.deepEqual(nine.recent,{tasks:2,cost:6.5});
 assert.equal(own.find(row=>row.id===10).active,false);
 // A maker who saved no 剧变 token keeps 剧变's own name.
 assert.equal(jubianProjects(target,all,{now:NOW}).find(row=>row.id===11).ownerName,'u99');
});

test('one project opens with episodes, storyboards and tasks only for someone in scope who sees it', async t=>{
 const {source,target}=await fixture(t);
 exportJubian(source,target,{now:NOW});
 const view=jubianProject(target,{all:false,sees:new Set([A])},9,{now:NOW});
 assert.deepEqual(view.episodes,[{id:31,number:1,name:'第1集'}]);
 assert.equal(view.storyboards[0].name,'EP1-P1');
 assert.equal(view.tasks[0].cost,2.5);
 assert.deepEqual(view.daily.map(row=>row.newTasks),[1,2]);
 assert.equal(jubianProject(target,{all:false,sees:new Set([C])},9,{now:NOW}),null);
 assert.equal(jubianProject(target,{all:true,sees:null},0,{now:NOW}),null);
});

test('before the first copy everything is empty', async t=>{
 const {target}=await fixture(t);
 assert.deepEqual(jubianPeople(target,{all:true}),[]);
 assert.deepEqual(jubianProjects(target,{all:true}),[]);
 assert.equal(jubianCopiedAt(target),null);
});

test('with 剧变 copied but nobody in scope, the page sends people to fill their own account token',()=>{
 const body=connected=>jubianProjectsBody({base:'/console',people:[],projects:[],connected,copiedAt:connected?NOW:null,now:NOW,nameOf:()=>null});
 assert.match(body(true),/还没有人在连接器里填自己的剧变账号令牌/);assert.match(body(true),/href="\/console\/connectors#jubian"/);
 assert.match(body(false),/剧变还没接上/);assert.doesNotMatch(body(false),/connectors#jubian/);
});
