import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIpDetail } from '../src/ip.js';

test('keeps source IDs and separates selection, adaptation and publishing counts', () => {
  const result = parseIpDetail({ code: 0, data: { ip_data: {
    ip_id: '7494176698989036057', ip_book_id: '7418062783700290585', ip_name: '示例小说',
    ip_selected_count: 5, same_ip_adapting_count: 3, ip_shelved_count: 0,
    read_listen_dcnt_14d: 71912, category_list: '家庭,婚恋',
    middle_read_duration_rate: 0.4, old_read_duration_rate: 0.38, young_read_duration_rate: 0.22,
  } } });
  assert.equal(result.ipId, '7494176698989036057');
  assert.equal(result.bookId, '7418062783700290585');
  assert.equal(result.sourceUrl, 'https://www.shortdramas.com/page/copyright/ip/detail/7494176698989036057?biz_tab=motion_comic&book_id=7418062783700290585');
  assert.deepEqual([result.selectedCount, result.adaptingCount, result.publishedCount], [5, 3, 0]);
  assert.equal(result.readers14Days, 71912);
  assert.deepEqual(result.categories, ['家庭', '婚恋']);
});

test('missing metrics stay unknown and invalid identity or rejected access fails', () => {
  const result = parseIpDetail({ code: 0, data: { ip_data: {
    ip_id: '1', ip_book_id: '2', ip_name: '示例小说',
  } } });
  assert.equal(result.selectedCount, null);
  assert.equal(result.audience.middle, null);
  assert.throws(() => parseIpDetail({ code: -3 }));
  assert.throws(() => parseIpDetail({ code: 0, data: { ip_data: { ip_id: 123 } } }));
});
