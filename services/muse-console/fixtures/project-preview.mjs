// The project pages on sample data, to open and click in a browser: 项目, a drama's 资产, 视频生成 and 交付. Everything
// lives in memory and nothing outside this machine is called. Run `node services/muse-console/fixtures/project-preview.mjs`
// and open the address it prints; PORT changes the port.
import {once} from 'node:events';
import {createServer} from 'node:http';
import {DEFAULT_GEN_MODELS} from '../../muse-accounts/gen-relay.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setLeadDepartment} from '../access.mjs';
import {putAssetCard} from '../asset-cards.mjs';
import {openExport} from '../export.mjs';
import {generationsSchema} from '../generations.mjs';
import {createOrganizationStore} from '../org.mjs';
import {createPrices} from '../prices.mjs';
import {addMissingProjects,getProject,saveProjects,statusChoices} from '../project-table.mjs';
import {addVersion} from '../scripts.mjs';
import {createConsole,STATE_SCHEMAS} from '../server.mjs';
import {SourceError} from '../sources.mjs';
import {formSecret,openState} from '../state.mjs';

const base='/console',port=Number(process.env.PORT??47620);
const NOW=Date.now(),HOUR=3_600_000,DAY=86_400_000;
const dir=mkdtempSync(join(tmpdir(),'muse-project-preview-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>process.exit(0));

// Gateway picture references (`go_` + 24 hex + `_n`) and the frame each sample picture is drawn in.
const shapes=new Map();
let pictures=0;
const picture=(shape='portrait')=>{const ref='go_'+(++pictures).toString(16).padStart(24,'0')+'_0';shapes.set(ref,shape);return ref;};
const svg=ref=>{
 let hash=0;for(const letter of ref)hash=(hash*31+letter.charCodeAt(0))%360;
 const shape=shapes.get(ref)??'portrait',[w,h]={wide:[640,360],tall:[360,640],square:[480,480],portrait:[480,640]}[shape];
 const figure=shape==='wide'?`<path d="M0 ${h*.72}L${w*.3} ${h*.45}L${w*.52} ${h*.68}L${w*.72} ${h*.38}L${w} ${h*.7}V${h}H0Z" fill="hsl(${hash} 30% 28%)"/><circle cx="${w*.8}" cy="${h*.2}" r="${h*.09}" fill="hsl(${hash} 70% 85%)"/>`
  :shape==='square'?`<rect x="${w*.3}" y="${h*.3}" width="${w*.4}" height="${h*.4}" rx="${w*.06}" fill="hsl(${hash} 35% 30%)"/>`
  :`<circle cx="${w/2}" cy="${h*.34}" r="${w*.17}" fill="hsl(${hash} 35% 82%)"/><path d="M${w*.18} ${h}C${w*.2} ${h*.58} ${w*.34} ${h*.52} ${w/2} ${h*.52}S${w*.8} ${h*.58} ${w*.82} ${h}Z" fill="hsl(${hash} 35% 30%)"/>`;
 return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hash} 55% 68%)"/><stop offset="1" stop-color="hsl(${(hash+40)%360} 45% 46%)"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/>${figure}</svg>`;
};

// People and departments: the viewer is the owner, who sees every drama.
const DEPT={厦门:'dxm',林夏组:'dlx',张航组:'dzh',杭州:'dhz',周宁组:'dzn'};
const at=(...names)=>[[{id:'root',name:'公司'},...names.map(name=>({id:DEPT[name],name}))]];
const people=[
 {id:'u0',name:'主人',departmentPaths:[]},
 {id:'u2',name:'林夏',departmentPaths:at('厦门','林夏组')},{id:'u3',name:'陈一',departmentPaths:at('厦门','林夏组')},{id:'u5',name:'王小雨',departmentPaths:at('厦门','林夏组')},
 {id:'u6',name:'张航',departmentPaths:at('厦门','张航组')},{id:'u7',name:'许诺',departmentPaths:at('厦门','张航组')},
 {id:'u4',name:'周宁',departmentPaths:at('杭州','周宁组')},{id:'u8',name:'何佳',departmentPaths:at('杭州','周宁组')},
];
const org=createOrganizationStore({path:join(dir,'org.json')});
org.update({administrator:true,organization:{status:'ready',departments:[{id:'dxm',name:'厦门'},{id:'dlx',name:'厦门 / 林夏组'},{id:'dzh',name:'厦门 / 张航组'},{id:'dhz',name:'杭州'},{id:'dzn',name:'杭州 / 周宁组'}]},members:people},NOW);

// What was generated, by drama: a character picture, a poster for some, and the episodes with video.
const MAIN='新婚夜替嫁',READING='重生后我成了首富千金';
const DRAMAS=[
 // name, maker, has a poster, episodes with video, hours since last activity, 进度, planned episodes
 [MAIN,'u3',true,20,2,'正在制作',60],[READING,'u5',true,0,5,'正在制作',72],['离婚后前夫跪求复合','u7',true,0,9,'正在制作',48],
 ['人间烟火小厨娘','u4',true,80,20,'爆量',80],['穿书恶女不好惹','u6',false,0,28,null,50],['闪婚老公是大佬','u8',true,65,50,'待交付',65],['逆袭从离职开始','u2',false,0,75,null,null],
];
const records=openExport(':memory:');
generationsSchema(records);
const job=records.prepare(`INSERT INTO generations(id,account_id,kind,provider,model,status,project,purpose,episode,prompt_preview,cost_fen,cost_micros,cost_state,outputs_json,started_at,finished_at,updated_at)
 VALUES(?,?,?,'jubian','m','done',?,?,?,?,60,NULL,'exact',?,?,?,?)`);
let jobs=0;
const made=(maker,kind,name,purpose,episode,preview,outputs,when)=>job.run('g'+(++jobs),maker,kind,name,purpose,episode,preview,JSON.stringify(outputs),when-HOUR,when-HOUR+60_000,when);
for(const [name,maker,poster,videos,ago] of DRAMAS){
 const when=NOW-ago*HOUR;
 if(name!==READING&&name!==MAIN)made(maker,'image',name,'asset',null,'女主 全身像',[{ref:picture(),kind:'image'}],when-3*HOUR);
 if(poster)made(maker,'image',name,'poster',null,'海报',[{ref:picture('tall'),kind:'image'}],when-2*HOUR);
 for(let episode=1;episode<=videos;episode++)made(maker,'video',name,null,episode,'',[],when);
}
records.prepare("INSERT INTO meta(key,value) VALUES('generations.exported_at',?)").run(String(NOW));

const state=openState(':memory:',{schemas:STATE_SCHEMAS});
for(const [lead,department] of [['u2','dlx'],['u6','dzh'],['u4','dzn']])setLeadDepartment(state,{lead,department,assign:true,actor:'u0',now:NOW});
for(const [name,,,,,,episodes] of DRAMAS.slice(0,6))
 addVersion(state,{scriptKey:'folder:'+name,meta:{title:name,status:'final',kind:'transcribe'},episodes:Array.from({length:episodes??40},(_,index)=>({order:index+1,title:'',content:'第 '+(index+1)+' 集'})),submittedAt:NOW-9*DAY,source:'folder'});
addMissingProjects(state,DRAMAS.map(([name,creator],index)=>({name,creator,at:NOW-(10+index)*DAY})));
const status=name=>statusChoices(state).list.find(choice=>choice.name===name)?.id;
for(const [name,,,,,step,episodes] of DRAMAS){
 const changes={...step?{status:status(step)}:{},...episodes?{episodes}:{}};
 if(Object.keys(changes).length)saveProjects(state,{edits:[{name,version:getProject(state,name).version,changes}],actor:'u0',via:'web',now:NOW-HOUR,isPerson:()=>true});
}

// The asset cards Muse sent: 新婚夜替嫁 read its whole script and is making pictures; 首富千金 is still being read.
const done=(n,ref,extra={})=>({n,state:'done',cost_fen:20,ref,...extra});
const item=(category,id,name,prompt,versions=[],extra={})=>({id,category,name,prompt,versions,...extra});
const shen=[picture(),picture(),picture()];
putAssetCard(state,{account:'u3',now:NOW-HOUR,body:{project:MAIN,read:{done:60,of:60},items:[
 item('character','c1','沈知意','沈知意，二十二岁，沈家庶女，替嫡姐出嫁。杏眼，鹅蛋脸，乌发半挽，素白里衣外罩大红嫁衣，神情倔强。全身正面，纯白背景。',
  [done(1,shen[0]),done(2,shen[1]),{n:3,state:'failed',reason:'参考图人脸太像真人，被拦了'},done(4,shen[2])],{picked:4}),
 item('character','c2','顾承砚','顾承砚，二十八岁，顾家家主，冷峻寡言。剑眉，高鼻梁，深色立领长衫，腰间玉佩。全身正面，纯白背景。',[done(1,picture())]),
 item('character','c3','沈母','沈母，四十五岁，沈家主母，精明刻薄。发髻插金钗，绛紫色褙子。半身正面，纯白背景。',[done(1,picture())]),
 item('character','c4','管家老周','管家老周，六十岁，顾家老管家，花白胡子，灰色长袍，手持账本。全身正面，纯白背景。',[{n:1,state:'making'}]),
 item('character','c5','林清雪','林清雪，二十岁，顾承砚的青梅，温柔外表下心机深。浅粉罗裙，珍珠耳坠。全身正面，纯白背景。',[{n:1,state:'failed',reason:'参考图被判违规'}]),
 item('character','c6','顾老太太','顾老太太，七十岁，顾家老夫人，慈祥但威严。银发，暗红锦缎袄，手持佛珠。半身正面，纯白背景。',[done(1,picture())]),
 item('character','c7','沈清婉','沈清婉，二十三岁，沈家嫡女，逃婚的姐姐。柳叶眉，月白长裙，披风。全身正面，纯白背景。'),
 item('character','c8','小桃','小桃，十六岁，沈知意的陪嫁丫鬟，圆脸，双丫髻，青色布衣。全身正面，纯白背景。'),
 item('scene','s1','婚房','顾家婚房，夜。红烛高照，大红喜帐，雕花木床，窗上贴喜字，暖色烛光。竖构图。',[done(1,picture('tall'))],{ratio:'9:16'}),
 item('scene','s2','顾家大厅','顾家正厅，白天。红木太师椅，正中挂山水画，青砖地，光线从门外照进。竖构图。',[done(1,picture('tall'))],{ratio:'9:16'}),
 item('scene','s3','雨夜长街','民国长街，雨夜。青石板路积水反光，两侧店铺灯笼昏黄，远处有黄包车。竖构图。',[{n:1,state:'making'}],{ratio:'9:16'}),
 item('scene','s4','沈家后院','沈家后院，黄昏。枯井，老槐树，晾着的衣裳，院墙斑驳。竖构图。',[],{ratio:'9:16'}),
 item('prop','p1','红盖头','大红色绸缎盖头，金线绣龙凤呈祥，四角垂流苏。纯白背景，正面平铺。',[done(1,picture('square'))]),
 item('prop','p2','玉镯','羊脂白玉手镯，温润通透，内侧刻一个“顾”字。纯白背景。'),
 item('prop','p3','婚书','泛黄宣纸婚书，朱砂印章，毛笔小楷。纯白背景，正面平铺。'),
 item('poster','h1','竖版海报','《新婚夜替嫁》竖版海报：沈知意着嫁衣立于红烛前，顾承砚在身后阴影里，片名烫金。',[done(1,picture('tall'))],{ratio:'9:16'}),
]}});
putAssetCard(state,{account:'u5',now:NOW-2*HOUR,body:{project:READING,read:{done:18,of:72},items:[
 item('character','r1','苏念','苏念，二十四岁，重生回到十八岁的首富千金，眼神清醒冷静。白衬衫，黑色长发。全身正面，纯白背景。'),
 item('character','r2','陆景深','陆景深，二十七岁，商界新贵，西装笔挺，金丝眼镜。全身正面，纯白背景。'),
 item('scene','r3','苏家别墅','苏家别墅客厅，白天。挑高落地窗，水晶吊灯，米色沙发。竖构图。',[],{ratio:'9:16'}),
]}});

// The gateway's video records for 新婚夜替嫁: one episode, four shots, two of them with clips.
const hex=value=>value.toString(16).padStart(16,'0');
const PJ='pj_'+hex(1),EP='ep_'+hex(1),S=value=>'sh_'+hex(value),C=value=>'cl_'+hex(value),MODEL='doubao-seedance-2-0-260128';
const shot=(value,prompt,assets,line=null,chosen=null)=>({id:S(value),project_id:PJ,episode_id:EP,seconds:5,prompt,line,assets,params:{},chosen_clip:chosen,rev:4,latest:null});
const shots=[
 shot(1,'新婚夜，@沈知意 坐在 @婚房 的床沿，红盖头垂下。',[{asset:'沈知意',version:4},{asset:'婚房',version:1},{asset:'红盖头',version:1}],'沈知意：你掀错人了。',C(2)),
 shot(2,'@顾承砚 推门进来，停在门口看着她。',[{asset:'顾承砚',version:1},{asset:'婚房',version:1}],null,C(3)),
 shot(3,'窗外下起雨，镜头慢慢推向桌上燃着的红烛。',[]),
 shot(4,'@林清雪 站在 @雨夜长街，伞掉在地上。',[{asset:'林清雪',version:1},{asset:'雨夜长街',version:1}]),
];
const clip=(value,shotValue,ago,extra={})=>({id:C(value),project_id:PJ,episode_id:EP,shots:[S(shotValue)],state:'done',model:MODEL,seconds:5,ratio:'9:16',resolution:'720p',
 prompt:shots[shotValue-1].prompt,cost_fen:296,created_at:NOW-ago*HOUR,finished_at:NOW-ago*HOUR+90_000,poster:null,...extra});
const clips=[clip(1,1,30),clip(2,1,20),clip(3,2,18),clip(4,2,6,{state:'failed',error:{text:'画面里出现了文字，被拦了'},cost_fen:0})];
// Episodes added in the preview stay in memory: the plus adds an empty one, the pen renames it or deletes it.
const episodes=[{id:EP,number:1,title:null,rev:9}];
const episodeOf=id=>episodes.find(item=>item.id===id)??Promise.reject(new SourceError('not_found',404));
const stale=()=>Object.assign(new SourceError('conflict',409,'stale'),{reason:'别人刚改过，这是现在的样子'});
const videoProjects={
 async models(){return structuredClone({video:DEFAULT_GEN_MODELS.video});},
 async me(){return {total_fen:500000,left_fen:458800};},
 async projects(){return [{id:PJ,owner:'u3',name:MAIN,members:['u0']}];},
 async project(){return {id:PJ,owner:'u3',name:MAIN,ratio:'9:16',members:['u0'],defaults:{model:MODEL,resolution:'720p'},
  episodes:episodes.map(item=>item.id===EP?{id:EP,number:1,title:item.title,shots:4,done:2,making:0,failed:0,seconds:20}:{id:item.id,number:item.number,title:item.title,shots:0,done:0,making:0,failed:0,seconds:0})};},
 async episode(cookie,id){const item=await episodeOf(id);return {id,project_id:PJ,number:item.number,title:item.title,rev:item.rev,shots:id===EP?shots:[]};},
 async clips(cookie,{episode}={}){return !episode||episode===EP?clips:[];},
 async createEpisode(cookie,{number}){
  if(episodes.some(item=>item.number===number))throw Object.assign(new SourceError('conflict',409,'episode_taken'),{reason:`第 ${number} 集已经有了`});
  const item={id:'ep_'+hex(100+episodes.length),number,title:null,rev:1};episodes.push(item);return item;
 },
 async updateEpisode(cookie,id,rev,{title}){const item=await episodeOf(id);if(item.rev!==rev)throw stale();Object.assign(item,{title,rev:rev+1});return item;},
 async deleteEpisode(cookie,id,rev){const item=await episodeOf(id);if(item.rev!==rev)throw stale();episodes.splice(episodes.indexOf(item),1);return {id,deleted:true};},
 async job(){return {state:'running'};},
 async quote(){return {fen:296,basis:'估算',model:MODEL};},
};

// 交付 as the gateway keeps it (owner 12-11): each file with every version, the one that counts and who put it in. An upload
// goes to this server, as a browser sends it to storage, and stays in memory.
const ITEMS=['film','leads','poster','assets','highlights','script','ai_project','edit_shots','paywall','agreement','making'];
const files=[],uploads=new Map(),uploaded=new Map();
const drawn=(shape='tall')=>{const ref=picture(shape);return {ref,thumb:`/preview-picture/thumb/${ref}`,url:`/preview-picture/full/${ref}`};};
const fileView=file=>({id:file.id,name:file.name,picked:file.picked,rev:file.rev,versions:file.versions});
function deliver(item,name,version,{id=null,at=Date.now()}={}){
 let file=id?files.find(entry=>entry.id===id&&!entry.gone):files.find(entry=>entry.item===item&&entry.name===name&&!entry.gone);
 if(!file){file={id:'df_'+(files.length+1).toString(16).padStart(16,'0'),item,name,rev:0,picked:null,versions:[]};files.push(file);}
 file.versions.push({n:file.versions.length+1,created_at:at,...version});file.picked=file.versions.length;file.rev++;
 return fileView(file);
}
const film=n=>({content_type:'video/mp4',filename:`第${n}集.mp4`,via:'upload',...drawn('wide'),ref:undefined});
deliver('film','01',{account:'u3',bot_name:'交付助手',size:612_000_000,...film(1)},{at:NOW-26*HOUR});
deliver('film','01',{account:'u3',size:598_000_000,...film(1),filename:'第1集-改字幕.mp4'},{at:NOW-5*HOUR});
deliver('film','02',{account:'u3',bot_name:'交付助手',size:640_000_000,...film(2)},{at:NOW-25*HOUR});
deliver('poster','9x16',{account:'u3',bot_name:'交付助手',content_type:'image/png',filename:'竖版海报.png',via:'upload',size:2_400_000,...drawn(),ref:undefined},{at:NOW-24*HOUR});
deliver('leads','女主',{account:'u5',content_type:'image/png',filename:'沈知意.png',via:'ref',...drawn('portrait')},{at:NOW-23*HOUR});
deliver('script','简介',{account:'u3',bot_name:'交付助手',content_type:'text/plain',filename:'简介.txt',via:'text',size:180,text:'沈家庶女沈知意替嫡姐嫁入顾家冲喜，新婚夜才知夫君顾承砚并非传言中的病秧子。'},{at:NOW-22*HOUR});
deliver('paywall','集数',{account:'u2',content_type:'text/plain',filename:'集数.txt',via:'text',size:1,text:'8'},{at:NOW-3*HOUR});
deliver('agreement','平台协议',{account:'u0',content_type:'application/pdf',filename:'平台协议.pdf',via:'upload',size:310_000,url:'/preview-picture/full/'+picture('square')},{at:NOW-30*DAY});
deliver('edit_shots','时间线',{account:'u8',content_type:'image/png',filename:'时间线.png',via:'upload',size:830_000,...drawn('wide'),ref:undefined},{at:NOW-2*HOUR});
const delivery={
 async items(){return ITEMS.map(key=>({key}));},
 async delivery(){return {items:ITEMS.map(key=>({key,...key==='agreement'?{company:true}:{},files:files.filter(file=>file.item===key&&!file.gone).map(fileView)})),rev:1};},
 async createProject(){return {id:PJ};},
 async upload(cookie,project,body){const id='up_'+(uploads.size+1);uploads.set(id,body);return {upload_id:id,url:`${origin}/preview-upload/${id}`,headers:{},expires_at:NOW+DAY};},
 async finish(cookie,id){
  const asked=uploads.get(id),bytes=uploaded.get(id);
  if(!asked||!bytes)throw Object.assign(new SourceError('rejected',400),{reason:'文件还没传完'});
  const link=`/preview-file/${id}`;
  return deliver(asked.item,asked.name,{account:'u0',size:bytes.length,content_type:asked.content_type,filename:asked.filename,via:'upload',url:link,...asked.content_type.startsWith('image/')?{thumb:link}:{}},{id:asked.file_id});
 },
 async text(cookie,project,{item,name,text}){return deliver(item,name,{account:'u0',size:Buffer.byteLength(text),content_type:'text/plain',filename:name+'.txt',via:'text',text:text.slice(0,2048)});},
 async ref(cookie,project,{item,name,ref}){return deliver(item,name,{account:'u0',content_type:'image/png',filename:name+'.png',via:'ref',ref,thumb:`/preview-picture/thumb/${ref}`,url:`/preview-picture/full/${ref}`});},
 async choose(cookie,id,{n,rev}){
  const file=files.find(entry=>entry.id===id&&!entry.gone);
  if(!file||file.rev!==rev)throw new SourceError('conflict',409);
  file.picked=n;file.rev++;return fileView(file);
 },
 async remove(cookie,id,{rev}){const file=files.find(entry=>entry.id===id&&!entry.gone);if(!file||file.rev!==rev)throw new SourceError('conflict',409);file.gone=true;return {ok:true};},
};

// Pictures are drawn here and served from this address; a picture is priced at ¥0.20.
const media={async sign(cookie,refs,size){return new Map(refs.map(ref=>[ref,{url:`${origin}/preview-picture/${size}/${ref}`,kind:'image'}]));}};
const images={async quote(){return {fen:20,yuan:'0.20',basis:'本地预览按一张 ¥0.20 算',model:'gpt-image'};}};

const account={id:'u0',name:'主人'};
const gateway={async viewer(){return {state:'signed-in',session:'local-preview',account,gatewayAdmin:true};}};
let handler,expectedHost,origin;
const server=createServer((req,res)=>{
 if(req.headers.host!==expectedHost){res.writeHead(421).end();return;}
 const drawn=/^\/preview-picture\/(?:thumb|full)\/(go_[0-9a-f]{24}_[0-9]{1,2})$/.exec(req.url??'');
 if(drawn){res.writeHead(200,{'content-type':'image/svg+xml','cache-control':'max-age=3600'});res.end(svg(drawn[1]));return;}
 if(req.url==='/'){res.writeHead(303,{location:base+'/projects'});res.end();return;}
 const upload=/^\/preview-upload\/(up_\d+)$/.exec(req.url??''),file=/^\/preview-file\/(up_\d+)$/.exec(req.url??'');
 if(upload&&req.method==='PUT'){const chunks=[];req.on('data',chunk=>chunks.push(chunk));req.on('end',()=>{uploaded.set(upload[1],Buffer.concat(chunks));res.writeHead(200).end();});return;}
 if(file&&uploaded.has(file[1])){res.writeHead(200,{'content-type':uploads.get(file[1]).content_type});res.end(uploaded.get(file[1]));return;}
 handler(req,res);
}).listen(port,'127.0.0.1');
await once(server,'listening');
expectedHost='127.0.0.1:'+server.address().port;
origin='http://'+expectedHost;
handler=createConsole({
 config:{basePath:base,publicOrigin:origin,loginPath:'/account',signIn:'feishu',services:[],roles:{owner:'u0',admins:[]},cookieName:'__Host-muse'},
 prices:createPrices({version:'preview',currency:'CNY',rows:[]}),gateway,records:()=>records,state,org,secret:formSecret(state),sources:{videoProjects,delivery,media,images},
});
console.log(origin+base+'/projects');
console.log(origin+base+'/assets?p='+encodeURIComponent(MAIN));
console.log(origin+base+'/delivery?p='+encodeURIComponent(MAIN));
