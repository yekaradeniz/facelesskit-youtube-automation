// generate: turns a theme into content items and adds them to the content
// file. One paid request to the Claude API per run. Existing items are never
// changed, and every new item passes the same checks as a hand-written one.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readJson, checkChannel, checkShorts, checkLong, SHORT_MAX_CHARS } from './config.mjs';
import { request } from './http.mjs';

export const API_URL = 'https://api.anthropic.com/v1/messages';
export const API_VERSION = '2026-10-21';
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
export const DEFAULT_MODEL = 'claude-opus-5-5';
export const MAX_TOKENS = 16000;
export const THEME_MAX = 300;
export const ITEMS_PER_EPISODE = 5;
export const COUNTS = { short: { standard: 30, max: 30 }, long: { standard: 4, max: 4 } };

const texts = { type: 'array', items: { type: 'string' } };
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const string = { type: 'string' };

export function schemaFor(format) {
  if (format === 'short') {
    return object({
      items: { type: 'array', items: object({ title: string, hook: string, question: string, answer: string, queries: texts, description: string, tags: texts }) },
    });
  }
  return object({
    episodes: {
      type: 'array',
      items: object({
        title: string, description: string, tags: texts, intro_queries: texts,
        items: { type: 'array', items: object({ title: string, question: string, answer: string, queries: texts }) },
      }),
    },
  });
}

const SHARED_RULES = `Rules for every text:
- Write "title", "hook", "question", "answer", "description" and "tags" in the channel language.
- "question" and "answer" are read aloud by a voice and shown as captions. Write the way a person speaks: short sentences, plain words. No emoji, no hashtags, no markdown, no lists, no stage directions.
- Every "answer" gives something the viewer can use or check today. No filler opening, no "in this video".
- State only what is generally known and true. Do not invent statistics, studies, quotes, prices or names. Give no medical, legal or investment promise.
- "queries" and "intro_queries" are search terms for a stock video site. Always English, 2 to 4 words each, a scene a camera can film ("kitchen tap running water"). No brand, no person's name, no abstract idea.
- Every item covers a different point. Do not repeat a title from the list of existing titles, and do not rephrase one.
- "title" is the YouTube title: 70 characters at most. "description" is 1 or 2 sentences. "tags" holds 3 to 5 short search phrases.`;

export function systemPrompt(format) {
  if (format === 'short') {
    return `You write scripts for a YouTube channel that posts vertical Shorts with a voice, stock footage and captions. No person appears on screen.

One Short is one item:
- "hook": the badge on the first frame. 30 characters at most. It makes the viewer stay.
- "question": one or two spoken sentences that open the Short and name the problem.
- "answer": the spoken body. "question" and "answer" together are 200 to 320 characters, and never more than ${SHORT_MAX_CHARS}.
- "queries": 3 search terms.

${SHARED_RULES}`;
  }
  return `You write scripts for a YouTube channel that posts horizontal videos with a voice, stock footage and captions. No person appears on screen.

One video is one episode: a title card, then ${ITEMS_PER_EPISODE} items. Each item becomes a chapter.
- Episode "title": names the number of items and the promise ("5 things to check before ...").
- "intro_queries": 2 search terms for the footage behind the title card.
- Item "title": 2 to 5 words, shown as the chapter header.
- Item "question": one or two spoken sentences that introduce the point.
- Item "answer": the spoken body, 350 to 600 characters.
- Item "queries": 3 search terms.

${SHARED_RULES}`;
}

export function userPrompt({ format, theme, count, channel, existingTitles }) {
  const unit = format === 'short' ? 'Shorts' : `episodes of ${ITEMS_PER_EPISODE} items each`;
  const existing = existingTitles.length ? existingTitles.map((t) => `- ${t}`).join('\n') : '(none)';
  return `Channel name: ${channel.name}
Channel language: ${channel.language}
Theme: ${theme}

Write ${count} ${unit} on this theme.

Existing titles:
${existing}`;
}

/** One request to the Claude API. Returns {items, usage, model}. */
export async function askModel({ format, theme, count, channel, existingTitles, apiKey, model = DEFAULT_MODEL, fetchFn, sleep }) {
  const headers = { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': API_VERSION };
  const body = {
    model,
    max_tokens: MAX_TOKENS,
    system: systemPrompt(format),
    messages: [{ role: 'user', content: userPrompt({ format, theme, count, channel, existingTitles }) }],
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: schemaFor(format) } },
  };
  // If a safety check declines the request, the API reruns it on a fallback model in the same call.
  if (model === DEFAULT_MODEL) {
    headers['anthropic-beta'] = FALLBACK_BETA;
    body.fallbacks = 'default';
  }
  // One retry only: a repeated request is a second paid generation.
  const res = await request(fetchFn, API_URL, { method: 'POST', headers, body: JSON.stringify(body) }, { label: 'Claude API', retries: 1, sleep });
  const message = await res.json();
  if (message.stop_reason === 'refusal') throw new Error('The model declined this theme. Reword the theme and run again.');
  if (message.stop_reason === 'max_tokens') throw new Error('The answer was cut off before it ended. Ask for fewer items with --count.');
  const block = (message.content ?? []).find((b) => b.type === 'text');
  let data;
  try {
    data = JSON.parse(block?.text ?? '');
  } catch {
    throw new Error('The model answered with text that is not valid JSON. Nothing was written.');
  }
  const items = format === 'short' ? data.items : data.episodes;
  if (!Array.isArray(items)) throw new Error('The model answer holds no list of items. Nothing was written.');
  return { items, usage: message.usage ?? {}, model: message.model ?? model };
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
    const item = { id, ...raw };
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

/**
 * @param opts {root, theme, format, count, dryRun}
 * @param deps {fetchFn, env, log, today, sleep}
 */
export async function generate(opts, deps) {
  const { root, dryRun } = opts;
  const { fetchFn, env, log, today, sleep } = deps;
  const format = opts.format ?? 'short';
  if (format !== 'short' && format !== 'long') throw new Error('--format must be "short" or "long"');
  const theme = String(opts.theme ?? '').trim();
  if (!theme) throw new Error('generate needs a theme, for example: generate "home buying tips"');
  if (theme.length > THEME_MAX) throw new Error(`the theme is ${theme.length} characters, the limit is ${THEME_MAX}`);
  const { standard, max } = COUNTS[format];
  const count = opts.count ?? standard;
  if (!Number.isInteger(count) || count < 1 || count > max) throw new Error(`--count must be between 1 and ${max} for ${format}. Run again for more.`);

  // Everything that can fail without the API is checked before the paid request.
  const channel = checkChannel(readJson(join(root, 'channel.json'), 'channel.json'));
  const name = format === 'short' ? 'shorts.json' : 'long.json';
  const file = join(root, 'content', name);
  const what = `${format === 'short' ? 'shorts' : 'long'} content`;
  const existing = existsSync(file) ? (format === 'short' ? checkShorts : checkLong)(readJson(file, what)) : [];
  const model = env.FACELESSKIT_MODEL || DEFAULT_MODEL;
  const unit = format === 'short' ? 'Shorts' : 'long episodes';

  if (dryRun) {
    log('DRY RUN: no request is sent, nothing is written.');
    log(`would ask ${model} for ${count} ${unit} on "${theme}" in language "${channel.language}"`);
    log(`content/${name} holds ${existing.length} item(s). They stay as they are.`);
    return { dryRun: true, count };
  }
  if (!env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not set');

  log(`generate: ${count} ${unit} on "${theme}"`);
  const answer = await askModel({
    format, theme, count, channel, existingTitles: existing.map((item) => item.title),
    apiKey: env.ANTHROPIC_API_KEY, model, fetchFn, sleep,
  });
  log(`  answered by ${answer.model}: ${answer.usage.input_tokens ?? '?'} tokens in, ${answer.usage.output_tokens ?? '?'} tokens out`);

  const { added, dropped } = acceptNew(format, existing, answer.items, today);
  for (const d of dropped) log(`  dropped "${d.title ?? '(no title)'}": ${d.reason}`);
  if (added.length === 0) throw new Error('No new item passed the content checks. Nothing was written.');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify([...existing, ...added], null, 2) + '\n');
  log(`  added ${added.length} item(s) to content/${name}: ${added[0].id} to ${added[added.length - 1].id}`);
  log('  Read them before you post: the model can be wrong.');
  return { added: added.map((item) => item.id), dropped: dropped.length };
}
