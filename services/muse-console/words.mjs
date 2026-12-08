/**
 * 字数 as the production standards count it (owner 12-08, 「只算汉字，不算标点」, lettersAndNumbers): letters and digits,
 * Chinese characters among them; punctuation, symbols and white space do not count. 字符数 (含标点) is every character.
 */

/**
 * Count the 字数 of a text.
 * @param {string} text Text to count.
 * @returns {number} Letters and digits in it.
 */
export function wordCount(text){
 return (String(text??'').match(/[\p{L}\p{N}]/gu)??[]).length;
}

/**
 * Count the 字数 of every episode of a version.
 * @param {{content:string}[]} episodes Episodes.
 * @returns {number} Letters and digits in all of them.
 */
export function wordsOfEpisodes(episodes){
 return episodes.reduce((sum,episode)=>sum+wordCount(episode.content),0);
}
