import test from 'node:test';
import assert from 'node:assert/strict';
import { episodeRanges, previewFacts } from '../src/preview.js';

const episode = (index, durationSeconds, extra = {}) => ({ index, durationSeconds, ...extra });
const suspected = facts => facts.episodes.filter(item => item.previewSuspected).map(item => item.index);

test('a drama whose later episodes all last about 42 seconds is reported as previews from episode 4', () => {
  const lengths = { 1: 100.31, 2: 172.466667, 3: 115.2, 71: 32.02, 91: 73.351973 };
  const episodes = Array.from({ length: 91 }, (_, offset) => episode(offset + 1, lengths[offset + 1] ?? (offset % 2 ? 42.4 : 42.376009)));
  const facts = previewFacts({ title: '风雪尽头是良人' }, episodes);
  assert.deepEqual(suspected(facts), Array.from({ length: 87 }, (_, offset) => offset + 4));
  assert.equal(facts.notice, '「风雪尽头是良人」不知道红果网页公开到第几集。第 4–90 集（共 87 集）很可能只拿到每集开头一段，不是整集；'
    + '其中 86 集都是约 42 秒。不知道这些集应有多长，是按时长整齐划一判断的。转写、写稿前先告诉用户，怎么办由用户决定。');
});

test('full episodes of varied length, and a small group of equal ones, raise no notice', () => {
  const varied = [96, 131, 88, 140, 102, 77, 119, 125, 93, 150].map((length, offset) => episode(offset + 1, length));
  assert.deepEqual(previewFacts({ title: '甲' }, varied), { episodes: varied.map(item => ({ ...item, previewSuspected: false })), notice: null });
  const three = varied.map((item, offset) => offset < 3 ? { ...item, durationSeconds: 60 + offset * 0.3 } : item);
  assert.equal(previewFacts({ title: '甲' }, three).notice, null);
  assert.equal(previewFacts({ title: '甲' }, []).notice, null);
});

test('episodes the website opens are never suspected by length, and the open count is stated', () => {
  const episodes = Array.from({ length: 8 }, (_, offset) => episode(offset + 1, 60.2, { webAvailable: offset < 3 }));
  const facts = previewFacts({ title: '乙', accessibleEpisodeCount: 3 }, episodes);
  assert.deepEqual(suspected(facts), [4, 5, 6, 7, 8]);
  assert.match(facts.notice, /^「乙」红果网页公开能看的是前 3 集。第 4–8 集（共 5 集）很可能只拿到每集开头一段，不是整集；其中 5 集都是约 60 秒。/u);
  assert.match(previewFacts({ title: '乙', accessibleEpisodeCount: 0 }, episodes.map(item => ({ ...item, webAvailable: false }))).notice, /^「乙」红果网页一集都没有公开。第 1–8 集/u);
});

test('an episode shorter than its catalog duration is suspected even without an equal-length group', () => {
  const episodes = [episode(1, 95, { expectedDurationSeconds: 95.4 }), episode(2, 40, { expectedDurationSeconds: 120 }), episode(3, null, { expectedDurationSeconds: 80 })];
  const facts = previewFacts({ title: '丙' }, episodes);
  assert.deepEqual(suspected(facts), [2]);
  assert.equal(facts.notice, '「丙」不知道红果网页公开到第几集。第 2 集（共 1 集）很可能只拿到每集开头一段，不是整集。转写、写稿前先告诉用户，怎么办由用户决定。');
});

test('a group spread within one second is written as a range of lengths', () => {
  const episodes = [39.6, 40.2, 40.5, 40.3].map((length, offset) => episode(offset + 1, length));
  assert.match(previewFacts({ title: '丁' }, episodes).notice, /其中 4 集都在 40–41 秒。/u);
});

test('the cloud dramas of 12-07, two equal-length groups a second apart and one long run, are reported whole', () => {
  const first = [episode(1, 150.2), ...Array.from({ length: 94 }, (_, offset) => episode(offset + 2, offset < 74 ? 41.03 : offset < 87 ? 40.03 : 95 + offset))];
  assert.deepEqual(suspected(previewFacts({ title: '甲' }, first)), Array.from({ length: 87 }, (_, offset) => offset + 2));
  const second = [episode(1, 161), ...Array.from({ length: 53 }, (_, offset) => episode(offset + 2, offset < 49 ? 50.97 : 90 + offset))];
  assert.deepEqual(suspected(previewFacts({ title: '乙' }, second)), Array.from({ length: 49 }, (_, offset) => offset + 2));
});

test('episode numbers are written as ranges', () => {
  assert.equal(episodeRanges([1, 2, 3, 5, 5, 7, 8]), '1–3、5、7–8');
  assert.equal(episodeRanges([]), '');
});
