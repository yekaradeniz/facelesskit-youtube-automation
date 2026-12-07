import { tempDir, alignmentFor, CHANNEL } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync, mkdirSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { checkChannel } from '../src/config.mjs';
import { renderShort, renderLong, ffmpegRunner } from '../src/render.mjs';

// The other tests check the arguments. This one runs the real ffmpeg, because
// only ffmpeg can say whether a filter graph is valid. It is skipped on a
// machine without ffmpeg. Set KEEP_SAMPLES to a folder to keep the videos.
const BIN = process.env.FFMPEG_PATH || 'ffmpeg';
const hasFfmpeg = spawnSync(BIN, ['-version'], { stdio: 'ignore' }).status === 0;
const channel = checkChannel(CHANNEL);
const run = ffmpegRunner(BIN);

async function tone(dir, name, text) {
  const alignment = alignmentFor(text, 0.06);
  const duration = alignment.character_end_times_seconds.at(-1) + 0.1;
  const path = join(dir, name);
  await run(['-y', '-f', 'lavfi', '-i', `sine=frequency=330:duration=${duration.toFixed(2)}`, '-c:a', 'libmp3lame', '-b:a', '96k', path], dir);
  return { path, alignment, duration };
}

async function clip(dir, name, size, seconds) {
  const path = join(dir, name);
  await run(['-y', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30:duration=${seconds}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path], dir);
  return { path, duration: seconds };
}

function keep(...files) {
  if (!process.env.KEEP_SAMPLES) return;
  mkdirSync(process.env.KEEP_SAMPLES, { recursive: true });
  for (const f of files) copyFileSync(f, join(process.env.KEEP_SAMPLES, f.split('/').pop()));
}

test('real ffmpeg renders a Short with music', { skip: !hasFfmpeg && 'ffmpeg is not installed' }, async (t) => {
  const dir = tempDir(t);
  const tmp = tempDir(t);
  const voices = [await tone(dir, 'q.mp3', 'Did you see the house only once?'), await tone(dir, 'a.mp3', 'Go back on a weekday evening and listen.')];
  const clips = [await clip(dir, 'c1.mp4', '540x960', 8), await clip(dir, 'c2.mp4', '540x960', 8)];
  const music = (await tone(dir, 'music.mp3', 'x'.repeat(60))).path;
  const out = join(dir, 'short.mp4');
  const result = await renderShort({ item: { hook: 'Visit it twice' }, voices, clips, music, channel, tmp, out, ffmpeg: run });
  assert.ok(statSync(out).size > 20000);
  assert.ok(result.seconds > 5);
  keep(out);
});

test('real ffmpeg renders a long video and its thumbnail', { skip: !hasFfmpeg && 'ffmpeg is not installed' }, async (t) => {
  const dir = tempDir(t);
  const tmp = tempDir(t);
  const voices = {
    card: await tone(dir, 'card.mp3', 'Three checks'),
    items: [
      { question: await tone(dir, 'q1.mp3', 'Start with the roof, the part nobody looks at.'), answer: await tone(dir, 'a1.mp3', 'Stand across the street and look at the roof line.') },
      { question: await tone(dir, 'q2.mp3', 'The second check takes thirty seconds.'), answer: await tone(dir, 'a2.mp3', 'Open the tap in the highest bathroom.') },
    ],
  };
  const wide = await clip(dir, 'w.mp4', '960x540', 8);
  const out = join(dir, 'long.mp4');
  const thumb = join(dir, 'long.jpg');
  const result = await renderLong({
    episode: { title: '3 Things to Check Before You Buy', items: [{ title: 'The roof' }, { title: 'The water pressure' }] },
    voices, scenes: [[wide], [wide], [wide]], music: null, channel, tmp, out, thumb, ffmpeg: run,
  });
  assert.ok(statSync(out).size > 20000);
  assert.ok(statSync(thumb).size > 2000);
  assert.equal(result.chapters.length, 2);
  keep(out, thumb);
});
