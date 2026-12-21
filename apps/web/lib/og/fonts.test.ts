import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { fontDir, ogFonts } from './fonts';

const web = resolve(__dirname, '..', '..');

test('fonts are found from apps/web and from the repo root', () => {
  assert.equal(fontDir(web), join(web, 'assets', 'fonts'));
  assert.equal(fontDir(resolve(web, '..', '..')), join(web, 'assets', 'fonts'));
  assert.throws(() => fontDir('/'), /og fonts not found/);
});

test('ogFonts loads Unbounded 500 and Inter 400/600', async () => {
  const fonts = await ogFonts();
  assert.deepEqual(fonts.map((f) => `${f.name} ${f.weight}`), ['Unbounded 500', 'Inter 400', 'Inter 600']);
  for (const f of fonts) assert.ok(f.data.length > 100_000);
});
