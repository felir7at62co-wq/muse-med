import assert from 'node:assert/strict';
import test from 'node:test';
import {createFeishuScheduleFields} from './feishu-schedule-fields.mjs';

const field = (id, name, type, property) => ({field_id:id,field_name:name,type,property});
const options = [
 {id:'optPending',name:'排期待交付'}, {id:'optDelivered',name:'确认交付'}, {id:'optReview',name:'需复审'},
];
const fixtures = [
 field('fldTitle','剧目',1), field('fldStyle','画风',3,{options:[{id:'optLive',name:'真人'}]}),
 field('fldDelivery','交付确认',7), field('fldProject','镜流引用',15), field('fldScript','工坊编号',2),
 field('fldVersion','剧本版本',1), field('fldKickoff','开工',5), field('fldDeadline','交期',5),
 field('fldEditor','编辑',11,{multiple:false}), field('fldCrew','协作人员',11,{multiple:true}),
 field('fldFuture','统计',1024), field('fldAttachments','资料',17), field('fldHidden','隐藏列',1),
];
const baseline = {project:{id:'fldTitle',type:1},style:{id:'fldStyle',type:3},delivered:{id:'fldDelivery',type:7}};
const full = {...baseline,jingliuProjectId:{id:'fldProject',type:15},workshopScriptId:{id:'fldScript',type:2},
 workshopVersion:{id:'fldVersion',type:1},kickoff:{id:'fldKickoff',type:5},deadline:{id:'fldDeadline',type:5},
 editorId:{id:'fldEditor',type:11}};
const view = ['fldCrew','fldStyle','fldTitle','fldFuture','fldAttachments'];
const make = (mapping = baseline, fields = fixtures, visibleFieldIds = view) => createFeishuScheduleFields({
 mapping, fields, visibleFieldIds, publicOrigin:'http://127.0.0.1:19460', projectPath:'/preview/projects',
});

test('uses stable field IDs for mapped values and keeps the visible view fields in their order', () => {
 const map = make();
 const record = {record_id:'recTest1',fields:{
  剧目:[{text:'云间',type:'text'},{text:'来信',type:'text'}],画风:'真人',隐藏列:'不可见',
  协作人员:[{name:'示例甲',email:'private'}, {name:'示例乙'}],统计:{type:2,value:[42]},
  资料:[{name:'分镜文档',file_token:'private',tmp_url:'https://files.test/private'}],
 }};
 assert.deepEqual(map.fieldNames,['协作人员','画风','剧目','统计','资料','交付确认']);
 assert.equal(map.has('assetId'),false);
 const row = map.decode(record);
 assert.equal(row.recordId,'recTest1');
 assert.equal(row.project,'云间来信');
 assert.equal(row.style,'真人');
 assert.equal(row.delivered,false);
 assert.equal(row.editorId,'');
 assert.equal(row.workshopScriptId,null);
 assert.deepEqual(row.display.map(cell => [cell.id,cell.value]),[
  ['fldCrew','示例甲、示例乙'],['fldStyle','真人'],['fldTitle','云间来信'],['fldFuture','42'],['fldAttachments','分镜文档'],
 ]);
 assert.doesNotMatch(JSON.stringify(row.display), /private|隐藏列/);
 const renamed = make(baseline,fixtures.map(item => item.field_id === 'fldTitle' ? {...item,field_name:'剧名改了'} : item));
 assert.deepEqual(renamed.encode({project:'云间来信'}),{剧名改了:'云间来信'});
});

test('encodes and decodes exact project links, version IDs, Beijing dates and app-scoped people', () => {
 const map = make(full);
 const task = {project:'云间来信',style:'真人',delivered:false,jingliuProjectId:'project_1',workshopScriptId:273,
  workshopVersion:2,kickoff:'2026-11-30',deadline:'2026-12-08',editorId:'ou_Example9'};
 const cells = map.encode(task);
 assert.deepEqual(cells,{
  剧目:'云间来信',画风:'真人',交付确认:false,
  镜流引用:{text:'镜流项目 project_1',link:'http://127.0.0.1:19460/preview/projects?project=project_1'},
  工坊编号:273,剧本版本:'2',开工:Date.parse('2026-11-29T16:00:00Z'),交期:Date.parse('2026-12-07T16:00:00Z'),
  编辑:[{id:'ou_Example9'}],
 });
 const decoded = map.decode({record_id:'recTest2',fields:cells});
 assert.deepEqual(Object.fromEntries(Object.keys(task).map(key => [key,decoded[key]])),task);
 assert.deepEqual(map.encode({jingliuProjectId:'',workshopVersion:null,editorId:'',deadline:''}),{
  镜流引用:null,剧本版本:null,编辑:null,交期:null,
 });
});

test('writes only the selected delivery column and uses configured options in both directions', () => {
 const metadata = fixtures.map(item => item.field_id === 'fldDelivery' ? {...item,type:3,property:{options}} : item);
 const delivered = {id:'fldDelivery',type:3,deliveredOption:'optDelivered',pendingOption:'optPending'};
 const map = make({...baseline,delivered},metadata);
 assert.deepEqual(map.encode({delivered:true}),{交付确认:'确认交付'});
 assert.deepEqual(map.encode({delivered:false}),{交付确认:'排期待交付'});
 const record = value => ({record_id:'recTest3',fields:value === undefined ? {} : {交付确认:value}});
 for (const [value, id, isDelivered] of [
  ['确认交付','optDelivered',true], ['排期待交付','optPending',false], ['需复审','optReview',false],
  [undefined,null,false], ['',null,false], [null,null,false],
 ]) {
  assert.equal(map.decode(record(value)).delivered,isDelivered);
  assert.equal(map.deliveryStatus(record(value)),id);
 }
 assert.throws(() => map.decode(record('未配置的状态')),{status:502});
 assert.throws(() => map.deliveryStatus(record('未配置的状态')),{status:502});
 assert.throws(() => make({...baseline,delivered:{...delivered,pendingOption:'optMissing'}},metadata),{status:502});
});

test('a table without a style column clears delivery status on undo when configured to do so', () => {
 const metadata = [fixtures[0],field('fldDelivery','交付确认',3,{options})];
 const mapping = {project:baseline.project,delivered:{id:'fldDelivery',type:3,deliveredOption:'optDelivered',pendingOption:null}};
 const map = make(mapping,metadata,['fldTitle','fldDelivery']);
 assert.equal(map.has('style'),false);
 assert.equal(map.decode({record_id:'recTest3',fields:{剧目:'云间来信'}}).style,'');
 assert.deepEqual(map.encode({delivered:false}),{交付确认:null});
 assert.deepEqual(map.encode({project:'云间来信',delivered:true}),{剧目:'云间来信',交付确认:'确认交付'});
 assert.throws(() => map.encode({style:'真人'}),{status:400});
 assert.equal(make().deliveryStatus({record_id:'recTest3',fields:{交付确认:true}}),null);
});

test('refuses stale mappings, inferred people matches, unsupported writes and malformed record identifiers', () => {
 assert.throws(() => make({...baseline,project:{id:'fldTitle',type:2}}),{status:502});
 assert.throws(() => make({...baseline,editorId:{id:'fldCrew',type:11}}),{status:502});
 assert.throws(() => make({...baseline,notes:{id:'fldTitle',type:1}}),{status:502});
 assert.throws(() => make(baseline,fixtures,[...view,'fldTitle']),{status:502});
 const map = make(full);
 for (const value of [{style:'新选项'},{delivered:1},{editorId:'同名成员'},{kickoff:'2026-11-31'},
  {notes:'未配置字段'},{workshopScriptId:0},{jingliuProjectId:'https://untrusted.test/project'}]) {
  assert.throws(() => map.encode(value),{status:400});
 }
 assert.throws(() => map.decode({record_id:'recTest3/extra',fields:{}}),{status:502});
 assert.throws(() => map.decode({record_id:'recTest3',fields:{镜流引用:{link:'https://untrusted.test/preview/projects?project=project_1'}}}),{status:502});
 assert.throws(() => map.decode({record_id:'recTest3',fields:{编辑:[{name:'同名成员'}]}}),{status:502});
});
