/**
 * 字数 is letters and digits (owner 12-08); punctuation, symbols and white space are not counted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {wordCount,wordsOfEpisodes} from './words.mjs';

test('字数 counts Chinese characters, letters and digits, and not punctuation, symbols or white space',()=>{
 assert.equal(wordCount('白清枚：今天这局，我不让。'),10);
 assert.equal(wordCount('▲灯灭了。'),3);
 assert.equal(wordCount('AI 剧 16:9, 第2集！'),9,'letters and digits count (AI, 16, 9, 2) with 剧 第 集');
 assert.equal(wordCount('  \n\t  '),0);
 assert.equal(wordCount('……！？「」（）—— ¥$%#@'),0,'no punctuation or symbol is a word');
 assert.equal(wordCount('ｆｕｌｌ１２'),6,'full-width letters and digits count');
 assert.equal(wordCount(undefined),0);
 assert.equal(wordCount(null),0);
});

test('a version\'s 字数 is the sum over its episodes',()=>{
 assert.equal(wordsOfEpisodes([{content:'一二三，四'},{content:'五。'},{content:''}]),5);
 assert.equal(wordsOfEpisodes([]),0);
});
