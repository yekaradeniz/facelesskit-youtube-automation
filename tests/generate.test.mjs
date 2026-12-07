import { CHANNEL, SHORTS, LONG, ENV, fakeNet, fakeFfmpeg, deps, project, leftovers } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generate, add, acceptNew, readAnswer } from '../src/generate.mjs';
import { checkShorts, checkLong } from '../src/config.mjs';
import { main, parseArgs } from '../facelesskit.mjs';

const FRESH_SHORTS = [
  { title: 'Check the boiler age', hook: 'How old is the boiler?', question: 'Did you ask how old the boiler is?', answer: 'Look for the year on its label. Past fifteen years, plan for a new one.', queries: ['boiler room', 'heating pipes'], description: 'A check that takes one minute.', tags: ['boiler', 'home inspection'] },
  { title: 'Open every window', hook: 'Try the windows', question: 'Did you open the windows during the viewing?', answer: 'Open each one. A window that sticks tells you the frame has moved.', queries: ['opening window', 'window frame'], description: 'Windows show how a house has moved.', tags: ['windows'] },
];
const FRESH_LONG = [{
  title: '3 checks for the kitchen', description: 'Three checks.', tags: ['kitchen'], intro_queries: ['modern kitchen'],
  items: [
    { title: 'The tap', question: 'Start with the tap.', answer: 'Let it run for a minute and watch the pressure.', queries: ['kitchen tap'] },
    { title: 'The cupboards', question: 'Then open the cupboards.', answer: 'Look under the sink for stains and swollen wood.', queries: ['kitchen cupboard'] },
    { title: 'The sockets', question: 'Last, count the sockets.', answer: 'A worktop with one socket means extension leads.', queries: ['wall socket'] },
  ],
}];

function setup(t, projectOpts) {
  const root = project(t, projectOpts);
  const net = fakeNet();
  const d = deps(net, fakeFfmpeg());
  return { root, net, ...d };
}
const shortsFile = (root) => join(root, 'content', 'shorts.json');
const read = (path) => JSON.parse(readFileSync(path, 'utf-8'));
function answer(root, text) {
  const file = join(root, 'answer.json');
  writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text));
  return file;
}

test('generate prints a prompt with the theme, the language, the count and the existing titles', (t) => {
  const { root, net, deps: d, lines } = setup(t, { channel: { ...CHANNEL, language: 'de' } });
  const before = readFileSync(shortsFile(root), 'utf-8');
  const { prompt, count } = generate({ root, theme: 'home buying tips' }, d);
  assert.equal(count, 30);
  assert.equal(lines.join('\n'), prompt);
  assert.match(prompt, /Theme: home buying tips/);
  assert.match(prompt, /Channel language: de/);
  assert.match(prompt, /Write 30 Shorts/);
  assert.match(prompt, /- First short\n- Second short/);
  assert.match(prompt, /\{"items": \[\{"title"/);
  assert.equal(net.calls.length, 0);
  assert.equal(readFileSync(shortsFile(root), 'utf-8'), before);
});

test('generate for long videos asks for episodes and shows the episode shape', (t) => {
  const { root, deps: d } = setup(t);
  const { prompt } = generate({ root, theme: 'kitchens', format: 'long', count: 2 }, d);
  assert.match(prompt, /Write 2 episodes of 5 items each/);
  assert.match(prompt, /\{"episodes": \[\{"title"/);
  assert.match(prompt, /- First episode/);
});

test('generate refuses a missing theme, a long theme, a bad count and a bad format', (t) => {
  const { root, deps: d } = setup(t);
  assert.throws(() => generate({ root, theme: '  ' }, d), /needs a theme/);
  assert.throws(() => generate({ root, theme: 'x'.repeat(301) }, d), /limit is 300/);
  assert.throws(() => generate({ root, theme: 'x', count: 0 }, d), /between 1 and 100/);
  assert.throws(() => generate({ root, theme: 'x', format: 'long', count: 21 }, d), /between 1 and 20/);
  assert.throws(() => generate({ root, theme: 'x', format: 'reel' }, d), /--format/);
});

test('add puts the new Shorts after the existing ones and changes none of them', (t) => {
  const { root, net, deps: d, lines } = setup(t);
  const result = add({ root, file: answer(root, { items: FRESH_SHORTS }) }, d);
  const all = read(shortsFile(root));
  assert.deepEqual(all.slice(0, 2), SHORTS);
  assert.equal(all.length, 4);
  assert.deepEqual(result.added, ['short-20260110-01', 'short-20260110-02']);
  assert.equal(Object.keys(all[2])[0], 'id');
  checkShorts(all);
  assert.ok(lines.some((l) => l.includes('added 2 item(s) to content/shorts.json')));
  assert.equal(net.calls.length, 0);
  assert.deepEqual(leftovers(), []);
});

test('add reads an answer wrapped in a code block and in chat text', (t) => {
  const { root, deps: d } = setup(t);
  const wrapped = `Here are your Shorts:\n\n\`\`\`json\n${JSON.stringify({ items: FRESH_SHORTS }, null, 2)}\n\`\`\`\n\nWant more?`;
  assert.equal(add({ root, file: answer(root, wrapped) }, d).added.length, 2);
});

test('readAnswer tells Shorts from long episodes, also for a bare list', () => {
  assert.equal(readAnswer(JSON.stringify({ items: FRESH_SHORTS })).format, 'short');
  assert.equal(readAnswer(JSON.stringify(FRESH_SHORTS)).format, 'short');
  assert.equal(readAnswer(JSON.stringify({ episodes: FRESH_LONG })).format, 'long');
  assert.equal(readAnswer(JSON.stringify(FRESH_LONG)).format, 'long');
  assert.throws(() => readAnswer('Sorry, I cannot help.'), /holds no JSON/);
  assert.throws(() => readAnswer('{"items": [{"title": }]}'), /no valid JSON/);
  assert.throws(() => readAnswer('{"wrong": 1}'), /no list of items/);
  assert.throws(() => readAnswer('[]'), /no list of items/);
});

test('long episodes go to content/long.json and pass the long checks', (t) => {
  const { root, deps: d } = setup(t);
  const result = add({ root, file: answer(root, { episodes: FRESH_LONG }) }, d);
  const all = read(join(root, 'content', 'long.json'));
  assert.deepEqual(all[0], LONG[0]);
  assert.deepEqual(result.added, ['long-20260110-01']);
  checkLong(all);
  assert.equal(read(shortsFile(root)).length, 2);
});

test('an item that breaks a content rule is dropped and named, the rest is kept', (t) => {
  const bad = { ...FRESH_SHORTS[0], title: 'Too long a hook', hook: 'x'.repeat(41) };
  const { root, deps: d, lines } = setup(t);
  const result = add({ root, file: answer(root, { items: [bad, FRESH_SHORTS[1]] }) }, d);
  assert.deepEqual(result.added, ['short-20260110-01']);
  assert.equal(result.dropped, 1);
  assert.ok(lines.some((l) => l.includes('dropped "Too long a hook"') && l.includes('the limit is 40')));
  checkShorts(read(shortsFile(root)));
});

test('a title that already exists is dropped, also when the case differs', (t) => {
  const repeat = { ...FRESH_SHORTS[0], title: 'FIRST SHORT' };
  const { root, deps: d, lines } = setup(t);
  const result = add({ root, file: answer(root, { items: [repeat, FRESH_SHORTS[1], { ...FRESH_SHORTS[1] }] }) }, d);
  assert.equal(result.added.length, 1);
  assert.equal(lines.filter((l) => l.includes('the title already exists')).length, 2);
});

test('an id the assistant made up is replaced, and a new id never collides', () => {
  const existing = [{ ...SHORTS[0], id: 'short-20260110-01' }];
  const fresh = [{ ...FRESH_SHORTS[0], id: 'short-20260110-01' }, FRESH_SHORTS[1]];
  const { added } = acceptNew('short', existing, fresh, '2026-01-10');
  assert.deepEqual(added.map((i) => i.id), ['short-20260110-02', 'short-20260110-03']);
});

test('add writes nothing when the answer is unusable or the content file is broken', (t) => {
  const { root, deps: d } = setup(t);
  const before = readFileSync(shortsFile(root), 'utf-8');
  assert.throws(() => add({ root }, d), /needs a file/);
  assert.throws(() => add({ root, file: join(root, 'none.json') }, d), /file not found/);
  assert.throws(() => add({ root, file: answer(root, 'no json here') }, d), /holds no JSON/);
  assert.throws(() => add({ root, file: answer(root, { items: [{ ...FRESH_SHORTS[0], queries: [] }] }) }, d), /No new item passed/);
  assert.equal(readFileSync(shortsFile(root), 'utf-8'), before);
  writeFileSync(shortsFile(root), JSON.stringify([{ id: 'broken' }]));
  assert.throws(() => add({ root, file: answer(root, { items: FRESH_SHORTS }) }, d), /shorts content has/);
  assert.deepEqual(read(shortsFile(root)), [{ id: 'broken' }]);
});

test('add --dry-run reports and writes nothing', (t) => {
  const { root, deps: d, lines } = setup(t);
  const before = readFileSync(shortsFile(root), 'utf-8');
  const result = add({ root, file: answer(root, { items: FRESH_SHORTS }), dryRun: true }, d);
  assert.equal(result.added.length, 2);
  assert.equal(readFileSync(shortsFile(root), 'utf-8'), before);
  assert.ok(lines.at(-1).startsWith('DRY RUN'));
});

test('add creates the content file when there is none', (t) => {
  const { root, deps: d } = setup(t);
  const file = answer(root, { items: FRESH_SHORTS });
  rmSync(join(root, 'content'), { recursive: true });
  add({ root, file }, d);
  assert.equal(checkShorts(read(shortsFile(root))).length, 2);
});

test('the command line reads the theme, the file, the format and the count', () => {
  const opts = parseArgs(['generate', 'home buying tips', '--format', 'long', '--count', '3']);
  assert.equal(opts.theme, 'home buying tips');
  assert.equal(opts.format, 'long');
  assert.equal(opts.count, 3);
  assert.equal(parseArgs(['add', 'answer.json']).file, 'answer.json');
  assert.throws(() => parseArgs(['generate', 'a', 'b']), /unknown option: b/);
  assert.throws(() => parseArgs(['add', 'a', 'b']), /unknown option: b/);
  assert.throws(() => parseArgs(['generate', 'a', '--count', 'many']), /whole number/);
  assert.throws(() => parseArgs(['short', 'a theme']), /unknown option/);
});

test('generate and add run end to end from the command line without a key or a network call', async (t) => {
  const { root, net, lines } = setup(t);
  const d = { fetchFn: net.fetchFn, env: {}, log: (s) => lines.push(String(s)), today: '2026-01-10' };
  assert.equal(await main(['generate', 'home buying tips', '--count', '2', '--dir', root], d), 0);
  assert.match(lines.join('\n'), /Write 2 Shorts/);
  assert.equal(await main(['add', answer(root, { items: FRESH_SHORTS }), '--dir', root], d), 0);
  assert.equal(read(shortsFile(root)).length, 4);
  assert.equal(await main(['generate', '--dir', root], d), 1);
  assert.match(lines.at(-1), /needs a theme/);
  assert.equal(net.calls.length, 0);
  assert.ok(ENV.PEXELS_API_KEY);
});
