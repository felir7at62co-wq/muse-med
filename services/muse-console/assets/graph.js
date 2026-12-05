// 公司图 (pages/graph.mjs): draws the embedded graph on one 2D canvas with no drawing library and no WebGL, so it draws in
// any browser that has a canvas and loads nothing from outside the console. The look and feel are the sample the owner
// approved on 12-04: a small force simulation places the nodes; knowledge pages are dots in their folder's colour and
// records are rings in their kind's; dragging one pulls its neighbours along; a click opens it in the side panel; the
// legend lights one kind of record or one folder of pages; search, zoom and 看全图 move the camera, which follows the layout until
// the viewer pans or zooms. 按谁看 reads the graph again as another role (`/graph/data?as=`) and fades the difference in
// and out; new knowledge (`/live`, topic knowledge) reads it again for the same role and grows in what arrived with a
// ripple. The server decides what each graph holds; this script draws what it receives and nothing else.
(()=>{
 'use strict';
 const $=selector=>document.querySelector(selector);
 const box=$('[data-graph]'),stage=$('[data-graph-canvas]'),source=document.getElementById('graph-data');
 if(!box||!stage||!source)return;
 const cv=document.createElement('canvas'),ctx=cv.getContext('2d');
 if(!ctx){const fail=stage.querySelector('.gfail');if(fail)fail.textContent='这个浏览器画不了图（不支持 canvas）。';return;}
 let data=JSON.parse(source.textContent);
 const esc=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const clamp=x=>x<0?0:x>1?1:x;
 const back=t=>{const a=1.70158,b=a+1;return 1+b*(t-1)**3+a*(t-1)**2;};
 const now=()=>performance.now();
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 const narrow=()=>matchMedia('(max-width: 1000px)').matches;
 const kindLabel=kind=>data.kinds?.[kind]??kind;
 const money=fen=>'¥'+(fen/100).toLocaleString('zh-CN',{maximumFractionDigits:fen>=1e6?0:2});
 const hhmm=()=>{const d=new Date();return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');};

 // ---- Colours ----
 // A record is drawn as a ring in its kind's token (pages/graph.mjs KIND_COLORS), overdue work in --danger; a knowledge
 // page as a dot in its folder's token (graph.mjs PAGE_FOLDERS, sent as `folders`).
 const VAR={company:'--ink',dept:'--ink',group:'--ink2',person:'--ink2',bot:'--k-image',drama:'--accent',project:'--link',role:'--k-language',work:'--amber',skill:'--green',page:'--green',late:'--danger'};
 const folderOf=key=>data.folders?.find(f=>f.key===key);
 const varOf=n=>n.late?VAR.late:n.kind==='page'?folderOf(n.folder)?.color??VAR.page:VAR[n.kind]??'--ink';
 const isRing=n=>n.kind!=='page';
 const mark=(token,ring)=>`<i class="gd${ring?' o':''}" style="color:var(${token})"></i>`;
 const dot=n=>mark(varOf(n),isRing(n));
 // The canvas takes solid colours, so see-through tokens are blended over the card they are drawn on.
 const raw=name=>getComputedStyle(document.documentElement).getPropertyValue(name).trim();
 const rgba=text=>{const m=/rgba?\(([^)]+)\)/.exec(text);if(m){const [r,g,b,a=1]=m[1].split(',').map(Number);return [r,g,b,a];}
  let h=/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);if(!h)return null;h=h[1].length===3?h[1].replace(/./g,'$&$&'):h[1];return [0,2,4].map(i=>parseInt(h.slice(i,i+2),16)).concat(1);};
 const hex=a=>'#'+a.map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');
 const css=name=>{const c=rgba(raw(name)),u=rgba(raw('--card'))||[255,255,255,1];if(!c)return '#888888';return hex([0,1,2].map(i=>c[i]*c[3]+u[i]*(1-c[3])));};
 const mix=(from,to,k)=>{const a=rgba(from),b=rgba(to);if(!a||!b)return from;return hex([0,1,2].map(i=>a[i]*(1-k)+b[i]*k));};
 const palette=()=>{const card=css('--card'),ink=css('--ink');
  return {token:new Map(),card,ink,line:css('--line2'),dim:mix(card,ink,.13),edge:mix(card,ink,.22),edgeDir:mix(card,ink,.11),edgeHot:mix(card,ink,.55),edgeDim:mix(card,ink,.06)};};
 let C=palette();
 const colorOf=n=>{const v=varOf(n);let c=C.token.get(v);if(!c){c=css(v);C.token.set(v,c);}return c;};

 // ---- The drawn graph ----
 // N nodes, E edges by source, target and label, adj neighbours (with how many edges join them), inc each node's edges,
 // P positions; P keeps the place of a node that left, so a node that comes back returns where it was.
 const N=new Map(),E=new Map(),adj=new Map(),inc=new Map(),P=new Map();
 const LINKS=new Set(['链到','讲到']);
 const edgeKey=(s,t,label)=>s+'\n'+t+'\n'+label;
 const addNode=(id,attrs)=>{N.set(id,attrs);adj.set(id,new Map());inc.set(id,new Set());};
 const join=(a,b,d)=>{const m=adj.get(a);if(!m)return;const c=(m.get(b)??0)+d;if(c>0)m.set(b,c);else m.delete(b);};
 const addEdge=(s,t,label,extra)=>{const key=edgeKey(s,t,label);E.set(key,{s,t,label,kind:LINKS.has(label)?'link':'dir',...extra});inc.get(s).add(key);inc.get(t).add(key);join(s,t,1);join(t,s,1);return key;};
 const dropEdge=key=>{const e=E.get(key);if(!e)return;E.delete(key);inc.get(e.s)?.delete(key);inc.get(e.t)?.delete(key);join(e.s,e.t,-1);join(e.t,e.s,-1);};
 const dropNode=id=>{for(const key of [...(inc.get(id)??[])])dropEdge(key);adj.delete(id);inc.delete(id);N.delete(id);};
 const degree=id=>adj.get(id)?.size??0;
 const neighbours=id=>new Set(adj.get(id)?.keys()??[]);
 const attrsOf=node=>({kind:node.kind,label:node.label,size:node.size,late:!!node.late,fen:node.fen,facts:node.facts??[],href:node.href??null,knowledgeHref:node.knowledgeHref??null,
  folder:node.folder??null,dir:node.dir??'',author:node.author??null,updated:node.updated??null});

 // ---- Layout ----
 // A small force simulation: lines pull, nodes push apart within CELL of each other (found through a grid, so a large
 // graph stays fast), and a weak pull to the middle that is stronger across the box's short side, so the layout takes
 // the box's shape. The server's ring layout, scaled by SCALE, is where it starts.
 let seed=11;const rnd=()=>(seed=seed*16807%2147483647)/2147483647;
 const SCALE=.2,AMIN=.004,REP=900,GRAV=.01,DECAY=.6,CELL=300,REACH=CELL*CELL;
 const measure=()=>{const w=box.clientWidth,h=box.clientHeight;return w&&h?Math.min(1.8,Math.max(.6,w/h)):1;};
 let alpha=0,asp=measure();
 function tick(){
  const ps=[];for(const id of N.keys())ps.push(P.get(id));
  const n=ps.length,grid=new Map(),cells=new Int32Array(n*2);
  for(let i=0;i<n;i++){const cx=Math.floor(ps[i].x/CELL),cy=Math.floor(ps[i].y/CELL),key=cx*100003+cy;cells[i*2]=cx;cells[i*2+1]=cy;const list=grid.get(key);if(list)list.push(i);else grid.set(key,[i]);}
  for(let i=0;i<n;i++){const a=ps[i],cx=cells[i*2],cy=cells[i*2+1];
   for(let gx=cx-1;gx<=cx+1;gx++)for(let gy=cy-1;gy<=cy+1;gy++){const list=grid.get(gx*100003+gy);if(!list)continue;
    for(const j of list){if(j<=i)continue;const b=ps[j];let dx=b.x-a.x,dy=b.y-a.y,d2=dx*dx+dy*dy;if(d2>REACH)continue;if(d2<1){dx=rnd()-.5;dy=rnd()-.5;d2=1;}
     const d=Math.sqrt(d2),f=REP*alpha/d2,fx=dx/d*f,fy=dy/d*f;a.vx-=fx;a.vy-=fy;b.vx+=fx;b.vy+=fy;}}}
  for(const e of E.values()){const a=P.get(e.s),b=P.get(e.t),dx=b.x-a.x,dy=b.y-a.y,d=Math.sqrt(dx*dx+dy*dy)||1,L=e.kind==='link'?46:36;
   const k=(e.kind==='link'?.07:.05)*alpha*(d-L)/d,ds=degree(e.s),dt=degree(e.t),bias=ds/(ds+dt||1);
   b.vx-=dx*k*bias;b.vy-=dy*k*bias;a.vx+=dx*k*(1-bias);a.vy+=dy*k*(1-bias);}
  for(const p of ps){p.vx=(p.vx-p.x*GRAV/asp*alpha)*DECAY;p.vy=(p.vy-p.y*GRAV*asp*alpha)*DECAY;if(p.fx!==undefined){p.x=p.fx;p.y=p.fy;p.vx=p.vy=0;}else{p.x+=p.vx;p.y+=p.vy;}}
  alpha-=alpha*.0228;
 }

 // ---- Motion ----
 // 动效 (remembered by this browser) decides whether anything moves by itself; with it off, or with the system's reduced
 // motion, the layout settles at once and arrivals fade or simply appear. A drag still moves what it pulls.
 const motionButton=$('[data-motion]'),MOTION_KEY='muse.graph.motion';
 let motionOn=true;
 try{motionOn=localStorage.getItem(MOTION_KEY)!=='off';}catch(_error){/* storage refused (private window): 动效 stays on */}
 motionButton?.setAttribute('aria-pressed',String(motionOn));
 motionButton?.addEventListener('click',()=>{
  motionOn=!motionOn;motionButton.setAttribute('aria-pressed',String(motionOn));
  try{localStorage.setItem(MOTION_KEY,motionOn?'on':'off');}catch(_error){/* storage refused: the choice lasts for this page */}
 });
 const still=()=>!motionOn||reduced.matches;
 const styleNow=()=>!motionOn||document.hidden?'none':reduced.matches?'fade':'grow';
 // Frames run the simulation, short animations and drawing, and stop when nothing changes.
 const tweens=new Map();let raf=0,tw=0,dirty=false,refit=false;
 const kick=()=>{if(!raf)raf=requestAnimationFrame(frame);};
 const need=()=>{dirty=true;kick();};
 const tween=(name,ms,step,done)=>{tweens.set(name,{t0:now(),ms,step,done});kick();};
 const moving=()=>alpha>AMIN&&(!still()||drag!==null);
 function frame(){raf=0;const t=now();let live=tweens.size>0;
  if(moving()){tick();live=true;follow();if(alpha<=AMIN&&refit)fitNow();}
  for(const [k,w] of [...tweens]){const u=clamp((t-w.t0)/w.ms);w.step(u);if(u>=1){tweens.delete(k);if(w.done)w.done();}}
  if(live||dirty)draw();
  if(moving()||tweens.size)kick();}
 // Settling at once stops after 400 steps or half a second, whichever comes first.
 const settle=()=>{const stop=now()+500;for(let i=0;i<400&&alpha>AMIN&&now()<stop;i++)tick();alpha=0;};
 const heat=a=>{alpha=Math.max(alpha,a);if(still()&&drag===null){settle();if(refit||!userCam)fitNow(false);need();}else kick();};

 // ---- Camera ----
 // World units to CSS pixels. 看全图 fits every node in the box; while the layout moves the camera glides along, until
 // the viewer pans or zooms.
 const cam={x:0,y:0,z:1},view={w:0,h:0};let baseZ=1,userCam=false;
 const toScreen=(x,y)=>({x:(x-cam.x)*cam.z+view.w/2,y:(y-cam.y)*cam.z+view.h/2});
 const toWorld=(x,y)=>({x:(x-view.w/2)/cam.z+cam.x,y:(y-view.h/2)/cam.z+cam.y});
 const clampZ=z=>Math.min(baseZ*8,Math.max(baseZ*.25,z));
 const fitCam=()=>{let x0=1e9,x1=-1e9,y0=1e9,y1=-1e9;for(const [k,n] of N){if(n.leaving)continue;const p=P.get(k);x0=Math.min(x0,p.x);x1=Math.max(x1,p.x);y0=Math.min(y0,p.y);y1=Math.max(y1,p.y);}
  if(x0>x1)return {x:0,y:0,z:1};const z=Math.max(.02,Math.min((view.w-90)/Math.max(x1-x0,1),(view.h-100)/Math.max(y1-y0,1)));return {x:(x0+x1)/2+18/z,y:(y0+y1)/2+20/z,z};};
 const moveCam=(t,animate)=>{if(!animate||still()){Object.assign(cam,t);need();return;}const f={...cam};
  tween('cam',350,u=>{const k=1-(1-u)**3;cam.x=f.x+(t.x-f.x)*k;cam.y=f.y+(t.y-f.y)*k;cam.z=f.z*(t.z/f.z)**k;});};
 function fitNow(animate=true){refit=false;userCam=false;const t=fitCam();baseZ=t.z;moveCam(t,animate);}
 function follow(){if(userCam||drag||tweens.has('cam'))return;const t=fitCam(),k=.08;cam.x+=(t.x-cam.x)*k;cam.y+=(t.y-cam.y)*k;cam.z*=(t.z/cam.z)**k;baseZ*=(t.z/baseZ)**k;}
 // `lit` is the legend entry lit: {attr:'kind',key} for records of a kind, {attr:'folder',key} for pages in a folder group.
 const S={sel:null,nb:new Set(),local:false,lit:null,bySpend:false,as:null,shown:null};
 const lit=n=>S.lit.attr==='kind'?n.kind===S.lit.key:n.kind==='page'&&n.folder===S.lit.key;
 // `size` is the radius graph.mjs gives each node at the zoom that fits the graph; a name is written from 5.5.
 const baseR=n=>n.size+(S.bySpend&&n.fen!==undefined?Math.min(10,Math.sqrt(n.fen/100)/6):0);
 // A graph of more than 150 nodes draws its dots smaller, down to 0.45 of their size, so a large company stays readable.
 let dense=1;
 const rad=n=>baseR(n)*dense*Math.min(2.2,Math.max(.6,Math.sqrt(cam.z/baseZ)))*(n.grow??1);

 // ---- Drawing ----
 const FONT='500 12px '+getComputedStyle(document.body).fontFamily;
 let hover=null,drag=null;
 const nodeStyle=n=>{const id=n.id;let c=colorOf(n),label=n.leaving?'':n.label,force=false,hi=false,z=1;
  if(S.sel){if(id===S.sel){hi=force=true;z=3;}else if(S.nb.has(id)){force=true;z=2;}else if(S.local)return null;else{c=C.dim;label='';z=0;}}
  else if(S.lit){if(lit(n))z=2;else{c=C.dim;label='';z=0;}}
  else if(n.fresh){hi=force=true;z=3;}
  if(!n.leaving&&((drag&&drag.id===id)||hover===id)){hi=force=true;z=3;label=n.label;}
  if(n.fade)c=mix(c,C.card,n.fade);
  return {c,label,force,hi,z,fade:n.fade||0};};
 const edgeStyle=e=>{let c=e.kind==='link'?C.edge:C.edgeDir,w=e.kind==='link'?1:.7,z=1;const {s,t}=e;
  if(S.sel){if(s===S.sel||t===S.sel){c=C.edgeHot;w=1.6;z=2;}else if(S.local&&!(S.nb.has(s)&&S.nb.has(t)))return null;else if(!S.local){c=C.edgeDim;z=0;}}
  else if(S.lit&&!lit(N.get(s))&&!lit(N.get(t))){c=C.edgeDim;z=0;}
  const f=Math.max(e.fade||0,N.get(s).fade||0,N.get(t).fade||0);if(f)c=mix(c,C.card,f);return {c,w,z};};
 const overlap=(a,b)=>a[0]<b[0]+b[2]&&b[0]<a[0]+a[2]&&a[1]<b[1]+b[3]&&b[1]<a[1]+a[3];
 const rounded=(x,y,w,h,r)=>{ctx.beginPath();if(ctx.roundRect)ctx.roundRect(x,y,w,h,r);else ctx.rect(x,y,w,h);};
 const onScreen=(s,r,right)=>s.x>=-r-right&&s.x<=view.w+r&&s.y>=-r-12&&s.y<=view.h+r+12;
 function draw(){dirty=false;ctx.clearRect(0,0,view.w,view.h);
  // Lines of one look are stroked as one path, lowest layer first.
  const groups=new Map();
  for(const e of E.values()){const st=edgeStyle(e);if(!st)continue;const key=st.z+'|'+st.c+'|'+st.w,g=groups.get(key);if(g)g.list.push(e);else groups.set(key,{st,list:[e]});}
  ctx.lineCap='round';
  for(const g of [...groups.values()].sort((a,b)=>a.st.z-b.st.z)){ctx.strokeStyle=g.st.c;ctx.lineWidth=g.st.w;ctx.beginPath();
   for(const e of g.list){const a=P.get(e.s),b=P.get(e.t),A=toScreen(a.x,a.y),B=toScreen(b.x,b.y);ctx.moveTo(A.x,A.y);ctx.lineTo(B.x,B.y);}ctx.stroke();}
  const dots=[];for(const n of N.values()){const st=nodeStyle(n);if(!st)continue;const p=P.get(n.id),s=toScreen(p.x,p.y),r=rad(n);if(onScreen(s,r,0))dots.push({n,st,s,r});}
  dots.sort((a,b)=>a.st.z-b.st.z);
  // A page is a filled dot; a record is a ring filled with the card, its line about a third of its radius (1.5 to 3 px).
  for(const d of dots){const r=Math.max(.4,d.r);ctx.beginPath();ctx.arc(d.s.x,d.s.y,r,0,Math.PI*2);
   if(isRing(d.n)){const w=Math.max(1.5,Math.min(3,r*.32));ctx.fillStyle=C.card;ctx.fill();ctx.beginPath();ctx.arc(d.s.x,d.s.y,Math.max(.4,r-w/2),0,Math.PI*2);ctx.lineWidth=w;ctx.strokeStyle=d.st.c;ctx.stroke();
    if(d.st.hi){ctx.beginPath();ctx.arc(d.s.x,d.s.y,r+1,0,Math.PI*2);ctx.lineWidth=2;ctx.strokeStyle=C.card;ctx.stroke();}}
   else{ctx.fillStyle=d.st.c;ctx.fill();if(d.st.hi){ctx.lineWidth=2;ctx.strokeStyle=C.card;ctx.stroke();}}}
  // Labels: the selected, hovered or dragged node's first, then its neighbours', then bigger dots. Each goes right of its
  // dot, or left when the right side would run past an edge, under the zoom buttons or the count, or over a label already
  // placed. A label blocked on both sides is left out, except the selected, hovered or dragged one, which is always drawn.
  ctx.font=FONT;ctx.textBaseline='middle';ctx.lineJoin='round';
  const placed=[],plain=[],boxed=[],off=rect=>rect[0]<0||rect[0]+rect[2]>view.w||controls.some(o=>overlap(o,rect));
  const free=rect=>!off(rect)&&!placed.some(o=>overlap(o,rect));
  for(const d of dots.filter(d=>d.st.label&&(d.st.force||d.r>=5.5)).sort((a,b)=>(b.st.force-a.st.force)||(b.st.hi-a.st.hi)||(b.r-a.r))){
   const w=ctx.measureText(d.st.label).width,at=x=>d.st.hi?[x-4,d.s.y-11,w+12,22]:[x-2,d.s.y-9,w+4,18];
   const right=d.s.x+d.r+6,left=d.s.x-d.r-(d.st.hi?14:8)-w;
   const x=[right,left].find(side=>free(at(side)))??(!d.st.hi?null:off(at(right))&&!off(at(left))?left:right);
   if(x===null)continue;placed.push(at(x));(d.st.hi?boxed:plain).push({d,x,w});}
  for(const {d,x} of plain){ctx.lineWidth=3;ctx.strokeStyle=C.card;ctx.strokeText(d.st.label,x,d.s.y);ctx.fillStyle=d.st.fade?mix(C.ink,C.card,d.st.fade):C.ink;ctx.fillText(d.st.label,x,d.s.y);}
  for(const {d,x,w} of boxed){ctx.save();ctx.shadowColor='rgba(0,0,0,.14)';ctx.shadowBlur=10;ctx.fillStyle=C.card;rounded(x-4,d.s.y-11,w+12,22,7);ctx.fill();ctx.restore();
   ctx.strokeStyle=C.line;ctx.lineWidth=1;rounded(x-4,d.s.y-11,w+12,22,7);ctx.stroke();ctx.fillStyle=C.ink;ctx.fillText(d.st.label,x+2,d.s.y+.5);}}
 // Where the zoom buttons and the count sit over the canvas, with a 4 px margin; labels keep out of them.
 let controls=[];
 const measureControls=()=>{const r=stage.getBoundingClientRect();
  controls=[...box.querySelectorAll('.gz,[data-graph-count]')].map(el=>{const c=el.getBoundingClientRect();return [c.left-r.left-4,c.top-r.top-4,c.width+8,c.height+8];});need();};
 const resize=()=>{const r=stage.getBoundingClientRect(),dpr=window.devicePixelRatio||1;view.w=r.width;view.h=r.height;
  cv.width=Math.max(1,Math.round(r.width*dpr));cv.height=Math.max(1,Math.round(r.height*dpr));ctx.setTransform(dpr,0,0,dpr,0,0);measureControls();};

 // ---- What the server sent ----
 const fx=$('[data-graph-fx]');
 function ripple(id){const q=P.get(id),n=N.get(id);if(!q||!n||!fx)return;const v=toScreen(q.x,q.y),c=colorOf(n);
  for(const delay of [0,280]){const r=document.createElement('span');r.className='gr';r.style.left=v.x+'px';r.style.top=v.y+'px';r.style.borderColor=c;r.style.animationDelay=delay+'ms';r.addEventListener('animationend',()=>r.remove(),{once:true});fx.append(r);}}
 const pulse=id=>{if(!N.has(id))return;ripple(id);tween('pulse'+id,900,u=>{const n=N.get(id);if(n)n.grow=1+.6*Math.sin(Math.PI*u);},()=>{const n=N.get(id);if(n)n.grow=undefined;});};
 const FEED=[];let seq=0,newFrom=Infinity;
 // Draw what the server sent: nodes that arrived grow in beside a neighbour already drawn ('grow') or fade in ('fade');
 // nodes that left fade out; lines follow their nodes. `live` marks knowledge that came in while the page is open.
 function apply(next,{live=false,first=false}={}){
  const style=first?'none':live?styleNow():styleNow()==='none'?'none':'fade',motion=style==='grow';
  const server=new Map(next.nodes.map(node=>[node.id,node])),near=new Map();
  for(const e of next.edges){if(!near.has(e.source))near.set(e.source,[]);if(!near.has(e.target))near.set(e.target,[]);near.get(e.source).push(e.target);near.get(e.target).push(e.source);}
  const spawnAt=node=>{const by=(near.get(node.id)??[]).find(id=>N.has(id)&&!N.get(id).leaving);
   if(!by)return {x:node.x*SCALE,y:node.y*SCALE,vx:0,vy:0};const q=P.get(by),a=rnd()*Math.PI*2;return {x:q.x+Math.cos(a)*22,y:q.y+Math.sin(a)*22,vx:0,vy:0};};
  const added=[],leaving=[],changed=[];
  for(const node of next.nodes){
   const attrs=attrsOf(node),n=N.get(node.id);
   if(n){
    if(live&&n.kind==='page'&&!n.leaving&&(n.label!==attrs.label||JSON.stringify(n.facts)!==JSON.stringify(attrs.facts)))changed.push(node.id);
    Object.assign(n,attrs);if(n.leaving){n.leaving=false;n.fade=0;}continue;}
   if(!P.has(node.id))P.set(node.id,first?{x:node.x*SCALE,y:node.y*SCALE,vx:0,vy:0}:spawnAt(node));
   const q=P.get(node.id);q.vx=q.vy=0;
   addNode(node.id,{id:node.id,...attrs,fade:style==='none'?0:1,grow:motion?0:undefined,fresh:live,leaving:false,arrived:live?now():0});added.push(node.id);
  }
  for(const [id,n] of N)if(!server.has(id)&&!n.leaving){n.leaving=true;leaving.push(id);}
  const want=new Map();for(const e of next.edges)if(server.has(e.source)&&server.has(e.target))want.set(edgeKey(e.source,e.target,e.label),e);
  for(const [key,e] of [...E]){if(!server.has(e.s)||!server.has(e.t))continue;if(want.has(key))want.delete(key);else dropEdge(key);}
  const isNew=new Set(added),fresh=[];
  for(const e of want.values()){const fade=style!=='none'&&!isNew.has(e.source)&&!isNew.has(e.target),key=addEdge(e.source,e.target,e.label,{fade:fade?1:0});if(fade)fresh.push(key);}
  if(S.sel&&!server.has(S.sel))close();
  if(drag&&!server.has(drag.id))release();
  if(live)arrivals(added,changed);
  if(style==='none'){for(const id of leaving)dropNode(id);if(!first&&(added.length||leaving.length))heat(.35);after();return;}
  if(motion){added.slice(0,12).forEach(ripple);changed.slice(0,12).forEach(pulse);}
  tween('sync'+(++tw),motion?900:300,u=>{const g=motion?back(u):1,f=1-clamp(motion?u*2.2:u);
   for(const id of added){const n=N.get(id);if(n&&!n.leaving){if(motion)n.grow=g;n.fade=f;}}
   for(const key of fresh){const e=E.get(key);if(e)e.fade=f;}
   for(const id of leaving){const n=N.get(id);if(n&&n.leaving)n.fade=1-f;}
  },()=>{
   for(const id of added){const n=N.get(id);if(n&&!n.leaving){n.grow=undefined;n.fade=0;}}
   for(const key of fresh){const e=E.get(key);if(e)e.fade=0;}
   let gone=0;for(const id of leaving){const n=N.get(id);if(n&&n.leaving){dropNode(id);gone++;}}
   if(gone){renderLegend();count();}need();
  });
  if(live)for(const id of added)setTimeout(()=>{const n=N.get(id);if(n){n.fresh=false;need();}},7000);
  heat(live?.45:.35);after();
 }
 // Knowledge that came in: new and changed pages go to the top of the panel's list, and a short note says what arrived.
 function arrivals(added,changed){
  const pages=added.filter(id=>N.get(id).kind==='page'),when='刚刚 '+hhmm();newFrom=seq+1;
  for(const id of [...changed].reverse())FEED.unshift({id,act:'改了',when,live:true,seq:++seq});
  for(const id of [...pages].reverse())FEED.unshift({id,act:'写了',when,live:true,seq:++seq});
  const title=id=>'「'+N.get(id).label+'」';
  if(pages.length===1)toast('新进来一页知识：'+title(pages[0]));
  else if(pages.length>1)toast('新进来 '+pages.length+' 页知识');
  else if(changed.length===1)toast(title(changed[0])+'改了');
  else if(changed.length>1)toast(changed.length+' 页知识改了');
  else if(added.length)toast('图上新进来 '+added.length+' 个点');
  // The count says how many arrived for 8 seconds; it is read out to screen readers (aria-live).
  note=added.length?' · 新进来 '+added.length+' 个':'';clearTimeout(noteTimer);noteTimer=setTimeout(()=>{note='';count();},8000);
 }
 function after(){if(S.sel&&N.has(S.sel)){S.nb=neighbours(S.sel);renderPage(S.sel);}renderFeed();renderLegend();count();need();}

 // ---- Pointer ----
 // Drag a node (its neighbours follow on their lines), pan the empty space, wheel or pinch to zoom; a tap opens a node
 // and a tap on the empty space closes it.
 const grab=id=>{const p=P.get(id);drag={id};p.fx=p.x;p.fy=p.y;cv.style.cursor='grabbing';need();};
 const pull=pt=>{if(!drag)return;const w=toWorld(pt.x,pt.y),p=P.get(drag.id);p.fx=p.x=w.x;p.fy=p.y=w.y;p.vx=p.vy=0;heat(.25);need();};
 function release(){if(!drag)return;const p=P.get(drag.id);if(p){delete p.fx;delete p.fy;}drag=null;cv.style.cursor=hover?'grab':'';need();}
 const hit=(x,y,slop)=>{let best=null,bd=Infinity;for(const [k,n] of N){if(n.leaving||(S.sel&&S.local&&k!==S.sel&&!S.nb.has(k)))continue;
  const p=P.get(k),s=toScreen(p.x,p.y),r=rad(n)+slop,d=(s.x-x)**2+(s.y-y)**2;if(d<=r*r&&d<bd){bd=d;best=k;}}return best;};
 const ptrs=new Map();let mode=null;
 const at=e=>{const r=cv.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};};
 cv.addEventListener('pointerdown',e=>{if(e.button>0)return;cv.setPointerCapture(e.pointerId);const p=at(e);ptrs.set(e.pointerId,p);
  if(ptrs.size===2){release();userCam=true;const [a,b]=[...ptrs.values()];mode={type:'pinch',d:Math.hypot(a.x-b.x,a.y-b.y),z:cam.z,mid:toWorld((a.x+b.x)/2,(a.y+b.y)/2)};return;}
  if(ptrs.size>2)return;
  const k=hit(p.x,p.y,e.pointerType==='mouse'?4:14);
  if(k){grab(k);mode={type:'node',id:k,start:p,moved:false};}else mode={type:'pan',start:p,last:p,moved:false};});
 cv.addEventListener('pointermove',e=>{const p=at(e);
  if(!ptrs.has(e.pointerId)){if(e.pointerType==='mouse'){const k=hit(p.x,p.y,4);if(k!==hover){hover=k;cv.style.cursor=k?'grab':'';need();}}return;}
  ptrs.set(e.pointerId,p);if(!mode)return;
  if(mode.type==='pinch'){const [a,b]=[...ptrs.values()];if(!b)return;const d=Math.hypot(a.x-b.x,a.y-b.y);if(mode.d>0){cam.z=clampZ(mode.z*d/mode.d);const m=toWorld((a.x+b.x)/2,(a.y+b.y)/2);cam.x+=mode.mid.x-m.x;cam.y+=mode.mid.y-m.y;need();}return;}
  if(!mode.moved&&Math.hypot(p.x-mode.start.x,p.y-mode.start.y)>4)mode.moved=true;
  if(!mode.moved)return;
  if(mode.type==='node')pull(p);
  else{userCam=true;cam.x-=(p.x-mode.last.x)/cam.z;cam.y-=(p.y-mode.last.y)/cam.z;mode.last=p;cv.style.cursor='grabbing';need();}});
 const end=e=>{if(!ptrs.has(e.pointerId))return;ptrs.delete(e.pointerId);if(!mode)return;
  if(mode.type==='pinch'){mode=null;return;}
  const m=mode;mode=null;
  if(m.type==='node'){release();if(!m.moved&&e.type==='pointerup')open(m.id);}
  else{cv.style.cursor=hover?'grab':'';if(!m.moved&&e.type==='pointerup'&&S.sel)close();}};
 cv.addEventListener('pointerup',end);cv.addEventListener('pointercancel',end);
 cv.addEventListener('pointerleave',()=>{if(hover&&!mode){hover=null;cv.style.cursor='';need();}});
 cv.addEventListener('wheel',e=>{e.preventDefault();userCam=true;const p=at(e),w0=toWorld(p.x,p.y);cam.z=clampZ(cam.z*Math.exp(-e.deltaY*(e.deltaMode===1?.05:.0015)));
  const w1=toWorld(p.x,p.y);cam.x+=w0.x-w1.x;cam.y+=w0.y-w1.y;need();},{passive:false});

 // ---- Side panel: the knowledge that came in, or the node that was opened ----
 const panel=$('[data-graph-panel]'),feedView=$('[data-graph-feed]'),feedList=$('[data-graph-feed-list]'),pageView=$('[data-graph-page]');
 const focusOn=id=>{const p=P.get(id);if(!p)return;userCam=true;moveCam({x:p.x,y:p.y,z:clampZ(Math.max(cam.z,baseZ*1.4))},true);};
 const item=(id,n)=>`<li><button class="gpl" type="button" data-id="${esc(id)}">${dot(n)}<span>${esc(n.label)}</span></button></li>`;
 function renderPage(id){
  const n=N.get(id),by=new Map();
  for(const key of inc.get(id)??[]){const e=E.get(key),other=e.s===id?e.t:e.s,o=N.get(other);if(!o||o.leaving)continue;
   // 属于 read from below is 下面: a group's people, a department's groups.
   const name=e.label==='属于'&&e.t===id?'下面':e.label;if(!by.has(name))by.set(name,new Map());by.get(name).set(other,o);}
  const sections=[...by].map(([name,items])=>`<h3>${esc(name)} · ${items.size}</h3><ul>${[...items].slice(0,40).map(([k,o])=>item(k,o)).join('')}</ul>${items.size>40?`<p class="more">还有 ${items.size-40} 个</p>`:''}`).join('');
  const facts=[...n.facts,...n.fen!==undefined?[['本月花费',money(n.fen)]]:[]];
  const primary=n.knowledgeHref?['打开知识页',n.knowledgeHref]:n.href?['打开',n.href]:null,second=n.knowledgeHref&&n.href?['打开',n.href]:null;
  pageView.innerHTML=`<div class="grh"><button class="btn sm" type="button" data-act="close">← 新进来的知识</button></div>
<div class="gpills"><span class="pill" style="--tc:var(${varOf(n)})"><i></i>${esc(kindLabel(n.kind))}</span>${n.arrived&&now()-n.arrived<120000?'<span class="pill" style="--tc:var(--accent)"><i></i>刚写进来</span>':''}</div>
<h2>${esc(n.label)}</h2>
${facts.length?`<dl class="gkv">${facts.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`:''}
${sections}
<div class="gacts">${primary?`<a class="btn sm pri" href="${esc(primary[1])}">${esc(primary[0])}</a>`:''}${second?`<a class="btn sm" href="${esc(second[1])}">${esc(second[0])}</a>`:''}<button class="btn sm" type="button" data-act="local" aria-pressed="${S.local}">${S.local?'看全图':'只看它周围'}</button></div>`;
  feedView.hidden=true;pageView.hidden=false;
 }
 function open(id,{move=false}={}){const n=N.get(id);if(!n||n.leaving)return;if(S.sel!==id)S.local=false;S.sel=id;S.nb=neighbours(id);
  if(S.lit){S.lit=null;renderLegend();}renderPage(id);need();if(move)focusOn(id);
  if(narrow())panel.scrollIntoView({behavior:reduced.matches?'auto':'smooth',block:'nearest'});}
 function close(){S.sel=null;S.nb=new Set();S.local=false;pageView.hidden=true;feedView.hidden=false;need();}
 panel.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.id){open(b.dataset.id,{move:true});return;}
  if(b.dataset.act==='close')close();else if(b.dataset.act==='local'&&S.sel){S.local=!S.local;renderPage(S.sel);need();if(S.local)focusOn(S.sel);}});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&S.sel&&document.activeElement!==search)close();});
 // The list starts with the most recently updated pages the server sent (it sends them newest first).
 const seedFeed=()=>{const kept=FEED.filter(f=>f.live);FEED.length=0;FEED.push(...kept);
  for(const node of data.nodes){if(FEED.length>=kept.length+8)break;if(node.kind==='page'&&!kept.some(f=>f.id===node.id))FEED.push({id:node.id,act:'写了',when:'',live:false,seq:++seq});}};
 // Each entry's second line, as in the sample: who wrote it, when, and its folder (知识库 at the top). What came in while
 // the page is open says 刚刚 and the time; the rest says 今天早些时候, 昨天 or the day, from `updated` and Beijing's date.
 const beijing=daysAgo=>new Date(Date.now()+8*36e5-daysAgo*864e5).toISOString().slice(0,10);
 const dayOf=updated=>{const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(updated??'');if(!m)return updated??'';
  return m[0]===beijing(0)?'今天早些时候':m[0]===beijing(1)?'昨天':m[1]===beijing(0).slice(0,4)?Number(m[2])+'月'+Number(m[3])+'日':m[0];};
 const metaOf=(f,n)=>[n.author?n.author+' '+f.act:'',f.live?f.when+(n.author?'':' '+(f.act==='写了'?'写进来':f.act)):dayOf(n.updated),n.dir||'知识库'].filter(Boolean).join(' · ');
 function renderFeed(){
  const items=FEED.filter(f=>{const n=N.get(f.id);return n&&!n.leaving;}).slice(0,40);
  feedList.innerHTML=items.length?items.map(f=>{const n=N.get(f.id),meta=metaOf(f,n);
   return `<li class="${f.seq>=newFrom?'new':''}">${dot(n)}<div><button class="gpl" type="button" data-id="${esc(f.id)}"><span>${esc(n.label)}</span></button><span class="gmeta">${esc(meta)}</span></div></li>`;}).join(''):'<li class="empty">还没有你能看的新知识。</li>';
  newFrom=Infinity;
 }

 // ---- Legend, count, note ----
 const legend=$('[data-graph-legend]');
 // Two rows, as pages/graph.mjs renders them: 记录 by kind (rings) and 知识页 by folder group (dots).
 function renderLegend(){if(!legend)return;const kinds={},folders={};
  for(const d of N.values())if(!d.leaving){if(d.kind==='page')folders[d.folder]=(folders[d.folder]||0)+1;else kinds[d.kind]=(kinds[d.kind]||0)+1;}
  if(S.lit&&!(S.lit.attr==='kind'?kinds:folders)[S.lit.key])S.lit=null;
  const focused=document.activeElement?.closest?.('[data-graph-legend] .gk'),again=focused&&(focused.dataset.kind?`[data-kind="${CSS.escape(focused.dataset.kind)}"]`:`[data-folder="${CSS.escape(focused.dataset.folder)}"]`);
  const chip=(attr,key,token,ring,label,count)=>`<button type="button" class="gk" data-${attr}="${esc(key)}" aria-pressed="${S.lit?.attr===attr&&S.lit.key===key}">${mark(token,ring)}${esc(label)}<em>${count.toLocaleString('zh-CN')}</em></button>`;
  const rows=[['记录',Object.keys(data.kinds??{}).filter(k=>kinds[k]).map(k=>chip('kind',k,VAR[k]??'--ink',true,kindLabel(k),kinds[k]))],
   ['知识页',(data.folders??[]).filter(f=>folders[f.key]).map(f=>chip('folder',f.key,f.color,false,f.label,folders[f.key]))]];
  legend.innerHTML=rows.filter(([,chips])=>chips.length).map(([title,chips])=>`<div class="glg" role="group" aria-label="${title}"><span class="glt">${title}</span>${chips.join('')}</div>`).join('');
  if(again)legend.querySelector(again)?.focus();}
 legend?.addEventListener('click',e=>{const b=e.target.closest('.gk');if(!b)return;const pick=b.dataset.kind?{attr:'kind',key:b.dataset.kind}:{attr:'folder',key:b.dataset.folder};
  S.lit=S.lit?.attr===pick.attr&&S.lit.key===pick.key?null:pick;if(S.lit&&S.sel)close();renderLegend();need();});
 const who=$('[data-graph-as]'),countEl=$('[data-graph-count]');
 let note='',noteTimer=0;
 const narrowedNote=()=>who&&S.shown!==who.dataset.own?' · 按'+([...who.options].find(o=>o.value===S.shown)?.textContent??'')+'能看的':'';
 function count(){let n=0,e=0;for(const d of N.values())if(!d.leaving)n++;for(const l of E.values())if(!N.get(l.s).leaving&&!N.get(l.t).leaving)e++;
  dense=Math.min(1,Math.max(.45,Math.sqrt(150/Math.max(1,n))));if(!countEl)return;
  countEl.textContent=n.toLocaleString('zh-CN')+' 个点 · '+e.toLocaleString('zh-CN')+' 条线'+narrowedNote()+note;measureControls();}
 const toastEl=$('[data-graph-toast]');let toastTimer=0;
 function toast(text,warn=false){if(!toastEl)return;toastEl.textContent=text;toastEl.className='gt on'+(warn?' warn':'');clearTimeout(toastTimer);toastTimer=setTimeout(()=>{toastEl.className='gt'+(warn?' warn':'');},warn?6500:3800);}

 // ---- Reading the graph again: 按谁看 and new knowledge ----
 // One read at a time; a read for a role that is no longer chosen is dropped, and a role change waiting behind a read
 // goes next. A refused or failed role change puts the choice back.
 const base=box.dataset.base??'';
 let reading=false,pending=null;
 async function refresh(how){
  if(reading){pending=pending==='as'||how==='as'?'as':how;return;}
  reading=true;const as=S.as;let next=null;
  try{const response=await fetch(base+'/graph/data'+(who&&as!==who.dataset.own?'?as='+encodeURIComponent(as):''),{credentials:'same-origin',headers:{accept:'application/json'}});
   if(response.ok)next=await response.json();}
  catch(_error){/* offline or signed out: what is drawn stays */}
  reading=false;
  const ok=next&&Array.isArray(next.nodes)&&Array.isArray(next.edges);
  if(as===S.as){
   if(ok){data=next;const changedRole=S.shown!==as;S.shown=as;
    if(changedRole){seedFeed();const url=new URL(location.href);if(who&&as!==who.dataset.own)url.searchParams.set('as',as);else url.searchParams.delete('as');history.replaceState(history.state,'',url);}
    apply(next,{live:how==='live'});
    if(changedRole)toast('现在按'+(who?.selectedOptions[0]?.textContent??'')+'能看的显示');}
   else if(how==='as'){S.as=S.shown;if(who)who.value=S.shown;toast('没有换成，请稍后再试。',true);}
  }
  if(pending){const again=pending;pending=null;refresh(again);}
 }
 who?.addEventListener('change',()=>{S.as=who.value;refresh('as');});
 let redrawTimer=0;
 // The push names nothing; the page waits so a burst of writes is one redraw, then reads its graph again.
 const later=()=>{clearTimeout(redrawTimer);redrawTimer=setTimeout(()=>refresh('live'),2500);};
 if(window.EventSource&&window.fetch){
  const stream=new EventSource(base+'/live?topics=knowledge');
  stream.addEventListener('change',event=>{
   let change=null;
   try{change=JSON.parse(event.data);}catch(_error){/* not an event this page reads */}
   if(change?.topic==='knowledge')later();
  });
  addEventListener('pagehide',()=>stream.close());
 }

 // ---- Search, zoom, spend, theme, size ----
 // Matches are listed under the box; arrow keys and Enter pick one, so the graph is usable without a pointer (nodes are
 // drawn on a canvas and cannot take focus).
 const search=$('[data-graph-search]'),suggest=$('[data-graph-suggest]');
 let picked=-1,suggestionIds=[];
 const closeSuggest=()=>{if(!suggest||!search)return;suggest.hidden=true;suggest.replaceChildren();search.setAttribute('aria-expanded','false');search.removeAttribute('aria-activedescendant');picked=-1;suggestionIds=[];};
 const pickAt=index=>{const buttons=[...(suggest?.querySelectorAll('button')??[])];buttons.forEach((button,i)=>button.setAttribute('aria-selected',String(i===index)));
  picked=buttons[index]?index:-1;if(picked>=0)search?.setAttribute('aria-activedescendant',buttons[picked].id);else search?.removeAttribute('aria-activedescendant');};
 const pick=id=>{if(search)search.value='';closeSuggest();open(id,{move:true});};
 const showSuggest=()=>{
  const query=search?.value.trim().toLowerCase()??'';
  if(!suggest||!search||!query){closeSuggest();return;}
  const found=[];for(const [id,n] of N){if(found.length>=8)break;if(!n.leaving&&String(n.label).toLowerCase().includes(query))found.push([id,n]);}
  suggestionIds=found.map(([id])=>id);
  suggest.innerHTML=found.length?found.map(([id,n],i)=>`<li><button type="button" id="graph-suggest-${i}" role="option" aria-selected="false" data-id="${esc(id)}">${dot(n)}<span>${esc(n.label)}</span><span class="k">${esc(kindLabel(n.kind))}</span></button></li>`).join(''):'<li class="none">你能看的里没有这个</li>';
  suggest.hidden=false;search.setAttribute('aria-expanded','true');pickAt(found.length?0:-1);
 };
 search?.addEventListener('input',showSuggest);
 search?.addEventListener('blur',()=>setTimeout(closeSuggest,120));
 suggest?.addEventListener('mousedown',e=>{const b=e.target.closest('button');if(!b)return;e.preventDefault();pick(b.dataset.id);});
 search?.addEventListener('keydown',e=>{
  const buttons=[...(suggest?.querySelectorAll('button')??[])];
  if(e.key==='Escape'){if(search.value){search.value='';closeSuggest();}else close();return;}
  if(e.key==='ArrowDown'&&buttons.length){e.preventDefault();pickAt((picked+1)%buttons.length);return;}
  if(e.key==='ArrowUp'&&buttons.length){e.preventDefault();pickAt((picked-1+buttons.length)%buttons.length);return;}
  if(e.key!=='Enter')return;e.preventDefault();
  const id=suggestionIds[picked>=0?picked:0];if(id)pick(id);
 });
 for(const button of document.querySelectorAll('[data-zoom]'))button.addEventListener('click',()=>{
  const zoom=button.dataset.zoom;
  if(zoom==='fit')fitNow();else{userCam=true;moveCam({x:cam.x,y:cam.y,z:clampZ(zoom==='in'?cam.z*1.5:cam.z/1.5)},true);}
 });
 const spend=$('[data-spend]');
 spend?.addEventListener('click',()=>{S.bySpend=!S.bySpend;spend.setAttribute('aria-pressed',String(S.bySpend));need();});
 const retheme=()=>{C=palette();need();};
 matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change',retheme);
 const resized=()=>{const was=view.w;resize();if(!was){fitNow(false);return;}const a=measure();if(Math.abs(a-asp)>.15){asp=a;refit=true;heat(.3);}};
 if(window.ResizeObserver)new ResizeObserver(resized).observe(stage);else addEventListener('resize',resized);

 // ---- First picture ----
 // Laid out before the first frame: up to 320 steps or 0.4 s; a large graph that is not settled by then keeps moving
 // (with 动效 on) while the camera follows it.
 S.as=S.shown=who?who.value:null;
 apply(data,{first:true});
 alpha=1;{const stop=now()+400;let i=0;for(;i<320&&now()<stop;i++)tick();if(i>=320||still())alpha=0;}
 stage.replaceChildren(cv);resize();fitNow(false);kick();
 // Read-only hooks for automated checks: where a node is drawn on the canvas, and which nodes are drawn.
 cv.pointOf=id=>{const p=P.get(id);if(!N.has(id)||!p)return null;const s=toScreen(p.x,p.y),r=cv.getBoundingClientRect();return {x:s.x+r.left,y:s.y+r.top};};
 cv.drawn=()=>[...N].filter(([,n])=>!n.leaving).map(([id])=>id);
 seedFeed();renderFeed();renderLegend();count();
 // ?focus=<node id> (a chat card's board=graph) opens on that node: drama:<script>, person:<account>, group:lead:<account>, …
 const focus=new URLSearchParams(location.search).get('focus');
 if(focus&&N.has(focus))requestAnimationFrame(()=>open(focus,{move:true}));
})();
