import test from 'node:test';
import assert from 'node:assert/strict';
import {integrityFixture} from './test/workbench-integrity-fixture.mjs';

test('#51 an authoritative chosen summary keeps the 201st-page omission playable without per-clip reads',async t=>{
 const fixture=await integrityFixture();t.after(()=>fixture.close());
 const before=await (await fetch(fixture.origin+fixture.path)).text();
 assert.match(before,new RegExp('workbench/clip\\?id='+fixture.selected.id));
 fixture.add201();
 const after=await (await fetch(fixture.origin+fixture.path)).text();
 const card=after.slice(after.indexOf('id="'+fixture.shots[0].id+'"'),after.indexOf('</article>',after.indexOf('id="'+fixture.shots[0].id+'"')));
 assert.equal(fixture.selectedSummary().chosen.id,fixture.selected.id);
 assert.equal(fixture.selectedSummary().chosen.state,'done');
 assert.match(card,new RegExp('workbench/clip\\?id='+fixture.selected.id));
 assert.doesNotMatch(card,/还没出|出这一镜|第 null 版|第 undefined 版/);
 assert.match(after,/版本记录未读全/);
 assert.equal(fixture.loads.clip,0);assert.equal(fixture.loads.gen,0);assert.equal(fixture.loads.writes,0);
 const media=await fetch(fixture.origin+'/console/workbench/clip?id='+fixture.selected.id,{redirect:'manual'});assert.equal(media.status,302);
});

test('#51 withdrawal returns a replaceable empty region and the native media route still refuses access',async t=>{
 const fixture=await integrityFixture({withdrawal:true});t.after(()=>fixture.close());
 const before=await (await fetch(fixture.origin+fixture.path)).text();assert.match(before,/data-live-part="wb"/);assert.match(before,/<video /);
 const mediaPath=fixture.origin+'/console/workbench/clip?id='+fixture.selected.id;
 assert.equal((await fetch(mediaPath,{redirect:'manual'})).status,302);
 fixture.withdraw();
 const part=await fetch(fixture.origin+fixture.path+'&part=wb');assert.equal(part.status,200);
 const html=await part.text();assert.match(html,/data-live-part="wb"/);assert.match(html,/data-live-reset/);assert.doesNotMatch(html,/<video |class="vc|workbench\/clip\?/);
 assert.equal((await fetch(mediaPath,{redirect:'manual'})).status,404);
 assert.equal(fixture.loads.gen,0);assert.equal(fixture.loads.writes,0);
});

test('#51 incomplete legacy summaries show unknown instead of offering an apparent first generation',async t=>{
 const fixture=await integrityFixture({omitSummaries:true});t.after(()=>fixture.close());fixture.add201();
 const html=await (await fetch(fixture.origin+fixture.path)).text();
 const card=html.slice(html.indexOf('id="'+fixture.shots[0].id+'"'),html.indexOf('</article>',html.indexOf('id="'+fixture.shots[0].id+'"')));
 assert.match(card,/片段状态未核实|记录未读全/);assert.doesNotMatch(card,/还没出|出这一镜/);
 assert.equal(fixture.loads.clip,0);assert.equal(fixture.loads.gen,0);assert.equal(fixture.loads.writes,0);
});

test('an expired sign-in refuses regions, polling and media; a new sign-in still needs project access',async t=>{
 const fixture=await integrityFixture({withdrawal:true});t.after(()=>fixture.close());
 const media=fixture.origin+'/console/workbench/clip?id='+fixture.selected.id;
 assert.equal((await fetch(fixture.origin+fixture.path)).status,200);
 fixture.expire();
 for(const path of [fixture.path+'&part=wb','/console/live?topics=video&since=0','/console/workbench/clip?id='+fixture.selected.id]){
  const response=await fetch(fixture.origin+path,{redirect:'manual'});assert.equal(response.status,401);
  const html=await response.text();assert.match(html,/请先登录/);assert.match(html,/href="\/account"/);assert.doesNotMatch(html,/合成镜头|class="vc|<video /);
 }
 fixture.withdraw();fixture.signIn();
 assert.equal((await fetch(media,{redirect:'manual'})).status,404);
 assert.doesNotMatch(await (await fetch(fixture.origin+fixture.path+'&part=wb')).text(),/<video |class="vc/);
 fixture.restore();
 assert.equal((await fetch(media,{redirect:'manual'})).status,302);
 assert.match(await (await fetch(fixture.origin+fixture.path+'&part=wb')).text(),/<video /);
 assert.equal(fixture.loads.gen,0);assert.equal(fixture.loads.writes,0);
});
