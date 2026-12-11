/** Search values that belong to a visible native task row. */
import {escape} from './html.mjs';
import {STAGES, weekName} from './tasks.mjs';

const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'});
const fold = value => String(value ?? '').normalize('NFKC').toUpperCase();
const textQuery = query => fold(query).trim();

function datesOf(value) {
 if(!value)return [];
 const [year,month,day] = value.split('-');
 if(!year||!month||!day)return [value];
 return [value,`${year}/${month}/${day}`,`${Number(month)}-${Number(day)}`];
}

/**
 * Match a literal query against a visible task's text, labels, people and dates.
 * @param {object} row Task row and any visible script or stage information.
 * @param {string} query Search text.
 * @param {object} [context] Tag and group maps, account name lookup and script titles.
 * @returns {boolean} Whether the row matches or the query is empty.
 */
export function taskSearchMatch(row, query, {tags, groups, nameOf, scriptsById} = {}) {
 const needle = textQuery(query);
 if(!needle)return true;
 const {task, facts, stage} = row;
 const tagName = (field, id = task[field]) => {
  const tag = tags?.byId?.get(id);
  return tag && (!tag.set || tag.set === field) ? tag.name : null;
 };
 const people = [task.editor, ...(task.gens ?? []), task.asset]
  .filter(Boolean).map(id=>nameOf?.(id));
 const leadName = task.group && nameOf?.(task.group);
 const group = task.group ? groups?.get(task.group) ?? (leadName ? leadName+'组' : null) : '未分组';
 const script = facts && Object.hasOwn(facts,'script') ? facts.script : scriptsById?.get(task.script);
 const values = [
  task.title, task.rename, task.note, task.novel, task.project, task.episodes,
  task.id ? '#'+task.id : null, group, ...people,
  tagName('sheet'), tagName('style'), ...[task.rights ?? []].flat().map(id => tagName('rights', id)), script?.title,
  ...datesOf(task.week), ...datesOf(task.start), ...datesOf(task.due),
  task.week ? weekName(task.week) : null, STAGES[stage?.i ?? task.stage],
  task.delivered ? '已交付' : '未交付',
 ];
 return values.some(value=>fold(value).includes(needle));
}

/**
 * Escape text and mark literal matches without changing its original spelling.
 * @param {unknown} value Display text.
 * @param {string} query Search text.
 * @returns {string} Escaped HTML with matching text wrapped in mark elements.
 */
export function highlightTaskText(value, query) {
 const source = String(value ?? '');
 const needle = textQuery(query);
 if(!needle||!fold(source).includes(needle))return escape(source);
 let searchable = '';
 const spans = [];
 for(const {segment,index} of graphemes.segment(source)) {
  const text = fold(segment);
  searchable += text;
  const range = {start:index,end:index+segment.length};
  for(let unit=0;unit<text.length;unit++)spans.push(range);
 }
 let html = '', end = 0;
 for(let from=0;from<searchable.length;) {
  const match = searchable.indexOf(needle,from);
  if(match<0)break;
  const first = spans[match], last = spans[match+needle.length-1];
  from = match+needle.length;
  if(first.start<end)continue;
  html += escape(source.slice(end,first.start))+'<mark>'+escape(source.slice(first.start,last.end))+'</mark>';
  end = last.end;
 }
 return html+escape(source.slice(end));
}
