// 公司图 (pages/graph.mjs): draws the embedded graph with the vendored sigma.js and graphology (assets/vendor/graph-kit.js).
// Everything is drawn at once; search, the kind filter, zoom and a click that lights a node's neighbours keep it readable.
// The details panel names the node, its facts and its neighbours by edge, and opens the console page it comes from.
(()=>{
 'use strict';
 const kit=window.MuseGraphKit,box=document.querySelector('[data-graph]'),panel=document.querySelector('[data-graph-panel]'),source=document.getElementById('graph-data');
 if(!kit||!box||!panel||!source)return;
 const data=JSON.parse(source.textContent);
 const raw=name=>getComputedStyle(document.documentElement).getPropertyValue(name).trim();
 // The canvas takes solid colours only: a see-through theme colour is blended with the card it is drawn on.
 const rgba=text=>{const match=/rgba?\(([^)]+)\)/.exec(text);if(match){const [r,g,b,a=1]=match[1].split(',').map(Number);return [r,g,b,a];}
  const hex=/^#([0-9a-f]{6})$/i.exec(text);return hex?[0,2,4].map(at=>parseInt(hex[1].slice(at,at+2),16)).concat(1):null;};
 const css=name=>{const color=rgba(raw(name)),under=rgba(raw('--card'))??[255,255,255,1];if(!color)return raw(name);
  const [r,g,b,a]=color,mix=(top,bottom)=>Math.round(top*a+bottom*(1-a));return '#'+[mix(r,under[0]),mix(g,under[1]),mix(b,under[2])].map(v=>v.toString(16).padStart(2,'0')).join('');};
 // Colours per kind from the page's own palette, read again when the theme changes.
 const palette=()=>({company:css('--ink'),dept:css('--ink'),group:css('--ink2'),person:css('--ink2'),bot:css('--k-image'),drama:css('--accent'),
  project:css('--link'),role:css('--k-language'),work:css('--amber'),skill:css('--green'),page:css('--green'),late:css('--danger'),dim:css('--line2'),label:css('--ink'),edge:css('--line2')});
 let colors=palette();
 const graph=new kit.Graph({multi:true});
 for(const node of data.nodes)graph.addNode(node.id,{x:node.x,y:node.y,size:node.size,label:node.label,kind:node.kind,late:!!node.late,fen:node.fen,facts:node.facts,href:node.href,knowledgeHref:node.knowledgeHref,base:node.size});
 for(const edge of data.edges)if(graph.hasNode(edge.source)&&graph.hasNode(edge.target))graph.addEdge(edge.source,edge.target,{label:edge.label,size:0.6});
 const hidden=new Set(),state={selected:null,neighbours:new Set(),bySpend:false,query:''};
 const colorOf=attrs=>attrs.late?colors.late:colors[attrs.kind]??colors.person;
 const renderer=new kit.Sigma(graph,box,{renderEdgeLabels:true,labelRenderedSizeThreshold:9,labelDensity:0.3,labelGridCellSize:150,defaultEdgeColor:colors.edge,
  labelColor:{color:colors.label},edgeLabelColor:{color:colors.label},labelFont:getComputedStyle(document.body).fontFamily,labelSize:12,edgeLabelSize:10,minCameraRatio:0.05,maxCameraRatio:4,
  nodeReducer:(id,attrs)=>{
   const out={...attrs,color:colorOf(attrs)};
   if(hidden.has(attrs.kind)){out.hidden=true;return out;}
   if(attrs.kind==='company'||attrs.kind==='dept'||attrs.kind==='group')out.forceLabel=true;
   if(state.bySpend&&attrs.fen!==undefined)out.size=attrs.base+Math.min(18,Math.sqrt(attrs.fen/100)/4);
   if(state.selected){
    if(id===state.selected){out.highlighted=true;out.forceLabel=true;}
    else if(state.neighbours.has(id))out.forceLabel=true;
    else{out.color=colors.dim;out.label='';}
   }else if(state.query&&String(attrs.label).includes(state.query)){out.highlighted=true;out.forceLabel=true;}
   return out;
  },
  edgeReducer:(id,attrs)=>{
   const [source,target]=graph.extremities(id),out={...attrs,color:colors.edge,label:''};
   if(hidden.has(graph.getNodeAttribute(source,'kind'))||hidden.has(graph.getNodeAttribute(target,'kind'))){out.hidden=true;return out;}
   if(state.selected){if(source===state.selected||target===state.selected){out.label=attrs.label;out.forceLabel=true;out.color=colors.label;out.size=1;}else out.hidden=true;}
   return out;
  }});
 const camera=renderer.getCamera();
 const kindLabel=kind=>data.kinds[kind]??kind;
 const money=fen=>'¥'+(fen/100).toLocaleString('zh-CN',{maximumFractionDigits:fen>=1e6?0:2});
 const dot=kind=>{const i=document.createElement('i');i.style.background=colors[kind]??colors.person;return i;};
 const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
 function select(id,{move=false}={}){
  state.selected=id;state.neighbours=new Set(id?graph.neighbors(id):[]);
  renderer.refresh();
  if(!id){panel.replaceChildren(el('p','点一个点看详情','note'));return;}
  const attrs=graph.getNodeAttributes(id);
  if(move){const at=renderer.getNodeDisplayData(id);if(at)camera.animate({x:at.x,y:at.y,ratio:Math.min(camera.ratio,0.35)},{duration:400});}
  const title=el('h2');const mark=dot(attrs.late?'late':attrs.kind);title.append(mark,el('span',attrs.label));
  const facts=el('div',undefined,'kv');
  for(const [key,value] of [['类型',kindLabel(attrs.kind)],...(attrs.facts??[]),...attrs.fen!==undefined?[['本月花费',money(attrs.fen)]]:[]])facts.append(el('span',key),el('span',value));
  const groups=new Map();
  for(const edge of graph.edges(id)){
   const [source,target]=graph.extremities(edge),other=source===id?target:source,label=graph.getEdgeAttribute(edge,'label');
   // 属于 read from below is 下面: a group's people, a department's groups.
   const name=label==='属于'&&target===id?'下面':label;
   if(!groups.has(name))groups.set(name,new Set());groups.get(name).add(other);
  }
  const blocks=[...groups].map(([name,ids])=>{
   const block=el('div',undefined,'nb'),chips=el('div',undefined,'chips');
   block.append(el('b',name+' · '+ids.size));
   for(const other of [...ids].slice(0,40)){const button=el('button');button.type='button';button.append(dot(graph.getNodeAttribute(other,'late')?'late':graph.getNodeAttribute(other,'kind')),el('span',graph.getNodeAttribute(other,'label')));button.addEventListener('click',()=>select(other,{move:true}));chips.append(button);}
   if(ids.size>40)chips.append(el('span','还有 '+(ids.size-40)+' 个','note'));
   block.append(chips);return block;
  });
  const actions=el('div',undefined,'chips');
  if(attrs.knowledgeHref){const read=el('a','打开知识页','btn sm');read.href=attrs.knowledgeHref;actions.append(read);}
  if(attrs.href){const open=el('a','打开','btn ghost sm');open.href=attrs.href;actions.append(open);}
  const clear=el('button','收起','btn ghost sm');clear.type='button';clear.addEventListener('click',()=>select(null));actions.append(clear);
  panel.replaceChildren(title,facts,...blocks,actions);
 }
 renderer.on('clickNode',({node})=>select(node));
 renderer.on('clickStage',()=>select(null));
 renderer.on('enterNode',()=>{box.style.cursor='pointer';});
 renderer.on('leaveNode',()=>{box.style.cursor='';});
 // Search: matching nodes are lit while typing; a list under the box takes arrow keys and Enter, so the graph is usable
 // without a pointer (nodes are drawn on a canvas and cannot take focus).
 const search=document.querySelector('[data-graph-search]'),suggest=document.querySelector('[data-graph-suggest]');
 let picked=-1,suggestionIds=[];
 const matchesOf=query=>{const out=[];graph.forEachNode((id,attrs)=>{if(out.length<8&&!hidden.has(attrs.kind)&&String(attrs.label).includes(query))out.push([id,attrs]);});return out;};
 const closeSuggest=()=>{
  if(!suggest||!search)return;
  suggest.hidden=true;suggest.replaceChildren();search.setAttribute('aria-expanded','false');search.removeAttribute('aria-activedescendant');picked=-1;suggestionIds=[];
 };
 const pickAt=index=>{
  const buttons=[...(suggest?.querySelectorAll('button')??[])];
  buttons.forEach((button,at)=>button.setAttribute('aria-selected',String(at===index)));
  picked=buttons[index]?index:-1;
  if(picked>=0)search?.setAttribute('aria-activedescendant',buttons[picked].id);else search?.removeAttribute('aria-activedescendant');
 };
 const showSuggest=()=>{
  const query=search?.value.trim()??'';
  if(!suggest||!search||!query){closeSuggest();return;}
  const found=matchesOf(query);
  suggestionIds=found.map(([id])=>id);
  suggest.replaceChildren(...found.map(([id,attrs],index)=>{
   const item=document.createElement('li'),button=document.createElement('button');
   button.type='button';button.id='graph-suggest-'+index;button.setAttribute('role','option');button.setAttribute('aria-selected','false');
   const mark=document.createElement('i');mark.style.background=attrs.late?colors.late:colors[attrs.kind]??colors.person;
   const name=document.createElement('span');name.textContent=attrs.label;
   const kind=document.createElement('span');kind.className='k';kind.textContent=kindLabel(attrs.kind);
   button.append(mark,name,kind);
   button.addEventListener('mousedown',event=>{event.preventDefault();select(id,{move:true});closeSuggest();});
   item.append(button);return item;
  }));
  suggest.hidden=!found.length;
  search.setAttribute('aria-expanded',String(found.length>0));
  pickAt(found.length?0:-1);
 };
 search?.addEventListener('input',()=>{state.query=search.value.trim();renderer.refresh();});
 search?.addEventListener('input',showSuggest);
 search?.addEventListener('blur',()=>setTimeout(closeSuggest,120));
 search?.addEventListener('keydown',event=>{
  const buttons=[...(suggest?.querySelectorAll('button')??[])];
  if(event.key==='Escape'){closeSuggest();return;}
  if(event.key==='ArrowDown'&&buttons.length){event.preventDefault();pickAt((picked+1)%buttons.length);return;}
  if(event.key==='ArrowUp'&&buttons.length){event.preventDefault();pickAt((picked-1+buttons.length)%buttons.length);return;}
  if(event.key!=='Enter')return;event.preventDefault();
  if(buttons.length){const id=suggestionIds[picked>=0?picked:0];if(id)select(id,{move:true});closeSuggest();return;}
  const query=search.value.trim();if(!query)return;
  const found=graph.findNode((id,attrs)=>!hidden.has(attrs.kind)&&String(attrs.label).includes(query));
  if(found)select(found,{move:true});
 });
 for(const button of document.querySelectorAll('[data-kind]')){
  button.querySelector('[data-dot]')?.style.setProperty('background',colors[button.dataset.kind]??colors.person);
  button.addEventListener('click',()=>{
   const kind=button.dataset.kind,on=button.getAttribute('aria-pressed')==='true';
   button.setAttribute('aria-pressed',String(!on));if(on)hidden.add(kind);else hidden.delete(kind);
   if(state.selected&&hidden.has(graph.getNodeAttribute(state.selected,'kind')))select(null);else renderer.refresh();
  });
 }
 const spend=document.querySelector('[data-spend]');
 spend?.addEventListener('click',()=>{state.bySpend=!state.bySpend;spend.setAttribute('aria-pressed',String(state.bySpend));renderer.refresh();});
 for(const button of document.querySelectorAll('[data-zoom]'))button.addEventListener('click',()=>{
  const zoom=button.dataset.zoom;
  if(zoom==='in')camera.animatedZoom({duration:200});else if(zoom==='out')camera.animatedUnzoom({duration:200});else camera.animatedReset({duration:300});
 });
 // ?focus=<node id> (a chat card's board=graph) opens on that node: drama:<script>, person:<account>, group:lead:<account>, …
 const focus=new URLSearchParams(location.search).get('focus');
 if(focus&&graph.hasNode(focus))requestAnimationFrame(()=>select(focus,{move:true}));
 // The theme can change while the page is open.
 window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change',()=>{colors=palette();renderer.setSetting('labelColor',{color:colors.label});renderer.setSetting('edgeLabelColor',{color:colors.label});renderer.refresh();});
})();
