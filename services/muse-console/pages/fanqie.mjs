/** Shared Fanqie catalog and reservation shell. All book and task data comes from the signed-in JSON endpoints. */
import {escape,icon,ICONS} from '../html.mjs';
import {fanqieStyle} from './fanqie-style.mjs';

const topics=['年代甜宠糙汉军官','肥妻逆袭','锦鲤萌宝','做饭美食类','年代打猎宠妻系统空间','穿梭两界带全家致富','都市甜宠/萌宝寻亲'];
const selectors={
 tier:['IP 等级',{潜力:'潜力 IP',精品:'精品 IP',典藏:'典藏 IP',unknown:'等级待核'}],
 readers:['在读人数',{high:'在读 ≥ 5 万',mid:'在读 1 万至不足 5 万',low:'在读不足 1 万',unknown:'在读待查'}],
 length:['小说字数',{long:'长篇',short:'短篇',unknown:'字数待查'}],
 picked:['IP 被挑选次数',{zero:'零挑选',few:'挑选 1 至 4 次',many:'挑选 ≥ 5 次',unknown:'次数待查'}],
 progress:['制作进度',{adapting:'改编中',listed:'已上架',unlisted:'未见上架',unknown:'进度待查'}],
};
const kinds={main:'长篇完结',oldLive:'老真人剧原著',preview:'新书前瞻',short:'番茄短篇'};
const states={'':'全部',pending:'待改编',writing:'改编中',continuation:'待续写',completed:'已完成'};
const select=([name,[label,options]])=>`<select name="${name}" aria-label="${label}"><option value="">${label}</option>${Object.entries(options).map(([id,text])=>`<option value="${id}">${text}</option>`).join('')}</select>`;
const choice=(field,value,text,active=false)=>`<button type="button" data-field="${field}" value="${value}" aria-pressed="${active}">${text}</button>`;
const buttons=(name,items,current)=>Object.entries(items).map(([key,label])=>choice(name,key,label,key===current)).join('');

/**
 * Render a console page with the same filters in both views. A list response rechecks the ability to add books.
 * @param {{base:string,csrf:string,view:'data'|'reserve',boards?:{label:string,href:string}[],mayPick:boolean,mayRefresh:boolean,script?:string}} options Console root, viewer CSRF token, selected view, other visible data pages, initial access and optional versioned script path.
 * @returns {string} Body for the shared console layout. Only the console's own script is loaded.
 */
export function fanqieBody({base,csrf,view,boards=[],mayPick,mayRefresh,script=base+'/assets/fanqie.js'}){
 const saved=view==='reserve';
 const crumb=!saved&&boards.length
  ?`<details class="fq-boards"><summary>数据榜</summary><nav aria-label="其他数据页">${boards.map(link=>`<a href="${escape(link.href)}">${escape(link.label)}</a>`).join('')}</nav></details>`
  :`<a href="${escape(base)}/${saved?'reserve':'data'}">${saved?'储备栏':'数据榜'}</a>`;
 const href=target=>escape(base+'/'+target+'?view=fanqie');
 const nav=(target,name)=>`<a href="${href(target)}"${view===target?' aria-current="page"':''}>${name}</a>`;
 return `<style>${fanqieStyle}</style>
<section id="fanqie" data-base="${escape(base)}" data-view="${saved?'reserve':'data'}" data-csrf="${escape(csrf)}" data-pick="${mayPick===true}" data-refresh="${mayRefresh===true}" aria-labelledby="fq-title">
 <header class="fq-bar fq-header">
  <div class="fq-bar fq-crumb">${crumb}<span aria-hidden="true">/</span><h1 id="fq-title">番茄 IP</h1></div>
  <nav class="seg" aria-label="切换番茄 IP 书单范围">${nav('data','选材书单')}${nav('reserve','储备栏')}</nav>
  <div class="fq-bar fq-find"><input id="fq-search" type="search" placeholder="搜小说、作者或书号" aria-label="搜索小说、作者或书号" maxlength="70" autocomplete="off"><button type="button" data-act="filters" aria-controls="fq-filters" aria-expanded="false">筛选</button></div>
 </header>
 <div id="fq-work">
  <section id="fq-filters" class="fq-filters" aria-label="选材条件">
   <div class="fq-filter"><span>分类</span><div class="fq-bar">
    ${Object.entries(selectors).map(select).join('')}
    ${choice('seasonGap','true','一季断更')}${choice('hasPair','true',icon(ICONS.knowledge)+'有对标')}
    <button type="button" class="fq-link" data-act="clear" hidden>清空筛选</button>
   </div></div>
   <div class="fq-filter"><span>题材</span><div class="fq-bar" role="group" aria-label="题材">${choice('topic','','全部',true)}${topics.map(name=>choice('topic',name,name)).join('')}</div></div>
  </section>
  <div class="fq-bar fq-slices" role="group" aria-label="书单范围">
   ${saved?choice('kind','','全部分类',true):choice('scope','current','本轮新增',true)+'<select id="fq-batch" name="batch" aria-label="往期收录" hidden></select>'+choice('scope','all','累计')}
   ${buttons('kind',kinds)}${saved?'':choice('scope','reference','原著参考')+choice('scope','excluded','排除记录')}
  </div>
  <div class="fq-bar fq-order">
   ${saved?`<div class="fq-bar fq-statuses" role="group" aria-label="小说转剧本进度">${buttons('status',states,'')}</div>`:''}
   <div id="fq-count" class="fq-bar" role="status"></div>
   <div class="fq-bar fq-tools">
    <div class="seg" role="group" aria-label="书单排序">${buttons('sort',{'':'零上架优先',readers:'在读优先'},'')}</div>
    <div id="fq-pages" class="fq-bar" hidden>
     <button type="button" aria-label="上一页" data-act="prev">${icon(ICONS.left)}</button><span></span>
     <button type="button" aria-label="下一页" data-act="next">${icon(ICONS.right)}</button>
    </div>
   </div>
  </div>
  <div id="fq-error" role="alert" hidden></div>
  <section id="fq-sheet" aria-label="${saved?'储备小说':'选材结果'}" aria-busy="true">
   <div class="fq-grid fq-labels"><span>小说</span>${saved?'<span>小说转剧本</span>':''}<span>IP 等级</span><span data-priority="readers">在读</span><span>挑选</span><span data-priority="">版权中心</span><span>红果</span><span></span></div>
   <div id="fq-list"></div><div class="fq-empty" id="fq-empty" role="status">正在读取书单…</div>
  </section>
 </div>
 <noscript>请启用 JavaScript 以查看书单。</noscript>
 <div class="fq-flash" id="fq-notice" role="status" hidden></div>
 <dialog id="fq-dialog" aria-label="小说详情">
  <div class="fq-bar fq-drawer-head"><button type="button" data-act="back" hidden>返回</button><h2>小说详情</h2><button type="button" data-act="close" autofocus>关闭</button></div>
  <div id="fq-detail"></div><div class="fq-flash" id="fq-alert" role="status" hidden></div>
 </dialog>
</section>
<script src="${escape(script)}" defer></script>`;
}
