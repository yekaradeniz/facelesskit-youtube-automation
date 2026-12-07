import { tempDir, fakeFfmpeg, alignmentFor, CHANNEL } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { checkChannel } from '../src/config.mjs';
import { planShort, planLong, backgroundArgs, composeArgs, renderShort, renderLong, SHORT } from '../src/render.mjs';

const channel = checkChannel(CHANNEL);
const voice = (text, path = 'v.mp3') => {
  const alignment = alignmentFor(text);
  return { path, alignment, duration: alignment.character_end_times_seconds.at(-1) + 0.1 };
};

test('Short plan: question, short gap, answer, closing card', () => {
  const q = voice('Is it?');
  const a = voice('Yes it is.');
  const plan = planShort(q, a);
  assert.deepEqual(plan.voiceAt, [0.15, 0.15 + q.duration + 0.2]);
  assert.ok(Math.abs(plan.total - (plan.ctaStart + 1.6)) < 1e-9);
  assert.ok(plan.frames.every((f) => f.end <= plan.ctaStart));
  assert.throws(() => planShort(voice(' '), voice(' ')), /no caption/);
});

test('long plan: scene lengths add up to the whole video', () => {
  const plan = planLong(voice('The title'), [
    { question: voice('Question one?'), answer: voice('Answer one.') },
    { question: voice('Question two?'), answer: voice('Answer two.') },
  ]);
  assert.equal(plan.scenes.length, 3);
  assert.ok(Math.abs(plan.scenes.reduce((n, s) => n + s, 0) - plan.total) < 1e-9);
  assert.equal(plan.voiceAt.length, 5);
  assert.equal(plan.spans[0].start, plan.cardEnd);
  assert.equal(plan.spans[1].start, plan.spans[0].end);
  assert.ok(Math.abs(plan.total - (plan.fadeStart + 1.5)) < 1e-9);
});

test('background arguments: one input per cut, scaled and cropped to the frame', () => {
  const args = backgroundArgs([{ path: '/c/a b.mp4', offset: 1.5, len: 3 }, { path: '/c/b.mp4', offset: 0, len: 3 }], SHORT, 'bg.mp4');
  assert.equal(args.filter((a) => a === '-i').length, 2);
  assert.ok(args.includes('/c/a b.mp4'), 'a path with a space is passed as one argument');
  const graph = args[args.indexOf('-filter_complex') + 1];
  assert.match(graph, /scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920/);
  assert.match(graph, /\[s0\]\[s1\]concat=n=2:v=1:a=0\[v\]/);
  assert.equal(args.at(-1), 'bg.mp4');
});

test('compose arguments: no path inside the filter, music ducks under the voice', () => {
  const base = { bg: '/t/bg.mp4', ass: 'text.ass', voices: [{ path: '/t/q.mp3', at: 0.15 }, { path: '/t/a.mp3', at: 2 }], total: 9.5, out: '/o/x.mp4', quality: { preset: 'medium', crf: 18 } };
  const plain = composeArgs(base);
  const graph = plain[plain.indexOf('-filter_complex') + 1];
  assert.match(graph, /ass=text\.ass\[outv\]/);
  assert.match(graph, /\[1:a\]adelay=150\|150\[a0\];\[2:a\]adelay=2000\|2000\[a1\]/);
  assert.doesNotMatch(graph, /sidechaincompress|\/t\//);
  assert.equal(plain[plain.indexOf('-t') + 1], '9.500');

  const full = composeArgs({ ...base, music: '/m/song.mp3', fonts: 'fonts', fade: { start: 8, len: 1.5 } });
  const g2 = full[full.indexOf('-filter_complex') + 1];
  assert.match(g2, /ass=text\.ass:fontsdir=fonts,fade=t=out:st=8\.000:d=1\.5\[outv\]/);
  assert.match(g2, /\[3:a\]loudnorm/);
  assert.match(g2, /sidechaincompress/);
  assert.match(g2, /afade=t=out:st=8\.000:d=1\.5\[outa\]/);
  assert.deepEqual(full.slice(full.indexOf('/m/song.mp3') - 3, full.indexOf('/m/song.mp3') + 1), ['-stream_loop', '-1', '-i', '/m/song.mp3']);
});

test('renderShort writes the subtitle file and runs two ffmpeg steps', async (t) => {
  const tmp = tempDir(t);
  const ff = fakeFfmpeg();
  const out = join(tmp, 'short.mp4');
  const result = await renderShort({
    item: { hook: 'Hook' }, voices: [voice('Is it?', '/v/q.mp3'), voice('Yes it is.', '/v/a.mp3')],
    clips: [{ path: '/c/1.mp4', duration: 20 }], music: null, channel, tmp, out, ffmpeg: ff.ffmpeg,
  });
  assert.equal(ff.calls.length, 2);
  assert.ok(ff.calls.every((c) => c.cwd === tmp));
  assert.match(readFileSync(join(tmp, 'text.ass'), 'utf-8'), /Hook/);
  assert.ok(existsSync(out));
  assert.ok(result.seconds > 1 && result.captions > 0);
});

test('a long video with many cuts is built in batches of 10', async (t) => {
  const tmp = tempDir(t);
  const ff = fakeFfmpeg();
  const long = 'word '.repeat(300);
  const result = await renderLong({
    episode: { title: 'Episode', items: [{ title: 'A' }] },
    voices: { card: voice('Episode'), items: [{ question: voice(long), answer: voice(long) }] },
    scenes: [[{ path: '/c/i.mp4', duration: 30 }], [{ path: '/c/a.mp4', duration: 30 }]],
    music: null, channel, tmp, out: join(tmp, 'long.mp4'), thumb: join(tmp, 'thumb.jpg'), ffmpeg: ff.ffmpeg,
  });
  const cuts = Math.round(result.seconds / 6);
  assert.ok(cuts > 10);
  const parts = ff.calls.filter((c) => /part-\d+\.mp4$/.test(c.args.at(-1)));
  assert.equal(parts.length, Math.ceil(cuts / 10));
  assert.ok(parts.every((c) => c.args.filter((a) => a === '-i').length <= 10));
  assert.match(readFileSync(join(tmp, 'parts.txt'), 'utf-8'), /^file 'part-0\.mp4'\nfile 'part-1\.mp4'/);
  assert.ok(existsSync(join(tmp, 'thumb.jpg')));
  assert.equal(result.chapters.length, 1);
});

test('a font file from channel.json is copied next to the subtitle file', async (t) => {
  const tmp = tempDir(t);
  const fontDir = tempDir(t);
  writeFileSync(join(fontDir, 'My Font.ttf'), 'font');
  const ff = fakeFfmpeg();
  await renderShort({
    item: { hook: 'Hook' }, voices: [voice('Is it?'), voice('Yes.')], clips: [{ path: '/c/1.mp4', duration: 20 }],
    music: null, channel: { ...channel, fontFile: join(fontDir, 'My Font.ttf') }, tmp, out: join(tmp, 'o.mp4'), ffmpeg: ff.ffmpeg,
  });
  assert.ok(existsSync(join(tmp, 'fonts', 'My Font.ttf')));
  assert.match(ff.calls[1].args[ff.calls[1].args.indexOf('-filter_complex') + 1], /ass=text\.ass:fontsdir=fonts/);
});
