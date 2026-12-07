// Turns voices, clips and a subtitle file into a video with ffmpeg.
// Two steps for both formats: 1) cut the clips into one silent background,
// 2) burn the text on it and mix the sound.
import { spawn } from 'node:child_process';
import { writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { wordsFromAlignment, chunkWords, captionFrames, planSegments, shortAss, longAss, thumbAss } from './captions.mjs';

export const SHORT = { width: 1080, height: 1920 };
export const LONG = { width: 1920, height: 1080 };
const BATCH = 10; // clips per ffmpeg call: more inputs than this slows a small machine down

export function ffmpegRunner(bin) {
  return (args, cwd) => new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    proc.on('error', (e) => reject(new Error(e.code === 'ENOENT'
      ? `ffmpeg not found ("${bin}"). Install ffmpeg or set FFMPEG_PATH.` : `ffmpeg: ${e.message}`)));
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}: ${err.slice(-1200)}`))));
  });
}

// ---------- time plans (pure) ----------

const SHORT_TIMES = { voiceStart: 0.15, gap: 0.2, ctaGap: 0.25, ctaLen: 1.6 };

/** @param question,answer {{alignment: object, duration: number}} */
export function planShort(question, answer) {
  const t = SHORT_TIMES;
  const answerStart = t.voiceStart + question.duration + t.gap;
  const ctaStart = answerStart + answer.duration + t.ctaGap;
  const total = ctaStart + t.ctaLen;
  const frames = [
    ...captionFrames(chunkWords(wordsFromAlignment(question.alignment)), t.voiceStart),
    ...captionFrames(chunkWords(wordsFromAlignment(answer.alignment)), answerStart),
  ].filter((f) => f.start < ctaStart).map((f) => ({ ...f, end: Math.min(f.end, ctaStart) }));
  if (!frames.length) throw new Error('no caption could be built: the voice timing is empty');
  return { total, ctaStart, frames, voiceAt: [t.voiceStart, answerStart] };
}

const LONG_TIMES = { cardLead: 0.6, cardTail: 1.0, itemLead: 0.5, gap: 0.6, itemTail: 1.0, hold: 1.5, fade: 1.5 };
const LONG_CHUNK = { maxWords: 5, maxChars: 30 };

/**
 * @param card {{duration: number}} voice that reads the title
 * @param items {Array<{question: object, answer: object}>} voices per item
 */
export function planLong(card, items) {
  const t = LONG_TIMES;
  const cardEnd = t.cardLead + card.duration + t.cardTail;
  const voiceAt = [t.cardLead];
  const frames = [];
  const spans = [];
  let at = cardEnd;
  for (const it of items) {
    const start = at;
    const qAt = start + t.itemLead;
    const aAt = qAt + it.question.duration + t.gap;
    const end = aAt + it.answer.duration + t.itemTail;
    voiceAt.push(qAt, aAt);
    frames.push(
      ...captionFrames(chunkWords(wordsFromAlignment(it.question.alignment), LONG_CHUNK), qAt),
      ...captionFrames(chunkWords(wordsFromAlignment(it.answer.alignment), LONG_CHUNK), aAt));
    spans.push({ start, end });
    at = end;
  }
  const fadeStart = at + t.hold;
  const total = fadeStart + t.fade;
  // Scene lengths add up to the total: the intro, then one scene per item.
  const scenes = [cardEnd, ...spans.map((s, i) => s.end - s.start + (i === spans.length - 1 ? t.hold + t.fade : 0))];
  return { total, cardEnd, spans, frames, voiceAt, fadeStart, fadeLen: t.fade, scenes };
}

// ---------- ffmpeg arguments (pure) ----------

export function backgroundArgs(segs, size, out) {
  const { width: w, height: h } = size;
  const args = ['-y'];
  for (const s of segs) args.push('-ss', String(s.offset), '-stream_loop', '-1', '-t', (s.len + 0.5).toFixed(3), '-i', s.path);
  const graph = segs.map((s, i) =>
    `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=30,trim=duration=${s.len},setpts=PTS-STARTPTS[s${i}]`);
  graph.push(`${segs.map((_, i) => `[s${i}]`).join('')}concat=n=${segs.length}:v=1:a=0[v]`);
  args.push('-filter_complex', graph.join(';'), '-map', '[v]', '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', '30', out);
  return args;
}

/**
 * Input 0 is the background. The subtitle file and the font folder are named
 * relative to the working folder, so no path has to be escaped inside the filter.
 */
export function composeArgs({ bg, ass, fonts, voices, music, total, fade, out, quality }) {
  const args = ['-y', '-i', bg];
  for (const v of voices) args.push('-i', v.path);
  if (music) args.push('-stream_loop', '-1', '-i', music);
  const ms = (s) => Math.round(s * 1000);
  const graph = [];
  let video = `[0:v]drawbox=x=0:y=0:w=iw:h=ih:color=black@0.25:t=fill,ass=${ass}${fonts ? `:fontsdir=${fonts}` : ''}`;
  if (fade) video += `,fade=t=out:st=${fade.start.toFixed(3)}:d=${fade.len}`;
  graph.push(`${video}[outv]`);
  voices.forEach((v, i) => graph.push(`[${i + 1}:a]adelay=${ms(v.at)}|${ms(v.at)}[a${i}]`));
  const mix = `${voices.map((_, i) => `[a${i}]`).join('')}amix=inputs=${voices.length}:duration=longest:dropout_transition=0:normalize=0`;
  const tail = fade ? `,afade=t=out:st=${fade.start.toFixed(3)}:d=${fade.len}` : '';
  if (music) {
    const m = voices.length + 1;
    graph.push(`${mix}[voice]`);
    graph.push('[voice]asplit=2[voiceout][keyraw]');
    // The key must last the whole video: when it ends, the compressor cuts the music too.
    graph.push(`[keyraw]apad=whole_dur=${total.toFixed(3)}[key]`);
    graph.push(`[${m}:a]loudnorm=I=-28:TP=-3:LRA=11,afade=t=in:st=0:d=0.3,afade=t=out:st=${(total - 0.4).toFixed(3)}:d=0.4[musicraw]`);
    // The voice pushes the music down while someone is speaking.
    graph.push('[musicraw][key]sidechaincompress=threshold=0.02:ratio=12:attack=15:release=400[musicduck]');
    graph.push(`[voiceout][musicduck]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0${tail}[outa]`);
  } else {
    graph.push(`${mix}${tail}[outa]`);
  }
  args.push('-filter_complex', graph.join(';'), '-map', '[outv]', '-map', '[outa]',
    '-c:v', 'libx264', '-preset', quality.preset, '-crf', String(quality.crf),
    '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-movflags', '+faststart', '-t', total.toFixed(3), out);
  return args;
}

// ---------- steps that run ffmpeg ----------

async function buildBackground(ffmpeg, segs, size, tmp) {
  const out = join(tmp, 'bg.mp4');
  if (segs.length <= BATCH) {
    await ffmpeg(backgroundArgs(segs, size, out), tmp);
    return out;
  }
  const parts = [];
  for (let i = 0; i < segs.length; i += BATCH) {
    const name = `part-${parts.length}.mp4`;
    await ffmpeg(backgroundArgs(segs.slice(i, i + BATCH), size, join(tmp, name)), tmp);
    parts.push(name);
  }
  writeFileSync(join(tmp, 'parts.txt'), parts.map((p) => `file '${p}'`).join('\n') + '\n');
  await ffmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', 'parts.txt', '-c', 'copy', 'bg.mp4'], tmp);
  return out;
}

/** A font file from channel.json is copied next to the subtitle file, so ffmpeg finds it by a plain name. */
function prepareFonts(channel, tmp) {
  if (!channel.fontFile) return null;
  mkdirSync(join(tmp, 'fonts'), { recursive: true });
  copyFileSync(channel.fontFile, join(tmp, 'fonts', basename(channel.fontFile)));
  return 'fonts';
}

/**
 * @param o.item     {{hook: string}}
 * @param o.voices   [question, answer] from speak()
 * @param o.clips    Array<{path, duration}>, at least one
 */
export async function renderShort({ item, voices, clips, music, channel, tmp, out, ffmpeg }) {
  const plan = planShort(voices[0], voices[1]);
  const bg = await buildBackground(ffmpeg, planSegments(clips, plan.total, 3), SHORT, tmp);
  writeFileSync(join(tmp, 'text.ass'), shortAss({ hook: item.hook, frames: plan.frames, ctaStart: plan.ctaStart, total: plan.total, channel }));
  await ffmpeg(composeArgs({
    bg, ass: 'text.ass', fonts: prepareFonts(channel, tmp), music, total: plan.total, out,
    voices: voices.map((v, i) => ({ path: v.path, at: plan.voiceAt[i] })),
    quality: { preset: 'medium', crf: 18 },
  }), tmp);
  return { seconds: plan.total, captions: plan.frames.length };
}

/**
 * @param o.episode  {{title: string, items: Array<{title: string}>}}
 * @param o.voices   {card, items: Array<{question, answer}>} from speak()
 * @param o.scenes   clips per scene: [intro clips, item 1 clips, ...]
 */
export async function renderLong({ episode, voices, scenes, music, channel, tmp, out, thumb, ffmpeg }) {
  const plan = planLong(voices.card, voices.items);
  const segs = plan.scenes.flatMap((seconds, i) => planSegments(scenes[i], seconds, 6));
  const bg = await buildBackground(ffmpeg, segs, LONG, tmp);
  const fonts = prepareFonts(channel, tmp);
  const fontArg = fonts ? `:fontsdir=${fonts}` : '';

  writeFileSync(join(tmp, 'thumb.ass'), thumbAss({ title: episode.title, channel }));
  await ffmpeg(['-y', '-ss', '2', '-i', bg, '-frames:v', '1',
    '-vf', `scale=1280:720,drawbox=x=0:y=0:w=iw:h=ih:color=black@0.45:t=fill,ass=thumb.ass${fontArg}`,
    '-q:v', '3', thumb], tmp);

  writeFileSync(join(tmp, 'text.ass'), longAss({
    title: episode.title, cardEnd: plan.cardEnd, frames: plan.frames, channel,
    items: episode.items.map((it, i) => ({ title: it.title, ...plan.spans[i] })),
  }));
  const tracks = [voices.card, ...voices.items.flatMap((v) => [v.question, v.answer])];
  await ffmpeg(composeArgs({
    bg, ass: 'text.ass', fonts, music, total: plan.total, out,
    voices: tracks.map((v, i) => ({ path: v.path, at: plan.voiceAt[i] })),
    fade: { start: plan.fadeStart, len: plan.fadeLen },
    quality: { preset: 'veryfast', crf: 21 },
  }), tmp);
  return { seconds: plan.total, captions: plan.frames.length, chapters: plan.spans.map((s) => s.start) };
}
