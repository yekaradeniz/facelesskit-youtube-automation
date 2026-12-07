// generate and add: content written by the AI assistant you already use.
// `generate` prints a ready prompt. You paste it into your assistant and save
// the answer to a file. `add` checks that answer and adds the items that pass
// to the content file. No network, no key, no cost. Existing items are never
// changed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readJson, checkChannel, checkShorts, checkLong, SHORT_MAX_CHARS } from './config.mjs';

export const THEME_MAX = 300;
export const ITEMS_PER_EPISODE = 5;
export const COUNTS = { short: { standard: 30, max: 100 }, long: { standard: 4, max: 20 } };

const SHARED_RULES = `Rules for every text:
- Write "title", "hook", "question", "answer", "description" and "tags" in the channel language.
- "question" and "answer" are read aloud by a voice and shown as captions. Write the way a person speaks: short sentences, plain words. No emoji, no hashtags, no markdown, no lists, no stage directions.
- Every "answer" gives something the viewer can use or check today. No filler opening, no "in this video".
- State only what is generally known and true. Do not invent statistics, studies, quotes, prices or names. Give no medical, legal or investment promise.
- "queries" and "intro_queries" are search terms for a stock video site. Always English, 2 to 4 words each, a scene a camera can film ("kitchen tap running water"). No brand, no person's name, no abstract idea.
- Every item covers a different point. Do not repeat a title from the list of existing titles, and do not rephrase one.
- "title" is the YouTube title: 70 characters at most. "description" is 1 or 2 sentences. "tags" holds 3 to 5 short search phrases.`;

const SHAPES = {
  short: `{"items": [{"title": "...", "hook": "...", "question": "...", "answer": "...", "queries": ["...", "...", "..."], "description": "...", "tags": ["...", "...", "..."]}]}`,
  long: `{"episodes": [{"title": "...", "description": "...", "tags": ["...", "...", "..."], "intro_queries": ["...", "..."], "items": [{"title": "...", "question": "...", "answer": "...", "queries": ["...", "...", "..."]}]}]}`,
};

function rules(format) {
  if (format === 'short') {
    return `You write scripts for a YouTube channel that posts vertical Shorts with a voice, stock footage and captions. No person appears on screen.

One Short is one item:
- "hook": the badge on the first frame. 30 characters at most. It makes the viewer stay.
- "question": one or two spoken sentences that open the Short and name the problem.
- "answer": the spoken body. "question" and "answer" together are 200 to 320 characters, and never more than ${SHORT_MAX_CHARS}.
- "queries": 3 search terms.`;
  }
  return `You write scripts for a YouTube channel that posts horizontal videos with a voice, stock footage and captions. No person appears on screen.

One video is one episode: a title card, then ${ITEMS_PER_EPISODE} items. Each item becomes a chapter.
- Episode "title": names the number of items and the promise ("5 things to check before ...").
- "intro_queries": 2 search terms for the footage behind the title card.
- Item "title": 2 to 5 words, shown as the chapter header.
- Item "question": one or two spoken sentences that introduce the point.
- Item "answer": the spoken body, 350 to 600 characters.
- Item "queries": 3 search terms.`;
}

/** The full prompt for an AI assistant. */
export function promptFor({ format, theme, count, channel, existingTitles }) {
  const unit = format === 'short' ? 'Shorts' : `episodes of ${ITEMS_PER_EPISODE} items each`;
  const existing = existingTitles.length ? existingTitles.map((t) => `- ${t}`).join('\n') : '(none)';
  return `${rules(format)}

${SHARED_RULES}

Channel name: ${channel.name}
Channel language: ${channel.language}
Theme: ${theme}

Write ${count} ${unit} on this theme.

Existing titles:
${existing}

Answer with one JSON code block and nothing else, in exactly this shape:
${SHAPES[format]}`;
}

/**
 * Reads what an assistant answered: plain JSON, or JSON inside other text or a
 * code block. Returns {format, items}.
 */
export function readAnswer(raw) {
  const text = String(raw);
  const starts = [text.indexOf('{'), text.indexOf('[')].filter((i) => i >= 0);
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (!starts.length || end < 0) throw new Error('the file holds no JSON');
  let data;
  try {
    data = JSON.parse(text.slice(Math.min(...starts), end + 1));
  } catch (e) {
    throw new Error(`the file holds no valid JSON: ${e.message}`);
  }
  if (data && !Array.isArray(data) && Array.isArray(data.episodes)) return { format: 'long', items: data.episodes };
  if (data && !Array.isArray(data) && Array.isArray(data.items)) return { format: 'short', items: data.items };
  if (Array.isArray(data) && data.length) return { format: data[0] && Array.isArray(data[0].items) ? 'long' : 'short', items: data };
  throw new Error('the JSON holds no list of items');
}

const same = (title) => String(title ?? '').trim().toLowerCase();

/**
 * Gives every new item an id and keeps the ones that pass the content checks.
 * Returns {added, dropped}. `existing` is not changed.
 */
export function acceptNew(format, existing, fresh, today) {
  const check = format === 'short' ? checkShorts : checkLong;
  const ids = new Set(existing.map((item) => item.id));
  const titles = new Set(existing.map((item) => same(item.title)));
  const stamp = String(today).replaceAll('-', '');
  const added = [];
  const dropped = [];
  let n = 0;
  for (const raw of fresh) {
    const title = raw && typeof raw === 'object' ? raw.title : undefined;
    if (titles.has(same(title))) { dropped.push({ title, reason: 'the title already exists' }); continue; }
    let id;
    do { id = `${format}-${stamp}-${String(++n).padStart(2, '0')}`; } while (ids.has(id));
    // The id comes first in the file, and an id the assistant made up is replaced.
    const item = { id, ...raw, id };
    try {
      check([item]);
    } catch (e) {
      n -= 1;
      dropped.push({ title, reason: e.message.split('\n- ').slice(1).join('; ').replaceAll(/(item|episode) 1(: |, )/g, '') });
      continue;
    }
    ids.add(id);
    titles.add(same(title));
    added.push(item);
  }
  return { added, dropped };
}

function contentFile(root, format) {
  const name = format === 'short' ? 'shorts.json' : 'long.json';
  const file = join(root, 'content', name);
  const what = `${format === 'short' ? 'shorts' : 'long'} content`;
  const existing = existsSync(file) ? (format === 'short' ? checkShorts : checkLong)(readJson(file, what)) : [];
  return { name, file, existing };
}

/**
 * Prints the prompt for an AI assistant.
 * @param opts {root, theme, format, count}
 * @param deps {log}
 */
export function generate(opts, deps) {
  const format = opts.format ?? 'short';
  if (format !== 'short' && format !== 'long') throw new Error('--format must be "short" or "long"');
  const theme = String(opts.theme ?? '').trim();
  if (!theme) throw new Error('generate needs a theme, for example: generate "home buying tips"');
  if (theme.length > THEME_MAX) throw new Error(`the theme is ${theme.length} characters, the limit is ${THEME_MAX}`);
  const { standard, max } = COUNTS[format];
  const count = opts.count ?? standard;
  if (!Number.isInteger(count) || count < 1 || count > max) throw new Error(`--count must be between 1 and ${max} for ${format}`);
  const channel = checkChannel(readJson(join(opts.root, 'channel.json'), 'channel.json'));
  const { existing } = contentFile(opts.root, format);
  const prompt = promptFor({ format, theme, count, channel, existingTitles: existing.map((item) => item.title) });
  deps.log(prompt);
  return { prompt, count };
}

/**
 * Checks an assistant's answer and adds the items that pass.
 * @param opts {root, file, dryRun}
 * @param deps {log, today}
 */
export function add(opts, deps) {
  const { log, today } = deps;
  if (!opts.file) throw new Error('add needs a file, for example: add answer.json');
  const path = resolve(opts.file);
  if (!existsSync(path)) throw new Error(`file not found: ${path}`);
  const { format, items } = readAnswer(readFileSync(path, 'utf-8'));
  const { name, file, existing } = contentFile(opts.root, format);
  const { added, dropped } = acceptNew(format, existing, items, today);
  for (const d of dropped) log(`dropped "${d.title ?? '(no title)'}": ${d.reason}`);
  if (added.length === 0) throw new Error('No new item passed the content checks. Nothing was written.');
  if (opts.dryRun) {
    log(`DRY RUN: ${added.length} item(s) would be added to content/${name}. Nothing was written.`);
    return { dryRun: true, added: added.map((item) => item.id), dropped: dropped.length };
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify([...existing, ...added], null, 2) + '\n');
  log(`added ${added.length} item(s) to content/${name}: ${added[0].id} to ${added[added.length - 1].id}`);
  log('Read them before you post: an assistant can be wrong.');
  return { added: added.map((item) => item.id), dropped: dropped.length };
}
