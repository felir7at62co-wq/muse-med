/** Knowledge pages in the console shell. */
import {escape,time} from '../html.mjs';

const kinds={rule:'规矩',drama:'剧',role:'角色',doc:'文档'};
const link=item=>`<li><a href="${escape(item.href)}">${escape(item.title)}</a></li>`;
const links=(title,items)=>items.length?`<section><h2>${title}</h2><ul>${items.map(link).join('')}</ul></section>`:'';
const bodyOf=text=>escape(text).replaceAll('\n','<br>');
const style=`<style>.know{max-width:920px}.know section{margin:16px 0}.know h2{font-size:14px;margin:0 0 10px}.know .kwbody{line-height:1.7;overflow-wrap:anywhere}.know .kcard{padding:16px}.know ul{padding-left:20px}.know li{margin-block:7px}.know code{overflow-wrap:anywhere}.know summary{cursor:pointer}.know .kmd h2,.know .kmd h3,.know .kmd h4{margin:18px 0 8px}.know .kmd h2{font-size:17px}.know .kmd h3{font-size:15px}.know .kmd h4{font-size:14px}.know .kmd p{margin:8px 0}.know .kmd pre{overflow-x:auto;padding:10px;background:var(--head);border-radius:8px;white-space:pre}.know .kmd blockquote{margin:8px 0;padding-left:12px;border-left:3px solid var(--line2);color:var(--ink2)}.know .kdocs li span{display:block;font-size:13px}</style>`;

const INLINE=/`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/g;
function inline(text,linkOf){
 let out='',last=0;
 for(const match of text.matchAll(INLINE)){
  out+=escape(text.slice(last,match.index));last=match.index+match[0].length;
  if(match[1]!==undefined)out+=`<code>${escape(match[1])}</code>`;
  else if(match[2]!==undefined)out+=`<b>${escape(match[2])}</b>`;
  else{
   const href=linkOf(match[4]);
   out+=href?`<a href="${escape(href)}"${href.startsWith('https:')?' rel="noopener noreferrer"':''}>${escape(match[3])}</a>`:escape(match[3]);
  }
 }
 return out+escape(text.slice(last));
}

/**
 * The markdown the knowledge libraries write, as HTML: headings, paragraphs, lists, quotes, rules, code, and tables kept
 * as preformatted text; inline code, bold and links. Every piece of text is escaped; a link becomes an anchor only when
 * `linkOf` gives it an address, so raw HTML in a page is shown as text and an unknown link as its words.
 * @param {string} text Page body without frontmatter.
 * @param {(target:string)=>string|null} [linkOf] Address of a link target as written, or null to show its words.
 * @returns {string} HTML.
 */
export function markdownHtml(text,linkOf=()=>null){
 const out=[];
 let para=[],list=null,fence=null,table=[];
 const flushPara=()=>{if(para.length)out.push(`<p>${para.map(line=>inline(line,linkOf)).join('<br>')}</p>`);para=[];};
 const flushList=()=>{if(list)out.push(`<${list.tag}>${list.items.map(item=>`<li>${inline(item,linkOf)}</li>`).join('')}</${list.tag}>`);list=null;};
 const flushTable=()=>{if(table.length)out.push(`<pre>${escape(table.join('\n'))}</pre>`);table=[];};
 const flush=()=>{flushPara();flushList();flushTable();};
 for(const line of text.replace(/\r\n?/g,'\n').split('\n')){
  if(fence!==null){if(/^\s*```/.test(line)){out.push(`<pre><code>${escape(fence.join('\n'))}</code></pre>`);fence=null;}else fence.push(line);continue;}
  if(/^\s*```/.test(line)){flush();fence=[];continue;}
  const heading=/^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
  if(heading){flush();const level=Math.min(heading[1].length+1,4);out.push(`<h${level}>${inline(heading[2],linkOf)}</h${level}>`);continue;}
  if(/^\s*\|/.test(line)){flushPara();flushList();table.push(line);continue;}
  flushTable();
  if(/^\s*(?:-{3,}|\*{3,})\s*$/.test(line)){flush();out.push('<hr>');continue;}
  const item=/^\s*(?:([-*+])|(\d{1,4})[.)])\s+(.*)$/.exec(line);
  if(item){flushPara();const tag=item[1]?'ul':'ol';if(list&&list.tag!==tag)flushList();list??={tag,items:[]};list.items.push(item[3]);continue;}
  const quote=/^\s*>\s?(.*)$/.exec(line);
  if(quote){flush();out.push(`<blockquote>${inline(quote[1],linkOf)}</blockquote>`);continue;}
  if(!line.trim()){flush();continue;}
  flushList();para.push(line.trim());
 }
 if(fence!==null)out.push(`<pre><code>${escape(fence.join('\n'))}</code></pre>`);
 flush();
 return out.join('');
}

const readerLine=(read,nameOf)=>`<li>${escape(nameOf(read.account))} · ${read.via==='muse'?'Muse'+(read.bot?' · '+escape(read.bot):''):'网页'} · ${escape(time(read.at))}${read.outcome==='held'?' · 考试名单拦下了正文':''}</li>`;
const readersOf=(reads,nameOf)=>reads?`<details><summary>最近谁读过</summary>${reads.length?`<ul>${reads.map(read=>readerLine(read,nameOf)).join('')}</ul>`:'<p class="note">还没有人读过。</p>'}</details>`:'';

/** Render the library and search. @param {object} options List, query, prefix, and whether the viewer is the owner or a full administrator, who see how many pages copy an owner page. @returns {string} Page body. */
export function knowledgeIndex({base,data,q,audit=false}){
 const here=base+'/knowledge';
 const next=data.next?here+'?'+new URLSearchParams({q,cursor:data.next}):null;
 const docs=data.docs??[],sources=data.sources??[];
 const docsNext=data.docsNext?here+'?'+new URLSearchParams({q,dfrom:String(data.docsNext)}):null;
 const docItem=doc=>`<li><a href="${escape(doc.href)}">${escape(doc.title)}</a>${doc.summary?`<span class="note">${escape(doc.summary)}</span>`:''}</li>`;
 const docGroups=sources.map(source=>({source,items:docs.filter(doc=>doc.source===source.id)})).filter(group=>group.items.length)
  .map(group=>`<section class="kdocs"><h2>${escape(group.source.title)}</h2><ul>${group.items.map(docItem).join('')}</ul></section>`).join('');
 const missing=sources.filter(source=>source.unavailable).map(source=>`<p class="note">「${escape(source.title)}」暂时读不到。</p>`).join('')
  +sources.filter(source=>audit&&source.copied>0).map(source=>`<p class="note">「${escape(source.title)}」有 ${source.copied} 页和只给主人的页有 80 字以上连续相同，只有主人看得到这些页。</p>`).join('');
 return `${style}<div class="know"><div class="head"><h1>知识库</h1></div>
<form class="fl" action="${escape(here)}"><input type="search" name="q" aria-label="搜索知识库" placeholder="搜规矩、剧名或文档" value="${escape(q)}"><button class="btn">搜索</button></form>
${links('规矩',data.rules)}${docGroups}${missing}${docsNext?`<a class="btn" href="${escape(docsNext)}">更多文档</a>`:''}${links('剧',data.dramas)}${!data.rules.length&&!data.dramas.length&&!docs.length?'<p class="note">没有匹配的知识页。</p>':''}
${next?`<a class="btn" href="${escape(next)}">下一页</a>`:''}</div>`;
}

/**
 * Render one markdown page: where it is kept, who may read it, its text and the pages it links to; administrators also
 * see who read it recently.
 * @param {{base:string,page:object,linkOf:(target:string)=>string|null,reads?:object[]|null,nameOf:(id:string)=>string}} options
 *  Page data, link addresses, recent reads (null for viewers who may not see them), and names.
 * @returns {string} Page body.
 */
export function knowledgeDocArticle({base,page,linkOf,reads=null,nameOf}){
 const {doc}=page,where=[escape(doc.sourceTitle),`<code>${escape(doc.path)}</code>`,...doc.updated?['更新于 '+escape(doc.updated)]:[],
  escape(doc.readers),'版本 <code>'+escape(doc.sha256.slice(0,12))+'</code>'];
 return `${style}<article class="know"><div class="head"><h1>${escape(page.title)}</h1><span class="note">${kinds.doc}</span><span class="sp"></span><a class="btn" href="${escape(base+'/knowledge')}">全部知识页</a></div>
 <section class="card kcard"><p class="note">${where.join(' · ')}</p>${doc.summary?`<p>${escape(doc.summary)}</p>`:''}<div class="kwbody kmd">${markdownHtml(page.body,linkOf)}</div>
 <p class="note">公司知识库只读。</p>${doc.copies.length?`<p class="note">这一页和只给主人的页有 80 字以上连续相同，所以只有能读那些页的人看得到它。</p>`:''}</section>
 ${links('相同文字所在的页',doc.copies)}
 ${links('链接到的页',page.links)}${readersOf(reads,nameOf)}</article>`;
}

/** Render a saved knowledge article or its original source. @param {object} options Page, versions and permitted reads. @returns {string} Page body. */
export function knowledgeArticle({base,page,history,nameOf,source=false,reads=null}){
 const here=escape(page.href);
 const versions=history.map(item=>`<li><a href="${here}?revision=${item.revision}">第 ${item.revision} 版</a>${item.actor?` · ${escape(nameOf(item.actor))} · ${escape(time(item.at))}`:' · 初始资料'}</li>`).join('');
 return `${style}<article class="know"><div class="head"><h1>${escape(page.title)}</h1><span class="note">${kinds[page.kind]}</span><span class="sp"></span><a class="btn" href="${escape(base+'/knowledge')}">全部知识页</a></div>
 ${source?`<section class="card kcard"><h2>原资料摘录</h2><p>${escape(page.section)}</p><p class="kwbody">${escape(page.quote)}</p><code>${escape(page.source)}</code><p><a href="${here}">返回知识正文</a></p></section>`:`
 <section class="card kcard"><p class="note">第 ${page.revision} 版${page.actor?` · ${escape(nameOf(page.actor))} · ${escape(time(page.at))}`:''}</p>
 <div class="kwbody">${bodyOf(page.body)}</div></section>
 ${page.sourceMissing?'<p class="note">原资料已移除，可查保存过的正文和历史版本。</p>':''}
 ${links('原资料',[...page.links,...page.sourceHref?[{title:page.section,href:page.sourceHref}]:[]])}${links('角色',page.related)}${links('适用规矩',page.ruleLinks)}
 <details><summary>版本历史</summary><ul>${versions}</ul></details>${readersOf(reads,nameOf)}`}</article>`;
}
