/** Resolve Feishu field IDs to current names and convert schedule cells at the API. */
const TYPE = Object.freeze({TEXT:1, NUMBER:2, SINGLE_SELECT:3, DATE:5, CHECKBOX:7, PERSON:11, HYPERLINK:15});
const FIELD_ID = /^fld[A-Za-z0-9]{1,127}$/u;
const RECORD_ID = /^rec[A-Za-z0-9]{1,127}$/u;
const PROJECT_ID = /^[A-Za-z0-9_-]{1,32}$/u;
const PERSON_ID = /^ou_[A-Za-z0-9]{1,128}$/u;
const DAY = /^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$/u;
const BEIJING_OFFSET = 8 * 3_600_000;
const MAPPING = {
 project: {types:[TYPE.TEXT], blank:''},
 style: {types:[TYPE.TEXT,TYPE.SINGLE_SELECT], blank:''},
 delivered: {types:[TYPE.CHECKBOX,TYPE.SINGLE_SELECT], blank:false},
 jingliuProjectId: {types:[TYPE.TEXT,TYPE.HYPERLINK], blank:''},
 workshopScriptId: {types:[TYPE.TEXT,TYPE.NUMBER], blank:null},
 workshopVersion: {types:[TYPE.TEXT,TYPE.NUMBER], blank:null},
 kickoff: {types:[TYPE.DATE], blank:''},
 deadline: {types:[TYPE.DATE], blank:''},
 board: {types:[TYPE.TEXT,TYPE.SINGLE_SELECT], blank:''},
 copyright: {types:[TYPE.TEXT,TYPE.SINGLE_SELECT], blank:''},
 notes: {types:[TYPE.TEXT], blank:''},
 editorId: {types:[TYPE.PERSON], blank:''},
 generationId: {types:[TYPE.PERSON], blank:''},
 assetId: {types:[TYPE.PERSON], blank:''},
};
const REQUIRED = ['project', 'delivered'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = (value, pattern) => typeof value === 'string' && pattern.test(value);
const optional = value => value === null || value === undefined || value === '';

function fail(message, status) {
 return Object.assign(new Error(message), {status});
}

function invalidCell(key) {
 return fail(`映射字段 ${key} 的飞书值无效。`, 502);
}

function invalidInput(key) {
 return fail(`排期字段 ${key} 的值无效。`, 400);
}

function dayFromTimestamp(value) {
 if (!Number.isSafeInteger(value)) return null;
 const local = new Date(value + BEIJING_OFFSET);
 if (!Number.isFinite(local.valueOf())) return null;
 const day = local.toISOString().split('T')[0];
 return DAY.test(day) ? day : null;
}

function textValue(value) {
 if (typeof value === 'string') return value;
 if (Array.isArray(value) && value.every(segment => object(segment) && typeof segment.text === 'string')) {
  return value.map(segment => segment.text).join('');
 }
 return null;
}

function integerValue(value, type) {
 if (type === TYPE.TEXT) {
  const raw = textValue(value);
  if (raw === null || !/^[1-9][0-9]*$/u.test(raw)) return null;
  value = Number(raw);
 }
 return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function projectLink(options) {
 let origin;
 try {
  origin = new URL(options.publicOrigin);
 } catch (error) {
  throw fail('超链接项目映射需要配置 Muse 源站。', 502);
 }
 const loopback = origin.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname);
 const path = options.projectPath ?? '/console/projects';
 if (!(origin.protocol === 'https:' || loopback) || origin.pathname !== '/' || origin.username || origin.password ||
     origin.search || origin.hash || !/^\/[a-z0-9-]{1,40}\/projects$/u.test(path)) {
  throw fail('超链接项目映射的 Muse 地址无效。', 502);
 }
 return new URL(path, origin);
}

function projectFromLink(value, projectUrl) {
 if (!object(value) || typeof value.link !== 'string') return null;
 const url = URL.parse(value.link);
 if (!url || url.origin !== projectUrl.origin || url.pathname !== projectUrl.pathname || url.username || url.password || url.hash) return null;
 const ids = url.searchParams.getAll('project');
 return ids.length === 1 && id(ids[0], PROJECT_ID) ? ids[0] : null;
}

function selectValues(field, key, config) {
 const options = field.property?.options;
 if (!Array.isArray(options) || !options.length || options.some(option =>
  !object(option) || typeof option.id !== 'string' || !option.id || typeof option.name !== 'string' || !option.name.trim())) {
  throw fail(`映射字段 ${key} 缺少可核对的选项。`, 502);
 }
 const byId = new Map(options.map(option => [option.id, option.name]));
 const names = new Set(byId.values());
 if (byId.size !== options.length || names.size !== options.length) throw fail(`映射字段 ${key} 的选项不唯一。`, 502);
 if (key !== 'delivered') return {names};
 const delivered = byId.get(config.deliveredOption);
 const pending = config.pendingOption === null ? null : byId.get(config.pendingOption);
 if (delivered === undefined || pending === undefined || delivered === pending) {
  throw fail('交付映射需要已有交付选项 ID，并指定撤销时清空或改用另一已有选项。', 502);
 }
 const idByName = new Map([...byId].map(([id, name]) => [name, id]));
 return {idByName, delivered, pending};
}

function readCell(key, field, value) {
 const {type, select, projectUrl} = field;
 if (optional(value)) return MAPPING[key].blank;
 let result;
 if (key === 'delivered') {
  if (type === TYPE.CHECKBOX && typeof value === 'boolean') return value;
  if (type === TYPE.SINGLE_SELECT && select.idByName.has(value)) return value === select.delivered;
 } else if (key === 'jingliuProjectId') {
  result = type === TYPE.HYPERLINK ? projectFromLink(value, projectUrl) : textValue(value);
  if (result === '' || id(result, PROJECT_ID)) return result;
 } else if (key === 'workshopScriptId' || key === 'workshopVersion') {
  result = integerValue(value, type);
  if (result !== null && (key !== 'workshopScriptId' || result <= 9_999_999_999)) return result;
 } else if (type === TYPE.DATE) {
  result = dayFromTimestamp(value);
  if (result !== null) return result;
 } else if (type === TYPE.PERSON) {
  if (Array.isArray(value) && value.length === 0) return '';
  if (Array.isArray(value) && value.length === 1 && id(value[0]?.id, PERSON_ID)) return value[0].id;
 } else if (type === TYPE.SINGLE_SELECT) {
  if (select.names.has(value)) return value;
 } else {
  result = textValue(value);
  if (result !== null) return result;
 }
 throw invalidCell(key);
}

function writeCell(key, field, value) {
 const {type, select, projectUrl} = field;
 if (key === 'project' || key === 'style') {
  if (typeof value !== 'string' || !value.trim()) throw invalidInput(key);
 }
 if (key === 'delivered') {
  if (typeof value !== 'boolean') throw invalidInput(key);
  return type === TYPE.CHECKBOX ? value : value ? select.delivered : select.pending;
 }
 if (value === null || value === '') return null;
 if (key === 'jingliuProjectId') {
  if (!id(value, PROJECT_ID)) throw invalidInput(key);
  if (type === TYPE.TEXT) return value;
  const url = new URL(projectUrl);
  url.searchParams.set('project', value);
  return {text:`镜流项目 ${value}`, link:url.href};
 }
 if (key === 'workshopScriptId' || key === 'workshopVersion') {
  if (!Number.isSafeInteger(value) || value < 1 || key === 'workshopScriptId' && value > 9_999_999_999) throw invalidInput(key);
  return type === TYPE.TEXT ? String(value) : value;
 }
 if (type === TYPE.DATE) {
  if (!id(value, DAY)) throw invalidInput(key);
  const timestamp = Date.parse(`${value}T00:00:00+08:00`);
  if (dayFromTimestamp(timestamp) !== value) throw invalidInput(key);
  return timestamp;
 }
 if (type === TYPE.PERSON) {
  if (!id(value, PERSON_ID)) throw invalidInput(key);
  return [{id:value}];
 }
 if (type === TYPE.SINGLE_SELECT ? !select.names.has(value) : typeof value !== 'string') throw invalidInput(key);
 return value;
}

function displayValue(value, depth = 0) {
 if (value === null || value === undefined) return '';
 if (typeof value === 'string' || typeof value === 'number') return String(value);
 if (typeof value === 'boolean') return value ? '是' : '否';
 if (depth === 4) return '…';
 if (Array.isArray(value)) {
  const text = textValue(value);
  return text ?? value.map(item => displayValue(item, depth + 1)).filter(Boolean).join('、');
 }
 for (const key of ['text', 'name', 'title', 'value']) {
  if (Object.hasOwn(value, key)) return displayValue(value[key], depth + 1);
 }
 return '暂无法显示';
}

// A link cell (a 父记录 or another linked record) as Feishu's search answers it: the linked record ids.
function linkIds(value) {
 return object(value) && Array.isArray(value.link_record_ids) && value.link_record_ids.every(item => typeof item === 'string')
  ? value.link_record_ids : null;
}

function recordFields(record) {
 if (!id(record?.record_id, RECORD_ID) || !object(record.fields)) throw fail('飞书返回的排期记录无效。', 502);
 return record.fields;
}

/**
 * Resolve one schedule mapping against the selected Feishu view's metadata.
 * @param {{mapping:object,fields:object[],visibleFieldIds:string[],publicOrigin?:string,projectPath?:string}} options Stable field IDs and expected numeric field types, API metadata, ordered visible IDs, and the Muse origin for hyperlink project references.
 * @returns {object} Search fields, ordered display metadata (`mapped` is true for a field a schedule key uses), and record conversion methods. `display(record)` gives each visible cell's text; a link cell (a 父记录 and the like) carries the linked record ids as `links` and no text. A single-select delivery is true only for `deliveredOption`. `deliveryStatus(record)` returns its exact option ID, or null for an empty cell or checkbox. Set `pendingOption` to null to clear the cell on undo, or to the ID of an existing option. Invalid configuration or upstream cells carry HTTP 502, while invalid write fields carry HTTP 400.
 */
export function createFeishuScheduleFields(options) {
 const {mapping, fields, visibleFieldIds} = options;
 if (!object(mapping) || !Array.isArray(fields) || !Array.isArray(visibleFieldIds)) {
  throw fail('缺少飞书排期字段映射或视图字段。', 502);
 }
 const metadata = new Map();
 const names = new Set();
 for (const field of fields) {
  if (!id(field?.field_id, FIELD_ID) || typeof field.field_name !== 'string' || !field.field_name.trim() ||
      !Number.isInteger(field.type) || metadata.has(field.field_id) || names.has(field.field_name)) {
   throw fail('飞书排期字段元数据无效。', 502);
  }
  metadata.set(field.field_id, field);
  names.add(field.field_name);
 }
 const mapped = new Map();
 const used = new Set();
 for (const [key, config] of Object.entries(mapping)) {
  if (!Object.hasOwn(MAPPING, key) || !object(config) || !id(config.id, FIELD_ID) || !MAPPING[key].types.includes(config.type) || used.has(config.id)) {
   throw fail('排期字段映射存在无效或重复的字段。', 502);
  }
  const field = metadata.get(config.id);
  if (field?.type !== config.type || config.type === TYPE.PERSON && field.property?.multiple === true) {
   throw fail(`映射字段 ${key} 不存在或类型不匹配。`, 502);
  }
  const select = config.type === TYPE.SINGLE_SELECT ? selectValues(field, key, config) : undefined;
  const projectUrl = config.type === TYPE.HYPERLINK ? projectLink(options) : undefined;
  mapped.set(key, {name:field.field_name, type:field.type, select, projectUrl});
  used.add(config.id);
 }
 if (!REQUIRED.every(key => mapped.has(key))) throw fail('缺少必需的飞书排期字段映射。', 502);
 const visible = new Set();
 const displayFields = Object.freeze(visibleFieldIds.map(fieldId => {
  if (!id(fieldId, FIELD_ID) || !metadata.has(fieldId) || visible.has(fieldId)) throw fail('飞书视图字段顺序无效。', 502);
  visible.add(fieldId);
  const {field_name:name, type} = metadata.get(fieldId);
  return Object.freeze({id:fieldId, name, type, mapped:used.has(fieldId)});
 }));
 const fieldNames = Object.freeze([...new Set([...displayFields.map(field => field.name), ...[...mapped.values()].map(field => field.name)])]);

 function display(record) {
  const cells = recordFields(record);
  return displayFields.map(({id, name, type}) => {
   const value = Object.hasOwn(cells, name) ? cells[name] : undefined;
   const date = type === TYPE.DATE ? dayFromTimestamp(value) : null;
   const links = date === null ? linkIds(value) : null;
   // A link cell names records, not text; the page shows the linked records' 剧名.
   if (links) return {id, name, value:'', links};
   return {id, name, value:date ?? displayValue(value)};
  });
 }

 return Object.freeze({
  fieldNames,
  displayFields,
  has: key => mapped.has(key),
  display,
  deliveryStatus(record) {
   const cells = recordFields(record);
   const field = mapped.get('delivered');
   if (field.type !== TYPE.SINGLE_SELECT || !Object.hasOwn(cells, field.name) || optional(cells[field.name])) return null;
   const optionId = field.select.idByName.get(cells[field.name]);
   if (optionId === undefined) throw invalidCell('delivered');
   return optionId;
  },
  decode(record) {
   const cells = recordFields(record);
   const task = {recordId:record.record_id};
   for (const [key, spec] of Object.entries(MAPPING)) {
    const field = mapped.get(key);
    task[key] = field && Object.hasOwn(cells, field.name) ? readCell(key, field, cells[field.name])
     : field ? readCell(key, field, undefined) : spec.blank;
   }
   return {...task, display:display(record)};
  },
  encode(values) {
   if (!object(values)) throw fail('排期字段必须是对象。', 400);
   const entries = Object.entries(values).map(([key, value]) => {
    const field = mapped.get(key);
    if (!field) throw fail('排期写入包含未配置的字段。', 400);
    return [field.name, writeCell(key, field, value)];
   });
   return Object.fromEntries(entries);
  },
 });
}
