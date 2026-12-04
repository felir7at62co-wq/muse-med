// 公司图 (pages/graph.mjs): draws the embedded graph with the vendored sigma.js and graphology (assets/vendor/graph-kit.js).
// Everything is drawn at once; search, the kind filter, zoom and a click that lights a node's neighbours keep it readable.
// The details panel names the node, its facts and its neighbours by edge, and opens the console page it comes from.
// A node can be dragged and its neighbours follow; when the knowledge pages change, the page reads its graph again and
// new nodes grow in (see "Motion" below).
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
  project:css('--link'),role:css('--k-language'),work:css('--amber'),skill:css('--green'),page:css('--green'),late:css('--danger'),dim:css('--line2'),label:css('--ink'),edge:css('--line2'),card:css('--card')});
 let colors=palette();
 // Blend two solid colours (#rrggbb), t=1 being all `to`; a node or edge fading in starts as the card it is drawn on.
 const mix=(from,to,t)=>{const a=/^#([0-9a-f]{6})$/i.exec(from),b=/^#([0-9a-f]{6})$/i.exec(to);if(!a||!b)return from;
  const channel=(hex,at)=>parseInt(hex.slice(at,at+2),16);
  return '#'+[0,2,4].map(at=>Math.round(channel(a[1],at)*(1-t)+channel(b[1],at)*t).toString(16).padStart(2,'0')).join('');};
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
   if(attrs.grow!==undefined)out.size=Math.max(0.1,out.size*attrs.grow);
   if(attrs.fade!==undefined)out.color=mix(out.color,colors.card,attrs.fade);
   return out;
  },
  edgeReducer:(id,attrs)=>{
   const [source,target]=graph.extremities(id),out={...attrs,color:colors.edge,label:''};
   if(hidden.has(graph.getNodeAttribute(source,'kind'))||hidden.has(graph.getNodeAttribute(target,'kind'))){out.hidden=true;return out;}
   if(state.selected){if(source===state.selected||target===state.selected){out.label=attrs.label;out.forceLabel=true;out.color=colors.label;out.size=1;}else out.hidden=true;}
   if(attrs.fade!==undefined)out.color=mix(out.color,colors.card,attrs.fade);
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
 // A press that dragged a node is not a click on it or on the empty stage.
 let dragged=false;
 renderer.on('clickNode',({node})=>{if(dragged){dragged=false;return;}select(node);});
 renderer.on('clickStage',()=>{if(dragged){dragged=false;return;}select(null);});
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
 // ---- Motion ----
 // 动效 (remembered by this browser) decides whether changes move at all; with it on, the system's reduced-motion
 // setting turns growing and travelling into a short fade, and a hidden tab changes at once.
 const motionButton=document.querySelector('[data-motion]'),MOTION_KEY='muse.graph.motion';
 let motionOn=true;
 try{motionOn=localStorage.getItem(MOTION_KEY)!=='off';}catch(_error){/* storage refused (private window): 动效 stays on */}
 motionButton?.setAttribute('aria-pressed',String(motionOn));
 motionButton?.addEventListener('click',()=>{
  motionOn=!motionOn;motionButton.setAttribute('aria-pressed',String(motionOn));
  try{localStorage.setItem(MOTION_KEY,motionOn?'on':'off');}catch(_error){/* storage refused: the choice lasts for this page */}
 });
 const styleNow=()=>!motionOn||document.hidden?'none':window.matchMedia('(prefers-reduced-motion: reduce)').matches?'fade':'grow';
 // Running tweens by key; each step sets graph attributes and sigma redraws.
 const tweens=new Map();let frame=0;
 function tick(at){
  frame=0;
  for(const [key,item] of tweens){const t=Math.max(0,Math.min(1,(at-item.start)/item.ms));item.step(t);if(t>=1){tweens.delete(key);item.done?.();}}
  if(tweens.size)frame=requestAnimationFrame(tick);
 }
 const tween=(key,ms,step,done)=>{tweens.get(key)?.done?.();tweens.set(key,{start:performance.now(),ms,step,done});if(!frame)frame=requestAnimationFrame(tick);};
 const easeOutBack=t=>{const c1=1.70158,c3=c1+1;return 1+c3*(t-1)**3+c1*(t-1)**2;};

 // Dragging a node: its neighbours follow on a spring, a well-linked one (a group, a department) less, so the picture
 // bends where it is pulled. Positions last until the page is loaded again.
 let drag=null;
 const follow=new Map();
 const settle=()=>{for(const [id,target] of follow)if(graph.hasNode(id))graph.mergeNodeAttributes(id,target);follow.clear();};
 // Each frame a following node closes a fifth of the way to its target, which leaves nothing visible after 0.6 s.
 const spring=()=>tween('follow',600,()=>{for(const [id,target] of follow)if(graph.hasNode(id)){const at=graph.getNodeAttributes(id);graph.mergeNodeAttributes(id,{x:at.x+(target.x-at.x)*0.2,y:at.y+(target.y-at.y)*0.2});}},settle);
 renderer.on('downNode',({node})=>{
  drag={id:node,moved:false};dragged=false;
  // A fixed frame keeps the camera from refitting the whole graph while a node moves.
  if(!renderer.getCustomBBox())renderer.setCustomBBox(renderer.getBBox());
 });
 renderer.on('moveBody',({event})=>{
  if(!drag)return;
  const to=renderer.viewportToGraph(event),from=graph.getNodeAttributes(drag.id),dx=to.x-from.x,dy=to.y-from.y,smooth=styleNow()==='grow';
  drag.moved=true;graph.mergeNodeAttributes(drag.id,{x:to.x,y:to.y});
  for(const other of graph.neighbors(drag.id)){
   const pull=0.35/Math.max(1,graph.degree(other)/4),at=follow.get(other)??graph.getNodeAttributes(other),target={x:at.x+dx*pull,y:at.y+dy*pull};
   if(smooth)follow.set(other,target);else graph.mergeNodeAttributes(other,target);
  }
  if(follow.size&&!tweens.has('follow'))spring();
  event.preventSigmaDefault();event.original.preventDefault();event.original.stopPropagation();
 });
 const release=()=>{if(drag){dragged=drag.moved;drag=null;}};
 renderer.on('upNode',release);renderer.on('upStage',release);

 // New knowledge. The push (`/live`, topic knowledge) names nothing; the page waits at least 2 seconds so a burst of
 // writes is one redraw, then reads its graph again with the viewer's own sign-in (`/graph/data`: the same graph,
 // under the same rights, as the page itself). Nodes that arrived grow in beside a neighbour already drawn with one
 // ripple, new lines fade in, nodes that left fade out, and nothing already drawn moves.
 const base=box.dataset.base,count=document.querySelector('[data-graph-count]');
 const countText=()=>graph.order.toLocaleString('zh-CN')+' 个点 · '+graph.size.toLocaleString('zh-CN')+' 条线';
 let redrawTimer=0,reading=false,again=false,noteTimer=0,note='';
 const showCount=()=>{if(count)count.textContent=countText()+note;};
 const later=()=>{clearTimeout(redrawTimer);redrawTimer=setTimeout(redraw,2500);};
 async function redraw(){
  if(reading){again=true;return;}
  reading=true;let next=null;
  try{next=await fetch(base+'/graph/data',{credentials:'same-origin',headers:{accept:'application/json'}}).then(response=>response.ok?response.json():null);}
  catch(_error){/* offline or signed out: the graph stays as drawn until the next push */}
  reading=false;
  if(next&&Array.isArray(next.nodes)&&Array.isArray(next.edges))apply(next);
  if(again){again=false;later();}
 }
 function ripple(id){
  const attrs=graph.getNodeAttributes(id);if(hidden.has(attrs.kind))return;
  const at=renderer.graphToViewport({x:attrs.x,y:attrs.y}),ring=el('span',undefined,'gr');
  ring.style.left=at.x+'px';ring.style.top=at.y+'px';ring.style.borderColor=colorOf(attrs);
  ring.addEventListener('animationend',()=>ring.remove(),{once:true});box.append(ring);
 }
 function apply(next){
  const style=styleNow(),server=new Map(next.nodes.map(node=>[node.id,node])),arrived=[],leaving=[],fresh=[];
  const edgeKey=(source,target,label)=>source+'\n'+target+'\n'+label;
  for(const node of next.nodes){
   const attrs={label:node.label,kind:node.kind,late:!!node.late,fen:node.fen,facts:node.facts,href:node.href,knowledgeHref:node.knowledgeHref,base:node.size,size:node.size};
   if(graph.hasNode(node.id)){graph.mergeNodeAttributes(node.id,attrs);continue;}
   // Beside a neighbour already drawn, as far from it as the server's layout puts them apart; alone, where the server puts it.
   const near=next.edges.map(edge=>edge.source===node.id?edge.target:edge.target===node.id?edge.source:null).find(id=>id!==null&&graph.hasNode(id)&&server.has(id));
   const from=near===undefined?null:server.get(near),at=near===undefined?null:graph.getNodeAttributes(near);
   graph.addNode(node.id,{...attrs,x:at?at.x+node.x-from.x:node.x,y:at?at.y+node.y-from.y:node.y,...style==='none'?{}:{fade:1},...style==='grow'?{grow:0}:{}});
   arrived.push(node.id);
  }
  graph.forEachNode(id=>{if(!server.has(id))leaving.push(id);});
  const wanted=new Map(next.edges.filter(edge=>server.has(edge.source)&&server.has(edge.target)).map(edge=>[edgeKey(edge.source,edge.target,edge.label),edge]));
  const stale=[];
  graph.forEachEdge((id,attrs,source,target)=>{const key=edgeKey(source,target,attrs.label);if(wanted.has(key))wanted.delete(key);else if(server.has(source)&&server.has(target))stale.push(id);});
  for(const id of stale)graph.dropEdge(id);
  for(const edge of wanted.values())fresh.push(graph.addEdge(edge.source,edge.target,{label:edge.label,size:0.6,...style==='none'?{}:{fade:1}}));
  if(state.selected&&leaving.includes(state.selected))select(null);
  const gone=()=>{for(const id of leaving)if(graph.hasNode(id))graph.dropNode(id);showCount();};
  if(style==='none'){gone();}
  else{
   const ms=style==='grow'?800:150,stamp=performance.now();
   if(style==='grow')for(const id of arrived.slice(0,12))ripple(id);
   tween('arrive:'+stamp,ms,t=>{
    const size=style==='grow'?easeOutBack(t):1,shade=1-Math.min(1,style==='grow'?t*2:t);
    for(const id of arrived)if(graph.hasNode(id))graph.mergeNodeAttributes(id,{grow:size,fade:shade});
    for(const id of fresh)if(graph.hasEdge(id))graph.setEdgeAttribute(id,'fade',shade);
    for(const id of leaving)if(graph.hasNode(id))graph.setNodeAttribute(id,'fade',1-shade);
   },()=>{
    for(const id of arrived)if(graph.hasNode(id)){graph.removeNodeAttribute(id,'grow');graph.removeNodeAttribute(id,'fade');}
    for(const id of fresh)if(graph.hasEdge(id))graph.removeEdgeAttribute(id,'fade');
    gone();
   });
  }
  if(state.selected)select(state.selected);
  for(const button of document.querySelectorAll('[data-kind]')){
   const kind=button.dataset.kind,text=[...button.childNodes].find(node=>node.nodeType===3);
   if(text&&Number.isFinite(next.counts?.[kind]))text.nodeValue=kindLabel(kind)+' '+next.counts[kind].toLocaleString('zh-CN');
  }
  // The count says how many arrived for 8 seconds; it is read out to screen readers (aria-live).
  note=arrived.length?' · 新进来 '+arrived.length+' 个':'';showCount();
  clearTimeout(noteTimer);noteTimer=setTimeout(()=>{note='';showCount();},8000);
 }
 if(base!==undefined&&window.EventSource&&window.fetch){
  const stream=new EventSource(base+'/live?topics=knowledge');
  stream.addEventListener('change',event=>{
   let item=null;
   try{item=JSON.parse(event.data);}catch(_error){/* not an event this page reads */}
   if(item?.topic==='knowledge')later();
  });
  addEventListener('pagehide',()=>stream.close());
 }
 // The theme can change while the page is open.
 window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change',()=>{colors=palette();renderer.setSetting('labelColor',{color:colors.label});renderer.setSetting('edgeLabelColor',{color:colors.label});renderer.refresh();});
})();
