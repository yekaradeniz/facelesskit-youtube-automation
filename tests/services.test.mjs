import { tempDir, fakeNet, CHANNEL, ROOT } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { checkChannel } from '../src/config.mjs';
import { request } from '../src/http.mjs';
import { speak } from '../src/voice.mjs';
import { findClips, pickFile, isClean } from '../src/stock.mjs';
import { loadCredentials, accessToken, fitTags, chapterLines, videoMeta, uploadVideo, auth, SCOPE } from '../src/youtube.mjs';
import { makeTemp, removeTemp, sweepStale, PREFIX } from '../src/tmp.mjs';
import { mkdirSync, utimesSync, readdirSync } from 'node:fs';

const channel = checkChannel(CHANNEL);
const noSleep = async () => {};

test('a temporary failure is retried, a real refusal is not', async () => {
  let n = 0;
  const net = fakeNet({ 'flaky.example': (u, i, reply) => (++n < 3 ? reply(n === 1 ? 429 : 503, 'busy') : reply(200, { ok: 1 })) });
  const waits = [];
  const res = await request(net.fetchFn, 'https://flaky.example/x', {}, { sleep: async (ms) => waits.push(ms) });
  assert.equal(res.status, 200);
  assert.deepEqual(waits, [1000, 2000]);

  const refused = fakeNet({ 'no.example': (u, i, reply) => reply(403, 'forbidden because of reasons') });
  await assert.rejects(request(refused.fetchFn, 'https://no.example/x', {}, { label: 'Thing', sleep: noSleep }), /Thing failed \(403\): forbidden/);
  assert.equal(refused.calls.length, 1);

  let tries = 0;
  const down = async () => { tries++; throw new Error('socket closed'); };
  await assert.rejects(request(down, 'https://x.example', {}, { label: 'Thing', sleep: noSleep }), /Thing: network error: socket closed/);
  assert.equal(tries, 4);
});

test('a text is bought once: the second call reads the cache', async (t) => {
  const cacheDir = join(tempDir(t), 'cache');
  const net = fakeNet();
  const args = { text: 'Hello there.', voice: channel.voice, apiKey: 'SECRET-eleven', cacheDir, fetchFn: net.fetchFn, sleep: noSleep };
  const first = await speak(args);
  const second = await speak({ ...args, apiKey: undefined });
  assert.equal(net.count('elevenlabs'), 1);
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(second.path, first.path);
  assert.ok(Math.abs(first.duration - (12 * 0.05 + 0.1)) < 1e-9);
  assert.match(net.calls[0].url, /text-to-speech\/voice-1\/with-timestamps$/);
  assert.equal(JSON.parse(net.calls[0].body).model_id, 'eleven_multilingual_v2');
  await speak({ ...args, voice: { ...channel.voice, speed: 1.1 } });
  assert.equal(net.count('elevenlabs'), 2, 'another speed is another purchase');
});

test('voice: an empty answer and a missing key are clear errors', async (t) => {
  const cacheDir = join(tempDir(t), 'cache');
  const empty = fakeNet({ elevenlabs: (u, i, reply) => reply(200, { audio_base64: '', alignment: null }) });
  await assert.rejects(speak({ text: 'x', voice: channel.voice, apiKey: 'k', cacheDir, fetchFn: empty.fetchFn }), /no audio or no character timing/);
  await assert.rejects(speak({ text: 'x', voice: channel.voice, cacheDir, fetchFn: empty.fetchFn }), /ELEVENLABS_API_KEY is not set/);
  await assert.rejects(speak({ text: '  ', voice: channel.voice, apiKey: 'k', cacheDir, fetchFn: empty.fetchFn }), /text is empty/);
});

test('stock: the smallest file that fills the frame is chosen', () => {
  const video = { video_files: [
    { link: 'a', width: 2160, height: 3840, file_type: 'video/mp4' },
    { link: 'b', width: 1080, height: 1920, file_type: 'video/mp4' },
    { link: 'c', width: 720, height: 1280, file_type: 'video/mp4' },
    { link: 'd', width: 1920, height: 1080, file_type: 'video/mp4' },
    { link: 'e', width: 3840, height: 2160, file_type: 'video/mp4' },
  ] };
  assert.equal(pickFile(video, 'portrait').link, 'b');
  assert.equal(pickFile(video, 'landscape').link, 'd');
  assert.equal(pickFile({ video_files: [video.video_files[2]] }, 'portrait').link, 'c');
  assert.equal(pickFile({ video_files: [{ link: 'x', width: 640, height: 360 }] }, 'landscape'), null);
});

test('stock: blocked words, used clips and short clips are skipped; queries take turns', async () => {
  assert.equal(isClean({ url: 'https://www.pexels.com/video/woman-in-bikini-1/' }), false);
  assert.equal(isClean({ url: 'https://www.pexels.com/video/haunted-house-1/' }, ['Haunted']), false);
  assert.equal(isClean({ url: 'https://www.pexels.com/video/house-1/' }), true);

  const net = fakeNet();
  const clips = await findClips({ queries: ['alpha', 'beta', 'alpha'], apiKey: 'SECRET-pexels', orientation: 'portrait', used: new Set(['pexels-alpha1']), fetchFn: net.fetchFn, sleep: noSleep });
  assert.equal(net.count('pexels'), 2, 'a repeated query is asked once');
  assert.deepEqual(clips.map((c) => c.id), ['pexels-alpha2', 'pexels-beta1', 'pexels-alpha3', 'pexels-beta2', 'pexels-beta3']);
  assert.equal(net.calls[0].headers.Authorization, 'SECRET-pexels');
  assert.match(net.calls[0].url, /orientation=portrait/);
  await assert.rejects(findClips({ queries: ['x'], orientation: 'portrait', fetchFn: net.fetchFn }), /PEXELS_API_KEY is not set/);
});

test('YouTube text: tags fit the limit, chapters follow the rules', () => {
  const many = Array.from({ length: 80 }, (_, i) => `tag number ${i}`);
  const fitted = fitTags(['dup', 'dup', ' ', ...many]);
  assert.equal(fitted[0], 'dup');
  assert.equal(fitted.filter((x) => x === 'dup').length, 1);
  assert.ok(fitted.reduce((n, x) => n + x.length + 3, 0) <= 480);

  assert.deepEqual(chapterLines([4, 30, 75.9], ['One', 'Two', 'Three']), ['0:00 One', '0:30 Two', '1:15 Three']);
  assert.deepEqual(chapterLines([4, 30], ['One', 'Two']), [], 'fewer than 3 marks');
  assert.deepEqual(chapterLines([4, 30, 35], ['One', 'Two', 'Three']), [], 'a mark closer than 10 seconds');

  const meta = videoMeta({ title: 'T'.repeat(120), body: 'Body.', chapters: ['0:00 One'], tags: ['item tag'], channel });
  assert.equal(meta.snippet.title.length, 100);
  assert.equal(meta.snippet.description, 'Body.\n\n0:00 One\n\nFooter line.');
  assert.deepEqual(meta.snippet.tags, ['base tag', 'item tag']);
  assert.deepEqual(meta.status, { privacyStatus: 'private', selfDeclaredMadeForKids: false });
});

test('credentials come from the environment or from the token file', (t) => {
  const dir = tempDir(t);
  const tokenPath = join(dir, 'token.json');
  assert.throws(() => loadCredentials({}, tokenPath), /YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET not set/);
  const env = { YOUTUBE_CLIENT_ID: 'id', YOUTUBE_CLIENT_SECRET: 's' };
  assert.throws(() => loadCredentials(env, tokenPath), /No YouTube sign-in found/);
  writeFileSync(tokenPath, JSON.stringify({ refresh_token: 'from-file' }));
  assert.equal(loadCredentials(env, tokenPath).refreshToken, 'from-file');
  assert.equal(loadCredentials({ ...env, YOUTUBE_REFRESH_TOKEN: 'from-env' }, tokenPath).refreshToken, 'from-env');
});

test('a revoked refresh token gives one clear instruction and leaks nothing', async () => {
  const net = fakeNet({ 'oauth2.googleapis.com': (u, i, reply) => reply(400, { error: 'invalid_grant' }) });
  await assert.rejects(accessToken({ clientId: 'id', clientSecret: 'SECRET-client', refreshToken: 'SECRET-refresh' }, { fetchFn: net.fetchFn, sleep: noSleep }), (e) => {
    assert.match(e.message, /Run "node facelesskit\.mjs auth" again/);
    assert.doesNotMatch(e.message, /SECRET/);
    return true;
  });
});

test('upload: the file is sent once, and a broken send is marked unconfirmed', async (t) => {
  const file = join(tempDir(t), 'v.mp4');
  writeFileSync(file, 'x'.repeat(100));
  const meta = videoMeta({ title: 'T', body: 'B', channel });

  const ok = fakeNet();
  const done = await uploadVideo({ path: file, meta, token: 'SECRET-access', fetchFn: ok.fetchFn, sleep: noSleep });
  assert.deepEqual(done, { videoId: 'video-1', privacy: 'private' });
  assert.equal(ok.calls[0].headers['X-Upload-Content-Length'], '100');
  assert.equal(JSON.parse(ok.calls[0].body).status.privacyStatus, 'private');
  assert.equal(ok.calls[1].method, 'PUT');

  const broken = fakeNet({ 'upload.example': (u, i, reply) => reply(503, 'backend error') });
  await assert.rejects(uploadVideo({ path: file, meta, token: 't', fetchFn: broken.fetchFn, sleep: noSleep }), (e) => e.unconfirmed === true);
  assert.equal(broken.count('upload.example'), 1, 'the file is never sent twice');

  const refused = fakeNet({ 'uploadType=resumable': (u, i, reply) => reply(403, 'quotaExceeded') });
  await assert.rejects(uploadVideo({ path: file, meta, token: 't', fetchFn: refused.fetchFn, sleep: noSleep }), (e) => e.unconfirmed === undefined && /quotaExceeded/.test(e.message));
});

test('auth: asks for upload only, saves the token for the owner only, prints no secret', async (t) => {
  const dir = tempDir(t);
  const tokenPath = join(dir, 'facelesskit_token.json');
  const net = fakeNet();
  const lines = [];
  let asked;
  const openBrowser = (address) => {
    asked = new URL(address);
    fetch(`${asked.searchParams.get('redirect_uri')}/?state=${asked.searchParams.get('state')}&code=the-code`).then((r) => r.text());
  };
  await auth({ clientId: 'client-id', clientSecret: 'SECRET-client', tokenPath, fetchFn: net.fetchFn, openBrowser, log: (s) => lines.push(s), sleep: noSleep });
  assert.equal(asked.searchParams.get('scope'), SCOPE);
  assert.equal(SCOPE, 'https://www.googleapis.com/auth/youtube.upload');
  assert.match(asked.searchParams.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(asked.searchParams.get('code_challenge_method'), 'S256');
  const sent = new URLSearchParams(net.calls[0].body);
  assert.equal(sent.get('code'), 'the-code');
  assert.ok(sent.get('code_verifier').length >= 43);
  assert.equal(JSON.parse(readFileSync(tokenPath, 'utf-8')).refresh_token, 'SECRET-new-refresh');
  assert.equal(statSync(tokenPath).mode & 0o777, 0o600);
  assert.doesNotMatch(lines.join('\n'), /SECRET/);
});

test('auth: an answer with the wrong state is refused and no token is saved', async (t) => {
  const tokenPath = join(tempDir(t), 'facelesskit_token.json');
  const net = fakeNet();
  const openBrowser = (address) => {
    const redirect = new URL(address).searchParams.get('redirect_uri');
    fetch(`${redirect}/?state=wrong&code=stolen`).then((r) => r.text());
  };
  await assert.rejects(auth({ clientId: 'id', clientSecret: 's', tokenPath, fetchFn: net.fetchFn, openBrowser, log: () => {} }), /state mismatch/);
  assert.equal(net.calls.length, 0);
  assert.equal(existsSync(tokenPath), false);
  await assert.rejects(auth({ tokenPath, fetchFn: net.fetchFn, openBrowser, log: () => {} }), /must be set before "auth"/);
});

test('temp folders: removed on request, and stale ones are swept after an hour', () => {
  const dir = makeTemp();
  assert.ok(existsSync(dir));
  removeTemp(dir);
  assert.equal(existsSync(dir), false);

  const stale = join(ROOT, `${PREFIX}stale`);
  const fresh = join(ROOT, `${PREFIX}fresh`);
  const foreign = join(ROOT, 'someone-else');
  for (const d of [stale, fresh, foreign]) mkdirSync(d);
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(stale, twoHoursAgo, twoHoursAgo);
  utimesSync(foreign, twoHoursAgo, twoHoursAgo);
  assert.equal(sweepStale(), 1);
  assert.equal(existsSync(stale), false);
  assert.ok(existsSync(fresh), 'a young folder may belong to a running job');
  assert.ok(existsSync(foreign), 'folders of other programs are never touched');
  for (const d of [fresh, foreign]) removeTemp(d);
  assert.deepEqual(readdirSync(ROOT).filter((n) => !n.startsWith('t-')), []);
});
