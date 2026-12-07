/** Categories for the asset library's gallery and navigation. */
const groups = [
 {id:'kids',title:'萌宝'},
 {id:'female',title:'女频'},
 {id:'male',title:'男频'},
 {id:'reference',title:''},
 {id:'project',title:'项目资产'},
];

/**
 * Group records once for gallery browsing, with source order inside each group.
 * Audience and theme categories come from the record's tags. Untagged references remain in the gallery's all view.
 * @template {{id:string,tags:string[]}} Row
 * @param {Row[]} rows Asset records with their stable IDs and tags.
 * @returns {{id:string,title:string,rows:Row[]}[]} Nonempty categories in navigation order.
 */
export function assetLibraryGroups(rows) {
 const byId = new Map(groups.map(group => [group.id, {...group, rows:[]}]));
 for (const row of rows) {
  let id = 'reference';
  if (row.id.startsWith('project:')) id = 'project';
  else if (row.tags.includes('女频')) id = 'female';
  else if (row.tags.includes('男频')) id = 'male';
  else if (row.tags.includes('萌宝')) id = 'kids';
  byId.get(id).rows.push(row);
 }
 return [...byId.values()].filter(group => group.rows.length);
}
