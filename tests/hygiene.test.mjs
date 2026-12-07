import { REPO, ROOT } from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import { join, relative } from 'node:path';

const SKIP = new Set(['.git', 'node_modules', 'out', 'cache']);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const files = walk(REPO).map((f) => ({ path: relative(REPO, f), text: readFileSync(f, 'utf-8') }));
const testFiles = files.filter((f) => /^tests\/.+\.test\.mjs$/.test(f.path));

test('every test file loads the central temp guard first', () => {
  assert.ok(testFiles.length >= 5);
  for (const f of testFiles) {
    const firstImport = f.text.split('\n').find((line) => line.startsWith('import '));
    assert.match(firstImport, /from '\.\/helpers\.mjs'/, `${f.path} must import ./helpers.mjs first`);
  }
});

test('the guard points the temp folder of this process at its own root', () => {
  assert.equal(os.tmpdir(), ROOT);
  assert.match(ROOT, /facelesskit-test-\d+-/);
});

test('only src/tmp.mjs and tests/helpers.mjs create temp folders', () => {
  for (const f of files.filter((x) => /\.mjs$/.test(x.path) && x.path !== 'tests/hygiene.test.mjs')) {
    if (f.path === 'src/tmp.mjs' || f.path === 'tests/helpers.mjs') continue;
    assert.doesNotMatch(f.text, /mkdtemp|tmpdir\(|['"`]\/tmp\b/, `${f.path} must take its temp folder from the central place`);
  }
});

test('no private data and no banned character in any file', () => {
  const emDash = String.fromCharCode(0x2014);
  // Names of the private channel this tool grew out of, and anything shaped like a real id.
  const privateWords = new RegExp(['kom' + 'su', 'kom' + String.fromCharCode(0x15f) + 'u', 't' + String.fromCharCode(0xfc) + 'yo', 'Devi' + 'ant', 'mal' + 'zeme'].join('|'), 'i');
  for (const f of files) {
    assert.ok(!f.text.includes(emDash), `${f.path} holds an em dash`);
    assert.doesNotMatch(f.text, privateWords, `${f.path} names the private channel`);
    assert.doesNotMatch(f.text, /\bPL[A-Za-z0-9_-]{30,}\b/, `${f.path} holds a playlist id`);
    assert.doesNotMatch(f.text, /\bUC[A-Za-z0-9_-]{22}\b/, `${f.path} holds a channel id`);
    for (const mail of f.text.match(/[\w.+-]+@[\w-]+\.[a-z]{2,}/gi) ?? []) {
      assert.match(mail, /@(example\.com|users\.noreply\.github\.com|anthropic\.com)$/, `${f.path} holds an address: ${mail}`);
    }
  }
});

test('.gitignore keeps the token, the voice cache and the output out of git', () => {
  const ignored = readFileSync(join(REPO, '.gitignore'), 'utf-8').split('\n');
  for (const line of ['facelesskit_token.json', 'cache/', 'out/']) assert.ok(ignored.includes(line), `${line} missing`);
});
