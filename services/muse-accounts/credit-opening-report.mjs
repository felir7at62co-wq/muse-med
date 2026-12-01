/**
 * Read-only report of the one-time opening grant: why each enabled account has or lacks it. Prints counts and, for enabled
 * accounts without a grant, only the opaque account id, its creation time, how many Feishu identities it has and the day
 * of its last sign-in; never names, usernames or credentials. Opens both files read-only and changes nothing.
 *
 * Usage: node credit-opening-report.mjs --accounts <accounts.json> --credit <credit.sqlite> --before <ISO cutoff>
 */
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {parseArgs} from 'node:util';

const {values}=parseArgs({options:{accounts:{type:'string'},credit:{type:'string'},before:{type:'string'}}});
const before=Date.parse(values.before??'');
if(!values.accounts||!values.credit||!Number.isFinite(before))throw Error('Usage: --accounts <file> --credit <file> --before <ISO time>');
const accounts=JSON.parse(readFileSync(values.accounts,'utf8')).accounts;
const db=new DatabaseSync(values.credit,{readOnly:true});
const granted=new Set(db.prepare("SELECT DISTINCT substr(request_key,9) id FROM transfers WHERE request_key LIKE 'opening:%'").all().map(row=>row.id));
const funded=new Set(db.prepare("SELECT substr(id,3) id FROM wallets WHERE id LIKE 'p:%' AND received>0").all().map(row=>row.id));
const count={total:accounts.length,disabled:0,no_created_at:0,created_after_cutoff:0,granted:0,enabled_without_grant:0,of_those_funded_otherwise:0};
const missing=[];
for(const item of accounts){
 const created=Date.parse(item.createdAt);
 if(!Number.isFinite(created))count.no_created_at++;
 if(item.disabled){count.disabled++;continue;}
 if(granted.has(item.id)){count.granted++;continue;}
 if(Number.isFinite(created)&&created>=before)count.created_after_cutoff++;
 count.enabled_without_grant++;if(funded.has(item.id))count.of_those_funded_otherwise++;
 missing.push([item.id,Number.isFinite(created)?new Date(created).toISOString():'-',`feishu:${(item.feishuIdentities??[]).length}`,`last:${item.lastLoginAt?String(item.lastLoginAt).slice(0,10):'-'}`,funded.has(item.id)?'funded':'']);
}
console.log(JSON.stringify(count));
for(const row of missing)console.log(row.join(' ').trim());
