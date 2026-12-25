/** The production account gateway and offline replay expose no market pages, assets or public policy. */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createMarketProxy} from './market-proxy.mjs';
import {createAccountServer} from './gateway.mjs';
import {archivedMarketServer} from './test-fixtures/archived-market.mjs';
import {openStore} from './store.mjs';

const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port)));
async function close(server){server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));}

for(const web of [undefined,'bots-and-skills','skills']){
 test('retired assets and public policy stay closed on '+(web?'the '+web+' replay':'the account gateway'),async t=>{
  const root=await mkdtemp(join(tmpdir(),'muse-market-assets-'));
  let market,upstream,server,forwarded=0;
  t.after(async()=>{
   await market?.close();
   if(server)await close(server);
   if(upstream)await close(upstream);
   await rm(root,{recursive:true,force:true});
  });
  const store=await openStore(join(root,'accounts.json'));
  if(web){
   const secretFile=join(root,'secret');
   await writeFile(secretFile,'r'.repeat(48),{mode:0o600});
   upstream=http.createServer((_req,res)=>{forwarded++;res.end('{}');});
   market=await createMarketProxy({upstream:await listen(upstream),secretFile,archiveBytes:1024,requestTimeoutMs:5000,web});
  }
  server=market?archivedMarketServer({store,market,workspaceMode:'desktop'}):createAccountServer({store,workspaceMode:'desktop'});
  const origin=await listen(server);
  for(const path of ['/market','/market/client.js','/market/style.css','/market/catalog.css','/market/protocol.js','/market/config.json','/market/missing.js']){
   for(const method of ['GET','HEAD']){
    const response=await fetch(origin+path,{method,redirect:'manual',signal:AbortSignal.timeout(15000)});
    assert.equal(response.status,404,path);
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');
    assert.equal(response.headers.get('cache-control'),'no-store');
    if(method==='HEAD')assert.equal(await response.text(),'');
    else assert.deepEqual(await response.json(),{error:'market-disabled'});
   }
  }
  assert.equal(forwarded,0);
 });
}
