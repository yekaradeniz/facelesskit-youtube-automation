// One run: pick the next item, make the voice, fetch clips, render, upload,
// remember. Everything from outside (network, ffmpeg, clock, environment) comes
// in through `deps`, so the whole flow runs in tests without a network.
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readJson, checkChannel, checkShorts, checkLong } from './config.mjs';
import { speak, cacheKey } from './voice.mjs';
import { findClips, download } from './stock.mjs';
import { renderShort, renderLong, planLong } from './render.mjs';
import { loadCredentials, accessToken, uploadVideo, setThumbnail, videoMeta, chapterLines, TOKEN_FILE } from './youtube.mjs';
import { loadState, saveState, blockedToday, nextItem, recordAttempt, recordPost, rememberClips } from './state.mjs';
import { makeTemp, removeTemp } from './tmp.mjs';

const AUDIO = /\.(mp3|m4a|wav|ogg|aac)$/i;
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

function pickMusic(root, channel, count) {
  const dir = join(root, channel.musicDir);
  if (!existsSync(dir)) return null;
  const tracks = readdirSync(dir).filter((f) => AUDIO.test(f)).sort();
  return tracks.length ? join(dir, tracks[count % tracks.length]) : null;
}

function spokenTexts(format, item) {
  return format === 'short'
    ? [item.question, item.answer]
    : [item.title, ...item.items.flatMap((it) => [it.question, it.answer])];
}

/**
 * @param format 'short' | 'long'
 * @param opts   {root, dryRun, upload, force, id}
 * @param deps   {fetchFn, ffmpeg, env, log, today, sleep}
 */
export async function run(format, opts, deps) {
  const { root } = opts;
  const { fetchFn, ffmpeg, env, log, today, sleep } = deps;
  const net = { fetchFn, sleep };

  const channel = checkChannel(readJson(join(root, 'channel.json'), 'channel.json'));
  if (channel.fontFile) {
    channel.fontFile = resolve(root, channel.fontFile);
    if (!existsSync(channel.fontFile)) throw new Error(`font_file not found: ${channel.fontFile}`);
  }
  const file = join(root, 'content', format === 'short' ? 'shorts.json' : 'long.json');
  const content = format === 'short' ? checkShorts(readJson(file, 'shorts content')) : checkLong(readJson(file, 'long content'));
  const statePath = join(root, 'state.json');
  const state = loadState(statePath);
  const upload = opts.upload && !opts.dryRun;

  const blocked = opts.force ? null : blockedToday(state, format, today);
  if (blocked && upload) { log(blocked); return { skipped: true }; }

  const item = nextItem(content, state, format, opts.id);
  if (!item) throw new Error(`All ${content.length} ${format} items are posted. Add new content.`);

  const cacheDir = join(root, 'cache');
  const texts = spokenTexts(format, item);
  const unpaid = texts.filter((t) => !existsSync(join(cacheDir, `${cacheKey(t, channel.voice)}.mp3`)));
  const chars = unpaid.reduce((n, t) => n + t.length, 0);

  if (opts.dryRun) {
    log('DRY RUN: no voice is bought, nothing is rendered, nothing is uploaded.');
    log(`next ${format}: ${item.id} "${item.title}"`);
    log(`voice: ${chars} characters to buy, ${texts.length - unpaid.length} of ${texts.length} texts already cached`);
    log(`upload would be: ${channel.privacy}`);
    if (blocked) log(`note: ${blocked}`);
    return { dryRun: true, id: item.id, chars };
  }

  // Fail on a missing key before any money is spent on voice.
  const missing = [];
  if (chars > 0 && !env.ELEVENLABS_API_KEY) missing.push('ELEVENLABS_API_KEY');
  if (!env.PEXELS_API_KEY) missing.push('PEXELS_API_KEY');
  if (missing.length) throw new Error(`${missing.join(' and ')} not set`);
  const creds = upload ? loadCredentials(env, join(root, TOKEN_FILE)) : null;
  if (creds) await accessToken(creds, net);

  log(`${format}: ${item.id} "${item.title}"`);
  const tmp = makeTemp();
  try {
    const say = (text) => speak({ text, voice: channel.voice, apiKey: env.ELEVENLABS_API_KEY, cacheDir, ...net });
    const spoken = [];
    for (const t of texts) spoken.push(await say(t));
    log(`  voice ready: ${chars} characters bought`);

    const usedBefore = new Set(state.usedClips);
    const usedNow = new Set();
    let clipNo = 0;
    const gather = async (queries, orientation, need) => {
      const search = (used) => findClips({ queries: [...queries, ...channel.fallbackQueries], apiKey: env.PEXELS_API_KEY, orientation, used, blockedWords: channel.blockedWords, ...net });
      let found = await search(new Set([...usedBefore, ...usedNow]));
      // A small topic runs out of new clips: then earlier clips may come back.
      if (!found.length) found = await search(usedNow);
      const clips = [];
      for (const c of found) {
        if (clips.length >= need) break;
        const path = join(tmp, `clip-${clipNo++}.mp4`);
        try {
          await download(c.url, path, net);
        } catch (e) {
          log(`  clip ${c.id} skipped: ${e.message}`);
          continue;
        }
        clips.push({ path, duration: c.duration });
        usedNow.add(c.id);
      }
      if (!clips.length) throw new Error(`No usable ${orientation} clip on Pexels for: ${queries.join(', ')}`);
      return clips;
    };

    mkdirSync(join(root, 'out'), { recursive: true });
    const out = join(root, 'out', `${format}-${item.id}.mp4`);
    const thumb = join(root, 'out', `${format}-${item.id}.jpg`);
    const music = pickMusic(root, channel, state[format].posted.length);
    let result;
    let meta;
    if (format === 'short') {
      const seconds = spoken[0].duration + spoken[1].duration + 2.2;
      const clips = await gather(item.queries, 'portrait', clamp(Math.round(seconds / 3), 1, 5));
      log(`  clips ready: ${clips.length}`);
      result = await renderShort({ item, voices: spoken, clips, music, channel, tmp, out, ffmpeg });
      meta = videoMeta({ title: item.title, body: item.description ?? item.answer, tags: item.tags, channel });
    } else {
      const voices = { card: spoken[0], items: item.items.map((_, i) => ({ question: spoken[1 + i * 2], answer: spoken[2 + i * 2] })) };
      const lengths = planLong(voices.card, voices.items).scenes;
      const scenes = [];
      for (let i = 0; i < lengths.length; i++) {
        const queries = i === 0 ? item.intro_queries : item.items[i - 1].queries;
        scenes.push(await gather(queries, 'landscape', clamp(Math.round(lengths[i] / 12), 1, 3)));
      }
      log(`  clips ready: ${scenes.flat().length} for ${scenes.length} scenes`);
      result = await renderLong({ episode: item, voices, scenes, music, channel, tmp, out, thumb, ffmpeg });
      meta = videoMeta({
        title: item.title, body: item.description ?? '', tags: item.tags, channel,
        chapters: chapterLines(result.chapters, item.items.map((it) => it.title)),
      });
    }
    log(`  rendered: ${result.seconds.toFixed(1)} seconds, ${result.captions} caption frames`);

    if (!upload) {
      log(`  not uploaded. The video is at ${out}`);
      return { id: item.id, out, seconds: result.seconds };
    }

    const token = await accessToken(creds, net);
    let posted;
    try {
      posted = await uploadVideo({ path: out, meta, token, ...net });
    } catch (e) {
      if (e.unconfirmed) {
        recordAttempt(state, format, { today, id: item.id });
        saveState(statePath, state);
      }
      throw e;
    }
    const url = format === 'short' ? `https://www.youtube.com/shorts/${posted.videoId}` : `https://www.youtube.com/watch?v=${posted.videoId}`;
    // Saved before anything else can fail: from here on this item counts as posted.
    recordPost(state, format, { today, id: item.id, videoId: posted.videoId, url });
    rememberClips(state, [...usedNow]);
    saveState(statePath, state);
    log(`  uploaded: ${url}`);
    if (posted.privacy && posted.privacy !== channel.privacy) {
      log(`  note: you asked for "${channel.privacy}", YouTube set "${posted.privacy}". See "Why is my video private?" in the README.`);
    }
    if (format === 'long') {
      try {
        await setThumbnail({ videoId: posted.videoId, path: thumb, token, ...net });
        log('  thumbnail set');
      } catch (e) {
        log(`  thumbnail not set: ${e.message}`);
      }
    }
    for (const f of [out, thumb]) rmSync(f, { force: true });
    return { id: item.id, videoId: posted.videoId, url, seconds: result.seconds };
  } finally {
    removeTemp(tmp);
  }
}
