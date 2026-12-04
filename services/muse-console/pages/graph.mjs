/**
 * 公司图 page: the whole company drawn at once (owner 2026-12-02 「一打开就全画出来」), with search, a filter by kind,
 * zoom, a click that lights a node's neighbours, and a details panel that opens the console page it comes from. The
 * graph itself is drawn by assets/graph.js with the vendored sigma.js and graphology (assets/vendor/graph-kit.js) from
 * the JSON embedded in the page. Nodes can be dragged; when the knowledge pages change the page reads the same graph
 * again as JSON (`/graph/data`, `graphPayload`) and draws what arrived with motion, which 动效 turns off.
 * @module
 */
import {escape,number} from '../html.mjs';
import {GRAPH_KINDS} from '../graph.mjs';

const GRAPH_CSS=`.gh{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.gsbox{position:relative;flex:1 1 220px;max-width:320px}
.gs{flex:1 1 220px;max-width:320px;box-sizing:border-box;width:100%;height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.gsl{position:absolute;left:0;right:0;top:38px;margin:0;padding:4px;list-style:none;z-index:5;background:var(--card);border:.5px solid var(--line2);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.14);max-height:264px;overflow:auto}
.gsl button{display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:0 10px;border:0;border-radius:8px;background:none;color:var(--ink);font:inherit;font-size:13px;text-align:left;cursor:pointer}
.gsl button[aria-selected=true]{background:var(--hover)}
.gsl i{width:8px;height:8px;border-radius:50%;flex:none}
.gsl .k{margin-left:auto;color:var(--ink2);font-size:12px}
.gk{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:999px;border:.5px solid var(--line2);background:var(--card);color:var(--ink2);font:inherit;font-size:12px;cursor:pointer}
.gk[aria-pressed=true]{color:var(--ink);background:var(--thumb);box-shadow:var(--thumb-shadow)}
.gk i{width:8px;height:8px;border-radius:50%;display:inline-block}
.gw{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:14px;align-items:start}
.gc{position:relative;height:calc(100vh - 150px);min-height:480px;padding:0;overflow:hidden}
.gc canvas{outline:none}
.gz{position:absolute;right:12px;bottom:12px;display:flex;flex-direction:column;gap:6px;z-index:2}
.gz button{width:34px;height:34px;border-radius:50%;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;font-size:16px;cursor:pointer}
.gn{position:absolute;left:14px;bottom:12px;font-size:12px;color:var(--ink2);z-index:2;background:none;border:0;padding:0;box-shadow:none;pointer-events:none}
.gp{padding:16px;display:flex;flex-direction:column;gap:10px;min-height:120px}
.gp h2{margin:0;font-size:16px;line-height:22px;display:flex;align-items:center;gap:8px}.gp h2 i{width:10px;height:10px;border-radius:50%;flex:none}
.gp .kv{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;font-size:12px}.gp .kv>span:nth-child(odd){color:var(--ink2)}
.gp .nb{display:flex;flex-direction:column;gap:6px;border-top:.5px solid var(--line);padding-top:10px}
.gp .nb b{font-size:12px;font-weight:500;color:var(--ink2)}.gp .chips{display:flex;gap:6px;flex-wrap:wrap}
.gp .chips button{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:999px;border:0;background:var(--hover);color:var(--ink);font:inherit;font-size:12px;cursor:pointer;max-width:100%}
.gp .chips button span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gp .chips i{width:7px;height:7px;border-radius:50%;flex:none}
.gp .btn{height:28px;padding:0 12px;font-size:12px}.gp .btn.ghost{background:none;color:var(--ink2);padding:0 10px}
.gr{position:absolute;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;border:2px solid var(--green);pointer-events:none;z-index:1;animation:gr .8s ease-out forwards}
@keyframes gr{from{transform:scale(.4);opacity:.7}to{transform:scale(2.6);opacity:0}}
@media (max-width:900px){.gw{grid-template-columns:1fr}.gc{height:70vh}}`;

/**
 * The graph as the page's script reads it, embedded in the page and answered by `/graph/data`.
 * @param {{nodes:object[],edges:object[],counts:Record<string,number>}} graph The graph for this viewer.
 * @returns {{nodes:object[],edges:object[],counts:Record<string,number>,kinds:Record<string,string>}} Nodes, edges, counts and the label of each kind.
 */
export function graphPayload(graph){
 return {nodes:graph.nodes,edges:graph.edges,counts:graph.counts,kinds:Object.fromEntries(GRAPH_KINDS)};
}

/**
 * Page body.
 * @param {{base:string,graph:{nodes:object[],edges:object[],counts:Record<string,number>},spend:boolean,missing:string[]}} data The graph for this viewer, whether any node carries spend, and the sources that could not be read.
 * @returns {string} Page body.
 */
export function graphBody({base,graph,spend,missing}){
 const kinds=GRAPH_KINDS.filter(([kind])=>graph.counts[kind]>0);
 const chips=kinds.filter(([kind])=>kind!=='company').map(([kind,label])=>`<button type="button" class="gk" data-kind="${kind}" aria-pressed="true"><i data-dot="${kind}"></i>${escape(label)} ${number(graph.counts[kind])}</button>`).join('');
 // `<` in the JSON is escaped so no text in it can end the script element.
 const json=JSON.stringify(graphPayload(graph)).replace(/</g,'\\u003c');
 return `<style>${GRAPH_CSS}</style><div class="head"><h1>公司图</h1></div>
<div class="gh"><div class="gsbox"><input class="gs" type="search" placeholder="找人、组、剧、榜单" aria-label="搜索" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="graph-suggest" data-graph-search><ul class="gsl" id="graph-suggest" role="listbox" aria-label="搜索结果" data-graph-suggest hidden></ul></div>${chips}${spend?'<button type="button" class="gk" data-spend aria-pressed="false">按花费</button>':''}<button type="button" class="gk" data-motion aria-pressed="true">动效</button></div>
${missing.length?`<p class="note">这次没读到：${escape(missing.join('、'))}</p>`:''}
<div class="gw"><div class="card gc" data-graph data-base="${escape(base)}" role="application" aria-label="公司图。用上面的搜索框找人、组、剧和榜单，方向键选择、回车打开；也可以用鼠标点节点。"><div class="gz"><button type="button" data-zoom="in" aria-label="放大">+</button><button type="button" data-zoom="out" aria-label="缩小">−</button><button type="button" data-zoom="fit" aria-label="看全部">⤢</button></div>
<span class="gn" data-graph-count aria-live="polite">${number(graph.nodes.length)} 个点 · ${number(graph.edges.length)} 条线</span></div>
<div class="card gp" data-graph-panel aria-live="polite"><p class="note">点一个点看详情</p></div></div>
<script type="application/json" id="graph-data">${json}</script>
<script src="${escape(base+'/assets/vendor/graph-kit.js')}" defer></script><script src="${escape(base+'/assets/graph.js')}" defer></script>`;
}
