// Read-only: the owner's ledger wallet (spent, held, left, in yuan). Opens credit.sqlite read-only; prints three numbers only.
import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync('/var/lib/muse/accounts/credit/credit.sqlite',{readOnly:true});
const r=db.prepare("SELECT received,given,spent,held FROM wallets WHERE id='p:e09df2b74ccdc10c'").get();
const y=v=>(Number(v)/1e6).toFixed(2);
console.log(`owner wallet ${new Date(Date.now()+28800000).toISOString().slice(0,16).replace('T',' ')} CST: spent ¥${y(r.spent)} held ¥${y(r.held)} left ¥${y(Number(r.received)-Number(r.given)-Number(r.spent)-Number(r.held))}`);
