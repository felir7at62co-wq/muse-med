/**
 * 对照考试 page (`/console/exams`, owner and full administrators only): the 对照考试名单 as one table with 标交卷 and 拿掉 on
 * each row, and one line of fields above it that adds an entry; below it the grading Bots (阅卷 Bot), each with 拿掉, and one
 * line that lists another by its DS Bot id. Forms post to the routes in server.mjs, which come back
 * here with `done` (what went through) or with the refusal and the typed values. No script; every dynamic value passes
 * through `escape`. Styles are the library's (`SCRIPTS_CSS`); only opacity and transform move.
 */
import {escape,day,chip,pill} from '../html.mjs';
import {SCRIPTS_CSS} from './scripts.mjs';

/** What a form that went through says at the top of the page, by the `done` value it came back with. */
export const EXAM_DONE={added:'已加入对照考试名单，Muse 现在读不到这一族的剧本',same:'名单里已经有这一条',
 opened:'已交卷，开放了。Muse 又能读这一族的剧本了',already:'这一条已经开放了',removed:'已从对照考试名单拿掉。Muse 又能读这一族的剧本了',missing:'名单里没有这一条',
 grader_added:'已加入阅卷 Bot，它照常读得到名单上的剧本',grader_same:'这个 Bot 已经是阅卷 Bot',grader_removed:'已拿掉这个阅卷 Bot，它和别的 Bot 一样读不到名单上的剧本',grader_missing:'阅卷 Bot 里没有这个编号'};

const EXAMS_CSS=`.exintro{margin:0;font-size:13px;line-height:20px;color:var(--ink2);max-width:780px}
.exadd{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:12px 14px}.exadd input,.exadd select,.exadd textarea{height:34px;padding:0 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--main);color:var(--ink);font:inherit;min-width:0}
.exadd textarea{height:auto;min-height:34px;max-height:132px;padding:6px 10px;line-height:20px;resize:none;field-sizing:content}
.exadd .c{flex:0 0 88px}.exadd .h{flex:0 0 164px}.exadd .t{flex:2 1 180px}.exadd .s{flex:1 1 96px}.exadd .w{flex:1 1 140px}.exadd .g{flex:1 1 140px}.exadd .n{flex:1 1 120px}.exadd .btn.go{flex:none;margin-left:auto;height:34px;padding:0 20px}
.exdone,.exerr,.exwarn{margin:0;padding:8px 12px;border-radius:10px;font-size:12px;color:var(--ink);animation:ac-fade .16s ease-out backwards}.exdone{background:var(--soft)}.exerr{background:color-mix(in srgb,var(--danger) 12%,transparent)}
.exwarn{display:flex;align-items:center;gap:6px 12px;flex-wrap:wrap;background:color-mix(in srgb,var(--amber) 14%,transparent)}.exwarn p{margin:0;flex:1 1 320px}.exwarn form{display:inline-flex}
/* Column minimums, gaps and padding add up to min-width, so the table scrolls only below it. */
.exr{grid-template-columns:minmax(180px,1.6fr) 48px 100px minmax(100px,1fr) minmax(120px,1fr) minmax(120px,1fr) minmax(96px,.8fr) 132px;min-width:1040px;position:relative;isolation:isolate}
.exr .two{align-items:flex-start}.exr .two>*{max-width:100%}.exr .acts{display:flex;justify-content:flex-end;gap:6px}.exr .acts form{display:inline-flex}.exr .gv a{color:var(--link);text-decoration:none}.exr .gv a:hover{text-decoration:underline;text-underline-offset:2px}
.exr::after{content:'';position:absolute;inset:0;z-index:-1;pointer-events:none;background:var(--soft);opacity:0}
.exr[data-did]{animation:ac-in calc(var(--ac-t)*.7) ease-out backwards}.exr[data-did]::after{animation:ac-untint calc(var(--ac-t)*6) ease-in}
.exgh{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;padding:12px 14px 0}.exgh b{font-size:14px}.exgh span{font-size:12px;color:var(--ink2)}
.exg{grid-template-columns:minmax(200px,1.4fr) minmax(120px,1fr) minmax(140px,1fr) 80px}.exg code{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.exg .acts{display:flex;justify-content:flex-end}
.exgs{padding:10px 14px 0}.exadd .b{flex:2 1 240px}.exadd .bn{flex:1 1 160px}
@media (prefers-reduced-motion:reduce){.exr[data-did]{animation:ac-fade .15s ease-out backwards}.exr[data-did]::after{animation:none}.exdone,.exerr,.exwarn{animation:ac-fade .15s ease-out backwards}}
@media (pointer:coarse){.exadd input,.exadd select,.exadd .btn.go{height:40px}.exadd textarea{min-height:40px;padding:9px 10px}}`;

/** What each `hide` value hides, as the table says it. */
const HIDE_LABELS={script:'剧本',video:'剧本和成片',footage:'成片（给剧本）'};

const scriptLink=(base,id,title)=>`<a href="${escape(base+'/scripts/'+id)}">剧本${escape(id)}${title?'《'+escape(title)+'》':''}</a>`;

/**
 * One entry's row.
 * @param {object} family `examFamilies` item: the entry, its sentence, the scripts it holds and why it is open.
 * @param {{base:string,csrf:string,titleOf:(id:number)=>string|null,nameOf:(id:string)=>string,did:boolean}} context
 * @returns {string} Row.
 */
function examRow({entry,scripts,open},{base,csrf,titleOf,nameOf,did}){
 const marks=[entry.hold.names.length?'剧名 '+entry.hold.names.join('、'):'',...entry.hold.shells.map(id=>'剧壳 '+id),...entry.hold.works].filter(Boolean).join(' · ');
 const held=[...scripts].sort((a,b)=>a-b),heldTitles=[...new Set(held.map(id=>titleOf(id)??'剧本'+id))];
 const given=[...entry.give.scripts.map(id=>scriptLink(base,id,titleOf(id))),...entry.give.shells.map(id=>'剧壳 '+escape(id))];
 const state=open===null?[pill('run','考试中'),entry.category==='exam'?'考完由 root 开放':'交卷后开放']
  :[pill('ok','已开放'),open.by==='hand-in'?'交卷：剧本'+open.script+(titleOf(open.script)?'《'+titleOf(open.script)+'》':'')+'第 '+open.version+' 版'
   :entry.category==='exam'?'考完开放 · '+day(open.at):nameOf(open.by)+' 标交卷 · '+day(open.at)];
 const form=(action,label)=>`<form method="post" action="${escape(base+action)}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="id" value="${entry.id}"><button class="btn sm">${label}</button></form>`;
 const mayOpen=entry.category==='learn'&&open===null;
 return `<div class="row exr" id="e${entry.id}"${did?' data-did="1"':''}><span class="two"><b>${escape(entry.title??entry.hold.shells[0]??entry.hold.works[0]??'')}</b><span title="${escape(marks)}">${escape(marks)}</span></span>
${entry.category==='exam'?chip('orange','考题'):chip('teal','学习')}<span>${HIDE_LABELS[entry.hide]}</span>
<span class="two gv"><span>${given.length?given.join('、'):'—'}</span></span>
<span class="two"><b>${held.length} 个剧本</b><span title="${escape(heldTitles.join('、'))}">${escape(heldTitles.join('、')||'剧本库里还没有')}</span></span>
<span class="two">${state[0]}<span>${escape(state[1])}</span></span>
<span class="two"><span>${escape(nameOf(entry.addedBy))} · ${escape(day(entry.addedAt))}</span><span title="${escape(entry.note??'')}">${escape(entry.note??'')}</span></span>
<span class="acts">${mayOpen?form('/exams/open','标交卷'):''}${form('/exams/remove','拿掉')}</span></div>`;
}

// The grading Bots: one row each with 拿掉, then the line that lists another.
function gradersCard({base,graders,csrf,nameOf,value,said}){
 const form=bot=>`<form method="post" action="${escape(base+'/exams/graders/remove')}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="bot" value="${escape(bot)}"><button class="btn sm">拿掉</button></form>`;
 const rows=graders.map(row=>`<div class="row exg"><code title="${escape(row.bot)}">${escape(row.bot)}</code><span>${escape(row.note??'—')}</span><span>${escape(nameOf(row.addedBy))} · ${escape(day(row.addedAt))}</span><span class="acts">${form(row.bot)}</span></div>`);
 return `<div class="card" id="graders"><div class="exgh"><b>阅卷 Bot</b><span>按 DS Bot 编号放行，名单上的剧本照常读得到，用来读原稿、判结构、出梗卡。考后核对查它发到群里、知识库和剧本库的内容有没有大段照抄原稿</span></div>
${said?`<div class="exgs">${said}</div>`:''}${rows.join('')}<form class="exadd" method="post" action="${escape(base+'/exams/graders')}"><input type="hidden" name="csrf" value="${escape(csrf)}">
<input class="b" name="bot" value="${value('bot')}" aria-label="DS Bot 编号" placeholder="DS Bot 编号" maxlength="64"><input class="bn" name="grader_note" value="${value('grader_note')}" aria-label="阅卷 Bot 备注" placeholder="备注，比如 阅卷1" maxlength="200"><button class="btn go">加入</button></form></div>`;
}

/**
 * The 对照考试 page body.
 * @param {{base:string,families:object[],graders?:Array<{bot:string,note:string|null,addedBy:string,addedAt:number}>,csrf:string,titleOf:(id:number)=>string|null,nameOf:(id:string)=>string,done?:string|null,
 *  doneId?:number|null,held?:number|null,late?:boolean,error?:string|null,wide?:{held:number,base:{id:number,title:string,count:number}|null}|null,
 *  values?:Record<string,string>}} data `examFamilies` of every entry, the grading Bots, the form token, script titles and account names, what a form
 *  just did (`EXAM_DONE` key), on which entry and how many scripts an added one holds, whether 剧壳's copy of the list failed to
 *  write, the refusal to show, an entry that would hold more than `EXAM_WIDE` scripts (`addExam`) waiting for 仍然加入, and the
 *  values to show again after either.
 * @returns {string} Page body.
 */
export function examsBody({base,families,graders=[],csrf,titleOf,nameOf,done=null,doneId=null,held=null,late=false,error=null,wide=null,values={}}){
 const value=name=>escape(values[name]??'');
 const option=(name,item,label,fallback)=>`<option value="${item}"${(values[name]??fallback)===item?' selected':''}>${label}</option>`;
 const hidden=(name,item)=>`<input type="hidden" name="${name}" value="${escape(item)}">`;
 // Adding an entry that holds many scripts again with `wide`, as typed; changing a field in the form below checks it again.
 const again=wide?`<form method="post" action="${escape(base+'/exams')}">${hidden('csrf',csrf)}${hidden('wide','1')}${['category','hide','title','shell','work','give_shell','give_script','note'].map(name=>hidden(name,values[name]??'')).join('')}<button class="btn sm go">仍然加入</button></form>`:'';
 const from=wide?.base&&wide.base.count>1?`，其中 ${wide.base.count} 个是从《${wide.base.title}》做出来的`:'';
 const said=wide?`<div class="exwarn" role="alert"><p>${escape(`这一条会连带拦住 ${wide.held} 个剧本${from}。考试期间 Muse 都读不到它们，确定要拦这么多就点「仍然加入」`)}</p>${again}</div>`
  :error?`<p class="exerr" role="alert">${escape(error)}</p>`
  :Object.hasOwn(EXAM_DONE,done??'')?`<p class="exdone" role="status">${escape(EXAM_DONE[done])}${done==='added'&&held!==null?`。这一条拦下 ${held} 个剧本`:''}${late?'。剧壳那边的名单没写成，10 分钟内会再写一次':''}</p>`:'';
 // What the grading Bot forms did is said in their own card, where the page comes back to.
 const graderSaid=String(done??'').startsWith('grader_')||(error!==null&&Object.hasOwn(values,'bot'));
 const rows=families.map(family=>examRow(family,{base,csrf,titleOf,nameOf,did:family.entry.id===doneId&&(done==='added'||done==='opened')}));
 return `<style>${SCRIPTS_CSS}${EXAMS_CSS}</style><div class="head"><h1>对照考试</h1><span class="sp"></span><a class="btn sm" href="${escape(base+'/scripts')}">← 回剧本库</a></div>
<p class="exintro">名单上的剧，Muse 读不到剧本和剧壳文件，网页照常能看。学习题交卷后开放，考题考完由 root 自动开放。成片、切片和热评不靠名单，靠考试 Bot 的提示词和事后核对。</p>
${graderSaid?'':said}<form class="card exadd" method="post" action="${escape(base+'/exams')}"><input type="hidden" name="csrf" value="${escape(csrf)}">
<select class="c" name="category" aria-label="类别">${option('category','learn','学习','learn')}${option('category','exam','考题','learn')}</select>
<select class="h" name="hide" aria-label="藏什么">${option('hide','script','藏剧本','script')}${option('hide','video','藏剧本和成片','script')}${option('hide','footage','只藏成片（给剧本）','script')}</select>
<textarea class="t" name="title" rows="1" aria-label="剧名" placeholder="剧名，可填多个，一行一个">${value('title')}</textarea><input class="s" name="shell" value="${value('shell')}" aria-label="剧壳编号" placeholder="剧壳编号">
<input class="w" name="work" value="${value('work')}" aria-label="作品编号" placeholder="作品编号 hongguo:… douyin:…"><input class="g" name="give_script" value="${value('give_script')}" aria-label="给出剧本" placeholder="给出剧本编号（底子或这部剧的剧本）">
<input class="n" name="note" value="${value('note')}" aria-label="备注" placeholder="备注" maxlength="200"><button class="btn go">加入</button></form>
<div class="card" id="list"><div class="tw"><div class="row exr th"><span>剧族</span><span>类别</span><span>藏什么</span><span>给出</span><span>拦下</span><span>状态</span><span>加入</span><span></span></div>
${rows.length?rows.join(''):'<div class="row" style="grid-template-columns:1fr"><span class="note">名单是空的</span></div>'}</div></div>
${gradersCard({base,graders,csrf,nameOf,value,said:graderSaid?said:''})}`;
}
