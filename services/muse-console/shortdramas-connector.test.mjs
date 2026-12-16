/** The 短剧创作者中心 card's words: what each station answer says about the connection, the notice after a form, and what the card shows and never shows. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {shortdramasConnectorCard,shortdramasConnectorState,shortdramasNotice} from './pages/shortdramas-connector.mjs';

const NOW=Date.parse('2026-12-08T12:00:00Z');
const status=(patch={})=>({manageable:true,saved:true,updatedAt:'2026-12-08T10:00:00Z',cookieExpiresAt:null,paused:false,lastRead:null,budget:{usedToday:3,limit:500},...patch});
const ok={status:'ok',reason:null,finishedAt:'2026-12-08T11:00:00Z',returned:100};
const failed=reason=>({status:'failed',reason,finishedAt:'2026-12-08T11:00:00Z'});
const state=(value,extra={})=>shortdramasConnectorState({status:value,now:NOW,...extra});

test('a status that cannot be read, or has no Cookie yet, is told apart from a saved one',()=>{
 assert.deepEqual(state(null),{dot:'off',label:'暂不可用',lines:['数据站没给出短剧创作者中心的连接状态，稍后刷新']});
 assert.equal(state({error:'unreachable'}).label,'暂不可用');
 assert.deepEqual(state(status({saved:false,updatedAt:null})),{dot:'off',label:'没填',lines:[]});
 assert.equal(state(status()).label,'已保存，还没读过');
});

test('a read that went through reads as connected and shows the count, the time and the day\'s budget',()=>{
 const connected=state(status({lastRead:ok}));
 assert.deepEqual([connected.dot,connected.label],['ok','已连接']);
 assert.match(connected.lines.join(' '),/最近一次读取：成功，100 条/);
 assert.match(connected.lines.join(' '),/今天已读取 3 次，上限 500 次/);
 assert.equal(state(status({lastRead:{status:'ok',reason:null,finishedAt:'2026-12-08T11:00:00Z'}})).label,'已连接');
});

test('a failed read says why in words, and an expired login asks for a new Cookie',()=>{
 const risk=state(status({lastRead:failed('risk-control')}));
 assert.deepEqual([risk.dot,risk.label],['bad','读取失败']);
 assert.match(risk.lines[0],/最近一次读取失败：创作者中心要求检查账号安全/);
 assert.match(state(status({lastRead:failed('network')})).lines[0],/数据站连不上创作者中心/);
 assert.match(state(status({lastRead:failed('budget-exhausted')})).lines[0],/今天的读取次数用完了/);
 assert.match(state(status({lastRead:failed('something-new')})).lines[0],/读取未完成/);
 const expired=state(status({lastRead:failed('login-expired')}));
 assert.deepEqual([expired.dot,expired.label],['warn','已过期']);
 assert.match(expired.lines.join(' '),/已停止读取。重新复制 Cookie，在下面更新凭证后恢复/);
});

test('a Cookie saved after the last read, or a pause lifted since, waits for the next read; a pause shows as 已暂停',()=>{
 const again=state(status({updatedAt:'2026-12-08T11:30:00Z',lastRead:failed('login-expired')}));
 assert.deepEqual([again.dot,again.label],['off','已更新，等下一次读取']);
 assert.equal(state(status({lastRead:failed('paused')})).label,'已更新，等下一次读取');
 const paused=state(status({paused:true,lastRead:ok}));
 assert.deepEqual([paused.dot,paused.label],['off','已暂停']);
 assert.match(paused.lines.join(' '),/最近一次读取：成功/);
});

test('the Cookie end date shows, ends the connection past it and warns ahead of it only when asked',()=>{
 const soon=status({lastRead:ok,cookieExpiresAt:'2026-12-09T12:00:00Z'});
 const plain=state(soon);
 assert.deepEqual([plain.dot,plain.label],['ok','已连接']);assert.match(plain.lines[0],/Cookie 将在 .* 到期/);
 const warned=state(soon,{warnMs:3*86_400_000});
 assert.deepEqual([warned.dot,warned.label],['warn','快到期']);
 assert.equal(state(status({lastRead:failed('risk-control'),cookieExpiresAt:'2026-12-09T12:00:00Z'}),{warnMs:3*86_400_000}).label,'读取失败','a failure is never hidden behind the warning');
 const past=state(status({lastRead:ok,cookieExpiresAt:'2026-12-07T12:00:00Z'}));
 assert.deepEqual([past.dot,past.label],['warn','已过期']);
 assert.match(past.lines[0],/Cookie 已在 .* 到期/);assert.match(past.lines.join(' '),/已停止读取。重新复制 Cookie/,'the station refuses an expired Cookie before reading, so the card does not wait for a read');
 assert.equal(state(status({lastRead:ok,cookieExpiresAt:'not a date'})).label,'已连接');
});

test('the notice after a form names what was done or why the station refused',()=>{
 assert.deepEqual(shortdramasNotice(new URLSearchParams('n=shortdramas-saved')),{text:'短剧创作者中心凭证已加密保存',bad:false});
 assert.match(shortdramasNotice(new URLSearchParams('n=shortdramas-nochange')).text,/留空表示不更新/);
 assert.equal(shortdramasNotice(new URLSearchParams('n=shortdramas-paused')).text,'已暂停读取');
 assert.match(shortdramasNotice(new URLSearchParams('e=400')).text,/Cookie 格式不对/);
 assert.deepEqual(shortdramasNotice(new URLSearchParams('e=400&w=Cookie 里有换行或控制字符')),{text:'Cookie 没有保存：Cookie 里有换行或控制字符',bad:true});
 assert.equal(shortdramasNotice(new URLSearchParams('e=400&w=请求内容不对')).text,'没有生效：请求内容不对');
 assert.match(shortdramasNotice(new URLSearchParams('e=400&w=任何别的话')).text,/Cookie 格式不对/,'a sentence the station did not give never reaches the page');
 assert.match(shortdramasNotice(new URLSearchParams('e=503&w=Cookie 太长')).text,/凭证存储尚未配置/);
 assert.match(shortdramasNotice(new URLSearchParams('e=503')).text,/凭证存储尚未配置/);
 assert.match(shortdramasNotice(new URLSearchParams('e=403')).text,/只有管理员/);
 assert.match(shortdramasNotice(new URLSearchParams('e=timeout')).text,/没有确认是否生效/);
 assert.equal(shortdramasNotice(new URLSearchParams('e=418')).bad,true);
 assert.equal(shortdramasNotice(new URLSearchParams('n=other')),null);
 assert.equal(shortdramasNotice(new URLSearchParams('')),null);
});

const card=(value,extra={})=>shortdramasConnectorCard({base:'/console',csrf:'tok',status:value,now:NOW,...extra});

test('the card has the write-only Cookie form, the pause switch and the trial read, and never fills the Cookie back in',()=>{
 const html=card(status({lastRead:ok}));
 assert.match(html,/id="shortdramas"/);assert.match(html,/短剧创作者中心/);
 assert.match(html,/<form class="sdcred" method="post" action="\/console\/data\/shortdramas">/);
 assert.match(html,/<textarea name="cookie"[^>]*maxlength="16384"/);assert.doesNotMatch(html,/<textarea name="cookie"[^>]*required/);
 assert.match(html,/<summary class="btn">更新凭证<\/summary>/);assert.doesNotMatch(html,/<details class="sdform" open>/);
 assert.match(html,/action="\/console\/data\/shortdramas\/settings"[^]*name="paused" value="1"[^]*暂停读取/);
 assert.match(html,/action="\/console\/data\/shortdramas\/probe"[^]*试读一次/);
 assert.match(html,/name="csrf" value="tok"/);
 assert.match(html,/action="\/console\/data\/shortdramas\/sync"[^]*name="board"/);
 for(const board of ['hongguo_hot','hongguo_rating','hongguo_upcoming','douyin_hot'])assert.match(html,new RegExp('value="'+board+'"'));
 assert.match(card(status({paused:true,lastRead:ok})),/type="submit" disabled>同步一次/);
 assert.match(html,/公司数据，凭证由管理员维护。同步只更新所选榜单。/);
 assert.match(card(status({paused:true,lastRead:ok})),/name="paused" value="0"[^]*恢复读取/);
 const fresh=card(status({saved:false,updatedAt:null}));
 assert.match(fresh,/填写凭证/);assert.match(fresh,/<textarea name="cookie"[^>]*required/);assert.match(fresh,/<details class="sdform" open>/);
 assert.doesNotMatch(fresh,/试读一次|暂停读取|同步一次/,'nothing to pause or try before a Cookie is saved');
 assert.match(card(status({manageable:false})),/凭证存储未配置，请联系管理员/);
 assert.doesNotMatch(card(status({manageable:false})),/<textarea/);
 assert.match(card(null),/暂不可用/);assert.doesNotMatch(card(null),/<form/);
 assert.match(card(status(),{focused:true}),/<h2 class="st2" id="shortdramas">短剧创作者中心<\/h2><div class="card cc on">/,'a section like 抖音账号 and 绿泡泡采集 on 设置');
});

test('the trial read shows the count and the top three, and every value passes through escape',()=>{
 const probe={ok:true,reason:null,finishedAt:'2026-12-08T11:59:00Z',returned:100,sample:[{rank:1,title:'<b>测试剧1</b>'},{rank:2,title:'测试剧2'},{rank:3,title:'测试剧3'}]};
 const html=card(status({lastRead:ok}),{probe});
 assert.match(html,/试读成功：读到 100 条/);assert.match(html,/第 1 名 &lt;b&gt;测试剧1&lt;\/b&gt;；第 2 名 测试剧2；第 3 名 测试剧3/);
 assert.doesNotMatch(html,/<b>测试剧1/);
 assert.match(card(status({lastRead:ok}),{probe:{ok:false,reason:'risk-control',finishedAt:'2026-12-08T11:59:00Z',returned:0,sample:[]}}),/试读失败：创作者中心要求检查账号安全/);
 assert.match(card(status({lastRead:ok}),{notice:{text:'已暂停读取',bad:false}}),/class="good" role="status">已暂停读取/);
 assert.match(card(status({lastRead:ok}),{notice:{text:'没成功',bad:true}}),/<details class="sdform" open>/,'a refused save leaves the form open');
});
