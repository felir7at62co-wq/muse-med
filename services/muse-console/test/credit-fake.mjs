/** A fake of the gateway's money ledger for console tests: the same paths and answers as `/api/muse/credit/*`, limited by who asks. */

const wallet=(id,received,given,spent,held,extra={})=>({id,kind:id==='company'?'company':id[0]==='d'?'dept':id[0]==='g'?'group':'person',received_fen:received,given_fen:given,spent_fen:spent,held_fen:held,
 left_fen:id==='company'?null:received-given-spent-held,...extra});

/** The wallets of the fixture organization: 部门 d0 with 组长乙's group g:u2 (u2, u3) and 丁 (u4) outside any group. */
export const WALLETS=Object.freeze([
 wallet('company',0,0,0,0),
 wallet('d:d0',1_000_000,800_000,0,0),
 wallet('g:u2',300_000,250_000,0,0),
 wallet('p:u2',100_000,0,30_000,5_000,{name:'组长乙',group:'g:u2',dept:'d:d0'}),
 wallet('p:u3',150_000,0,140_000,0,{name:'<丙>',group:'g:u2',dept:'d:d0'}),
 wallet('p:u4',500_000,0,1_200,0,{name:'丁',group:null,dept:'d:d0'}),
]);

/** Charges the fake answers for any account: an exact image, a quoted video, an unpriced search and a chat (the times sit in the days before the tests' `now`, see `AT`). */
export const AT=Date.now();
export const CHARGES=Object.freeze([
 {key:'k1',kind:'image',state:'estimated',basis:'list',fen:40,held_fen:0,units:{images:2},model:'gpt-image-2.6',bot:'剧本助手',created_at:AT-3_600_000},
 {key:'k2',kind:'video',state:'estimated',basis:'quote',fen:300,held_fen:0,units:{seconds:15},model:'seedance',bot:'剧本助手',created_at:AT-7_200_000},
 {key:'k3',kind:'search',state:'estimated',basis:'unpriced',fen:0,held_fen:0,units:{searches:1},model:'exa',bot:null,created_at:AT-10_800_000},
 {key:'k4',kind:'chat',state:'estimated',basis:'list',fen:12.5,held_fen:0,units:{input:1000,output:200},model:'deepseek-v4',bot:'剧本助手',created_at:AT-14_400_000},
]);

const SEES={own:'all',adm:'all',lead:['g:u2','p:u2','p:u3'],c:['p:u3'],d:['p:u4']};

/**
 * @param {{mode?:string,limit?:number}} [options] The ledger mode and the largest amount (fen) a transfer may move before it answers `not_enough`.
 * @returns {{credit:(session:string,path:string,options?:{method?:string,body?:object})=>Promise<{status:number,body:any}>,calls:Array<{session:string,path:string,method:string,body?:object}>}} Fake and its call record.
 */
export function createFakeLedger({mode='record',limit=1_000_000}={}){
 const calls=[];
 async function credit(session,path,{method='GET',body}={}){
  calls.push({session,path,method,...body?{body}:{}});
  const url=new URL(path,'http://gateway'),params=url.searchParams,see=SEES[session]??[];
  if(url.pathname.endsWith('/wallets'))return {status:200,body:{mode,items:WALLETS.filter(item=>see==='all'||see.includes(item.id))}};
  if(url.pathname.endsWith('/summary')){
   const by=params.get('by'),who=params.get('who');
   if(who&&/^[A-Za-z0-9_-]+$/.test(who)&&who!=='all'&&see!=='all'&&!see.includes('p:'+who))return {status:403,body:{code:'forbidden',reason:'你不能动这笔钱（只能分你管得着的额度）'}};
   const rows={kind:[{key:'chat',calls:9,fen:12.5,held_fen:0,estimated:0},{key:'image',calls:2,fen:80,held_fen:0,estimated:0},{key:'video',calls:1,fen:300,held_fen:0,estimated:1},{key:'search',calls:3,fen:0.15,held_fen:0,estimated:3}],
    model:[{key:'deepseek-v4',calls:9,fen:12.5,held_fen:0,estimated:0}],bot:[{key:'剧本助手',calls:11,fen:92.5,held_fen:0,estimated:0}],
    day:[{key:new Date(AT+28_800_000).toISOString().slice(0,10),calls:5,fen:60,held_fen:0,estimated:0}],account:[{key:'u3',name:'<丙>',calls:3,fen:70000,held_fen:0,estimated:0},{key:'u4',name:'丁',calls:1,fen:700,held_fen:0,estimated:0}]}[by];
   return rows?{status:200,body:{by,rows}}:{status:400,body:{code:'invalid_group_by',reason:'invalid_group_by'}};
  }
  if(url.pathname.endsWith('/transfers')){
   const id=params.get('wallet');
   return {status:200,body:{wallet:id,items:[{seq:2,from:'d:d0',to:id,fen:150_000,actor:'u0',actor_name:'主人',via:'console',reason:'开局',at:1_700_000_000_000},{seq:1,from:id,to:'d:d0',fen:100,actor:'u1',actor_name:'管理员甲',via:'console',reason:null,at:1_699_999_000_000}]}};
  }
  if(url.pathname.endsWith('/charges'))return {status:200,body:{account:params.get('who'),items:CHARGES.filter(item=>item.created_at<Number(params.get('before')??Infinity)),next:null}};
  if(url.pathname.endsWith('/transfer')&&method==='POST'){
   if(session==='c')return {status:403,body:{code:'forbidden',reason:'你不能动这笔钱（只能分你管得着的额度）'}};
   if(body.fen>limit)return {status:409,body:{code:'not_enough',reason:'这个池子里剩的钱不够'}};
   return {status:201,body:{repeated:false,legs:[{from:body.from,to:body.to,fen:body.fen}]}};
  }
  return {status:404,body:{code:'not_found',reason:'not_found'}};
 }
 return {credit,calls};
}
