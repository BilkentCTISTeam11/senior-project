import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * CV3-05a5a / 05a5d (spec §5.3, §5.5, §6, review M5): the reference-price estimate is opt-in
 * (`summarizeCost(..., { estimate: card })`) and the API never opts in: save and read responses, public shares and inquiry
 * snapshots carry no `estimate`. This is the source pin; the payload tests live in `kitchen-runs.e2e.ts` (HTTP),
 * `sharing.views.spec.ts` and `budget.spec.ts`.
 *
 * What it scans (the 05a5a version missed a card passed through a variable and anything after a `;` in a call):
 * every non-test source file that mentions `summarizeCost` at all, comments stripped, as a whole file, not call text.
 */
const SRC = join(__dirname, '..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.ts$/.test(name) && !/\.(spec|test|e2e)\.ts$/.test(name) && !path.includes('__fixtures__') ? [path] : [];
  });

/** Comments are not code; blank them so words in prose cannot trip a match. */
export function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

/** The top-level arguments of every `summarizeCost(` call in `code` (balanced parentheses, brackets and braces). */
export function callArguments(code: string, callee = 'summarizeCost'): string[][] {
  const calls: string[][] = [];
  const re = new RegExp(`\\b${callee}\\s*\\(`, 'g');
  for (let m = re.exec(code); m; m = re.exec(code)) {
    let depth = 1;
    let arg = '';
    const args: string[] = [];
    let quote: string | null = null;
    for (let i = m.index + m[0].length; i < code.length && depth > 0; i++) {
      const c = code[i]!;
      if (quote) {
        arg += c;
        if (c === quote && code[i - 1] !== '\\') quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') quote = c;
      if ('([{'.includes(c)) depth++;
      if (')]}'.includes(c)) depth--;
      if (depth === 0) break;
      if (c === ',' && depth === 1) {
        args.push(arg.trim());
        arg = '';
      } else arg += c;
    }
    if (arg.trim()) args.push(arg.trim());
    calls.push(args);
  }
  return calls;
}

const STRIPPED = new Map(files(SRC).map((f) => [f, stripComments(readFileSync(f, 'utf8'))]));
const rel = (f: string) => f.slice(SRC.length + 1);
const callers = [...STRIPPED].filter(([, code]) => code.includes('summarizeCost'));

describe('API cost summaries stay estimate-free', () => {
  it('finds the known call sites (designs, inquiry messages, AI budget)', () => {
    expect(callers.map(([f]) => rel(f)).sort()).toEqual(['ai/propose/budget.ts', 'messaging/messaging.service.ts', 'rooms/designs.service.ts']);
  });

  it('a file that summarises costs never mentions an estimate, a rate card or the reference price (so a variable cannot carry one in)', () => {
    for (const [file, code] of callers) {
      const hits = code.match(/\bestimate\b|\bcardVersion\b|RENODA_REFERENCE_CARD|RateCardV1|\brateCard\b|\breferencePrice\b/gi) ?? [];
      expect([rel(file), hits]).toEqual([rel(file), []]);
    }
  });

  it('every summarizeCost call is a direct call whose options argument is absent or exactly `{ runLines }`', () => {
    for (const [file, code] of callers) {
      // No aliasing, no passing it around: the only other mentions allowed are the import and `typeof summarizeCost` (a type).
      const uses = code.replace(/import\s*\{[^}]*\}\s*from\s*'[^']+';?/g, '').replace(/typeof\s+summarizeCost/g, '').match(/\bsummarizeCost\b(?!\s*\()/g) ?? [];
      expect([rel(file), uses]).toEqual([rel(file), []]);
      for (const args of callArguments(code)) {
        // (scene, products, room?, templates?, dims?, options?)
        expect(args.length, `${rel(file)}: ${args.join(' | ')}`).toBeLessThanOrEqual(6);
        const options = args[5];
        if (options !== undefined) expect([rel(file), options]).toEqual([rel(file), expect.stringMatching(/^\{\s*runLines\s*(:\s*[\w.]+)?\s*\}$/)]);
      }
    }
  });

  it('the cost and response layers of designs, sharing and messaging expose no estimate field at all', () => {
    const layers = [...STRIPPED].filter(([f]) => /^(rooms|sharing|messaging)\//.test(rel(f)) || rel(f) === 'ai/propose/budget.ts');
    expect(layers.length).toBeGreaterThan(10);
    for (const [file, code] of layers) {
      const hits = code.match(/\bestimate\b|\bcardVersion\b/gi) ?? [];
      expect([rel(file), hits]).toEqual([rel(file), []]);
    }
  });

  describe('the scanner itself (blind spots closed)', () => {
    it('reads a call across lines and past a semicolon, and a variable-carried option', () => {
      const code = stripComments(`
        const opts = { estimate: card };
        summarizeCost(scene, priced, room, templates, dims, opts);
        summarizeCost(
          scene, priced, room, (() => { a(); return t; })(), dims,
          { runLines, estimate: card },
        );`);
      const calls = callArguments(code);
      expect(calls).toHaveLength(2);
      expect(calls[0]![5]).toBe('opts');
      expect(calls[1]![5]).toMatch(/estimate/);
      expect(calls[1]![3]).toContain('a(); return t;');
    });
    it('does not trip on prose in comments', () => {
      expect(stripComments('// the estimate is opt-in\n/* estimate */ const x = 1;')).not.toMatch(/estimate/);
    });
  });
});
