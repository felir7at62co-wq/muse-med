import test from 'node:test';
import assert from 'node:assert/strict';
import {serviceStates} from './status.mjs';

test('each service carries its unit, its systemd state and its last start in milliseconds when the zone is known',async()=>{
 const shown={
  'muse-cloud.service':'ActiveState=active\nSubState=running\nActiveEnterTimestamp=Sat 2026-12-05 09:32:48 CST\nNRestarts=2\n',
  'muse-data-web.service':'ActiveState=failed\nSubState=failed\nActiveEnterTimestamp=Fri 2026-12-04 01:00:00 UTC\nNRestarts=0\n',
  'other.service':'ActiveState=active\nSubState=exited\nActiveEnterTimestamp=Fri 2026-12-04 01:00:00 PST\nNRestarts=0\n',
 };
 const run=(command,args,options,done)=>shown[args[1]]?done(null,shown[args[1]]):done(new Error('no unit'));
 const services=['muse-cloud.service','muse-data-web.service','other.service','gone.service'].map(unit=>({id:unit,name:unit,unit,release:null}));
 assert.deepEqual((await serviceStates(services,{run})).map(item=>[item.unit,item.state,item.sinceAt,item.restarts]),[
  ['muse-cloud.service','running',Date.parse('2026-12-05T01:32:48Z'),2],
  ['muse-data-web.service','failed',Date.parse('2026-12-04T01:00:00Z'),0],
  ['other.service','exited',null,0],
  ['gone.service','unknown',null,null]]);
});

test('a one-shot unit says so, with the result and the end of its last run',async()=>{
 const shown='ActiveState=inactive\nSubState=dead\nActiveEnterTimestamp=\nInactiveEnterTimestamp=Sat 2026-12-05 23:30:01 CST\nNRestarts=0\nType=oneshot\nResult=success\n';
 const run=(command,args,options,done)=>done(null,shown);
 const [item]=await serviceStates([{id:'x',name:'x',unit:'muse-console-export.service',release:null}],{run});
 assert.deepEqual([item.state,item.sinceAt,item.endedAt,item.oneshot,item.result],['inactive',null,Date.parse('2026-12-05T15:30:01Z'),true,'success']);
});
