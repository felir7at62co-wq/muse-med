import { once } from 'node:events';
import { createServer } from 'node:http';
import { openExport } from '../export.mjs';
import { createFeishuSchedule, openFeishuScheduleJournal } from '../feishu-schedule.mjs';
import { generationsSchema } from '../generations.mjs';
import { createConsole, STATE_SCHEMAS } from '../server.mjs';
import { formSecret, openState } from '../state.mjs';

const base = '/console';
const path = base + '/tasks/feishu';
const options = names => ({ options: names.map((name, index) => ({ name, id: 'opt' + index })) });
const definitions = [
  ['Project', '剧名', 1], ['Status', '交付状态', 3, options(['待交付', '已交付'])],
  ['Style', '风格', 3, options(['3D漫剧', '2D漫剧', '真人短剧'])],
  ['Kickoff', '开工日期', 5], ['Deadline', '交付日期', 5],
  ['Owner', '负责人', 11], ['Progress', '制作进度', 3], ['Episodes', '集数', 2],
  ['Board', '分表', 1], ['Copyright', '小说版权', 1], ['ProjectLink', '项目链接', 15],
  ['Team', '制作组', 1], ['Script', '剧本链接', 15], ['Assets', '素材链接', 15],
  ['Platform', '平台', 1], ['Priority', '优先级', 3], ['Phase', '制作阶段', 3],
  ['Review', '审片进度', 1], ['Budget', '预算', 2], ['Duration', '时长（分钟）', 2],
  ['Genre', '题材', 1], ['Created', '登记日期', 5], ['Notes', '备注', 1],
];
const fields = definitions.map(([id, field_name, type, property]) => ({ field_id: 'fld' + id, field_name, type, property }));
const day = value => value ? Date.parse(value + 'T00:00:00+08:00') : null;
const projects = [
  ['山海来信', '3D漫剧', '2026-11-12', '2026-11-26', '已交付', '林遥', '已完成', 48, '奇幻冒险'],
  ['街角的冬日咖啡馆', '2D漫剧', '2026-11-20', '2026-12-05', '待交付', '陈晨', '制作中', 36, '都市温情'],
  ['长街旧梦', '真人短剧', '2026-11-22', '2026-12-09', '待交付', '苏宁', '审片中', 60, '年代情感'],
  ['海边邮局', '3D漫剧', '2026-11-26', '2026-12-14', '待交付', '沈舟', '分镜中', 42, '轻奇幻'],
  ['给春天的信', '2D漫剧', '2026-11-27', '2026-12-10', '待交付', '陈晨', '制作中', 32, '校园成长'],
  ['北城十二夜', '真人短剧', '2026-11-03', '2026-11-25', '已交付', '苏宁', '已完成', 72, '都市悬疑'],
  ['云上的小镇', '3D漫剧', '', '', '', '林遥', '待排期', 24, '幻想冒险'],
  ['四季车站', '2D漫剧', '', '', '', '', '待排期', 30, '日常治愈'],
  ['雾起南桥', '真人短剧', '2026-11-29', '2026-12-15', '待交付', '苏宁', '分镜中', 50, '民国悬疑'],
  ['听风的人', '2D漫剧', '2026-11-16', '2026-12-02', '待交付', '陈晨', '审片中', 28, '青春成长'],
  ['拾光旅人', '3D漫剧', '2026-11-10', '2026-11-24', '已交付', '沈舟', '已完成', 36, '奇幻冒险'],
  ['凌晨剧场', '真人短剧', '', '', '', '', '待排期', 44, '都市情感'],
];
const rows = new Map(projects.map(([title, style, start, end, status, owner, progress, episodes, genre], index) => {
  const id = 'recLocalDemo' + (index + 1);
  return [id, { record_id: id, fields: {
    剧名: title, 交付状态: status, 风格: style, 开工日期: day(start), 交付日期: day(end),
    负责人: owner ? [{ name: owner }] : [], 制作进度: progress, 集数: episodes, 分表: '排期示例',
    题材: genre, 登记日期: day('2026-11-30'), 备注: index === 0 ? '本地示例记录' : '',
  }}];
}));
let sequence = rows.size;
const api = {
  async view() { return { view_name: '制作任务排期 · 本地预览' }; },
  async fields() { return structuredClone(fields); },
  async list() { return structuredClone([...rows.values()]); },
  async get(id) { return structuredClone(rows.get(id)); },
  async create(data) {
    const row = { record_id: 'recLocalDemo' + ++sequence, fields: structuredClone(data) };
    rows.set(row.record_id, row);
    return structuredClone(row);
  },
  async update(id, data) { Object.assign(rows.get(id).fields, structuredClone(data)); },
};
const mapping = {
  project: { id: 'fldProject', type: 1 }, style: { id: 'fldStyle', type: 3 },
  kickoff: { id: 'fldKickoff', type: 5 }, deadline: { id: 'fldDeadline', type: 5 },
  board: { id: 'fldBoard', type: 1 }, copyright: { id: 'fldCopyright', type: 1 },
  notes: { id: 'fldNotes', type: 1 }, jingliuProjectId: { id: 'fldProjectLink', type: 15 },
  delivered: { id: 'fldStatus', type: 3, deliveredOption: 'opt1', pendingOption: null },
};
const segments = { version: 'preview', undecided: '未定', segments: [{ id: 'demo', name: '示例', main: true, gender: null, words: [] }] };
const state = openState(':memory:', { schemas: STATE_SCHEMAS });
const records = openExport(':memory:');
const journal = openFeishuScheduleJournal(':memory:');
generationsSchema(records);
let handler;
let expectedHost;
const server = createServer((req, res) => {
  if (req.headers.host !== expectedHost) { res.writeHead(421).end(); return; }
  if (req.url === '/preview-source') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<meta charset="utf-8"><title>本地预览数据</title><p>此预览使用本机内存中的示例数据。</p><a href="' + path + '">返回飞书任务表</a>');
    return;
  }
  handler(req, res);
}).listen(0, '127.0.0.1');
await once(server, 'listening');
expectedHost = '127.0.0.1:' + server.address().port;
const origin = 'http://' + expectedHost;
const id = 'local-preview-admin';
const account = { id, name: '本地预览', admin: true };
// The preview has no money ledger: every ledger read is refused with the reason the 额度 and 用量 pages then show.
const gateway = {
  async viewer() { return { state: 'signed-in', session: 'local-preview', account }; },
  async credit() {
    return { status: 503, body: { code: 'credit_unavailable', reason: '本地预览没有接网关的额度账本，额度和用量要连上网关才有数据' } };
  },
};
const org = { current() { return { members: [account], organization: { departments: [] } }; } };
const feishuSchedule = createFeishuSchedule({
  api, scope: 'local-preview', mapping, viewUrl: origin + '/preview-source', publicOrigin: origin, journal,
});
handler = createConsole({
  config: { basePath: base, publicOrigin: origin, loginPath: '/account', roles: { owner: id, admins: [id] } },
  prices: { cost: () => null }, gateway, records: () => records, state, org, secret: formSecret(state), segments, feishuSchedule,
});
console.log(origin + path);
