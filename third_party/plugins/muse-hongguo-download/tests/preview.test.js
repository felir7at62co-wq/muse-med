import test from 'node:test';
import assert from 'node:assert/strict';
import { episodeRanges, previewFacts } from '../src/preview.js';

const episode = (index, durationSeconds, extra = {}) => ({ index, durationSeconds, ...extra });
const suspected = facts => facts.episodes.filter(item => item.previewSuspected).map(item => item.index);

test('episodes at least 3 seconds and more than 5% shorter than Hongguo states are named with one stated and downloaded length', () => {
  const episodes = [episode(1, 95, { expectedDurationSeconds: 95.4 }), episode(2, 40.4, { expectedDurationSeconds: 120.2 }),
    episode(3, null, { expectedDurationSeconds: 80 }), episode(4, 41, { expectedDurationSeconds: 118 }), episode(5, 56, { expectedDurationSeconds: 59 }),
    episode(6, 57, { expectedDurationSeconds: 60 }), episode(7, 96, { expectedDurationSeconds: 100 }), episode(8, 17, { expectedDurationSeconds: 19.9 })];
  const facts = previewFacts({ title: '丙' }, episodes);
  assert.deepEqual(suspected(facts), [2, 4, 5]);
  assert.equal(facts.notice, '「丙」第 2、4–5 集（共 3 集）实际下到的比红果标的时长短很多（如第 2 集红果标 120 秒，下到 40 秒），'
    + '很可能只拿到每集开头一段，不是整集。转写、写稿前先告诉用户，怎么办由用户决定。');
});

test('episodes as long as Hongguo states raise no notice however short they are or few the website opens', () => {
  const stated = { 豪门月嫂: [221, 157, 135, 90, 111, 94], 半瓶蜂蜜: [98, 76, 72, 54, 43, 41], 爱会有天意: [54, 49, 64, 48, 55, 54] };
  for (const [title, lengths] of Object.entries(stated)) {
    const episodes = lengths.map((length, offset) => episode(offset + 1, length - 1.8 + offset * 0.7, { expectedDurationSeconds: length, webAvailable: offset < 3 }));
    assert.deepEqual(suspected(previewFacts({ title }, episodes)), [], title);
  }
});

test('short or equally long episodes without a stated length raise no notice, whatever the website opens', () => {
  const lengths = { 1: 100.31, 2: 172.466667, 3: 115.2, 71: 32.02, 91: 73.351973 };
  const episodes = Array.from({ length: 91 }, (_, offset) => episode(offset + 1, lengths[offset + 1] ?? (offset % 2 ? 42.4 : 42.376009), { webAvailable: offset < 3 }));
  assert.equal(previewFacts({ title: '风雪尽头是良人', accessibleEpisodeCount: 3 }, episodes).notice, null);
  const same = Array.from({ length: 70 }, (_, offset) => episode(offset + 1, 45.067, { expectedDurationSeconds: 45 }));
  assert.deepEqual(suspected(previewFacts({ title: '南北亲家' }, same)), []);
  assert.equal(previewFacts({ title: '甲' }, []).notice, null);
});

test('episode numbers are written as ranges', () => {
  assert.equal(episodeRanges([1, 2, 3, 5, 5, 7, 8]), '1–3、5、7–8');
  assert.equal(episodeRanges([]), '');
});
