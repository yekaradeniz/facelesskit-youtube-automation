import { alignmentFor, CHANNEL } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkChannel } from '../src/config.mjs';
import { wordsFromAlignment, chunkWords, captionFrames, planSegments, assTime, assColor, assText, shortAss, longAss, thumbAss } from '../src/captions.mjs';

const channel = checkChannel(CHANNEL);

test('character timing becomes words with start and end', () => {
  const words = wordsFromAlignment(alignmentFor('Hi  there, you'));
  assert.deepEqual(words.map((w) => w.text), ['Hi', 'there,', 'you']);
  assert.equal(words[0].start, 0);
  assert.equal(words[0].end, 0.1);
  assert.equal(words[2].end, 0.7);
  assert.throws(() => wordsFromAlignment({ characters: ['a'], character_start_times_seconds: [], character_end_times_seconds: [] }), /differ in length/);
});

test('groups hold at most 3 words and 16 characters, and close on punctuation', () => {
  const chunks = chunkWords(wordsFromAlignment(alignmentFor('one two three four. five extraordinarily six')));
  assert.deepEqual(chunks.map((c) => c.words.map((w) => w.text).join(' ')), ['one two three', 'four.', 'five', 'extraordinarily', 'six']);
});

test('one frame per word, without overlap, the last one held a little longer', () => {
  const chunks = chunkWords(wordsFromAlignment(alignmentFor('one two three four')));
  const frames = captionFrames(chunks, 10);
  assert.equal(frames.length, 4);
  assert.deepEqual(frames.map((f) => f.active), [0, 1, 2, 0]);
  for (let i = 1; i < frames.length; i++) assert.ok(frames[i].start >= frames[i - 1].end - 1e-9);
  assert.ok(frames[0].start >= 10);
  assert.ok(Math.abs(frames[3].end - (10 + 0.9 + 0.3)) < 1e-9);
});

test('the background plan fills the whole length and never reads past a clip', () => {
  const clips = [{ path: 'a.mp4', duration: 8 }, { path: 'b.mp4', duration: 30 }];
  const segs = planSegments(clips, 21, 3);
  assert.equal(segs.length, 7);
  assert.ok(Math.abs(segs.reduce((n, s) => n + s.len, 0) - 21) < 0.01);
  for (const s of segs) {
    const clip = clips.find((c) => c.path === s.path);
    assert.ok(s.offset >= 0 && s.offset + s.len <= clip.duration);
  }
  assert.notEqual(segs[0].offset, segs[2].offset, 'a reused clip continues from a later point');
  assert.throws(() => planSegments([], 5), /no clip/);
  assert.throws(() => planSegments(clips, 0), /positive/);
});

test('subtitle helpers: time, colour order, and no command injection from content', () => {
  assert.equal(assTime(0), '0:00:00.00');
  assert.equal(assTime(75.256), '0:01:15.26');
  assert.equal(assTime(3661.5), '1:01:01.50');
  assert.equal(assColor('#FFE14D'), '4DE1FF');
  assert.equal(assText('a {\\pos(0,0)}b\nc'), 'a pos(0,0)b c');
});

test('the Short subtitle file holds the hook, the captions and the closing card', () => {
  const frames = captionFrames(chunkWords(wordsFromAlignment(alignmentFor('istanbul was old'))), 0.15);
  const ass = shortAss({ hook: 'Hook {x}', frames, ctaStart: 5, total: 6.6, channel: { ...channel, language: 'tr' } });
  assert.match(ass, /PlayResX: 1080\nPlayResY: 1920/);
  assert.match(ass, /Dialogue: 0,0:00:00.00,0:00:05.00,Hook,,0,0,0,,\{\\fad\(0,200\)\}Hook x/);
  assert.match(ass, /\{\\c&H4DE1FF&\}İSTANBUL\{\\c&HFFFFFF&\} WAS OLD/, 'upper case follows the channel language');
  assert.match(ass, /Dialogue: 0,0:00:05.00,0:00:06.60,Cta,.*Found this useful\?\\N/);
  assert.equal(ass.split('\n').filter((l) => l.startsWith('Dialogue: 1,')).length, frames.length);
});

test('a single very long word is shrunk instead of running off the screen', () => {
  const frames = captionFrames(chunkWords(wordsFromAlignment(alignmentFor('incomprehensibilities'))), 0);
  assert.match(shortAss({ hook: 'h', frames, ctaStart: 3, total: 4, channel }), /\{\\fs76\}/);
});

test('long video and thumbnail subtitle files', () => {
  const frames = captionFrames(chunkWords(wordsFromAlignment(alignmentFor('hello there'))), 4);
  const ass = longAss({ title: 'Big Title', cardEnd: 3, frames, channel, items: [{ title: 'Part A', start: 3, end: 20 }, { title: 'Part B', start: 20, end: 40 }] });
  assert.match(ass, /PlayResX: 1920\nPlayResY: 1080/);
  assert.match(ass, /Title,.*Test Channel.*Big Title/);
  assert.match(ass, /0:00:20.00,0:00:40.00,Head,.*2\/2 {2}Part B/);
  const thumb = thumbAss({ title: 'x'.repeat(70), channel });
  assert.match(thumb, /PlayResX: 1280/);
  assert.match(thumb, /\{\\fs66\}/);
});
