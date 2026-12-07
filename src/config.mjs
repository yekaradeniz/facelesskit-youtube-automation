// Reads and checks channel.json and the two content files.
// A check lists every problem it finds, so one run shows the whole list.
import { readFileSync, existsSync } from 'node:fs';

const ID = /^[A-Za-z0-9_-]+$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const PRIVACY = ['private', 'unlisted', 'public'];
export const SHORT_MAX_CHARS = 1200;

export function readJson(path, what) {
  if (!existsSync(path)) throw new Error(`${what} not found: ${path}`);
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch (e) {
    throw new Error(`${what} is not valid JSON (${path}): ${e.message}`);
  }
}

const text = (v) => typeof v === 'string' && v.trim().length > 0;
const textList = (v) => Array.isArray(v) && v.every(text);

function fail(what, problems) {
  if (problems.length) throw new Error(`${what} has ${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
}

export function checkChannel(raw) {
  const p = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('channel.json', ['must be a JSON object']);
  const voice = raw.voice ?? {};
  const cta = raw.cta ?? {};
  const channel = {
    name: raw.name,
    language: raw.language ?? 'en',
    privacy: raw.privacy ?? 'private',
    categoryId: String(raw.category_id ?? '27'),
    madeForKids: raw.made_for_kids ?? false,
    tags: raw.tags ?? [],
    descriptionFooter: raw.description_footer ?? '',
    accent: raw.accent_color ?? '#FFE14D',
    font: raw.font ?? 'Arial',
    fontFile: raw.font_file ?? null,
    musicDir: raw.music_dir ?? 'music',
    fallbackQueries: raw.fallback_queries ?? [],
    blockedWords: raw.blocked_words ?? [],
    voice: { id: voice.voice_id, model: voice.model ?? 'eleven_multilingual_v2', speed: voice.speed ?? 1.0 },
    cta: { kicker: cta.kicker ?? 'Found this useful?', sub: cta.sub ?? 'Follow for more' },
  };
  if (!text(channel.name)) p.push('"name" is required');
  if (!LANGUAGE.test(String(channel.language))) p.push('"language" must look like "en" or "tr"');
  if (!PRIVACY.includes(channel.privacy)) p.push(`"privacy" must be one of: ${PRIVACY.join(', ')}`);
  if (!/^\d+$/.test(channel.categoryId)) p.push('"category_id" must be a number');
  if (typeof channel.madeForKids !== 'boolean') p.push('"made_for_kids" must be true or false');
  if (!Array.isArray(channel.tags) || !channel.tags.every(text)) p.push('"tags" must be a list of texts');
  if (typeof channel.descriptionFooter !== 'string') p.push('"description_footer" must be text');
  if (!HEX.test(String(channel.accent))) p.push('"accent_color" must look like "#FFE14D"');
  if (!text(channel.font)) p.push('"font" must be a font name');
  if (channel.fontFile !== null && !text(channel.fontFile)) p.push('"font_file" must be a path');
  if (!text(channel.musicDir)) p.push('"music_dir" must be a folder name');
  if (!Array.isArray(channel.fallbackQueries) || !channel.fallbackQueries.every(text)) p.push('"fallback_queries" must be a list of texts');
  if (!Array.isArray(channel.blockedWords) || !channel.blockedWords.every(text)) p.push('"blocked_words" must be a list of texts');
  if (!text(channel.voice.id)) p.push('"voice.voice_id" is required');
  if (!text(channel.voice.model)) p.push('"voice.model" must be a model name');
  if (typeof channel.voice.speed !== 'number' || channel.voice.speed < 0.7 || channel.voice.speed > 1.2) p.push('"voice.speed" must be between 0.7 and 1.2');
  if (!text(channel.cta.kicker) || !text(channel.cta.sub)) p.push('"cta.kicker" and "cta.sub" must be texts');
  fail('channel.json', p);
  return channel;
}

function checkCommon(item, where, p) {
  if (!text(item.title)) p.push(`${where}: "title" is required`);
  else if (item.title.length > 100) p.push(`${where}: "title" is ${item.title.length} characters, YouTube allows 100`);
  if (item.description !== undefined && typeof item.description !== 'string') p.push(`${where}: "description" must be text`);
  if (item.tags !== undefined && !textList(item.tags)) p.push(`${where}: "tags" must be a list of texts`);
}

function checkIds(list, what, p) {
  const seen = new Set();
  list.forEach((item, i) => {
    const where = `${what} ${i + 1}`;
    if (!item || typeof item !== 'object') { p.push(`${where}: must be an object`); return; }
    if (!text(item.id) || !ID.test(item.id)) p.push(`${where}: "id" is required (letters, digits, - and _)`);
    else if (seen.has(item.id)) p.push(`${where}: id "${item.id}" is used twice`);
    else seen.add(item.id);
  });
}

export function checkShorts(raw) {
  const p = [];
  if (!Array.isArray(raw) || raw.length === 0) fail('shorts content', ['must be a list with at least one item']);
  checkIds(raw, 'item', p);
  raw.forEach((item, i) => {
    if (!item || typeof item !== 'object') return;
    const where = `item ${i + 1}`;
    checkCommon(item, where, p);
    if (!text(item.hook)) p.push(`${where}: "hook" is required`);
    else if (item.hook.length > 40) p.push(`${where}: "hook" is ${item.hook.length} characters, the limit is 40`);
    if (!text(item.question)) p.push(`${where}: "question" is required`);
    if (!text(item.answer)) p.push(`${where}: "answer" is required`);
    const spoken = String(item.question ?? '').length + String(item.answer ?? '').length;
    if (spoken > SHORT_MAX_CHARS) p.push(`${where}: question and answer are ${spoken} characters, the limit is ${SHORT_MAX_CHARS}`);
    if (!textList(item.queries) || item.queries.length === 0) p.push(`${where}: "queries" needs at least one search term`);
  });
  fail('shorts content', p);
  return raw;
}

export function checkLong(raw) {
  const p = [];
  if (!Array.isArray(raw) || raw.length === 0) fail('long content', ['must be a list with at least one episode']);
  checkIds(raw, 'episode', p);
  raw.forEach((episode, i) => {
    if (!episode || typeof episode !== 'object') return;
    const where = `episode ${i + 1}`;
    checkCommon(episode, where, p);
    if (!textList(episode.intro_queries) || episode.intro_queries.length === 0) p.push(`${where}: "intro_queries" needs at least one search term`);
    if (!Array.isArray(episode.items) || episode.items.length === 0) { p.push(`${where}: "items" needs at least one item`); return; }
    episode.items.forEach((item, j) => {
      const at = `${where}, item ${j + 1}`;
      if (!item || typeof item !== 'object') { p.push(`${at}: must be an object`); return; }
      if (!text(item.title)) p.push(`${at}: "title" is required`);
      if (!text(item.question)) p.push(`${at}: "question" is required`);
      if (!text(item.answer)) p.push(`${at}: "answer" is required`);
      if (!textList(item.queries) || item.queries.length === 0) p.push(`${at}: "queries" needs at least one search term`);
    });
  });
  fail('long content', p);
  return raw;
}
