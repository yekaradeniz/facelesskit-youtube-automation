import { CHANNEL, SHORTS, LONG, ENV, fakeNet, fakeFfmpeg, deps, project, leftovers } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generate, acceptNew, schemaFor, API_URL, DEFAULT_MODEL, MAX_TOKENS } from '../src/generate.mjs';
import { checkShorts, checkLong } from '../src/config.mjs';
import { main, parseArgs } from '../facelesskit.mjs';

const KEY = 'SECRET-anthropic';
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

/** The Claude API stand-in: answers with `payload` as structured output. */
function claude(payload, extra = {}) {
  return {
    'api.anthropic.com': (u, init, reply) => reply(200, {
      model: DEFAULT_MODEL, stop_reason: 'end_turn',
      content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(payload) }],
      usage: { input_tokens: 900, output_tokens: 400 }, ...extra,
    }),
  };
}

function setup(t, overrides, projectOpts) {
  const root = project(t, projectOpts);
  const net = fakeNet(overrides);
  const d = deps(net, fakeFfmpeg(), { env: { ...ENV, ANTHROPIC_API_KEY: KEY } });
  return { root, net, ...d };
}
const shortsFile = (root) => join(root, 'content', 'shorts.json');
const read = (path) => JSON.parse(readFileSync(path, 'utf-8'));

test('generate adds the new Shorts after the existing ones and changes none of them', async (t) => {
  const { root, net, deps: d, lines } = setup(t, claude({ items: FRESH_SHORTS }));
  const result = await generate({ root, theme: 'home buying tips', format: 'short', count: 2 }, d);
  const all = read(shortsFile(root));
  assert.deepEqual(all.slice(0, 2), SHORTS);
  assert.equal(all.length, 4);
  assert.deepEqual(result.added, ['short-20260110-01', 'short-20260110-02']);
  assert.equal(all[2].title, 'Check the boiler age');
  checkShorts(all);
  assert.equal(net.count('api.anthropic.com'), 1);
  assert.ok(lines.some((l) => l.includes('900 tokens in, 400 tokens out')));
  assert.deepEqual(leftovers(), []);
});

test('the request carries the key in a header, the theme, the language and the existing titles', async (t) => {
  const { root, net, deps: d } = setup(t, claude({ items: FRESH_SHORTS }), { channel: { ...CHANNEL, language: 'de' } });
  await generate({ root, theme: 'home buying tips', format: 'short', count: 2 }, d);
  const call = net.calls.find((c) => c.url === API_URL);
  assert.equal(call.method, 'POST');
  assert.equal(call.headers['x-api-key'], KEY);
  assert.ok(call.headers['anthropic-version']);
  const body = JSON.parse(call.body);
  assert.equal(body.model, DEFAULT_MODEL);
  assert.equal(body.max_tokens, MAX_TOKENS);
  assert.deepEqual(body.output_config.format, { type: 'json_schema', schema: schemaFor('short') });
  assert.equal(body.fallbacks, 'default');
  assert.ok(call.headers['anthropic-beta']);
  for (const gone of ['temperature', 'top_p', 'thinking']) assert.ok(!(gone in body), `${gone} must not be sent`);
  const asked = body.messages[0].content;
  assert.match(asked, /Theme: home buying tips/);
  assert.match(asked, /Channel language: de/);
  assert.match(asked, /Write 2 Shorts/);
  assert.match(asked, /- First short\n- Second short/);
  assert.ok(!call.body.includes(KEY));
});

test('another model is asked without the fallback setting', async (t) => {
  const { root, net, deps: d } = setup(t, claude({ items: FRESH_SHORTS }));
  d.env.FACELESSKIT_MODEL = 'claude-haiku-5-5';
  await generate({ root, theme: 'x', count: 2 }, d);
  const call = net.calls.find((c) => c.url === API_URL);
  assert.equal(JSON.parse(call.body).model, 'claude-haiku-5-5');
  assert.ok(!('fallbacks' in JSON.parse(call.body)));
  assert.ok(!('anthropic-beta' in call.headers));
});

test('every object in both schemas closes itself, as structured output requires', () => {
  const walk = (node) => {
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual(node.required, Object.keys(node.properties));
      Object.values(node.properties).forEach(walk);
    } else if (node.type === 'array') walk(node.items);
  };
  walk(schemaFor('short'));
  walk(schemaFor('long'));
});

test('an item that breaks a content rule is dropped and named, the rest is kept', async (t) => {
  const bad = { ...FRESH_SHORTS[0], title: 'Too long a hook', hook: 'x'.repeat(41) };
  const { root, deps: d, lines } = setup(t, claude({ items: [bad, FRESH_SHORTS[1]] }));
  const result = await generate({ root, theme: 'x', count: 2 }, d);
  assert.deepEqual(result.added, ['short-20260110-01']);
  assert.equal(result.dropped, 1);
  assert.ok(lines.some((l) => l.includes('dropped "Too long a hook"') && l.includes('the limit is 40')));
  checkShorts(read(shortsFile(root)));
});

test('a title that already exists is dropped, also when the case differs', async (t) => {
  const repeat = { ...FRESH_SHORTS[0], title: 'FIRST SHORT' };
  const twice = { ...FRESH_SHORTS[1] };
  const { root, deps: d, lines } = setup(t, claude({ items: [repeat, FRESH_SHORTS[1], twice] }));
  const result = await generate({ root, theme: 'x', count: 3 }, d);
  assert.equal(result.added.length, 1);
  assert.equal(lines.filter((l) => l.includes('the title already exists')).length, 2);
});

test('a new id never collides with an id that is already in the file', () => {
  const existing = [{ ...SHORTS[0], id: 'short-20260110-01' }];
  const { added } = acceptNew('short', existing, FRESH_SHORTS, '2026-01-10');
  assert.deepEqual(added.map((i) => i.id), ['short-20260110-02', 'short-20260110-03']);
});

test('--dry-run sends no request and writes nothing', async (t) => {
  const { root, net, deps: d, lines } = setup(t, claude({ items: FRESH_SHORTS }));
  const before = readFileSync(shortsFile(root), 'utf-8');
  const result = await generate({ root, theme: 'home buying tips', dryRun: true }, d);
  assert.equal(result.dryRun, true);
  assert.equal(result.count, 30);
  assert.equal(net.calls.length, 0);
  assert.equal(readFileSync(shortsFile(root), 'utf-8'), before);
  assert.ok(lines[0].startsWith('DRY RUN'));
});

test('no request is sent when the run cannot finish', async (t) => {
  const { root, net, deps: d } = setup(t, claude({ items: FRESH_SHORTS }));
  await assert.rejects(generate({ root, theme: '  ' }, d), /needs a theme/);
  await assert.rejects(generate({ root, theme: 'x'.repeat(301) }, d), /limit is 300/);
  await assert.rejects(generate({ root, theme: 'x', count: 31 }, d), /between 1 and 30/);
  await assert.rejects(generate({ root, theme: 'x', format: 'long', count: 5 }, d), /between 1 and 4/);
  await assert.rejects(generate({ root, theme: 'x', format: 'reel' }, d), /--format/);
  await assert.rejects(generate({ root, theme: 'x' }, { ...d, env: ENV }), /ANTHROPIC_API_KEY not set/);
  writeFileSync(shortsFile(root), JSON.stringify([{ id: 'broken' }]));
  await assert.rejects(generate({ root, theme: 'x' }, d), /shorts content has/);
  writeFileSync(join(root, 'channel.json'), '{}');
  await assert.rejects(generate({ root, theme: 'x' }, d), /channel\.json has/);
  assert.equal(net.calls.length, 0);
});

test('a declined, cut off or broken answer writes nothing', async (t) => {
  const cases = [
    [claude({ items: FRESH_SHORTS }, { stop_reason: 'refusal', content: [] }), /declined/],
    [claude({ items: FRESH_SHORTS }, { stop_reason: 'max_tokens' }), /cut off/],
    [claude({ items: FRESH_SHORTS }, { content: [{ type: 'text', text: '{"items": [' }] }), /not valid JSON/],
    [claude({ wrong: [] }), /no list of items/],
    [claude({ items: [{ ...FRESH_SHORTS[0], queries: [] }] }), /No new item passed/],
    [{ 'api.anthropic.com': (u, init, reply) => reply(401, 'invalid x-api-key') }, /Claude API failed \(401\)/],
  ];
  for (const [overrides, expected] of cases) {
    const { root, deps: d, lines } = setup(t, overrides);
    const before = readFileSync(shortsFile(root), 'utf-8');
    await assert.rejects(generate({ root, theme: 'x', count: 2 }, d), expected);
    assert.equal(readFileSync(shortsFile(root), 'utf-8'), before);
    assert.ok(!lines.join('\n').includes(KEY));
  }
});

test('a server error is retried once, not three times', async (t) => {
  const { root, net, deps: d } = setup(t, { 'api.anthropic.com': (u, init, reply) => reply(529, 'overloaded') });
  await assert.rejects(generate({ root, theme: 'x', count: 2 }, d), /Claude API failed \(529\)/);
  assert.equal(net.count('api.anthropic.com'), 2);
});

test('generate creates the content file when there is none', async (t) => {
  const { root, deps: d } = setup(t, claude({ items: FRESH_SHORTS }));
  rmSync(join(root, 'content'), { recursive: true });
  await generate({ root, theme: 'x', count: 2 }, d);
  assert.equal(checkShorts(read(shortsFile(root))).length, 2);
});

test('long episodes go to content/long.json and pass the long checks', async (t) => {
  const { root, net, deps: d } = setup(t, claude({ episodes: FRESH_LONG }));
  const result = await generate({ root, theme: 'kitchens', format: 'long', count: 1 }, d);
  const all = read(join(root, 'content', 'long.json'));
  assert.deepEqual(all[0], LONG[0]);
  assert.equal(all[1].id, 'long-20260110-01');
  assert.deepEqual(result.added, ['long-20260110-01']);
  checkLong(all);
  const body = JSON.parse(net.calls[0].body);
  assert.match(body.messages[0].content, /Write 1 episodes of 5 items each/);
  assert.deepEqual(body.output_config.format.schema, schemaFor('long'));
  assert.equal(read(shortsFile(root)).length, 2);
});

test('the command line reads the theme, the format and the count', () => {
  const opts = parseArgs(['generate', 'home buying tips', '--format', 'long', '--count', '3', '--dry-run']);
  assert.equal(opts.theme, 'home buying tips');
  assert.equal(opts.format, 'long');
  assert.equal(opts.count, 3);
  assert.equal(opts.dryRun, true);
  assert.throws(() => parseArgs(['generate', 'a', 'b']), /unknown option: b/);
  assert.throws(() => parseArgs(['generate', 'a', '--count', 'many']), /whole number/);
  assert.throws(() => parseArgs(['short', 'a theme']), /unknown option/);
});

test('the generate command runs end to end and prints no key', async (t) => {
  const { root, deps: d, lines } = setup(t, claude({ items: FRESH_SHORTS }));
  assert.equal(await main(['generate', 'home buying tips', '--count', '2', '--dir', root], d), 0);
  assert.equal(read(shortsFile(root)).length, 4);
  assert.equal(await main(['generate', '--dir', root], d), 1);
  assert.ok(lines.some((l) => l.includes('needs a theme')));
  assert.ok(!lines.join('\n').includes(KEY));
  assert.ok(existsSync(shortsFile(root)));
});
