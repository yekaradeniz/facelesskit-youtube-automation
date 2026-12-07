import { project, fakeNet, fakeFfmpeg, deps, leftovers, ENV, CHANNEL, SHORTS } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../src/run.mjs';
import { main, parseArgs } from '../facelesskit.mjs';

const state = (root) => JSON.parse(readFileSync(join(root, 'state.json'), 'utf-8'));
const go = (format, root, d, opts = {}) => run(format, { root, dryRun: false, upload: true, force: false, id: null, ...opts }, d);

test('a dry run calls nobody and writes nothing', async (t) => {
  const root = project(t);
  const net = fakeNet();
  const ff = fakeFfmpeg();
  const { deps: d, lines } = deps(net, ff);
  const result = await go('short', root, d, { dryRun: true });
  assert.equal(net.calls.length, 0);
  assert.equal(ff.calls.length, 0);
  assert.equal(result.chars, SHORTS[0].question.length + SHORTS[0].answer.length);
  assert.match(lines.join('\n'), /DRY RUN/);
  assert.match(lines.join('\n'), /next short: s1 "First short"/);
  assert.match(lines.join('\n'), /upload would be: private/);
  assert.deepEqual(readdirSync(root).sort(), ['channel.json', 'content']);
  assert.deepEqual(leftovers(), []);
});

test('a Short run: voice, clips, render, one upload, state saved, nothing left behind', async (t) => {
  const root = project(t);
  const net = fakeNet();
  const ff = fakeFfmpeg();
  const { deps: d, lines } = deps(net, ff);
  const result = await go('short', root, d);

  assert.equal(net.count('elevenlabs'), 2);
  assert.equal(net.count('upload.example'), 1);
  assert.equal(result.url, 'https://www.youtube.com/shorts/video-1');
  const sent = JSON.parse(net.calls.find((c) => c.url.includes('uploadType=resumable')).body);
  assert.equal(sent.status.privacyStatus, 'private');
  assert.equal(sent.snippet.title, 'First short');
  assert.equal(sent.snippet.description, 'Yes, this is one.\n\nFooter line.');
  assert.match(net.calls.find((c) => c.url.includes('pexels')).url, /orientation=portrait/);

  const s = state(root);
  assert.deepEqual(s.short.posted, ['s1']);
  assert.deepEqual(s.short.last, { date: '2026-01-10', id: 's1', videoId: 'video-1', url: result.url });
  assert.equal(s.short.attempt, null);
  assert.ok(s.usedClips.length >= 1);
  assert.deepEqual(readdirSync(join(root, 'out')), [], 'the uploaded file is removed');
  assert.deepEqual(leftovers(), []);
  assert.doesNotMatch(lines.join('\n'), /SECRET/);
});

test('a second run on the same day uploads nothing; the next day posts the next item', async (t) => {
  const root = project(t);
  const net = fakeNet();
  const { deps: d, lines } = deps(net, fakeFfmpeg());
  await go('short', root, d);
  const callsAfterFirst = net.calls.length;

  const again = await go('short', root, d);
  assert.deepEqual(again, { skipped: true });
  assert.equal(net.calls.length, callsAfterFirst);
  assert.match(lines.at(-1), /already posted today \(s1\)/);

  await go('short', root, { ...d, today: '2026-01-11' });
  assert.deepEqual(state(root).short.posted, ['s1', 's2']);
  assert.equal(net.count('upload.example'), 2);

  await assert.rejects(go('short', root, { ...d, today: '2026-01-12' }), /All 2 short items are posted\. Add new content\./);
  assert.equal(net.count('upload.example'), 2);
});

test('--force posts a second video on the same day, and it is the next item', async (t) => {
  const root = project(t);
  const net = fakeNet();
  const { deps: d } = deps(net, fakeFfmpeg());
  await go('short', root, d);
  await go('short', root, d, { force: true });
  assert.deepEqual(state(root).short.posted, ['s1', 's2']);
});

test('--no-upload keeps the video, needs no YouTube sign-in, and does not touch the state', async (t) => {
  const root = project(t);
  const net = fakeNet();
  const { deps: d } = deps(net, fakeFfmpeg(), { env: { ELEVENLABS_API_KEY: 'k', PEXELS_API_KEY: 'k' } });
  const result = await go('short', root, d, { upload: false });
  assert.equal(net.count('googleapis'), 0);
  assert.ok(existsSync(result.out));
  assert.equal(existsSync(join(root, 'state.json')), false);
  assert.deepEqual(leftovers(), []);
});

test('an upload with an unknown result blocks the same day and is not repeated by itself', async (t) => {
  const root = project(t);
  const net = fakeNet({ 'upload.example': () => { throw new Error('socket hang up'); } });
  const { deps: d, lines } = deps(net, fakeFfmpeg());
  await assert.rejects(go('short', root, d), /network error: socket hang up/);
  assert.deepEqual(state(root).short.attempt, { date: '2026-01-10', id: 's1' });
  assert.deepEqual(state(root).short.posted, []);

  const again = await go('short', root, d);
  assert.deepEqual(again, { skipped: true });
  assert.match(lines.at(-1), /result is unknown\. Check the channel, then run again with --force/);
  assert.equal(net.count('upload.example'), 1);
  assert.deepEqual(leftovers(), []);
});

test('a refused upload (quota) leaves the day open, so a later run can try again', async (t) => {
  const root = project(t);
  const net = fakeNet({ 'uploadType=resumable': (u, i, reply) => reply(403, 'quotaExceeded') });
  const { deps: d } = deps(net, fakeFfmpeg());
  await assert.rejects(go('short', root, d), /quotaExceeded/);
  assert.equal(existsSync(join(root, 'state.json')), false);
});

test('a missing key or sign-in stops the run before any voice is bought', async (t) => {
  const root = project(t);
  const net = fakeNet();
  const ff = fakeFfmpeg();
  const noPexels = deps(net, ff, { env: { ...ENV, PEXELS_API_KEY: '' } });
  await assert.rejects(go('short', root, noPexels.deps), /PEXELS_API_KEY not set/);
  const noYoutube = deps(net, ff, { env: { ...ENV, YOUTUBE_REFRESH_TOKEN: '' } });
  await assert.rejects(go('short', root, noYoutube.deps), /No YouTube sign-in found/);
  const revoked = fakeNet({ 'oauth2.googleapis.com': (u, i, reply) => reply(400, { error: 'invalid_grant' }) });
  await assert.rejects(go('short', root, deps(revoked, ff).deps), /Run "node facelesskit\.mjs auth" again/);
  assert.equal(net.count('elevenlabs') + revoked.count('elevenlabs'), 0);
  assert.deepEqual(leftovers(), []);
});

test('a failed render removes its temp folder and posts nothing', async (t) => {
  const root = project(t);
  const net = fakeNet();
  const { deps: d } = deps(net, { ffmpeg: async () => { throw new Error('ffmpeg exit 1: boom'); } });
  await assert.rejects(go('short', root, d), /boom/);
  assert.equal(net.count('upload.example'), 0);
  assert.deepEqual(leftovers(), []);
});

test('a clip that fails to download is skipped; no clip at all is an error', async (t) => {
  const root = project(t);
  let n = 0;
  const net = fakeNet({ 'videos.example': (u, i, reply) => (++n === 1 ? reply(404, 'gone') : reply(200, '')) });
  const { deps: d, lines } = deps(net, fakeFfmpeg());
  await go('short', root, d);
  assert.match(lines.join('\n'), /clip pexels-alpha1 skipped/);

  const root2 = project(t);
  const empty = fakeNet({ 'api.pexels.com': (u, i, reply) => reply(200, { videos: [] }) });
  await assert.rejects(go('short', root2, deps(empty, fakeFfmpeg()).deps), /No usable portrait clip on Pexels for: alpha, beta/);
  assert.deepEqual(leftovers(), []);
});

test('clips used before are avoided, and come back only when nothing new is left', async (t) => {
  const root = project(t, { channel: { ...CHANNEL, fallback_queries: [] }, shorts: [SHORTS[1], { ...SHORTS[1], id: 's3' }] });
  const net = fakeNet();
  const { deps: d } = deps(net, fakeFfmpeg());
  await go('short', root, d);
  const first = state(root).usedClips;
  await go('short', root, { ...d, today: '2026-01-11' });
  const second = state(root).usedClips.slice(first.length);
  assert.ok(first.length >= 1 && second.length >= 1);
  assert.equal(second.filter((id) => first.includes(id)).length, 0);
});

test('music: tracks in the music folder take turns', async (t) => {
  const root = project(t);
  mkdirSync(join(root, 'music'));
  for (const f of ['b.mp3', 'a.mp3', 'notes.txt']) writeFileSync(join(root, 'music', f), 'x');
  const ff = fakeFfmpeg();
  const { deps: d } = deps(fakeNet(), ff);
  await go('short', root, d);
  await go('short', root, { ...d, today: '2026-01-11' });
  const used = ff.calls.filter((c) => c.args.includes('-stream_loop') && c.args.at(-1).endsWith('.mp4') && c.args.includes('-map'))
    .map((c) => c.args.find((a) => a.includes('/music/'))).filter(Boolean);
  assert.deepEqual(used.map((p) => p.split('/').pop()), ['a.mp3', 'b.mp3']);
});

test('a long run: landscape clips per scene, thumbnail set, chapters in the description', async (t) => {
  const root = project(t);
  const net = fakeNet({}, { step: 0.12 });
  const ff = fakeFfmpeg();
  const { deps: d, lines } = deps(net, ff);
  const result = await go('long', root, d);

  assert.equal(net.count('elevenlabs'), 7, 'title, 3 questions, 3 answers');
  assert.ok(net.calls.filter((c) => c.url.includes('pexels')).every((c) => c.url.includes('orientation=landscape')));
  assert.equal(result.url, 'https://www.youtube.com/watch?v=video-1');
  const sent = JSON.parse(net.calls.find((c) => c.url.includes('uploadType=resumable')).body);
  assert.match(sent.snippet.description, /^0:00 Part A\n0:\d\d Part B\n0:\d\d Part C\n\nFooter line\.$/);
  const thumb = net.calls.find((c) => c.url.includes('thumbnails/set'));
  assert.match(thumb.url, /videoId=video-1$/);
  assert.equal(thumb.headers['Content-Type'], 'image/jpeg');
  assert.match(lines.join('\n'), /thumbnail set/);
  assert.deepEqual(state(root).long.posted, ['e1']);
  assert.deepEqual(state(root).short.posted, [], 'the two formats keep separate records');
  assert.deepEqual(readdirSync(join(root, 'out')), []);
  assert.deepEqual(leftovers(), []);
});

test('a thumbnail that YouTube refuses does not undo the post', async (t) => {
  const root = project(t);
  const net = fakeNet({ 'thumbnails/set': (u, i, reply) => reply(403, 'not allowed') });
  const { deps: d, lines } = deps(net, fakeFfmpeg());
  await go('long', root, d);
  assert.match(lines.join('\n'), /thumbnail not set: YouTube thumbnail failed \(403\)/);
  assert.deepEqual(state(root).long.posted, ['e1']);
});

test('the log says so when YouTube sets another privacy than asked', async (t) => {
  const root = project(t, { channel: { ...CHANNEL, privacy: 'public' } });
  const { deps: d, lines } = deps(fakeNet(), fakeFfmpeg());
  await go('short', root, d);
  assert.match(lines.join('\n'), /you asked for "public", YouTube set "private"/);
});

test('command line: options, unknown input, and the dry run switch from the environment', async (t) => {
  assert.deepEqual({ ...parseArgs(['short', '--dry-run', '--id', 's2', '--no-upload', '--force']), root: null },
    { command: 'short', dryRun: true, upload: false, force: true, id: 's2', root: null, theme: null, file: null, format: 'short', count: null });
  assert.throws(() => parseArgs(['publish']), /unknown command: publish/);
  assert.throws(() => parseArgs(['short', '--now']), /unknown option: --now/);
  assert.throws(() => parseArgs(['short', '--id']), /--id needs a value/);
  assert.throws(() => parseArgs([]), /no command given/);

  const root = project(t);
  const net = fakeNet();
  const lines = [];
  const base = { fetchFn: net.fetchFn, ffmpeg: fakeFfmpeg().ffmpeg, log: (s) => lines.push(s), today: '2026-01-10', sleep: async () => {} };
  assert.equal(await main(['short', '--dir', root], { ...base, env: { ...ENV, FACELESSKIT_DRY_RUN: '1' } }), 0);
  assert.equal(net.calls.length, 0);
  assert.equal(await main(['nonsense'], { ...base, env: ENV }), 2);
  assert.match(lines.at(-1), /usage:/);
  assert.equal(await main(['long', '--dir', join(root, 'missing')], { ...base, env: ENV }), 1);
  assert.match(lines.at(-1), /^error: channel\.json not found/);
});
