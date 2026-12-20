import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PHOTO_MODEL_SCULPT_FILE_MAX_BYTES, PHOTO_MODEL_SCULPT_PRELUDE_SHA256, PHOTO_MODEL_SCULPT_PRELUDES, photoModelPreludeProgram, photoModelPreludeText } from './photo-model.js';

const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

describe('the helper preludes (OC-27 §5.0c B)', () => {
  it('each id\'s text is the pinned one (a change to a text is a new id)', () => {
    expect(PHOTO_MODEL_SCULPT_PRELUDES).toEqual(['p1', 'p2']);
    for (const id of PHOTO_MODEL_SCULPT_PRELUDES) expect(sha(photoModelPreludeText(id)), id).toBe(PHOTO_MODEL_SCULPT_PRELUDE_SHA256[id]);
    expect(PHOTO_MODEL_SCULPT_PRELUDE_SHA256.p1).toBe('44cd4aaa0cdc4055e7d31f55179c23a7f510f26122cc361a5a6c4f61dbb230a3');
    expect(PHOTO_MODEL_SCULPT_PRELUDE_SHA256.p2).toBe('8c21e11827ad50416e91a7220c0c5fcd009d8eae29e7d2d60c550bff92935ad7');
  });

  it('p2 (OC-27 §5.0f) is p1 with fix-it refusals and the list note: only those lines differ; the note line keeps its p1 form', () => {
    const [p1, p2] = [photoModelPreludeText('p1'), photoModelPreludeText('p2')];
    expect(Buffer.byteLength(p2, 'utf8')).toBe(40_794);
    expect([...p2].every((char) => char.charCodeAt(0) < 128 && char !== '\r')).toBe(true);
    // Every p1 line that is not a refusal, the runner's failure branch or the docstring's first line is in p2, in order.
    const changed = (line: string): boolean => /raise ValueError\('(bar|roll|named): |except Exception|if not rebound|sys\.stderr\.write\('note: your|'variable another name/.test(line)
      || line.startsWith('"""keyif forma helper prelude') || line.trim() === '% (radius, 1.3 * reach + 1))';
    const p2Lines = p2.split('\n');
    let at = 0;
    for (const line of p1.split('\n').filter((l) => !changed(l))) {
      at = p2Lines.indexOf(line, at);
      expect(at, line).toBeGreaterThanOrEqual(0);
    }
    expect(p2.startsWith('"""keyif forma helper prelude p2 ')).toBe(true);
    expect(p2).toContain("return (['# p1 ' + note % name] if note else [])");
    for (const words of ['keep the points where the axis bends', 'split it \'\n', 'spread the points of that bend', 'thin the path to at most 16 points',
      'remove the point that doubles back', 'a letter, then letters, digits or _', 'lines += named(...)']) expect(p2, words).toContain(words);
    expect(p2.match(/^\s*import .*$/gm)).toEqual(p1.match(/^\s*import .*$/gm));
  });

  it('p1 is plain ASCII Python that imports only math at its top and defines the four helpers and the runner', () => {
    const text = photoModelPreludeText('p1');
    expect(Buffer.byteLength(text, 'utf8')).toBe(39_544);
    expect([...text].every((char) => char.charCodeAt(0) < 128 && char !== '\r')).toBe(true);
    expect(text.endsWith('\nsoft_block, bar, roll, named, _keyif_run = _keyif_prelude()\ndel _keyif_prelude\n')).toBe(true);
    expect(text.match(/^\s*import .*$/gm)).toEqual(['    import math', '        import binascii', '            import sys', '            import traceback']);
    expect(text).not.toMatch(/\b(open|eval|__import__|os|subprocess|socket|random|time)\s*\(/);
    expect(text).toContain("exec(compile(src, 'program', 'exec'), scope)");
  });

  it('the program is the prelude, then one line running the source from base64 (no character of the source can end it)', () => {
    const source = "print('a\\'\"\\n')  # ü ' \"\"\" \\\n";
    const program = photoModelPreludeProgram('p1', source);
    expect(program.startsWith(photoModelPreludeText('p1'))).toBe(true);
    const line = program.slice(photoModelPreludeText('p1').length);
    expect(line).toMatch(/^\n_keyif_run\('[A-Za-z0-9+/]*={0,2}'\)\n$/);
    expect(Buffer.from(line.slice("\n_keyif_run('".length, -"')\n".length), 'base64').toString('utf8')).toBe(source);
    // The size: the prelude, 4/3 of the source (rounded up to whole groups) and 16 bytes.
    const largest = 'é'.repeat(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['source.py'] / 2);
    expect(Buffer.byteLength(photoModelPreludeProgram('p1', largest))).toBe(39_544 + Math.ceil(PHOTO_MODEL_SCULPT_FILE_MAX_BYTES['source.py'] / 3) * 4 + 16);
  });
});
