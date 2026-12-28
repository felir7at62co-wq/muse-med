/** Display-name comparisons only. Never use these keys as IDs, source evidence or pagination parameters. */
const pairs = new Map([
  ['。','.'], ['｡','.'], ['､','、'], ['“','"'], ['”','"'], ['‘',"'"], ['’',"'"],
  ['【','['], ['】',']'], ['…','...'],
]);

/**
 * Fold punctuation of the same kind without deleting separators, changing letters or folding digits.
 * @param {string} value A display name or its search term, with the caller's existing case and space rules.
 * @returns {string} Comparison key, never the displayed title.
 */
export function titleKey(value) {
  return value.replace(/[！-～。｡､“”‘’【】…]/gu, mark => {
    if (pairs.has(mark)) return pairs.get(mark);
    return /\p{P}/u.test(mark) ? String.fromCharCode(mark.charCodeAt(0) - 0xfee0) : mark;
  });
}

/**
 * Annotate full titles only. A keyword hit or omitted punctuation stays a source result without a full-title claim.
 * @param {string} query Validated original search text.
 * @param {object[]} items Visible items in source order.
 * @returns {object[]} Unmodified source fields plus the local, per-item comparison.
 */
export function matchSearchTitles(query, items) {
  const key = titleKey(query);
  const comparable = /[\p{L}\p{N}]/u.test(query);
  return items.map(item => {
    const title = item.title;
    let titleMatch = null;
    if (comparable && typeof title === 'string') {
      if (title === query) titleMatch = 'exact';
      else if (titleKey(title) === key) titleMatch = 'punctuation';
    }
    return {...item, titleMatch};
  });
}
