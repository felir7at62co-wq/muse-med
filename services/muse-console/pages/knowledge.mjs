/** Knowledge pages in the console shell. */
import {escape,time} from '../html.mjs';

const kinds={rule:'规矩',drama:'剧',role:'角色'};
const field=(key,value)=>`<input type="hidden" name="${key}" value="${escape(value)}">`;
const link=item=>`<li><a href="${escape(item.href)}">${escape(item.title)}</a></li>`;
const links=(title,items)=>items.length?`<section><h2>${title}</h2><ul>${items.map(link).join('')}</ul></section>`:'';
const bodyOf=text=>escape(text).replaceAll('\n','<br>');
const style=`<style>.know{max-width:920px}.know section{margin:16px 0}.know h2{font-size:14px;margin:0 0 10px}.know .kwbody{line-height:1.7;overflow-wrap:anywhere}.know .kcard{padding:16px}.know textarea{box-sizing:border-box;width:100%;min-height:130px;padding:9px;background:var(--card);color:var(--ink);border:1px solid var(--line2);border-radius:8px;font:inherit}.know ul{padding-left:20px}.know li{margin-block:7px}.know fieldset{border:0;padding:0;margin:12px 0}.know .kactions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.know .kcompare{display:grid;grid-template-columns:1fr 1fr;gap:12px}.know .kcompare>div{padding:12px;background:var(--head);border-radius:8px;overflow-wrap:anywhere}.know code{overflow-wrap:anywhere}.know summary{cursor:pointer}@media(max-width:650px){.know .kcompare{grid-template-columns:1fr}}</style>`;

/** Render the library and search. @param {object} options List, query and prefix. @returns {string} Page body. */
export function knowledgeIndex({base,data,q}){
 const here=base+'/knowledge';
 const next=data.next?here+'?'+new URLSearchParams({q,cursor:data.next}):null;
 return `${style}<div class="know"><div class="head"><h1>知识库</h1></div>
<form class="fl" action="${escape(here)}"><input type="search" name="q" aria-label="搜索知识库" placeholder="搜规矩或剧名" value="${escape(q)}"><button class="btn">搜索</button></form>
${links('规矩',data.rules)}${links('剧',data.dramas)}${!data.rules.length&&!data.dramas.length?'<p class="note">没有匹配的知识页。</p>':''}
${next?`<a class="btn" href="${escape(next)}">下一页</a>`:''}</div>`;
}

/** Render a knowledge article, source, history and editor. @param {object} options Page data, browser permissions and form state. @returns {string} Page body. */
export function knowledgeArticle({base,page,history,csrf,nameOf,editor=false,editing=false,source=false,draft=null,error=null}){
 const here=escape(page.href),articleBody=`<div class="kwbody">${bodyOf(page.body)}</div>`;
 const operation=(action,fields,label)=>`<form method="post" action="${here}" class="kactions">${field('csrf',csrf)}${field('action',action)}${field('expected',page.current)}${fields}<button class="btn">${label}</button></form>`;
 const proposed=history.suggestions.map(item=>`<details><summary>${escape(nameOf(item.author))} · 依据第 ${item.expected} 版${item.expected===page.current?'':' · 已过期'}</summary>
 <div class="kcompare"><div><b>当前正文</b><p>${bodyOf(page.body)}</p></div><div><b>建议正文</b><p>${bodyOf(item.body)}</p><p>${item.references.map(id=>escape(history.rules.find(rule=>rule.id===id)?.title??id)).join('、')}</p></div></div>
 ${item.expected===page.current?operation('adopt',field('suggestion',item.id),'采用建议'):'<p class="note">当前正文已有更新。请基于新版重新提建议。</p>'}</details>`).join('');
 const form=editing&&editor?`<section><h2>编辑正文</h2><form method="post" action="${here}">${field('csrf',csrf)}${field('action','save')}${field('expected',page.current)}
 <textarea name="body" aria-label="知识正文" maxlength="4000" required>${escape(draft?.body??page.body)}</textarea>
 ${history.rules.length?`<fieldset><legend>规矩引用</legend>${history.rules.map(rule=>`<label><input type="checkbox" name="reference" value="${escape(rule.id)}"${(draft?.references??page.references).includes(rule.id)?' checked':''}> ${escape(rule.title)}</label> `).join('')}</fieldset>`:''}
 <div class="kactions"><button class="btn dark">保存新版本</button><a class="btn" href="${here}">取消</a></div></form></section>`:'';
 const versions=history.versions.map(item=>`<li><a href="${here}?revision=${item.revision}">第 ${item.revision} 版</a>${item.actor?` · ${escape(nameOf(item.actor))} · ${escape(time(item.at))}`:' · 初始资料'}</li>`).join('');
 return `${style}<article class="know"><div class="head"><h1>${escape(page.title)}</h1><span class="note">${kinds[page.kind]}</span><span class="sp"></span><a class="btn" href="${escape(base+'/knowledge')}">全部知识页</a></div>
 ${error?`<p class="notice" role="alert">${escape(error)}</p>`:''}
 ${source?`<section class="card kcard"><h2>原资料摘录</h2><p>${escape(page.section)}</p><p class="kwbody">${escape(page.quote)}</p><code>${escape(page.source)}</code><p><a href="${here}">返回知识正文</a></p></section>`:`
 <section class="card kcard"><div class="kactions"><p class="note">第 ${page.revision} 版${page.actor?` · ${escape(nameOf(page.actor))} · ${escape(time(page.at))}`:''}</p>
 ${editor&&!editing&&page.revision===page.current?`<a class="btn" href="${here}?edit=1">编辑</a>`:''}</div>
 ${articleBody}${editor&&page.revision!==page.current?operation('restore',field('revision',page.revision),'恢复为新版本'):''}</section>
 ${page.sourceMissing?'<p class="note">原资料已移除，可查保存过的正文和历史版本。</p>':''}
 ${links('原资料',[...page.links,...page.sourceHref?[{title:page.section,href:page.sourceHref}]:[]])}${links('角色',page.related)}${links('适用规矩',page.ruleLinks)}
 ${form}${editor&&proposed&&page.revision===page.current?`<section><h2>Muse 建议</h2>${proposed}</section>`:''}
 <details><summary>版本历史</summary><ul>${versions}</ul></details>`}</article>`;
}
