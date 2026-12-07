/**
 * 公司图 page: the whole company drawn at once (owner 2026-12-02 「一打开就全画出来」) in the look of the sample the owner
 * approved on 12-04: the graph and a side panel that lists the knowledge that came in (who wrote it, when, in which folder)
 * or the node that was opened, a legend of records by kind (rings) and knowledge pages by folder (dots, in the sample's
 * folder colours) that lights one entry, search, zoom and 看全图, and 按谁看 for viewers who may look as a narrower role. The graph
 * is drawn by assets/graph.js on one canvas from the JSON embedded in the page; when 按谁看 changes or knowledge pages
 * arrive, the page reads the graph again as JSON (`/graph/data`, `graphPayload`), and the server decides what it holds.
 * @module
 */
import {escape,number} from '../html.mjs';
import {GRAPH_KINDS,pageFolders} from '../graph.mjs';

/** The colour token each record kind is drawn in, as a ring; assets/graph.js reads the same tokens. Pages take their folder's colour (`PAGE_FOLDERS`). */
const KIND_COLORS=Object.freeze({company:'--ink',dept:'--ink',group:'--ink2',person:'--ink2',bot:'--k-image',drama:'--accent',project:'--link',role:'--k-language',work:'--amber',skill:'--green',page:'--green'});
/** What 按谁看 calls each role. */
const ROLE_LABELS=Object.freeze({owner:'主人',admin:'管理员',lead:'组长',member:'员工'});

const GRAPH_CSS=`.gh{justify-content:space-between;align-items:flex-end;gap:12px 20px}
.gctl{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.gwho{display:flex;align-items:center;gap:6px;color:var(--ink2)}
.gsbox{position:relative}
.gs{box-sizing:border-box;width:220px;height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.gsl{position:absolute;right:0;top:40px;width:280px;max-width:86vw;margin:0;padding:4px;list-style:none;z-index:5;background:var(--card);border:.5px solid var(--line2);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.14);max-height:300px;overflow:auto}
.gsl button{display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:0 10px;border:0;border-radius:8px;background:none;color:var(--ink);font:inherit;text-align:left;cursor:pointer}
.gsl button[aria-selected=true],.gsl button:hover{background:var(--hover)}
.gsl .k{margin-left:auto;color:var(--ink2);font-size:12px}
.gsl .none{padding:8px;color:var(--ink2)}
.gk{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:999px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;font-size:12px;cursor:pointer}
.gk:hover{background:var(--hover)}
.gk[aria-pressed=true]{background:var(--soft);border-color:var(--accent)}
.gk em{font-style:normal;color:var(--ink2)}
i.gd{flex:none;box-sizing:border-box;width:8px;height:8px;border-radius:50%;background:currentColor}
i.gd.o{background:none;border:2px solid currentColor}
.gw{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:12px}
.gc,.gp{box-sizing:border-box;height:clamp(440px,calc(100vh - 230px),860px)}
.gc{position:relative;overflow:hidden;padding:0}
.gcv{position:absolute;inset:0}
.gcv canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;outline:none}
.gfx{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.gfail{position:absolute;inset:0;margin:0;display:grid;place-items:center;padding:20px;color:var(--ink2);text-align:center}
.gcount{position:absolute;left:10px;top:10px;padding:2px 8px;border-radius:6px;font-size:12px;color:var(--ink2);background:color-mix(in srgb,var(--card) 85%,transparent);pointer-events:none}
.gz{position:absolute;right:10px;bottom:10px;display:flex;flex-direction:column;gap:6px}
.gz button{width:34px;height:34px;padding:0;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;font-size:16px;cursor:pointer}
.gz button:hover{background:var(--hover)}
.gt{position:absolute;left:10px;right:58px;bottom:10px;padding:8px 12px;border:.5px solid var(--line2);border-radius:10px;background:var(--card);box-shadow:0 1px 2px rgba(20,20,20,.05),0 6px 20px rgba(20,20,20,.06);opacity:0;transform:translateY(6px);transition:opacity .2s,transform .2s;pointer-events:none}
.gt.on{opacity:1;transform:none}
.gt.warn{border-color:color-mix(in srgb,var(--amber) 55%,transparent);background:color-mix(in srgb,var(--amber) 9%,var(--card))}
.gr{position:absolute;width:14px;height:14px;margin:-7px 0 0 -7px;border:2px solid;border-radius:50%;opacity:0;animation:gr 1.1s ease-out forwards}
@keyframes gr{from{transform:scale(.5);opacity:.85}to{transform:scale(6);opacity:0}}
.gp{overflow:auto;padding:14px 16px}
.gp h2{margin:0;font-size:15px;line-height:22px;font-weight:600}
.gf{list-style:none;margin:10px 0 0;padding:0}
.gf li{display:flex;gap:10px;padding:9px 6px;margin:0 -6px;border-top:.5px solid var(--line);border-radius:8px}
.gf li.new{animation:gin .9s ease-out}
@keyframes gin{from{background:var(--soft);transform:translateY(-6px);opacity:0}30%{opacity:1;transform:none;background:var(--soft)}to{background:transparent}}
.gf .empty{color:var(--ink2)}
.gf i.gd,.gpage li i.gd{margin-top:5px}
.gpl{display:flex;align-items:flex-start;gap:8px;border:0;background:none;padding:0;font:inherit;font-weight:500;color:var(--ink);text-align:left;cursor:pointer}
.gpl:hover span{color:var(--link);text-decoration:underline}
.gmeta{display:block;color:var(--ink2);font-size:12px;margin-top:2px}
.gpage .grh{margin-bottom:10px}
.gpage h2{font-size:17px;line-height:24px;margin:8px 0 0}
.gpills{display:flex;flex-wrap:wrap;gap:6px}
.gkv{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;margin:10px 0 0;font-size:12px}.gkv dt{color:var(--ink2)}.gkv dd{margin:0;overflow-wrap:anywhere}
.gpage h3{margin:16px 0 6px;font-size:12px;font-weight:600;color:var(--ink2)}
.gpage ul{list-style:none;margin:0;padding:0}.gpage li{padding:4px 0}
.gpage .more{color:var(--ink2);font-size:12px}
.gacts{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
.gp .btn.sm{height:30px;padding:0 12px;font-size:12px}
.gp .btn.pri{background:var(--accent);color:#fff}.gp .btn.pri:hover{filter:brightness(1.06)}
.gl{display:flex;flex-direction:column;gap:8px}
.glg{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.glt{min-width:44px;font-size:12px;color:var(--ink2)}
@media (max-width:1000px){.gw{grid-template-columns:minmax(0,1fr)}.gc{height:min(62vh,560px);min-height:340px}.gp{height:auto}.gs{width:160px}}
@media (pointer:coarse){.gs,.gwho select{height:44px;font-size:16px}.gz button{width:44px;height:44px}.gk{height:40px}}`;

/**
 * The graph as the page's script reads it, embedded in the page and answered by `/graph/data`.
 * @param {{nodes:object[],edges:object[],counts:Record<string,number>}} graph The graph for this viewer.
 * @returns {{nodes:object[],edges:object[],counts:Record<string,number>,kinds:Record<string,string>,folders:Array<{key:string,label:string,color:string}>}}
 *  Nodes, edges, counts, the label of each kind and the page folder groups present (`pageFolders`).
 */
export function graphPayload(graph){
 return {nodes:graph.nodes,edges:graph.edges,counts:graph.counts,kinds:Object.fromEntries(GRAPH_KINDS),folders:pageFolders(graph.nodes)};
}

/**
 * The legend under the graph: 记录 by kind, drawn as rings, and 知识页 by folder, drawn as dots; a chip lights its nodes.
 * assets/graph.js renders the same markup when the graph changes.
 * @param {{nodes:object[],counts:Record<string,number>}} graph The graph for this viewer.
 * @returns {string} Legend rows.
 */
function legendRows(graph){
 const chip=(attr,key,mark,label,count)=>`<button type="button" class="gk" ${attr}="${escape(key)}" aria-pressed="false">${mark}${escape(label)}<em>${number(count)}</em></button>`;
 const records=GRAPH_KINDS.filter(([kind])=>kind!=='page'&&graph.counts[kind]>0).map(([kind,label])=>chip('data-kind',kind,`<i class="gd o" style="color:var(${KIND_COLORS[kind]})"></i>`,label,graph.counts[kind]));
 const pages=pageFolders(graph.nodes).map(({key,label,color})=>chip('data-folder',key,`<i class="gd" style="color:var(${color})"></i>`,label,graph.nodes.filter(node=>node.kind==='page'&&node.folder===key).length));
 return [['记录',records],['知识页',pages]].filter(([,chips])=>chips.length).map(([title,chips])=>`<div class="glg" role="group" aria-label="${title}"><span class="glt">${title}</span>${chips.join('')}</div>`).join('');
}

/**
 * Page body.
 * @param {{base:string,graph:{nodes:object[],edges:object[],counts:Record<string,number>},spend:boolean,missing:string[],as:string,roles:string[],script:string}} data
 *  The graph for this viewer, whether any node carries spend, the sources that could not be read, the role the graph is
 *  read as, the roles 按谁看 offers (narrowest first, the viewer's own last; no choice when there is one), and the address
 *  of the page script.
 * @returns {string} Page body.
 */
export function graphBody({base,graph,spend,missing,as,roles,script}){
 const legend=legendRows(graph);
 const own=roles.at(-1);
 const who=roles.length>1?`<label class="gwho">按谁看<select data-graph-as data-own="${escape(own)}">${[...roles].reverse().map(role=>`<option value="${role}"${role===as?' selected':''}>${ROLE_LABELS[role]}</option>`).join('')}</select></label>`:'';
 const narrowed=as!==own?` · 按${ROLE_LABELS[as]}能看的`:'';
 // `<` in the JSON is escaped so no text in it can end the script element.
 const json=JSON.stringify(graphPayload(graph)).replace(/</g,'\\u003c');
 return `<style>${GRAPH_CSS}</style><div class="head gh"><h1>公司图</h1><div class="gctl">${who}<div class="gsbox"><input class="gs" type="search" placeholder="找人、组、剧、知识页" aria-label="搜索" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="graph-suggest" data-graph-search><ul class="gsl" id="graph-suggest" role="listbox" aria-label="搜索结果" data-graph-suggest hidden></ul></div>${spend?'<button type="button" class="gk" data-spend aria-pressed="false">按花费</button>':''}<button type="button" class="gk" data-motion aria-pressed="true">动效</button></div></div>
${missing.length?`<p class="note">这次没读到：${escape(missing.join('、'))}</p>`:''}
<div class="gw"><section class="card gc" data-graph data-base="${escape(base)}" role="application" aria-label="公司图。用上面的搜索框找人、组、剧和知识页，方向键选择、回车打开；也可以用鼠标点、拖节点。"><div class="gcv" data-graph-canvas><p class="gfail">正在画公司图…</p></div><div class="gfx" data-graph-fx></div>
<span class="gcount" data-graph-count aria-live="polite">${number(graph.nodes.length)} 个点 · ${number(graph.edges.length)} 条线${narrowed}</span>
<div class="gz"><button type="button" data-zoom="in" aria-label="放大">+</button><button type="button" data-zoom="out" aria-label="缩小">−</button><button type="button" data-zoom="fit" aria-label="看全图">⤢</button></div>
<div class="gt" data-graph-toast role="status" aria-live="polite"></div></section>
<aside class="card gp" data-graph-panel><div data-graph-feed><h2>新进来的知识</h2><ol class="gf" data-graph-feed-list></ol></div><article class="gpage" data-graph-page hidden></article></aside></div>
<div class="gl" data-graph-legend>${legend}</div>
<script type="application/json" id="graph-data">${json}</script>
<script src="${escape(script)}" defer></script>`;
}
