// Captions that follow the voice word by word, the background cut plan, and the
// subtitle files (ASS) that ffmpeg burns into the video. Pure functions: no file,
// no network.

const BREAK_AFTER = /[.,;:?!…]$/;
const WHITE = 'FFFFFF';

/** ElevenLabs character timing to words. */
export function wordsFromAlignment(alignment) {
  const chars = alignment?.characters ?? [];
  const starts = alignment?.character_start_times_seconds ?? [];
  const ends = alignment?.character_end_times_seconds ?? [];
  if (chars.length !== starts.length || chars.length !== ends.length) {
    throw new Error('character timing lists differ in length');
  }
  const words = [];
  let cur = null;
  for (let i = 0; i < chars.length; i++) {
    if (/\s/.test(chars[i])) {
      if (cur) { words.push(cur); cur = null; }
      continue;
    }
    if (!cur) cur = { text: '', start: starts[i], end: ends[i] };
    cur.text += chars[i];
    cur.end = ends[i];
  }
  if (cur) words.push(cur);
  return words;
}

/** Small groups of words that stay on screen together. Punctuation closes a group. */
export function chunkWords(words, { maxWords = 3, maxChars = 16 } = {}) {
  const chunks = [];
  let cur = [];
  const length = (list) => list.reduce((n, w) => n + w.text.length, 0) + Math.max(0, list.length - 1);
  for (const w of words) {
    if (cur.length && (cur.length >= maxWords || length(cur) + 1 + w.text.length > maxChars)) {
      chunks.push(cur);
      cur = [];
    }
    cur.push(w);
    if (BREAK_AFTER.test(w.text)) { chunks.push(cur); cur = []; }
  }
  if (cur.length) chunks.push(cur);
  return chunks.map((list) => ({ words: list, start: list[0].start, end: list[list.length - 1].end }));
}

/** One frame per word: the group is on screen, the spoken word is highlighted. */
export function captionFrames(chunks, offset = 0, hold = 0.3) {
  const frames = [];
  chunks.forEach((chunk, ci) => {
    const nextStart = chunks[ci + 1]?.start ?? Infinity;
    const chunkEnd = Math.min(nextStart, chunk.end + hold);
    chunk.words.forEach((w, wi) => {
      const end = chunk.words[wi + 1]?.start ?? chunkEnd;
      if (end <= w.start) return;
      frames.push({ texts: chunk.words.map((x) => x.text), active: wi, start: offset + w.start, end: offset + end });
    });
  });
  return frames;
}

/**
 * Background cut plan: the picture changes about every `target` seconds.
 * With few clips, the same clip is used again from a later point.
 * @param {Array<{path: string, duration: number}>} clips
 * @returns {Array<{path: string, offset: number, len: number}>}
 */
export function planSegments(clips, totalLen, target = 3) {
  if (!clips?.length) throw new Error('planSegments: no clip');
  if (!(totalLen > 0)) throw new Error('planSegments: the length must be positive');
  const n = Math.max(clips.length, Math.round(totalLen / target));
  const len = totalLen / n;
  const uses = new Map();
  const segs = [];
  for (let i = 0; i < n; i++) {
    const clip = clips[i % clips.length];
    const use = uses.get(clip.path) ?? 0;
    uses.set(clip.path, use + 1);
    // Stock clips often open on a still moment: start at 20%, each reuse 35% later.
    const wanted = clip.duration * (0.2 + 0.35 * use);
    const offset = Math.max(0, Math.min(wanted, clip.duration - len - 0.1));
    segs.push({ path: clip.path, offset: +offset.toFixed(2), len: +len.toFixed(3) });
  }
  return segs;
}

// ---------- ASS subtitle files ----------

export function assTime(seconds) {
  const cs = Math.max(0, Math.round(seconds * 100));
  const pad = (n) => String(n).padStart(2, '0');
  return `${Math.floor(cs / 360000)}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}

/** "#RRGGBB" to the BBGGRR order ASS uses. */
export function assColor(hex) {
  const h = hex.replace('#', '');
  return (h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2)).toUpperCase();
}

/** Text from a content file must not be able to inject subtitle commands. */
export function assText(value) {
  return String(value).replace(/[\r\n]+/g, ' ').replace(/[{}\\]/g, '').trim();
}

function upper(value, language) {
  try { return value.toLocaleUpperCase(language); } catch { return value.toUpperCase(); }
}

function style(s) {
  return ['Style: ' + s.name, s.font, s.size, `&H00${s.color ?? WHITE}`, `&H00${s.color ?? WHITE}`,
    `&H00${s.outlineColor ?? '000000'}`, '&H96000000', -1, 0, 0, 0, 100, 100, 0, 0,
    s.box ? 3 : 1, s.outline, s.shadow ?? 0, s.align, s.left ?? 0, s.right ?? 0, s.vertical ?? 0, 1].join(',');
}

function script(width, height, styles, events) {
  return [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${width}`, `PlayResY: ${height}`,
    'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styles.map(style), '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events, '',
  ].join('\n');
}

function event(styleName, start, end, text, layer = 0) {
  if (end - start < 0.01) return null;
  return `Dialogue: ${layer},${assTime(start)},${assTime(end)},${styleName},,0,0,0,,${text}`;
}

function captionEvents(frames, { language, accent, size, maxChars }) {
  const on = `{\\c&H${assColor(accent)}&}`;
  const off = `{\\c&H${WHITE}&}`;
  return frames.map((f) => {
    const words = f.texts.map((t) => upper(assText(t).replace(/[.,;:…]+$/, ''), language));
    const chars = words.join(' ').length;
    const shrink = chars > maxChars ? `{\\fs${Math.max(40, Math.round(size * maxChars / chars))}}` : '';
    const line = words.map((w, i) => (i === f.active ? `${on}${w}${off}` : w)).join(' ');
    return event('Cap', f.start, f.end, shrink + line, 1);
  });
}

/** Vertical 1080x1920: hook badge on top, word captions in the middle, closing card. */
export function shortAss({ hook, frames, ctaStart, total, channel }) {
  const accent = assColor(channel.accent);
  const styles = [
    { name: 'Cap', font: channel.font, size: 100, outline: 9, shadow: 3, align: 2, left: 70, right: 170, vertical: 540 },
    { name: 'Hook', font: channel.font, size: 78, color: '000000', outlineColor: accent, box: true, outline: 16, align: 8, left: 90, right: 90, vertical: 240 },
    { name: 'Cta', font: channel.font, size: 84, outline: 8, shadow: 3, align: 5, left: 90, right: 90 },
  ];
  const events = [
    event('Hook', 0, ctaStart, `{\\fad(0,200)}${assText(hook)}`),
    ...captionEvents(frames, { language: channel.language, accent: channel.accent, size: 100, maxChars: 16 }),
    event('Cta', ctaStart, total, `{\\fad(200,0)}${assText(channel.cta.kicker)}\\N{\\fs54}{\\c&H${accent}&}${assText(channel.cta.sub)}`),
  ];
  return script(1080, 1920, styles, events.filter(Boolean));
}

/** Horizontal 1920x1080: title card, a small header per item, word captions at the bottom. */
export function longAss({ title, cardEnd, items, frames, channel }) {
  const accent = assColor(channel.accent);
  const styles = [
    { name: 'Cap', font: channel.font, size: 68, outline: 6, shadow: 2, align: 2, left: 200, right: 200, vertical: 110 },
    { name: 'Title', font: channel.font, size: 92, outline: 6, shadow: 3, align: 5, left: 160, right: 160 },
    { name: 'Head', font: channel.font, size: 40, color: '000000', outlineColor: accent, box: true, outline: 12, align: 7, left: 70, right: 70, vertical: 60 },
  ];
  const events = [
    event('Title', 0, cardEnd, `{\\fad(400,500)}{\\fs44}{\\c&H${accent}&}${assText(channel.name)}{\\c&H${WHITE}&}\\N{\\fs92}${assText(title)}`),
    ...items.map((it, i) => event('Head', it.start, it.end, `{\\fad(300,300)}${i + 1}/${items.length}  ${assText(it.title)}`)),
    ...captionEvents(frames, { language: channel.language, accent: channel.accent, size: 68, maxChars: 30 }),
  ];
  return script(1920, 1080, styles, events.filter(Boolean));
}

/** Thumbnail 1280x720: the episode title over one frame of the video. */
export function thumbAss({ title, channel }) {
  const clean = assText(title);
  const size = clean.length <= 30 ? 112 : clean.length <= 60 ? 86 : 66;
  const styles = [{ name: 'Title', font: channel.font, size, outline: 7, shadow: 4, align: 5, left: 80, right: 80 }];
  const text = `{\\fs40}{\\c&H${assColor(channel.accent)}&}${assText(channel.name)}{\\c&H${WHITE}&}\\N{\\fs${size}}${clean}`;
  return script(1280, 720, styles, [event('Title', 0, 5, text)]);
}
