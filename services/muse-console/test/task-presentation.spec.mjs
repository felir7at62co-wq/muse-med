import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DEFAULT_TASK_GROUPING,groupTaskRows,TASK_GROUPINGS,taskDueState} from '../task-presentation.mjs';

const row=(id,fields={},stage=2)=>({task:{id,...fields},stage:{i:stage}});

test('opening week follows the actual start date across year boundaries and leaves undated tasks last',()=>{
 const rows=[
  row(1,{start:'2027-01-04'}),
  row(2,{start:'2027-01-02',week:'2027-01-18'}),
  row(3,{week:'2027-01-04',due:'2027-01-09'}),
  row(4,{start:'2026-12-30'}),
  row(5,{start:'2026-02-31'}),
 ];
 assert.equal(DEFAULT_TASK_GROUPING,'week');
 assert.deepEqual(TASK_GROUPINGS,{week:'按开工周',sheet:'按原表',group:'按制作组'});
 assert.deepEqual(groupTaskRows(rows,'week').map(group=>[group.key,group.label,group.rows.map(item=>item.task.id)]),[
  ['2026-12-28','12月第五周',[2,4]],
  ['2027-01-04','1月第一周',[1]],
  ['','未填开工时间',[3,5]],
 ]);
 assert.deepEqual(groupTaskRows(rows,'other'),groupTaskRows(rows,'week'));
 assert.deepEqual(rows.map(item=>item.task.id),[1,2,3,4,5]);
});

test('origin sheets and production groups use IDs and configured order even when labels match',()=>{
 const rows=[
  row(1,{sheet:8,group:'maker-b'}),
  row(2,{sheet:3,group:'maker-a'}),
  row(3,{sheet:null,group:null}),
  row(4,{sheet:8,group:'maker-b'}),
 ];
 const tags={sets:{sheet:[{id:3,name:'同名表'},{id:8,name:'同名表'}]}};
 const groups=new Map([['maker-a','同名组'],['maker-b','同名组']]);
 assert.deepEqual(groupTaskRows(rows,'sheet',{tags}).map(group=>[group.key,group.label,group.rows.map(item=>item.task.id)]),[
  [3,'同名表',[2]],[8,'同名表',[1,4]],['','未分表',[3]],
 ]);
 assert.deepEqual(groupTaskRows(rows,'group',{groups}).map(group=>[group.key,group.label,group.rows.map(item=>item.task.id)]),[
  ['maker-a','同名组',[2]],['maker-b','同名组',[1,4]],['','未分组',[3]],
 ]);
});

test('recorded delivery dates distinguish overdue, today, tomorrow and later without losing the date',()=>{
 const today='2026-12-31';
 assert.deepEqual(taskDueState(row(1,{due:'2026-12-29'}),today),{kind:'overdue',date:'2026-12-29',daysLate:2});
 assert.deepEqual(taskDueState(row(1,{due:today}),today),{kind:'today',date:today,daysLate:0});
 assert.deepEqual(taskDueState(row(1,{due:'2027-01-01'}),today),{kind:'tomorrow',date:'2027-01-01',daysLate:0});
 assert.deepEqual(taskDueState(row(1,{due:'2027-01-02'}),today),{kind:'scheduled',date:'2027-01-02',daysLate:0});
});

test('delivered, missing and inconsistent dates do not generate urgency',()=>{
 const today='2026-12-31',due='2026-12-30';
 assert.deepEqual(taskDueState(row(1,{delivered:true,due}),today),{kind:'delivered',date:due,daysLate:0});
 assert.deepEqual(taskDueState(row(1,{delivered:true}),today),{kind:'delivered',date:null,daysLate:0});
 assert.equal(taskDueState(row(1,{due},4),today).kind,'delivered');
 assert.deepEqual(taskDueState(row(1),today),{kind:'none',date:null,daysLate:0});
 assert.deepEqual(taskDueState(row(1,{due:'2026-02-29'}),today),{kind:'none',date:null,daysLate:0});
 assert.equal(taskDueState(row(1,{start:today,due}),today).kind,'scheduled');
 assert.equal(taskDueState(row(1,{start:'2026-02-31',due}),today).kind,'scheduled');
 assert.equal(taskDueState(row(1,{deletedAt:1,due}),today).kind,'scheduled');
});
