import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * CV3-05a5a / 05a5d (spec §5.3, §5.5, §6; reviews M5, security M1-M4, m8): the reference-price estimate is opt-in
 * (`summarizeCost(..., { estimate: card })`) and the API never opts in: save and read responses, public shares and inquiry
 * snapshots carry no `estimate`. CV3-09j: the same holds for the storage estimate (`estimateStorage`, the storage card, the
 * storage price lines): the options argument stays `{ runLines }` only and the storage engine surface is unnamed in the API. This is the source pin; the payload tests live in `kitchen-runs.e2e.ts` (HTTP),
 * `sharing.views.spec.ts` and `budget.spec.ts`.
 *
 * It reads the code with the TypeScript compiler API (not regexes), so comments, string literals, aliased imports,
 * namespace imports, destructuring and re-exports cannot hide or fake a match.
 */
const SRC = join(__dirname, '..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.ts$/.test(name) &&
      !/\.(spec|test|e2e)\.ts$/.test(name) &&
      !path.includes('__fixtures__')
      ? [path]
      : [];
  });

/** Names that mean "a price estimate", matched anywhere in an identifier or property name, any case. */
const ESTIMATE_LIKE = /estimate|cardversion|ratecard/i;
/** The reference-price engine surface; the API may use none of it, except the explicit allow-list below. */
const PRICE_ENGINE =
  /^(referencePrice|ReferencePrice|ReferencePriceLine|ReferencePriceBand|ReferencePriceDelta|RateCardV1|RateCardV1Schema|RENODA_REFERENCE_CARD_V1|tierRate|StorageRateCardV1|StorageRateCardV1Schema|StorageRateModuleTypeSchema|StorageFrontStyleSchema|RENODA_STORAGE_REFERENCE_CARD_V1|isDraftStorageCard|storageModuleLine|storagePlinthKurus)$/;
/** CV3-05a5a: admin write-time validation of config-line option tiers. The only API use of the reference card. */
const PRICE_ENGINE_ALLOWED: Record<string, readonly string[]> = {
  'config-lines/config-lines.service.ts': ['RENODA_REFERENCE_CARD_V1', 'lineOptionsPriceIssues'],
  'config-lines/seed/line-seed.ts': ['RENODA_REFERENCE_CARD_V1', 'lineOptionsPriceIssues'],
};

export interface Scan {
  /** Every use of `summarizeCost` that is not an import, a `typeof` or a direct call (an alias, a re-export, a value). */
  strays: string[];
  /** The argument lists of the direct calls, as source text, with a flag for a spread. */
  calls: { args: string[]; spread: boolean; options: ts.Expression | undefined }[];
  /** Identifier or property names that look like an estimate. */
  estimateNames: string[];
  /** Names of the price engine surface used in this file. */
  priceEngine: string[];
  mentionsSummarizeCost: boolean;
}

export function scan(text: string, fileName = 'x.ts'): Scan {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const out: Scan = {
    strays: [],
    calls: [],
    estimateNames: [],
    priceEngine: [],
    mentionsSummarizeCost: false,
  };
  // Local names bound to summarizeCost (aliases) and namespace imports (`eng.summarizeCost`).
  const aliases = new Set<string>(['summarizeCost']);
  const textOf = (n: ts.Node) => n.getText(source);
  const isName = (
    n: ts.Node,
  ): n is ts.Identifier | ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
    ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

  // Pass 1: aliases from imports and destructuring are collected so that pass 2 can resolve calls through them.
  const collect = (n: ts.Node): void => {
    if (ts.isImportSpecifier(n) && (n.propertyName ?? n.name).text === 'summarizeCost')
      aliases.add(n.name.text);
    ts.forEachChild(n, collect);
  };
  collect(source);

  const visit = (n: ts.Node): void => {
    // Names that look like an estimate: declarations, references, property keys, shorthand, quoted keys, element access.
    if (ts.isIdentifier(n) && ESTIMATE_LIKE.test(n.text)) out.estimateNames.push(n.text);
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.parent) {
      const p = n.parent;
      const isKey =
        (ts.isPropertyAssignment(p) && p.name === n) ||
        (ts.isElementAccessExpression(p) && p.argumentExpression === n) ||
        (ts.isPropertySignature(p) && p.name === n);
      if (isKey && ESTIMATE_LIKE.test(n.text)) out.estimateNames.push(n.text);
    }
    if (ts.isIdentifier(n) && PRICE_ENGINE.test(n.text)) out.priceEngine.push(n.text);

    const mentions = isName(n) && n.text === 'summarizeCost';
    if (mentions) out.mentionsSummarizeCost = true;
    if (mentions || (ts.isIdentifier(n) && aliases.has(n.text) && n.text !== 'summarizeCost')) {
      const p = n.parent;
      const callee = (c: ts.Node) => ts.isCallExpression(p) && p.expression === c;
      const okImport =
        ts.isImportSpecifier(p) && (p.propertyName === n || (!p.propertyName && p.name === n));
      const okAliasDecl = ts.isImportSpecifier(p) && p.name === n && p.propertyName !== undefined;
      const okType = ts.isTypeQueryNode(p);
      const okDirect = callee(n);
      // eng.summarizeCost(...) and eng['summarizeCost'](...)
      const okMember =
        (ts.isPropertyAccessExpression(p) &&
          p.name === n &&
          ts.isCallExpression(p.parent) &&
          p.parent.expression === p) ||
        (ts.isElementAccessExpression(p) &&
          p.argumentExpression === n &&
          ts.isCallExpression(p.parent) &&
          p.parent.expression === p);
      if (!(okImport || okAliasDecl || okType || okDirect || okMember))
        out.strays.push(`${textOf(p).slice(0, 80)}`);
    }
    if (ts.isCallExpression(n)) {
      const f = n.expression;
      const name = ts.isIdentifier(f)
        ? f.text
        : ts.isPropertyAccessExpression(f)
          ? f.name.text
          : ts.isElementAccessExpression(f) && isName(f.argumentExpression)
            ? f.argumentExpression.text
            : '';
      if (name === 'summarizeCost' || (ts.isIdentifier(f) && aliases.has(f.text))) {
        out.calls.push({
          args: n.arguments.map(textOf),
          spread: n.arguments.some(ts.isSpreadElement),
          options: n.arguments[5],
        });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return out;
}

/**
 * The options argument must be absent or an object literal with no other property than `runLines` and `external` (PRO-V1-8: the owner's
 * off-platform products, facts the designer typed, no estimate).
 */
export const optionsAreRunLinesOnly = (options: ts.Expression | undefined): boolean =>
  options === undefined ||
  (ts.isObjectLiteralExpression(options) &&
    options.properties.every(
      (p) =>
        (ts.isShorthandPropertyAssignment(p) || ts.isPropertyAssignment(p)) &&
        ts.isIdentifier(p.name) &&
        (p.name.text === 'runLines' || p.name.text === 'external'),
    ));

const rel = (f: string) => f.slice(SRC.length + 1);
const SCANS = new Map(files(SRC).map((f) => [rel(f), scan(readFileSync(f, 'utf8'), f)]));
const callers = [...SCANS].filter(([, s]) => s.mentionsSummarizeCost);

describe('API cost summaries stay estimate-free', () => {
  it('finds the known call sites (designs, inquiry messages, AI budget)', () => {
    expect(callers.map(([f]) => f).sort()).toEqual([
      // AI-30 chat design tools: replace/remove cards price lines with `{ runLines: false }`, never an estimate.
      'ai/chat/design-tools.ts',
      'ai/propose/budget.ts',
      // S4-01 amendment 8: the inquiry snapshot body moved out of MessagingService (pure, shared with the demo script).
      'messaging/design-snapshot.ts',
      'rooms/designs.service.ts',
    ]);
  });

  it('a file that summarises costs has no estimate-like name, rate card or reference price in it (so a variable cannot carry one in)', () => {
    for (const [file, s] of callers)
      expect([file, s.estimateNames, s.priceEngine]).toEqual([file, [], []]);
  });

  it('every summarizeCost use is a direct call (through any alias) with an options argument that is absent or holds only `runLines` and `external`', () => {
    for (const [file, s] of callers) {
      expect([file, s.strays]).toEqual([file, []]);
      expect(s.calls.length, file).toBeGreaterThan(0);
      for (const call of s.calls) {
        expect([
          file,
          call.spread,
          call.args.length <= 6,
          optionsAreRunLinesOnly(call.options),
        ]).toEqual([file, false, true, true]);
      }
    }
  });

  it('the cost and response layers of designs, sharing and messaging expose no estimate-like name at all', () => {
    const layers = [...SCANS].filter(
      ([f]) => /^(rooms|sharing|messaging)\//.test(f) || f === 'ai/propose/budget.ts',
    );
    expect(layers.length).toBeGreaterThan(10);
    for (const [file, s] of layers) expect([file, s.estimateNames]).toEqual([file, []]);
  });

  it('no API source uses the reference-price engine (referencePrice, RateCardV1, the reference card) beyond the config-line option check', () => {
    for (const [file, s] of SCANS) {
      const allowed = PRICE_ENGINE_ALLOWED[file] ?? [];
      expect([file, s.priceEngine.filter((n) => !allowed.includes(n))]).toEqual([file, []]);
    }
    // The allow-list is real: both files do use the reference card, and nothing else is allowed to.
    for (const file of Object.keys(PRICE_ENGINE_ALLOWED))
      expect(SCANS.get(file)?.priceEngine).toContain('RENODA_REFERENCE_CARD_V1');
  });

  describe('the scanner itself (the regex-era blind spots stay closed)', () => {
    const run = (code: string) => scan(code);
    it('resolves an aliased import, a namespace call, a destructured value and a re-export', () => {
      expect(
        run(`import { summarizeCost as sc } from 'x'; sc(a, b, c, d, e, { estimate: card });`)
          .calls,
      ).toHaveLength(1);
      expect(
        run(`import * as eng from 'x'; eng.summarizeCost(a, b, c, d, e, opts);`).calls,
      ).toHaveLength(1);
      expect(run(`import * as eng from 'x'; eng['summarizeCost'](a, b);`).calls).toHaveLength(1);
      expect(
        run(`import { summarizeCost } from 'x'; const f = summarizeCost; f(a);`).strays,
      ).toHaveLength(1);
      expect(run(`import { summarizeCost as sc } from 'x'; const f = sc;`).strays).toHaveLength(1);
      expect(run(`export { summarizeCost } from 'x';`).strays).toHaveLength(1);
      expect(run(`const { summarizeCost: g } = eng; g(a);`).strays).toHaveLength(1);
      expect(
        run(`import { summarizeCost } from 'x'; type T = ReturnType<typeof summarizeCost>;`).strays,
      ).toEqual([]);
    });
    it('sees code after "//" or "/*" inside a string, and ignores prose in comments and strings', () => {
      const hidden = run(
        `import { summarizeCost } from 'x'; const u = "a//b"; const v = "/*"; summarizeCost(s, p, r, t, d, { runLines, kitchenEstimate: card }); const w = "*/";`,
      );
      expect(hidden.calls).toHaveLength(1);
      expect(optionsAreRunLinesOnly(hidden.calls[0]!.options)).toBe(false);
      expect(
        run(`// the estimate is opt-in\n/* estimate */ const msg = 'estimate';`).estimateNames,
      ).toEqual([]);
    });
    it('matches estimate-like names broadly, in any case, including quoted keys and element access', () => {
      expect(
        run(
          `const kitchenEstimate = 1; const x = { estimates: 1, 'priceEstimate': 2, CardVersion: 3 }; y['rateCard'];`,
        ).estimateNames.sort(),
      ).toEqual(
        ['CardVersion', 'estimates', 'kitchenEstimate', 'priceEstimate', 'rateCard'].sort(),
      );
    });
    it('reads multi-line calls, a ";" inside an argument, spreads and variable options', () => {
      const code = `import { summarizeCost } from 'x';
        const opts = { runLines };
        summarizeCost(s, p, r, (() => { a(); return t; })(), d, opts);
        summarizeCost(s, p, r, t, d, { runLines });
        summarizeCost(...args);`;
      const s = run(code);
      expect(s.calls).toHaveLength(3);
      expect(optionsAreRunLinesOnly(s.calls[0]!.options)).toBe(false);
      expect(optionsAreRunLinesOnly(s.calls[1]!.options)).toBe(true);
      expect(s.calls[2]!.spread).toBe(true);
    });
    it('flags the storage estimate: the `estimateStorage` option, the storage card and the storage price helpers (CV3-09j)', () => {
      const withStorage = run(
        `import { summarizeCost } from 'x'; summarizeCost(s, p, r, t, d, { runLines, estimateStorage: card });`,
      );
      expect(optionsAreRunLinesOnly(withStorage.calls[0]!.options)).toBe(false);
      expect(withStorage.estimateNames).toEqual(['estimateStorage']);
      const both = run(
        `import { summarizeCost } from 'x'; summarizeCost(s, p, r, t, d, { runLines, estimate: kitchen, estimateStorage: card });`,
      );
      expect(optionsAreRunLinesOnly(both.calls[0]!.options)).toBe(false);
      expect(
        run(
          `import { RENODA_STORAGE_REFERENCE_CARD_V1, type StorageRateCardV1, isDraftStorageCard, StorageRateCardV1Schema } from 'x';`,
        ).priceEngine,
      ).toEqual([
        'RENODA_STORAGE_REFERENCE_CARD_V1',
        'StorageRateCardV1',
        'isDraftStorageCard',
        'StorageRateCardV1Schema',
      ]);
      // A storage band or card version carried into a payload is an estimate-like name too.
      expect(
        run(`const body = { storageEstimate: 1, storageRateCard: 2, estimate: { storage: { cardVersion: 'x' } } };`)
          .estimateNames.sort(),
      ).toEqual(['cardVersion', 'estimate', 'storageEstimate', 'storageRateCard']);
    });
    it('flags the price engine surface', () => {
      expect(run(`import { referencePrice, type RateCardV1 } from 'x';`).priceEngine).toEqual([
        'referencePrice',
        'RateCardV1',
      ]);
    });
  });
});
