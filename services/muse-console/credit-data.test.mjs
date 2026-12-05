import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTree,creditData,fenOfYuan,movesFor} from './credit-data.mjs';
import {creditBody} from './pages/credit.mjs';
import {createFakeLedger,WALLETS} from './test/credit-fake.mjs';

const names={nameOf:id=>({u2:'组长乙',u3:'<丙>',u4:'丁'}[id]??'账号 '+id),departmentOptions:[['d0','制作部'],['d1','制作部 / 一组']]};
const NOW=Date.UTC(2026,11,1,6);
const load=async(session,query='',viewer={id:'u0',admin:true})=>{
 const ledger=createFakeLedger();
 return {ledger,data:await creditData({read:path=>ledger.credit(session,path),params:new URLSearchParams(query),names,viewer,now:NOW})};
};

test('amounts typed in 元 become whole fen, and anything else is refused',()=>{
 assert.equal(fenOfYuan('1000'),100_000);assert.equal(fenOfYuan(' 12.5 '),1250);assert.equal(fenOfYuan('0.01'),1);
 for(const bad of ['','0','-5','1.234','1e3','abc','1,000',null,'9999999999'])assert.equal(fenOfYuan(bad),null,String(bad));
});

test('the tree runs 公司 → 部门 → 组 → 人 with the lead first, and a parent the viewer cannot see is left out',()=>{
 const rows=buildTree([...WALLETS],{deptName:()=>'制作部',nameOf:names.nameOf});
 assert.deepEqual(rows.map(row=>[row.depth,row.kind,row.label]),[[0,'company','公司'],[1,'dept','制作部'],[2,'group','组长乙 组'],[3,'person','组长乙'],[3,'person','<丙>'],[2,'person','丁']]);
 const lead=buildTree(WALLETS.filter(item=>['g:u2','p:u2','p:u3'].includes(item.id)),{deptName:()=>'制作部',nameOf:names.nameOf});
 assert.deepEqual(lead.map(row=>[row.depth,row.label]),[[0,'组长乙 组'],[1,'组长乙'],[1,'<丙>']],'no department or company row without their wallet');
});

test('a 停用 account stays out of the tree until the 已停用 filter asks for it',()=>{
 const retired=new Set(['u4']);
 assert.ok(!buildTree([...WALLETS],{deptName:()=>'制作部',nameOf:names.nameOf,retired}).some(row=>row.account==='u4'));
 assert.ok(buildTree([...WALLETS],{deptName:()=>'制作部',nameOf:names.nameOf,retired,showRetired:true}).some(row=>row.account==='u4'));
});

test('stopped-account counts include only wallets the viewer may see',async()=>{
 const ledger=createFakeLedger();
 const data=await creditData({read:path=>ledger.credit('lead',path),params:new URLSearchParams(),
  names:{...names,members:[{id:'u4',disabled:true}]},viewer:{id:'u2',admin:false},now:NOW});
 assert.equal(data.retiredCount,0,'a stopped account in another group is outside this count');
 assert.ok(!data.rows.some(row=>row.account==='u4'));
});

test('the 已停用 filter lists exactly the stopped people, and the plain list leaves them out',async()=>{
 const ledger=createFakeLedger(),stopped={...names,members:[{id:'u4',disabled:true}]};
 const people=async query=>(await creditData({read:path=>ledger.credit('own',path),params:new URLSearchParams(query),names:stopped,viewer:{id:'u0',admin:true},now:NOW})).rows.filter(row=>row.kind==='person').map(row=>row.account);
 assert.deepEqual(await people('state=disabled'),['u4']);
 assert.deepEqual(await people(''),['u2','u3']);
});

test('a name search narrows the credit tree to the person and the group and department above them',async()=>{
 const found=(await load('own','q='+encodeURIComponent('丙'))).data;
 assert.deepEqual(found.rows.map(row=>row.label),['制作部','组长乙 组','<丙>']);
 assert.deepEqual((await load('own','q='+encodeURIComponent('没有这个人'))).data.rows,[]);
});

test('who may give or take where: the company for administrators, the viewer\'s own pool for a lead, nothing for the rest',()=>{
 const rows=buildTree([...WALLETS],{deptName:()=>'制作部',nameOf:names.nameOf});
 const person=rows.find(row=>row.id==='p:u3'),group=rows.find(row=>row.id==='g:u2'),dept=rows.find(row=>row.id==='d:d0');
 assert.deepEqual(movesFor(person,{admin:true,wallets:new Set()}),{give:{from:'company',to:'p:u3'},take:{from:'p:u3',to:'d:d0'}});
 assert.deepEqual(movesFor(group,{admin:true,wallets:new Set()}),{give:{from:'company',to:'g:u2'},take:{from:'g:u2',to:'d:d0'}});
 assert.deepEqual(movesFor(dept,{admin:true,wallets:new Set()}),{give:{from:'company',to:'d:d0'},take:{from:'d:d0',to:'company'}});
 assert.deepEqual(movesFor(person,{admin:false,wallets:new Set(['g:u2'])}),{give:{from:'g:u2',to:'p:u3'},take:{from:'p:u3',to:'g:u2'}});
 assert.deepEqual(movesFor(group,{admin:false,wallets:new Set(['d:d0'])}),{give:{from:'d:d0',to:'g:u2'},take:{from:'g:u2',to:'d:d0'}});
 assert.equal(movesFor(group,{admin:false,wallets:new Set(['g:u2'])}),null,'a lead does not move their own group\'s money upward');
 assert.equal(movesFor(rows[0],{admin:true,wallets:new Set()}),null);
});

test('the page data: rows with money, the split by service, days left from the last seven days, the mode',async()=>{
 const {data,ledger}=await load('own');
 assert.equal(data.mode,'record');
 const u3=data.rows.find(row=>row.id==='p:u3');
 assert.deepEqual(u3.wallet,{given:0,spent:140_000,held:0,left:10_000,received:150_000});
 assert.equal(u3.daysLeft,1,'¥100 left at ¥100 a day over the last seven days');
 assert.equal(data.rows.find(row=>row.id==='p:u4').daysLeft,Math.floor(498_800/(700/7)));
 assert.deepEqual(data.splits.get('company').map(item=>item.kind),['chat','image','video','search']);
 assert.ok(ledger.calls.some(call=>call.path.includes('by=kind&who=group%3Au2')));
 assert.ok(ledger.calls.some(call=>call.path.includes('by=account&who=all')));
 assert.equal(data.focus,null);
});

test('a person\'s drill-down reads by service, model, bot and day, who gave them money and their recent charges',async()=>{
 const {data,ledger}=await load('own','who=u3');
 assert.equal(data.focus.id,'p:u3');
 for(const by of ['kind','model','bot','day'])assert.ok(ledger.calls.some(call=>call.path.startsWith('/api/muse/credit/summary?by='+by+'&who=u3')),by);
 assert.ok(ledger.calls.some(call=>call.path.startsWith('/api/muse/credit/transfers?wallet=p%3Au3')));
 assert.ok(ledger.calls.some(call=>call.path.startsWith('/api/muse/credit/charges?who=u3')));
 assert.equal(data.focus.transfers[0].actor_name,'主人');assert.equal(data.focus.charges[0].kind,'image');
});

test('what the gateway refuses is kept as its Chinese sentence, and an unreachable gateway says so',async()=>{
 const {data}=await load('c','who=u4',{id:'u3',admin:false});
 assert.equal(data.focus.error,'你不能动这笔钱（只能分你管得着的额度）');
 const down=await creditData({read:async()=>{throw Object.assign(Error('gateway_unreachable'),{status:502});},params:new URLSearchParams(),names,viewer:{id:'u0',admin:true},now:NOW});
 assert.equal(down.error,'额度服务连不上，请稍后再试');assert.deepEqual(down.rows,[]);
});

test('the body shows each row\'s money, says nobody is stopped in record mode, escapes names and retains wallet recovery',async()=>{
 let n=0;const newId=()=>'id'+(n++).toString().padStart(8,'0');
 const {data}=await load('own','who=u3');
 const html=creditBody({base:'/console',csrf:'tok',data,newId});
 assert.match(html,/现在只记账：花超了也没有人被拦住。/);assert.doesNotMatch(html,/花完就停/);
 assert.match(html,/&lt;丙&gt;/);assert.doesNotMatch(html,/<丙>/);
 assert.match(html,/语言模型 ¥0\.1250/);assert.match(html,/生图 ¥0\.8000/);
 for(const word of ['发出','冻结中','剩','能撑'])assert.match(html,new RegExp('>'+word+'<'));
 assert.match(html,/>已花 · 本月</);assert.match(html,/制作和聊天两行|分制作和聊天/);
 assert.doesNotMatch(html,/name="quick"|name="give_from"/);assert.match(html,/name="take_to" value="d:d0"/);
 assert.match(html,/主人 · 开局/);assert.match(html,/aria-current="true"/);
 assert.doesNotMatch(html,/按月|本月额度/);
 assert.equal(new Set([...html.matchAll(/name="request_id" value="([^"]+)"/g)].map(match=>match[1])).size,1,'the recovery form has a request id');
 const off=creditBody({base:'/console',csrf:'t',data:{...data,mode:'enforce'},newId});
 assert.doesNotMatch(off,/没有人被拦住/);assert.match(off,/花完就停/);
 const refused=creditBody({base:'/console',csrf:'t',data,notice:'这个池子里剩的钱不够',newId});
 assert.match(refused,/role="alert">这个池子里剩的钱不够</);
});

test('a department wallet that only passed money through is hidden, and departments carry the gateway\'s name',()=>{
 const w=(id,extra={})=>({id,received_fen:0,given_fen:0,spent_fen:0,held_fen:0,left_fen:0,...extra});
 const rows=buildTree([w('company',{left_fen:null}),w('d:hz',{received_fen:1000000,given_fen:1000000,name:'杭州'}),w('d:mk',{name:'AIGC制作部（国内）'}),
  w('p:x',{name:'甲',dept:'mk',received_fen:500000,left_fen:500000})],{deptName:id=>id,nameOf:id=>id});
 assert.deepEqual(rows.map(row=>row.label),['公司','AIGC制作部（国内）','甲']);
});
