// The old monthly quota pages (adminQuotaBody, leadQuotaBody in pages/usage.mjs) are gone because nothing can open them:
// 额度 is the ledger page (pages/quota.mjs), and every monthly write answers 410.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as usage from '../pages/usage.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const read=path=>readFileSync(path,'utf8');
const sources=(dir=root)=>readdirSync(dir).flatMap(name=>{
 const path=join(dir,name);
 if(['node_modules','fixtures','deployment','.git'].includes(name))return [];
 if(statSync(path).isDirectory())return sources(path);
 return /\.mjs$/.test(name)&&!name.endsWith('.test.mjs')&&!name.endsWith('.spec.mjs')?[path]:[];
});

test('pages/usage.mjs no longer exports the monthly bodies and keeps the pages that are routed',()=>{
 assert.equal(usage.adminQuotaBody,undefined);assert.equal(usage.leadQuotaBody,undefined);
 assert.equal(typeof usage.usageBody,'function');assert.equal(typeof usage.personBody,'function');
 const source=read(join(root,'pages/usage.mjs'));
 assert.doesNotMatch(source,/adminQuotaBody|leadQuotaBody|\/quota\/(department|groups|members|people)/);
});

test('nothing imports or calls them, so no route could ever have reached them',()=>{
 const users=sources().filter(path=>/adminQuotaBody|leadQuotaBody/.test(read(path))).map(path=>relative(root,path));
 assert.deepEqual(users,[]);
 const server=read(join(root,'server.mjs'));
 assert.match(server,/import \{[^}]*usageBody[^}]*\} from '\.\/pages\/usage\.mjs'/);
});

test('the monthly writes are still refused with 410 before any handler runs',()=>{
 const server=read(join(root,'server.mjs'));
 const retired=/const RETIRED_QUOTA_WRITES=new Set\(\[([^\]]*)\]\)/.exec(server);
 assert.ok(retired,'the retired list is there');
 for(const path of ['/quota/groups','/quota/people','/quota/person','/quota/department','/quota/members','/leads'])assert.ok(retired[1].includes(`'${path}'`),path);
 assert.match(server,/if\(RETIRED_QUOTA_WRITES\.has\(path\)\)throw status\('quota_retired',410\)/);
});
