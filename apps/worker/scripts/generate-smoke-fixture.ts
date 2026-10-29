/**
 * CV2-05h: regenerates `src/catalog-import/testing/smoke-fixture.ts`.
 *
 *   node --import tsx scripts/generate-smoke-fixture.ts [--check]
 *
 * `--check` writes nothing and exits 1 when the committed module differs from the generated one.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSmokeFixture } from '../test/support/smoke-fixture-source';

const target = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../src/catalog-import/testing/smoke-fixture.ts',
);
const generated = await renderSmokeFixture(target);
if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    /* missing counts as different */
  }
  if (current !== generated) {
    console.error('smoke-fixture.ts differs from the generator output; run the generator');
    process.exit(1);
  }
  console.log('smoke-fixture.ts is up to date');
} else {
  writeFileSync(target, generated);
  console.log(`wrote ${target} (${generated.length} bytes)`);
}
