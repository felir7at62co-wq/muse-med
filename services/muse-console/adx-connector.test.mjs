/** The ADX card's status words: what each answer of the station says about the connection, and the notice after the form. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {adxConnectorState,adxNotice} from './pages/adx-connector.mjs';

const NOW=Date.parse('2026-12-07T04:00:00Z');
const saved=(patch={})=>({saved:true,manageable:true,updatedAt:'2026-12-01T00:00:00Z',cookieExpiresAt:null,...patch});
const board=(lastAttempt,patch={})=>({configured:true,latest:{boardDate:'2026-12-06',observedAt:'2026-12-07T01:00:00Z',coverage:{total:99,pagesRead:2},entries:[]},lastAttempt,...patch});
const done={status:'complete',reason:null,finishedAt:'2026-12-07T01:10:00Z',detail:null};
const failed=reason=>({status:'failed',reason,finishedAt:'2026-12-07T03:00:00Z',detail:null});
const state=(credentials,answer,extra={})=>adxConnectorState({credentials,board:answer,now:NOW,...extra});

test('an unreadable or empty credential record is told apart from a saved one',()=>{
 assert.deepEqual(state(null,null),{dot:'off',label:'暂不可用',lines:['数据站没给出 ADX 连接状态，稍后刷新']});
 assert.equal(state({error:'unreachable'},board(null)).label,'暂不可用');
 assert.deepEqual(state({saved:false,manageable:true,updatedAt:null},board(null)),{dot:'off',label:'没填',lines:[]});
 assert.equal(state(saved(),null).label,'已保存');
 assert.equal(state(saved(),{error:'timeout'}).label,'已保存');
});

test('a collection that went through reads as connected, with the board it made',()=>{
 const connected=state(saved(),board(done));
 assert.equal(connected.dot,'ok');assert.equal(connected.label,'已连接');
 assert.match(connected.lines[0],/2026-12-06，共 99 部，采集于/);
 assert.equal(state(saved(),board(null)).label,'已保存，等第一次采集');
 assert.match(state(saved(),board(null,{latest:null,configured:false})).lines.join(' '),/还没有读到过完整榜单[^]*采集端尚未配置/);
 const old=state(saved(),board(done,{latest:{boardDate:'2026-12-03',observedAt:'2026-12-04T01:00:00Z',coverage:{total:99,pagesRead:2},entries:[]}}));
 assert.deepEqual([old.dot,old.label],['warn','超过 2 天没有新榜单']);
});

test('a failed collection says why, and credentials saved since then wait for the next one',()=>{
 const expired=state(saved(),board(failed('login-expired')));
 assert.deepEqual([expired.dot,expired.label],['warn','已过期']);
 assert.match(expired.lines[0],/最近一次采集失败：ADX 登录已过期/);assert.match(expired.lines.join(' '),/重新导出 Cookie/);
 const vpn=state(saved(),board(failed('vpn-auth')));
 assert.deepEqual([vpn.dot,vpn.label],['warn','等 VPN']);assert.match(vpn.lines.join(' '),/核对 VPN 账号、密码和配置/);
 assert.deepEqual(['dot','label'].map(key=>state(saved(),board(failed('vpn-down')))[key]),['warn','等 VPN']);
 assert.deepEqual(['dot','label'].map(key=>state(saved(),board(failed('network')))[key]),['bad','失败']);
 assert.match(state(saved(),board(failed('something-new'))).lines[0],/采集未完成/);
 const again=state(saved({updatedAt:'2026-12-07T03:30:00Z'}),board(failed('login-expired')));
 assert.deepEqual([again.dot,again.label],['off','已更新，等下一次采集']);
});

test('a board far shorter than the last one waits for confirmation and says how many were read',()=>{
 const suspect=state(saved(),board({status:'suspect',reason:'shrunk',finishedAt:'2026-12-07T03:00:00Z',detail:{total:40,previousTotal:99}}));
 assert.deepEqual([suspect.dot,suspect.label],['warn','待确认']);
 assert.match(suspect.lines[0],/只读到 40 部，上次完整榜单 99 部，没有替换/);
});

test('the Cookie end date shows, ends the connection past it and warns ahead of it only when asked',()=>{
 const soon=saved({cookieExpiresAt:'2026-12-08T04:00:00Z'});
 const plain=state(soon,board(done));
 assert.deepEqual([plain.dot,plain.label],['ok','已连接']);assert.match(plain.lines[0],/Cookie 将在 .* 到期/);
 const warned=state(soon,board(done),{warnMs:3*86_400_000});
 assert.deepEqual([warned.dot,warned.label],['warn','快到期']);
 // A failure is never hidden behind the warning.
 assert.equal(state(soon,board(failed('vpn-down')),{warnMs:3*86_400_000}).label,'等 VPN');
 const past=state(saved({cookieExpiresAt:'2026-12-06T04:00:00Z'}),board(done));
 assert.deepEqual([past.dot,past.label],['warn','已过期']);
 assert.match(past.lines[0],/Cookie 已在 .* 到期/);assert.match(past.lines.join(' '),/重新导出 Cookie/);
 assert.equal(state(saved({cookieExpiresAt:'not a date'}),board(done)).label,'已连接');
});

test('the notice after the form names a saved update or why the station refused',()=>{
 assert.deepEqual(adxNotice(new URLSearchParams('n=adx-saved')),{text:'ADX 凭证已加密保存',bad:false});
 assert.match(adxNotice(new URLSearchParams('e=422')).text,/VPN 配置或证书没有通过检查/);
 assert.match(adxNotice(new URLSearchParams('e=400')).text,/填得不全或格式不对/);
 assert.match(adxNotice(new URLSearchParams('e=timeout')).text,/没有确认是否保存/);
 assert.equal(adxNotice(new URLSearchParams('e=418')).bad,true);
 assert.equal(adxNotice(new URLSearchParams('n=other')),null);
 assert.equal(adxNotice(new URLSearchParams('')),null);
});
