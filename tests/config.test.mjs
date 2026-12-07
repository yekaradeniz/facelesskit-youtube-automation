import { REPO, CHANNEL, SHORTS, LONG } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readJson, checkChannel, checkShorts, checkLong } from '../src/config.mjs';

test('a minimal channel gets safe defaults: uploads are private', () => {
  const c = checkChannel(CHANNEL);
  assert.equal(c.privacy, 'private');
  assert.equal(c.madeForKids, false);
  assert.equal(c.voice.model, 'eleven_multilingual_v2');
  assert.equal(c.voice.speed, 1.0);
  assert.equal(c.accent, '#FFE14D');
});

test('a broken channel lists every problem at once', () => {
  assert.throws(() => checkChannel({ privacy: 'everyone', accent_color: 'yellow', voice: { speed: 3 }, tags: 'a' }), (e) => {
    for (const part of ['"name"', '"privacy"', '"accent_color"', '"voice.voice_id"', '"voice.speed"', '"tags"']) {
      assert.ok(e.message.includes(part), `missing: ${part}`);
    }
    assert.match(e.message, /6 problem/);
    return true;
  });
  assert.throws(() => checkChannel([]), /must be a JSON object/);
});

test('shorts: duplicate id, long hook, missing text and empty queries are refused', () => {
  const bad = [
    { ...SHORTS[0] },
    { ...SHORTS[0], hook: 'x'.repeat(41), answer: '', queries: [] },
    { id: 'has space', title: 't'.repeat(101), hook: 'h', question: 'q', answer: 'a', queries: ['x'] },
  ];
  assert.throws(() => checkShorts(bad), (e) => {
    for (const part of ['used twice', 'limit is 40', '"answer" is required', 'at least one search term', 'letters, digits', 'YouTube allows 100']) {
      assert.ok(e.message.includes(part), `missing: ${part}`);
    }
    return true;
  });
  assert.throws(() => checkShorts([]), /at least one item/);
  assert.throws(() => checkShorts([{ ...SHORTS[0], answer: 'a'.repeat(1300) }]), /limit is 1200/);
});

test('long: an episode needs intro queries and complete items', () => {
  assert.equal(checkLong(LONG).length, 1);
  const bad = [{ id: 'e1', title: 'T', intro_queries: [], items: [{ title: 'A', question: 'q' }] }, { id: 'e2', title: 'T', intro_queries: ['x'], items: [] }];
  assert.throws(() => checkLong(bad), (e) => {
    for (const part of ['"intro_queries"', 'item 1: "answer"', 'item 1: "queries"', 'episode 2: "items"']) {
      assert.ok(e.message.includes(part), `missing: ${part}`);
    }
    return true;
  });
});

test('the example files in the repository are valid', () => {
  const channel = checkChannel(readJson(join(REPO, 'channel.example.json'), 'channel'));
  assert.equal(channel.privacy, 'private');
  assert.equal(checkShorts(readJson(join(REPO, 'content', 'shorts.example.json'), 'shorts')).length, 3);
  assert.equal(checkLong(readJson(join(REPO, 'content', 'long.example.json'), 'long'))[0].items.length, 3);
});

test('a missing or broken file says which file', () => {
  assert.throws(() => readJson(join(REPO, 'nope.json'), 'channel.json'), /channel\.json not found/);
  assert.throws(() => readJson(join(REPO, '.gitignore'), 'channel.json'), /not valid JSON/);
});
