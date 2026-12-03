/**
 * `/api/muse/credit/*`: the money ledger for people, the console and Muse. Every read is limited to what the signed-in
 * account may see (credit.mjs `scope`): everyone for the owner and administrators, the department for its head, the group
 * for its lead, otherwise only oneself. Money moves only through `POST /api/muse/credit/transfer`, under the same rules.
 *
 * Amounts in answers are fen (integers, rounded down for what is left and up for what is used) unless named `_micros`.
 */
import {CreditError,CHARGE_KINDS} from './credit-store.mjs';

const MAX_BODY=8192,DAY=86400000,FEN=10_000;
const reply=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));};
const fail=(code,status=400,reason)=>Object.assign(new CreditError(code,status),reason?{reason}:{});
const REASONS={forbidden:'你不能动这笔钱（只能分你管得着的额度）',not_enough:'这个池子里剩的钱不够',request_conflict:'这个 request_id 已经用过，内容不一样',invalid_amount:'金额要是正整数（分）',placement_changed:'收款人已换部门，请重新核对',recipient_unavailable:'收款账号已停用或不存在，请重新选人'};

async function readJson(req){
 let size=0;const chunks=[];
 for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)throw fail('body_too_large',413);chunks.push(chunk);}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw fail('invalid_json');}
}
const walletView=wallet=>wallet&&{id:wallet.id,kind:wallet.kind,received_fen:Math.floor(wallet.received/FEN),given_fen:Math.floor(wallet.given/FEN),spent_fen:Math.ceil(wallet.spent/FEN),
 held_fen:Math.ceil(wallet.held/FEN),left_fen:wallet.available===null?null:Math.floor(wallet.available/FEN)};
const chargeView=charge=>({key:charge.key,account:charge.account,kind:charge.kind,state:charge.state,basis:charge.basis,fen:charge.micros===null?null:charge.micros/FEN,held_fen:charge.held/FEN,
 model:charge.model_answered??charge.model_requested,model_requested:charge.model_requested,units:charge.units,bot:charge.bot_name??charge.bot_id,session:charge.session_key,batch:charge.batch_id,project:charge.project,
 group:charge.group_id,dept:charge.dept_id,upstream_request_id:charge.upstream_request_id,created_at:charge.createdAt,settled_at:charge.settledAt});

/**
 * Money routes.
 * @param {object} options `{credit, store, accounts, now?}`.
 * @returns {{handle(req:object,res:object,context:{path:string,session:object}):Promise<boolean>}} Handler; false for paths it does not own.
 */
export function createCreditHttp({credit,store,accounts,now=Date.now}){
 const range=params=>{
  const to=params.has('to')?Number(params.get('to')):now()+1,from=params.has('from')?Number(params.get('from')):to-31*DAY;
  if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>=to||to-from>400*DAY)throw fail('invalid_range');
  return {from,to};
 };
 /** The accounts a `who` names that the viewer may see: `me`, an account, `group:<lead>`, `dept:<id>` or `all`. */
 function people(viewer,who){
  const scope=credit.scope(viewer);
  const visible=id=>scope.all||scope.accounts.has(id);
  if(!who||who==='me')return [viewer];
  if(who==='all'){if(scope.all)return null;return [...scope.accounts];}
  if(who.startsWith('group:')){const lead=who.slice(6),members=[lead,...accounts.list().map(item=>item.id).filter(id=>credit.groupOf(id)===lead&&id!==lead)];const seen=members.filter(visible);if(!seen.length)throw fail('forbidden',403);return seen;}
  if(who.startsWith('dept:')){const dept=who.slice(5),members=accounts.list().map(item=>item.id).filter(id=>credit.deptOf(id)===dept);const seen=members.filter(visible);if(!seen.length&&!scope.all)throw fail('forbidden',403);return seen;}
  if(!visible(who))throw fail('forbidden',403);
  return [who];
 }
 const mayReadWallet=(viewer,wallet)=>{
  const scope=credit.scope(viewer);
  return scope.all||wallet==='p:'+viewer||scope.wallets.has(wallet)||wallet.startsWith('p:')&&scope.accounts.has(wallet.slice(2));
 };

 async function route(req,res,path,session){
  const url=new URL(req.url,'http://gateway'),params=url.searchParams,viewer=session.id;
  if(path==='/api/muse/credit/me'&&req.method==='GET'){
   const me=credit.me(viewer),day=ms=>new Date(ms+28800000).toISOString().slice(0,10);
   const kinds=store.spending({account:viewer}).byKind.map(row=>({kind:row.kind,calls:row.calls,fen:row.micros/FEN}));
   const week=store.spending({account:viewer,from:day(now()-6*DAY),to:day(now())}).byDay.reduce((sum,row)=>sum+row.micros,0);
   const daily=week/7,left=me.left_fen*FEN;
   reply(res,200,{...me,spent_micros:undefined,held_micros:undefined,received_micros:undefined,by_kind:kinds,week_fen:week/FEN,days_left:daily>0?Math.max(0,Math.floor(left/daily)):null});return;
  }
  if(path==='/api/muse/credit/summary'&&req.method==='GET'){
   const by=params.get('by')??'kind',who=people(viewer,params.get('who')),{from,to}=range(params);
   // A correction moves the wallet's spent money without changing its charge row, so a summary that adds only charges
   // understates anyone refunded or re-priced. Corrections group by account, so they fold in for `account` and `kind`,
   // the two groupings a spent total is read by; the other groupings add nothing.
   const rows=store.totals({accounts:who,by,from,to});
   if(by==='account'||by==='kind'){
    const corrections=new Map(store.correctionsTotal({accounts:who,by,from,to}).map(row=>[row.key,row.micros]));
    for(const row of rows)row.micros+=corrections.get(row.key)??0;
    for(const [key,micros] of corrections)if(!rows.some(row=>row.key===key))rows.push({key,calls:0,micros,held:0,estimated:0});
   }
   const names=by==='account'?Object.fromEntries(rows.map(row=>[row.key,credit.nameOf(row.key)])):undefined;
   // Whole fen, rounded down, plus the exact micro-yuan, so a caller that sums several rows reaches the same total the
   // gateway would: rounding each row first must not drift from rounding the sum.
   reply(res,200,{by,from,to,rows:rows.map(row=>({key:row.key,...names?{name:names[row.key]}:{},calls:row.calls,micros:row.micros,fen:Math.floor(row.micros/FEN),held_fen:Math.floor(row.held/FEN),estimated:row.estimated}))});return;
  }
  if(path==='/api/muse/credit/charges'&&req.method==='GET'){
   const who=params.get('who')??'me',[account]=people(viewer,who==='all'?'me':who)??[viewer];
   const kind=params.get('kind');if(kind&&!CHARGE_KINDS.includes(kind))throw fail('invalid_kind');
   const before=params.has('before')?Number(params.get('before')):undefined,limit=Math.min(Math.max(Number(params.get('limit')??50)||50,1),200);
   const rows=store.charges({account,limit:kind?200:limit,...Number.isSafeInteger(before)?{before}:{}}).filter(row=>!kind||row.kind===kind).slice(0,limit);
   reply(res,200,{account,items:rows.map(chargeView),next:rows.length===limit?rows.at(-1).createdAt:null});return;
  }
  if(path==='/api/muse/credit/recipients'&&req.method==='GET'){
   const scope=credit.scope(viewer),sources=[...scope.wallets];
   const people=accounts.list().filter(item=>!item.disabled&&(scope.all||scope.accounts.has(item.id)))
    .map(({id,username})=>{
     const dept=credit.deptOf(id)??null;
     return {id,username,name:credit.nameOf(id),group:credit.groupOf(id)??null,dept,dept_name:dept?credit.deptName?.(dept)??null:null};
    });
   const items=[...sources,...people.map(({id})=>'p:'+id)].map(id=>walletView(store.wallet(id))).filter(Boolean);
   reply(res,200,{mode:credit.mode(),people,sources,items});return;
  }
  if(path==='/api/muse/credit/wallets'&&req.method==='GET'){
   const scope=credit.scope(viewer);
   const list=scope.all?['company',...store.wallets('d:'),...store.wallets('g:'),...store.wallets('p:')].map(item=>typeof item==='string'?store.wallet(item):item).filter(Boolean)
    :[...scope.wallets,...[...scope.accounts].map(id=>'p:'+id)].map(id=>store.wallet(id)).filter(Boolean);
   reply(res,200,{mode:credit.mode(),items:list.map(wallet=>({...walletView(wallet),...wallet.id.startsWith('p:')?{name:credit.nameOf(wallet.id.slice(2)),group:credit.groupOf(wallet.id.slice(2))??null,dept:credit.deptOf(wallet.id.slice(2))??null}:wallet.id.startsWith('d:')?{name:credit.deptName(wallet.id.slice(2))}:{}}))});return;
  }
  if(path==='/api/muse/credit/transfers'&&req.method==='GET'){
   const wallet=params.get('wallet')??'p:'+viewer;if(!mayReadWallet(viewer,wallet))throw fail('forbidden',403);
   reply(res,200,{wallet,items:store.transfers({wallet,limit:Number(params.get('limit')??50)||50}).map(item=>({...item,fen:item.micros/FEN,micros:undefined,actor_name:item.actor==='system'?'系统':credit.nameOf(item.actor)}))});return;
  }
  if(path==='/api/muse/credit/corrections'&&req.method==='GET'){
   const [account]=people(viewer,params.get('who')??'me')??[viewer];
   reply(res,200,{account,items:store.corrections({account,limit:Number(params.get('limit')??50)||50}).map(item=>({...item,fen:item.micros/FEN,micros:undefined}))});return;
  }
  if(path==='/api/muse/credit/notices'&&req.method==='GET'){
   const scope=credit.scope(viewer);
   reply(res,200,{items:store.notices({account:scope.all?null:viewer,limit:50})});return;
  }
  if(path==='/api/muse/credit/transfer'&&req.method==='POST'){
   const body=await readJson(req);
   if(!body||typeof body!=='object'||Object.keys(body).some(key=>!['request_id','from','to','fen','reason','via','expected_dept'].includes(key)))throw fail('invalid_request');
   if(typeof body.request_id!=='string'||!/^[A-Za-z0-9_-]{8,64}$/.test(body.request_id))throw fail('invalid_request_id');
   const expectedDept=body.expected_dept;
   if(expectedDept!==undefined&&(typeof body.to!=='string'||!body.to.startsWith('p:')||expectedDept!==null&&
     (typeof expectedDept!=='string'||!/^[A-Za-z0-9_.:-]{1,96}$/.test(expectedDept))))throw fail('invalid_request');
   const result=credit.transfer({actor:viewer,requestId:body.request_id,from:body.from,to:body.to,fen:body.fen,reason:typeof body.reason==='string'?body.reason:null,via:body.via??'console',expectedDept});
   reply(res,result.repeated?200:201,{repeated:result.repeated,legs:result.legs.map(leg=>({from:leg.from,to:leg.to,fen:leg.micros/FEN})),from:walletView(store.wallet(body.from)),to:walletView(store.wallet(body.to))});return;
  }
  throw fail('not_found',404);
 }
 return {
  async handle(req,res,{path,session}){
   if(path!=='/api/muse/credit'&&!path.startsWith('/api/muse/credit/'))return false;
   try{await route(req,res,path,session);}
   catch(error){
    if(error instanceof CreditError)reply(res,error.status,{code:error.code,reason:error.reason??REASONS[error.code]??error.code});
    else{console.error('[muse-credit] request failed: '+String(error?.message??'error').slice(0,120));reply(res,500,{code:'credit_failed',reason:'额度服务出错了，请稍后再试'});}
   }
   return true;
  },
 };
}
