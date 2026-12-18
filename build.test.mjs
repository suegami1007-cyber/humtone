import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from '../scripts/build.mjs';

test('単一HTMLにまとまり、外部の src/style への参照が残らない', async () => {
  const file = await build();
  const html = await readFile(file, 'utf8');
  assert.ok(html.includes('<style>'));
  assert.ok(html.includes('<script type="module">'));
  assert.ok(!html.includes('src="src/'));
  assert.ok(!html.includes('href="style.css"'));
  assert.ok(!/^\s*import\s.*from\s+'\.\//m.test(html), '相対 import が残っている');
  assert.ok(html.includes('AudioWorkletNode'), 'アプリ本体が含まれている');
});
