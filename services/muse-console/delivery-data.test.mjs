import test from 'node:test';
import assert from 'node:assert/strict';
import {DELIVERY_ITEMS,deliveryView,deliveryText,kindOf} from './delivery-data.mjs';

const names={u1:'甲',u2:'乙'},nameOf=account=>names[account]??'';
const live=files=>DELIVERY_ITEMS.map(item=>({key:item.key,files:files[item.key]??[]}));
const shelf=[
 {name:'竖版海报',kind:'poster',ratio:'9:16',picked:2,versions:[{n:1,ref:'go_a'},{n:2,ref:'go_b'}]},
 {name:'方海报',kind:'poster',ratio:'5:4',picked:1,versions:[{n:1,ref:'go_c'}]},
 {name:'林晚',kind:'character',ratio:null,picked:1,versions:[{n:1,ref:'go_d'}]},
 {name:'小厨房',kind:'scene',ratio:null,picked:1,versions:[{n:1,ref:'go_e'}]},
 {name:'还在做',kind:'scene',ratio:null,picked:null,versions:[{n:1,ref:null}]}];
const script={id:7,title:'剧',episodes:3};

test('the eleven items are the page\'s eight and Muse\'s folder together, in the order of the package (owner 12-11)',()=>{
 assert.deepEqual(DELIVERY_ITEMS.map(item=>item.label),['成片','主角','海报','资产','精彩片段','剧本和简介','AI 工程文件','剪映工程截图','付费点','协议','AI 制作视频']);
});

test('each file shows the version that counts and who put it in; fixed files wait empty in their order',()=>{
 const film=[{id:'df_2',name:'02',picked:1,rev:1,versions:[{n:1,account:'u1',created_at:5,size:9,content_type:'video/mp4',filename:'2.mp4'}]},
  {id:'df_1',name:'01',picked:2,rev:4,versions:[{n:2,account:'u2',bot_name:'交付助手',created_at:9,content_type:'video/mp4',filename:'b.mp4',url:'https://t/b'},{n:1,account:'u1',created_at:3,filename:'a.mp4'}]},
  {id:'df_9',name:'花絮',picked:null,rev:1,versions:[]}];
 const view=deliveryView({items:live({film}),episodes:3,shelf:[],script:null,nameOf,canWrite:true});
 const item=view.items[0];
 assert.deepEqual(item.files.map(file=>[file.name,file.id]),[['01','df_1'],['02','df_2'],['03',null],['花絮','df_9']],'one per episode first, then the rest');
 assert.deepEqual(item.files[0].versions.map(version=>version.n),[1,2]);
 assert.equal(item.files[0].picked.who,'乙 · 交付助手','a Bot\'s version says whose Bot');
 assert.equal(item.files[0].picked.kind,'video');
 assert.equal(item.files[1].picked.who,'甲');
 assert.ok(item.done);assert.equal(view.ready,1);
 assert.equal(deliveryView({items:live({}),episodes:2000,shelf:[],script:null,nameOf,canWrite:true}).items[0].files.length,999,'a typo in the planned episodes does not draw thousands');
});

test('what the console knows waits where it goes, minus what is in already, and only for one who may change 交付',()=>{
 const poster=[{id:'df_p',name:'9x16',picked:1,rev:1,versions:[{n:1,account:'u1',via:'ref',ref:'go_b'}]}];
 const view=deliveryView({items:live({poster}),episodes:1,shelf,script,nameOf,canWrite:true});
 const of=key=>view.items.find(item=>item.key===key).offers;
 assert.deepEqual(of('poster'),[{ref:'go_c',label:'方海报',into:['方海报']}],'the 9:16 one is in already; a ratio outside the six becomes its own file');
 assert.deepEqual(of('leads'),[{ref:'go_d',label:'林晚',into:['男主','女主']}]);
 assert.deepEqual(of('assets').map(offer=>offer.ref),['go_d','go_e'],'a picture still being made is not offered');
 assert.deepEqual(of('script'),[{script:7,label:'剧 · 3 集',into:['剧本']}]);
 const read=deliveryView({items:live({poster}),episodes:1,shelf,script,nameOf,canWrite:false});
 assert.ok(read.items.every(item=>!item.offers.length)&&!read.canWrite);
 const old=deliveryView({items:null,episodes:1,shelf,script,nameOf,canWrite:true});
 assert.ok(!old.live&&!old.canWrite,'without the gateway\'s 交付 nothing changes');
 assert.equal(old.items.length,11);
 assert.deepEqual(old.items.filter(item=>item.done).map(item=>item.key),['leads','poster','assets','script'],'it shows what the console knows');
});

test('an item the gateway leaves out is not shown, and unknown items are ignored',()=>{
 const view=deliveryView({items:[{key:'film',files:[]},{key:'agreement-x',files:[]},'x'],episodes:null,shelf:[],script:null,nameOf,canWrite:true});
 assert.deepEqual(view.items.map(item=>item.key),['film']);
});

test('typed 交付 text: 简介 up to 200 characters, 集数 an episode of the drama',()=>{
 assert.equal(deliveryText('script','简介',' 一句 \r\n两句 ',null),'一句\n两句');
 assert.equal(deliveryText('script','简介','字'.repeat(200),null),'字'.repeat(200));
 assert.equal(deliveryText('script','简介','字'.repeat(201),null),null);
 assert.equal(deliveryText('script','简介','  ',null),null);
 assert.equal(deliveryText('paywall','集数','08',60),'8');
 assert.equal(deliveryText('paywall','集数','61',60),null);
 assert.equal(deliveryText('paywall','集数','0',60),null);
 assert.equal(deliveryText('paywall','集数','3.5',null),null);
 assert.equal(deliveryText('script','剧本','x',null),null,'the script is a file, not typed');
 assert.equal(deliveryText('film','01','x',null),null);
});

test('a version\'s kind comes from its type, else its name',()=>{
 assert.deepEqual([{content_type:'image/png'},{filename:'a.MP4'},{content_type:'text/plain'},{filename:'a.zip'},{}].map(kindOf),['image','video','text','file','file']);
});

test('the company\'s own item (协议, owner 12-11) is changed by administrators only and takes nothing from the drama',()=>{
 const deal=[{id:'df_c',name:'平台协议',picked:1,rev:1,versions:[{n:1,account:'u1',filename:'a.pdf'}]}];
 const items=DELIVERY_ITEMS.map(item=>item.key==='agreement'?{key:item.key,company:true,files:deal}:{key:item.key,files:[]});
 const member=deliveryView({items,episodes:1,shelf,script,nameOf,canWrite:true});
 const of=(view,key)=>view.items.find(item=>item.key===key);
 assert.deepEqual([of(member,'agreement').write,of(member,'poster').write],[false,true]);
 assert.ok(of(member,'agreement').company&&of(member,'agreement').done);
 const admin=deliveryView({items,episodes:1,shelf,script,nameOf,canWrite:false,admin:true});
 assert.deepEqual([of(admin,'agreement').write,of(admin,'poster').write],[true,false],'an administrator changes the company\'s 协议, not a drama they are not on');
 assert.deepEqual(of(admin,'agreement').offers,[]);
});

