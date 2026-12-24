import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

/**
 * GENEL-08: a server room put into the store with `setRoom` drops an unconfirmed door/window and leaves its id behind, which
 * locks "+ Ekle". Every caller uses `replaceRoom`. Allowed: the store, the helper, a store test scenario, and `editor.api.ts`,
 * whose only use is the unused `useRetypeCapturedObject` (delete both that hook and this entry once the Pro branch is in).
 */
const ALLOWED = ['editor.api.ts', 'editor.store.ts', 'replaceRoom.ts', 'windowRailStoreScenario.ts'];

it('no editor code calls the store’s setRoom directly', () => {
  const files = readdirSync(__dirname, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
  const callers = files.filter((f) => /\bsetRoom\(|\.setRoom\b/.test(readFileSync(join(__dirname, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
  expect(callers.map((f) => relative('.', f)).sort()).toEqual(ALLOWED);
});

it('a server room goes in through `takeRoom`, which checks that it is still the open one', () => {
  const files = readdirSync(__dirname, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
  const callers = files.filter((f) => /\breplaceRoom\(/.test(readFileSync(join(__dirname, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
  expect(callers.sort()).toEqual(['refreshRoom.ts', 'replaceRoom.ts']);
});

it('GENEL-15: the editor reads its room through `editor.api`: the other `useRoom` refreshes the cache alone, and a save would pair the old room with the new version', () => {
  const files = readdirSync(__dirname, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
  const callers = files.filter((f) => /import \{[^}]*\buseRoom\b[^}]*\} from '[./]*rooms\/rooms\.api'/.test(readFileSync(join(__dirname, f), 'utf8')));
  expect(callers).toEqual([]);
});
