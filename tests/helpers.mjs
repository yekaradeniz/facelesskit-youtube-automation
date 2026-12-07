// The one place where tests get a temp folder. Every test file imports this
// file first (tests/hygiene.test.mjs fails if one does not).
//
// How nothing is left behind:
// 1. Each test process gets one root folder. TMPDIR points at it, so every temp
//    folder the code under test creates lands inside that root.
// 2. The root is removed when the process exits, however the test was started:
//    full run, one file, one test.
// 3. A killed process cannot clean up. The next process removes roots whose
//    process is gone, and any root older than one hour.
import { mkdtempSync, mkdirSync, rmSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REAL_TMP = os.tmpdir();
const PREFIX = 'facelesskit-test-';

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

for (const name of readdirSync(REAL_TMP)) {
  if (!name.startsWith(PREFIX)) continue;
  const full = join(REAL_TMP, name);
  try {
    const pid = Number(name.slice(PREFIX.length).split('-')[0]);
    const old = Date.now() - statSync(full).mtimeMs > 60 * 60 * 1000;
    if (statSync(full).isDirectory() && (old || !alive(pid))) rmSync(full, { recursive: true, force: true });
  } catch {}
}

export const ROOT = mkdtempSync(join(REAL_TMP, `${PREFIX}${process.pid}-`));
process.env.TMPDIR = ROOT;
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }); } catch {} });

/** A folder for one test, removed when the test ends. */
export function tempDir(t) {
  const dir = mkdtempSync(join(ROOT, 't-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Folders the code under test left in the temp root (test folders excluded). */
export function leftovers() {
  return readdirSync(ROOT).filter((n) => !n.startsWith('t-'));
}

// ---------- fixtures ----------

export const CHANNEL = {
  name: 'Test Channel', language: 'en',
  tags: ['base tag'], description_footer: 'Footer line.',
  fallback_queries: ['fallback scene'],
  voice: { voice_id: 'voice-1' },
};

export const SHORTS = [
  { id: 's1', title: 'First short', hook: 'Hook one', question: 'Is this one?', answer: 'Yes, this is one.', queries: ['alpha', 'beta'] },
  { id: 's2', title: 'Second short', hook: 'Hook two', question: 'Is this two?', answer: 'Yes, this is two.', queries: ['gamma'] },
];

export const LONG = [
  {
    id: 'e1', title: 'First episode', intro_queries: ['intro scene'],
    items: [
      { title: 'Part A', question: 'What is part A about, and why does it come first?', answer: 'Part A is about the first thing, and it takes a while to say all of it out loud.', queries: ['a scene'] },
      { title: 'Part B', question: 'What is part B about, and why does it come second?', answer: 'Part B is about the second thing, and it also takes a while to say out loud.', queries: ['b scene'] },
      { title: 'Part C', question: 'What is part C about, and why does it come last?', answer: 'Part C is about the last thing, and it closes the episode after a short while.', queries: ['c scene'] },
    ],
  },
];

export function project(t, { channel = CHANNEL, shorts = SHORTS, long = LONG } = {}) {
  const root = tempDir(t);
  mkdirSync(join(root, 'content'));
  writeFileSync(join(root, 'channel.json'), JSON.stringify(channel));
  writeFileSync(join(root, 'content', 'shorts.json'), JSON.stringify(shorts));
  writeFileSync(join(root, 'content', 'long.json'), JSON.stringify(long));
  return root;
}

export const ENV = {
  ELEVENLABS_API_KEY: 'SECRET-eleven', PEXELS_API_KEY: 'SECRET-pexels',
  YOUTUBE_CLIENT_ID: 'client-id', YOUTUBE_CLIENT_SECRET: 'SECRET-client', YOUTUBE_REFRESH_TOKEN: 'SECRET-refresh',
};

/** Character timing as ElevenLabs returns it: every character takes `step` seconds. */
export function alignmentFor(text, step = 0.05) {
  const characters = [...text];
  return {
    characters,
    character_start_times_seconds: characters.map((_, i) => +(i * step).toFixed(3)),
    character_end_times_seconds: characters.map((_, i) => +((i + 1) * step).toFixed(3)),
  };
}

function reply(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => body,
    arrayBuffer: async () => new TextEncoder().encode('video-bytes').buffer,
  };
}

/**
 * A stand-in for every outside service. `calls` lists what was asked.
 * `overrides` maps a part of an address to a function returning a reply.
 */
export function fakeNet(overrides = {}, { step = 0.05 } = {}) {
  const calls = [];
  let videoNo = 0;
  const fetchFn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    for (const [part, fn] of Object.entries(overrides)) {
      if (u.includes(part)) return fn(u, init, reply);
    }
    if (u.includes('api.elevenlabs.io')) {
      const text = JSON.parse(init.body).text;
      return reply(200, { audio_base64: Buffer.from('mp3').toString('base64'), alignment: alignmentFor(text, step) });
    }
    if (u.includes('api.pexels.com')) {
      const q = new URL(u).searchParams;
      const tall = q.get('orientation') === 'portrait';
      const videos = [1, 2, 3].map((n) => {
        const id = `${q.get('query').replace(/\W+/g, '')}${n}`;
        return {
          id, url: `https://www.pexels.com/video/${id}/`, duration: 20,
          video_files: [{ link: `https://videos.example/${id}.mp4`, width: tall ? 1080 : 1920, height: tall ? 1920 : 1080, file_type: 'video/mp4' }],
        };
      });
      return reply(200, { videos });
    }
    if (u.includes('videos.example')) return reply(200, '');
    if (u.includes('oauth2.googleapis.com')) return reply(200, { access_token: 'SECRET-access', refresh_token: 'SECRET-new-refresh' });
    if (u.includes('uploadType=resumable')) return reply(200, {}, { location: 'https://upload.example/session-1' });
    if (u.includes('upload.example')) return reply(200, { id: `video-${++videoNo}`, status: { privacyStatus: 'private' } });
    if (u.includes('thumbnails/set')) return reply(200, {});
    return reply(404, 'no fake for this address');
  };
  return { fetchFn, calls, reply, count: (part) => calls.filter((c) => c.url.includes(part)).length };
}

/** Records every ffmpeg call and creates the output file, as ffmpeg would. */
export function fakeFfmpeg() {
  const calls = [];
  const ffmpeg = async (args, cwd) => {
    calls.push({ args, cwd });
    writeFileSync(resolve(cwd, args[args.length - 1]), 'rendered');
  };
  return { ffmpeg, calls };
}

export function deps(net, ff, extra = {}) {
  const lines = [];
  return {
    lines,
    deps: { fetchFn: net.fetchFn, ffmpeg: ff.ffmpeg, env: ENV, log: (s) => lines.push(String(s)), today: '2026-01-10', sleep: async () => {}, ...extra },
  };
}
