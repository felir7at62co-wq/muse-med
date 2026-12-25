/** The V2 Feishu schedule page and its forms, independent of the native task store. */
import {escape,icon,ICONS} from './html.mjs';

const RECORD = /^rec[A-Za-z0-9]{1,128}$/u;
const CREATE_TOKEN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const DATE = /^[1-9]\d{3}-\d{2}-\d{2}$/u;
const BEIJING_OFFSET = 8 * 3_600_000;
const TEXT_COLUMN = {format:'text',width:134};
const DOCUMENT_COLUMN = {format:'document',width:196};
const ACTION_WIDTH = 74;
const COLUMNS = new Map([
 [2,{format:'number',width:112}],
 [3,{format:'choice',width:120}],
 [5,{format:'date',width:116}],
 [11,{format:'person',width:150}],
 [15,DOCUMENT_COLUMN],
 [17,DOCUMENT_COLUMN],
]);
const EDIT_FIELDS = [
 ['project','剧名',200],
 ['style','风格',48],
 ['kickoff','开工日期',10,'date'],
 ['deadline','交付日期',10,'date'],
 ['board','分表',48],
 ['copyright','小说版权',48],
 ['notes','备注',2000,'multiline'],
];

const fail = (status,message) => Object.assign(new Error(message),{status});

function readText(form,field,label,max,{required=false,multiline=false}={}) {
 const values=form.getAll(field);
 const raw=values[0]??'';
 const checked=multiline?raw.replace(/[\r\n\t]/gu,''):raw;
 if(values.length>1||raw.length>max||/\p{Cc}/u.test(checked))throw fail(400,`${label}格式无效`);
 const value=raw.trim();
 if(required&&!value)throw fail(400,`请填写${label}`);
 return value;
}

function isDate(value){
 if(!DATE.test(value))return false;
 const time=Date.parse(`${value}T00:00:00+08:00`);
 return Number.isFinite(time)&&new Date(time+BEIJING_OFFSET).toISOString().slice(0,10)===value;
}

function readScriptLink(form,draft,updating){
 const id=readText(form,'workshopScriptId','剧本编号',20);
 const version=readText(form,'workshopVersion','剧本版本',16);
 if(!id&&!version&&!draft)return null;
 if(updating||!draft||!Number.isSafeInteger(draft.workshopScriptId)||draft.workshopScriptId<1||
  !Number.isSafeInteger(draft.workshopVersion)||draft.workshopVersion<1||
  id!==String(draft.workshopScriptId)||version!==String(draft.workshopVersion)){
  throw fail(400,'剧本或版本已变更，请重新打开排期草稿');
 }
 return {workshopScriptId:draft.workshopScriptId,workshopVersion:draft.workshopVersion};
}

/** Save a Feishu task using the record revision and the server-verified associations.
 * @param {object} store The Feishu schedule snapshot for the current viewer.
 * @param {URLSearchParams} form Task fields from the origin- and CSRF-checked form.
 * @param {{draft?:object,projectKey?:string}} [links] Verified script version and project. An empty project key clears the link.
 * @returns {Promise<object>} The saved row, or a rejection with an HTTP status for expected errors.
 */
export async function saveFeishuTask(store,form,{draft,projectKey}={}){
 const id=readText(form,'id','任务编号',131);
 const rawRevision=readText(form,'revision','任务版本',16);
 const revision=Number(rawRevision);
 if(id?(!RECORD.test(id)||!/^[1-9]\d*$/u.test(rawRevision)||!Number.isSafeInteger(revision)):!!rawRevision){
  throw fail(400,'任务版本无效，请刷新后重试');
 }
 const current=id?store.get(id):undefined;
 if(id&&!current)throw fail(404,'当前飞书视图中没有这条任务');
 if(current&&current.revision!==revision)throw fail(409,'任务已被更新，请打开最新记录再编辑');

 const projectUrl=readText(form,'projectUrl','项目地址',1600);
 if(form.has('projectUrl')&&projectKey===undefined&&(projectUrl||current?.jingliuProjectId)){
  throw fail(400,'请重新选择已验证的项目');
 }
 const link=readScriptLink(form,draft,!!id);
 const task={...current};
 for(const [field,label,max,type] of EDIT_FIELDS){
  if(!store.feishu.has(field)||!form.has(field)&&current)continue;
  const required=field==='project'||field==='style'&&store.feishu.requiresStyle;
  const value=readText(form,field,label,max,{required,multiline:type==='multiline'});
  if(type==='date'&&value&&!isDate(value))throw fail(400,`${label}无效`);
  task[field]=value;
 }
 if(!task.project)throw fail(400,'请填写剧名');
 if(task.kickoff&&task.deadline&&task.kickoff>task.deadline)throw fail(400,'交付日期须等于或晚于开工日期');
 task.jingliuProjectId=projectKey??current?.jingliuProjectId??'';
 task.workshopScriptId=current?.workshopScriptId??link?.workshopScriptId??null;
 task.workshopVersion=current?.workshopVersion??link?.workshopVersion??null;
 if(id)return store.update(id,revision,task);
 const token=readText(form,'createToken','创建凭证',36);
 if(!CREATE_TOKEN.test(token))throw fail(400,'请重新打开飞书排期草稿');
 return store.create(task,token);
}

function editorBody({base,path,task,feishu,csrf,projectUrl,projectHref}){
 const editing=Boolean(task.id);
 const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${escape(value)}">`;
 const input=([field,label,max,type])=>{
  if(!feishu.has(field))return '';
  const value=escape(task[field]);
  if(type==='multiline')return `<label class="task-notes">${label}<textarea name="${field}" maxlength="${max}" rows="3">${value}</textarea></label>`;
  const required=field==='project'||field==='style'&&feishu.requiresStyle;
  return `<label>${label}<input name="${field}"${type==='date'?' type="date"':` maxlength="${max}"`} value="${value}"${required?' required':''}></label>`;
 };
 const script=task.workshopScriptId&&task.workshopVersion?
  `${editing?'':hidden('workshopScriptId',task.workshopScriptId)+hidden('workshopVersion',task.workshopVersion)}
   <a class="note" href="${escape(`${base}/scripts/${task.workshopScriptId}?version=${task.workshopVersion}`)}">剧本 V${escape(task.workshopVersion)}</a>`:'';
 return `<section id="task-editor" class="card task-editor" aria-labelledby="task-editor-heading">
  <div class="head"><h2 id="task-editor-heading">${editing?'编辑任务':'新建任务'}</h2><span class="sp"></span><a class="btn" href="${escape(path)}">取消</a></div>
  <form method="post" action="${escape(path)}">
   ${hidden('csrf',csrf)}
   ${editing?hidden('id',task.id)+hidden('revision',task.revision):hidden('createToken',task.createToken)}
   ${script}
   <div class="task-fields">
    ${EDIT_FIELDS.map(input).join('')}
    ${feishu.has('jingliuProjectId')?`<label class="task-notes">关联项目地址<input name="projectUrl" maxlength="1600" value="${escape(projectUrl)}" placeholder="粘贴管理台项目页地址"></label>`:''}
   </div>
   ${projectHref?`<a class="note" href="${escape(projectHref)}">打开关联项目</a>`:''}
   ${task.delivered?'<p class="note">已交付</p>':''}
   <button class="btn task-primary" type="submit">${editing?'保存任务':'创建任务'}</button>
  </form>
 </section>`;
}

function gridBody(feishu,all,path){
 // A link cell (父记录 and the like) shows the 剧名 of the records it names, or how many when they have none.
 const titles=new Map(all.map(row=>[row.id,row.project]));
 const linked=links=>{const named=links.map(id=>titles.get(id)).filter(Boolean);return named.length===links.length?named.join('、'):`${links.length} 条记录`;};
 all=all.map(row=>row.display.some(cell=>cell.links)?{...row,display:row.display.map(cell=>cell.links?{...cell,value:cell.links.length?linked(cell.links):''}:cell)}:row);
 // A record with no 剧名 and no filled cell is a blank row left in Feishu; one count stands for all of them. A link to
 // another record is where the row sits, not what it holds.
 const rows=all.filter(row=>row.project||row.display.some(({value,links})=>value&&!links));
 // A field no schedule key uses and no shown record fills (Feishu's default 文本 5 and the like) only widens the grid.
 const keep=feishu.columns.map((column,index)=>index===0||column.mapped||rows.some(row=>row.display[index]?.value));
 const shown=feishu.columns.filter((_,index)=>keep[index]),hidden=feishu.columns.filter((_,index)=>!keep[index]);
 const fields=shown.map(({type})=>COLUMNS.get(type)??TEXT_COLUMN);
 const columns=fields.map(({width},index)=>index===0?'<col class="task-grid-lead">':`<col style="width:${width}px">`).join('');
 const gridWidth=fields.slice(1).reduce((sum,{width})=>sum+width,ACTION_WIDTH);
 const headers=shown.map(({name})=>{
  const label=escape(name);
  return `<th scope="col" title="${label}">${label}</th>`;
 }).join('');
 const records=rows.map(row=>{
  const cells=row.display.filter((_,index)=>keep[index]).map(({value},index)=>{
   const text=escape(value);
   return `<td data-format="${fields[index].format}">${text?`<span class="task-grid-value" title="${text}">${text}</span>`:''}</td>`;
  }).join('');
  const editLabel=row.project?`编辑 ${escape(row.project)}`:'编辑任务';
  const href=escape(`${path}?${new URLSearchParams({edit:row.id})}#task-editor`);
  return `<tr>${cells}<td class="task-grid-operation"><a href="${href}" aria-label="${editLabel}">编辑</a></td></tr>`;
 }).join('');
 return `<p class="swipehint" aria-hidden="true">${icon(ICONS.right)}左右滑动看其余列</p><div class="card task-grid-card" data-feishu-task-content>
  <div class="task-grid-meta"><h2 id="task-grid-heading">${escape(feishu.name)}</h2><span>${rows.length} 条记录 · ${fields.length} 个字段</span></div>
  <div class="tw task-grid-scroll" data-feishu-task-scroll tabindex="0" role="region" aria-labelledby="task-grid-heading">
   <table class="task-grid" style="--task-grid-columns:${gridWidth}px" aria-labelledby="task-grid-heading">
    <colgroup>${columns}<col style="width:${ACTION_WIDTH}px"></colgroup>
    <thead><tr>${headers}<th scope="col" class="task-grid-operation">操作</th></tr></thead><tbody>${records}</tbody>
   </table>
  </div>
  ${[all.length?'':'当前飞书视图没有记录。',all.length>rows.length?`另有 ${all.length-rows.length} 条空记录没显示，在飞书里填写或删除。`:'',
   hidden.length?`没有内容的字段没显示：${hidden.map(({name})=>name).join('、')}。`:''].filter(Boolean).map(text=>`<p class="note task-grid-empty">${escape(text)}</p>`).join('')}
 </div>`;
}

/** Render the current Feishu view and the optional task editor inside the V2 shell.
 * @param {object} page Console base path, schedule snapshot, query, form token, optional draft, form and error, project link renderer and `hideArchived` to omit local navigation while retaining saved project addresses.
 * @returns {string} HTML body with the browser refresh module when the editor is closed.
 */
export function renderFeishuTaskPage({base,hideArchived=false,store,params,csrf,draft,form,error,projectHrefForKey=()=>''}){
 const path=`${base}/tasks/feishu`;
 const feishu=store.feishu;
 const edit=form?.get('id')||params.get('edit');
 const current=RECORD.test(edit??'')?store.get(edit):undefined;
 const creating=!edit&&(params.get('new')==='1'||!!draft||!!form);
 let editor='';
 if(current||creating){
  const task={...draft,...current};
  if(!current){
   const token=form?.get('createToken');
   task.createToken=CREATE_TOKEN.test(token??'')?token:feishu.newToken();
  }
  const retainInput=!!form&&(!current||String(current.revision)===form.get('revision'));
  if(retainInput)for(const [field] of EDIT_FIELDS){
   if(form.has(field))task[field]=form.get(field);
  }
  const projectHref=task.jingliuProjectId?projectHrefForKey(task.jingliuProjectId):'';
  const projectUrl=retainInput&&form.has('projectUrl')?form.get('projectUrl'):projectHref;
  const hideLocalProject=hideArchived&&projectHref?.startsWith(base+'/project?');
  editor=editorBody({base,path,task,feishu,csrf,projectUrl,projectHref:hideLocalProject?'':projectHref});
 }
 const message=error?.message??error??(edit&&!current?'当前飞书视图中没有这条任务':'');
 return `<style>${STYLE}</style>
 <header class="task-grid-heading"><h1>飞书任务表</h1>
  <div class="task-grid-actions">
   ${hideArchived?'':`<a class="btn" href="${escape(base+'/tasks')}">本地任务表</a>`}
   <a class="btn" href="${escape(path)}">刷新</a>
   <a class="btn" href="${escape(feishu.url)}" target="_blank" rel="noopener noreferrer">打开飞书视图<span aria-hidden="true">↗</span></a>
   <a class="btn task-primary" href="${escape(path+'?new=1#task-editor')}"><span aria-hidden="true">＋</span>新建任务</a>
  </div>
 </header>
 ${message?`<p class="card task-alert" role="alert">${escape(message)}</p>`:''}${editor}
 <section${editor?'':` data-feishu-task-refresh="${feishu.refreshMs}" data-feishu-task-path="${escape(path)}"`}>
  <p class="task-grid-sync" data-feishu-task-status role="status" hidden></p>
  ${gridBody(feishu,store.list(),path)}
 </section>
 ${editor?'':`<script type="module" src="${escape(base+'/assets/feishu-task-refresh.mjs')}"></script>`}`;
}

const STYLE=`
.task-editor{padding:16px;scroll-margin-top:12px}.task-editor .head{margin-bottom:12px}
.task-editor h2{margin:0;font-size:15px;font-weight:600}.task-editor form{display:grid;gap:14px;justify-items:start}
.task-fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;width:100%}
.task-fields label{display:grid;gap:5px;min-width:0}.task-notes{grid-column:1/-1}
.task-fields input,.task-fields textarea{width:100%;min-width:0;padding:7px 10px;border:1px solid var(--line2);border-radius:9px;background:var(--card);color:var(--ink);font:inherit}
.task-fields input{min-height:34px}.task-fields textarea{resize:vertical}
.task-primary{background:var(--accent);color:#fff}.task-primary:hover{background:color-mix(in srgb,var(--accent) 88%,#000);color:#fff}
.task-alert{padding:12px 16px;margin:0;color:var(--danger)}
.task-grid-heading{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px 24px;min-height:46px}
.task-grid-heading h1{font-size:clamp(24px,2.3vw,32px);line-height:1.2;font-weight:680}
.task-grid-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.task-grid-actions .btn{height:38px;border-radius:9px;font-weight:600}
.task-grid-actions .btn:not(.task-primary){background:var(--card);border:1px solid var(--line2)}
.task-grid-actions .btn:not(.task-primary):hover{background:var(--side)}
.task-grid-actions .task-primary{padding-inline:12px 14px}
.task-grid-actions .task-primary span{font-size:16px;line-height:1}
.task-grid-card{min-width:0;border-radius:14px;overflow:hidden}
.task-grid-meta{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 12px;min-height:48px;padding:14px 16px;border-bottom:1px solid var(--line2)}
.task-grid-meta h2{margin:0;font-size:15px;font-weight:650;line-height:20px;overflow-wrap:anywhere}
.task-grid-meta span{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.task-grid-scroll{max-height:clamp(270px,calc(100dvh - 175px),760px);overflow:auto;border-radius:0;scrollbar-color:var(--line2) var(--side)}
.task-grid-scroll:focus-visible{outline-offset:-2px}
.task-grid{--grid-header:color-mix(in srgb,var(--card) 95%,var(--accent));--grid-leading:clamp(138px,18vw,210px);width:calc(var(--task-grid-columns) + var(--grid-leading));min-width:100%;table-layout:fixed;border-spacing:0;text-align:left}
.task-grid-lead{width:var(--grid-leading)}
.task-grid :is(th,td){box-sizing:border-box;height:43px;padding:7px 12px;border-bottom:1px solid var(--line);border-right:1px solid var(--line);vertical-align:middle}
.task-grid thead th{position:sticky;top:0;z-index:2;background:var(--grid-header);border-bottom-color:var(--line2);color:var(--ink);font-size:12px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.task-grid tbody tr{--grid-row:var(--card)}
.task-grid tbody tr:nth-child(even){--grid-row:color-mix(in srgb,var(--card) 52%,var(--main))}
.task-grid tbody tr:hover,.task-grid tbody tr:focus-within{--grid-row:color-mix(in srgb,var(--card) 92%,var(--accent))}
.task-grid tbody td{background:var(--grid-row)}.task-grid tbody tr:last-child td{border-bottom:0}
.task-grid :is(th,td):first-child{position:sticky;left:0;z-index:1;border-right-color:var(--line2)}
.task-grid tbody td:first-child{font-weight:600}
.task-grid .task-grid-operation{position:sticky;right:0;z-index:1;border-right:0;border-left:1px solid var(--line2);text-align:center;white-space:nowrap}
.task-grid thead :is(th:first-child,.task-grid-operation){z-index:3}
.task-grid-operation a{display:inline-block;padding:4px 7px;border-radius:6px;color:var(--accent);font-weight:600;text-decoration:none}
.task-grid-operation a:hover{background:var(--soft)}
.task-grid-value{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.task-grid td[data-format="number"]{text-align:right}
.task-grid td:is([data-format="number"],[data-format="date"]){font-variant-numeric:tabular-nums}
.task-grid td[data-format="choice"] .task-grid-value{width:fit-content;max-width:100%;border-radius:5px;padding:1px 6px;background:var(--tag)}
.task-grid-empty{padding:20px 16px}
.task-grid-sync{margin:0 0 10px;padding:9px 12px;border-radius:8px;background:color-mix(in srgb,var(--card) 88%,var(--amber));color:var(--ink)}
@media(max-width:760px){.task-fields{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:600px){
 .task-grid-heading h1{font-size:24px}.task-grid-actions .btn{height:36px;padding-inline:10px}
 .task-grid-scroll{max-height:clamp(240px,calc(100dvh - 225px),650px)}
 .task-grid tbody .task-grid-operation{position:static}.task-grid thead .task-grid-operation{right:auto;z-index:2}
}
@media(max-width:420px){.task-fields{grid-template-columns:minmax(0,1fr)}}`;
