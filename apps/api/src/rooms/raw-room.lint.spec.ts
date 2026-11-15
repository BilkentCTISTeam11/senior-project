import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * LV-8 ADR-1 §3.3 "Enforcement": every `RoomDocumentSchema.parse` / `safeParse` in apps/api/src/{rooms,ai,sharing,messaging,bootstrap,homes}
 * must either be wrapped by `effectiveRoom(` in the same statement, or be assigned to a variable that a following `effectiveRoom(<variable>`
 * takes (an unrelated effectiveRoom call does not count), or carry `// raw-room: <reason>` on the line above or the same line. Also matches
 * a call split over lines (`RoomDocumentSchema\n  .parse(`). Fixtures, specs and e2e files are exempt.
 */
const ROOT = join(__dirname, '..');
const DIRS = ['rooms', 'ai', 'sharing', 'messaging', 'bootstrap', 'homes'];
const CALL = /RoomDocumentSchema\s*\.\s*(?:safeParse|parse)\s*\(/g;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__fixtures__' ? [] : sources(path);
    return /\.ts$/.test(name) && !/\.(spec|test|e2e)\.ts$/.test(name) ? [path] : [];
  });
}

export function offendersOf(text: string): number[] {
  const out: number[] = [];
  for (const match of text.matchAll(CALL)) {
    const at = match.index!;
    const lineStart = text.lastIndexOf('\n', at - 1) + 1;
    const prevStart = text.lastIndexOf('\n', lineStart - 2) + 1;
    const lineEnd = text.indexOf('\n', at);
    if (/\/\/ raw-room: \S/.test(text.slice(prevStart, lineEnd < 0 ? text.length : lineEnd))) continue;
    const statementStart = Math.max(text.lastIndexOf(';', at), text.lastIndexOf('{', at), text.lastIndexOf('}', at)) + 1;
    const head = text.slice(statementStart, at);
    if (/effectiveRoom\s*\(/.test(head)) continue;
    const variable = /(?:const|let)\s+(\w+)\s*=/.exec(head)?.[1];
    const after = text.slice(at, at + 3000);
    if (variable && new RegExp(`effectiveRoom\\s*\\(\\s*${variable}\\b`).test(after)) continue;
    out.push(text.slice(0, at).split('\n').length);
  }
  return out;
}

describe('LV-8 ADR-1 raw-room lint', () => {
  it('detects what it must (the matcher itself)', () => {
    const marked = '// raw-room: facts\nconst a = RoomDocumentSchema.parse(x);';
    expect(offendersOf('const a = RoomDocumentSchema.parse(x);')).toEqual([1]);
    expect(offendersOf('const a = RoomDocumentSchema\n  .parse(x);')).toEqual([1]);
    expect(offendersOf(marked)).toEqual([]);
    expect(offendersOf('const a = effectiveRoom(RoomDocumentSchema.parse(x), s);')).toEqual([]);
    expect(offendersOf('const a = RoomDocumentSchema.parse(x);\nconst r = effectiveRoom(a, s);')).toEqual([]);
    // an unrelated effectiveRoom call does not excuse the parse
    expect(offendersOf('const a = RoomDocumentSchema.parse(x);\nconst r = effectiveRoom(other, s);')).toEqual([1]);
    expect(offendersOf('RoomDocumentSchema\n  .safeParse(x);')).toEqual([1]);
  });

  it('finds the parse sites (the lint is not vacuous)', () => {
    const count = DIRS.flatMap((d) => sources(join(ROOT, d))).reduce((n, f) => n + [...readFileSync(f, 'utf8').matchAll(CALL)].length, 0);
    expect(count).toBeGreaterThan(12);
  });

  it('every RoomDocumentSchema.parse is followed by effectiveRoom or annotated // raw-room: <reason>', () => {
    const offenders = DIRS.flatMap((d) => sources(join(ROOT, d))).flatMap((file) => offendersOf(readFileSync(file, 'utf8')).map((line) => `${relative(ROOT, file)}:${line}`));
    expect(offenders).toEqual([]);
  });
});
