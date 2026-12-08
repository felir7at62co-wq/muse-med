/** Groups of the asset library's gallery: one per category, in the order the categories first appear. */

/**
 * Group the records of one page by their category. A record without one goes to the untitled group, or to 「未分类」 when the
 * page holds other categories too.
 * @template {{id:string,category?:string|null}} Row
 * @param {Row[]} rows Records with their categories.
 * @returns {{id:string,title:string,rows:Row[]}[]} Nonempty groups.
 */
export function assetLibraryGroups(rows) {
 const byCategory = new Map();
 for (const row of rows) {
  const key = row.category || '';
  if (!byCategory.has(key)) byCategory.set(key, {id: key ? 'c-' + byCategory.size : 'reference', title: key, rows: []});
  byCategory.get(key).rows.push(row);
 }
 const groups = [...byCategory.values()];
 if (groups.length > 1) for (const group of groups) if (!group.title) group.title = '未分类';
 return groups;
}
