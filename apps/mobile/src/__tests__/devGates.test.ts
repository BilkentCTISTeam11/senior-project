/** P3 merge readiness (E): the dev screens are unreachable in Release. Static check of the route sources. */
import fs from 'fs';
import path from 'path';

const APP = path.resolve(__dirname, '../app');
const read = (file: string) => fs.readFileSync(path.join(APP, file), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('dev routes are DEBUG-only', () => {
  it('lists the dev routes this test knows about (a new one needs a gate)', () => {
    const files = fs.readdirSync(path.join(APP, 'dev')).filter((f) => /\.tsx?$/.test(f)).sort();
    expect(files).toEqual(['multiroom.tsx', 'ui.tsx']);
  });

  for (const file of ['dev/ui.tsx', 'dev/multiroom.tsx']) {
    it(`${file} returns null outside __DEV__`, () => {
      expect(stripComments(read(file))).toMatch(/if\s*\(\s*!\s*__DEV__\s*\)\s*return\s+null\s*;?/);
    });
  }

  it('_layout.tsx registers every dev screen inside a Stack.Protected guarded by __DEV__', () => {
    const layout = stripComments(read('_layout.tsx'));
    const screens = [...layout.matchAll(/<Stack\.Screen\b[^>]*\bname\s*=\s*["']dev\/([^"']+)["']/g)].map((m) => m[1]);
    expect(screens.sort()).toEqual(['multiroom', 'ui']);
    const blocks = [...layout.matchAll(/<Stack\.Protected\s+guard=\{([^}]*)\}\s*>([\s\S]*?)<\/Stack\.Protected>/g)];
    const gated = blocks.filter((m) => /\b__DEV__\b/.test(m[1]!));
    expect(gated.length).toBeGreaterThan(0);
    const inside = gated.flatMap((m) => [...m[2]!.matchAll(/<Stack\.Screen\b[^>]*\bname\s*=\s*["']dev\/([^"']+)["']/g)].map((s) => s[1]));
    expect(inside.sort()).toEqual(screens);
    // The guard is an AND with __DEV__ (never an OR that could open it in Release).
    for (const m of gated) { expect(m[1]).not.toMatch(/\|\|/); expect(m[1]).not.toMatch(/!\s*__DEV__/); }
  });
});
