import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRanking } from '../src/ranking.js';

function board() {
  return { code: 0, data: { list: Array.from({ length: 100 }, (_, index) => ({
    book_id: String(7714349585551854654n + BigInt(index)), rank: String(index + 1),
    title: `测试剧${index + 1}`, genre_type: 2, rank_value: 42.5,
    hot_value_trend: [{ Date: '20261207', HotValue: 42.5 }],
    production_companies: [{ user_name: '测试剧场' }], video_desc: '测试简介',
  })) } };
}

test('keeps source identifiers as strings and returns source metrics', () => {
  const rows = parseRanking(board());
  assert.equal(rows.length, 100);
  assert.equal(rows[0].id, '7714349585551854654');
  assert.equal(rows[0].heatTrend[0].date, '20261207');
  assert.deepEqual(rows[0].companies, ['测试剧场']);
});

test('retains shorter source windows and rejects failed, duplicate and misordered boards', () => {
  assert.throws(() => parseRanking({ code: -3 }));
  const partial = board(); partial.data.list.pop();
  assert.equal(parseRanking(partial).length, 99);
  const duplicate = board(); duplicate.data.list[1].book_id = duplicate.data.list[0].book_id;
  assert.throws(() => parseRanking(duplicate));
  const misordered = board(); misordered.data.list[1].rank = '3';
  assert.throws(() => parseRanking(misordered));
});


test('retains rows whose source does not supply a book ID', () => {
  const value = board();
  value.data.list[0].book_id = 0;
  value.data.list[1].book_id = 0;
  const rows = parseRanking(value);
  assert.equal(rows[0].id, null);
  assert.equal(rows[1].id, null);
  assert.equal(rows.length, 100);
});
