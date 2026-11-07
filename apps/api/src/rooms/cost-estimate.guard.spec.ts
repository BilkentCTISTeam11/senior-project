import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * CV3-05a5a (spec §5.3, §6, review M5): the reference-price estimate is opt-in (`summarizeCost(..., { estimate: card })`)
 * and the API never opts in: save and read responses, public shares and inquiry snapshots carry no `estimate`. A source
 * pin until 05a5d adds the payload-level tests (share, inquiry, save DTO).
 */
const SRC = join(__dirname, '..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.ts$/.test(name) && !/\.(spec|test|e2e)\.ts$/.test(name) && !path.includes('__fixtures__') ? [path] : [];
  });

describe('API cost summaries stay estimate-free', () => {
  const callers = files(SRC).filter((f) => readFileSync(f, 'utf8').includes('summarizeCost('));

  it('finds the known call sites (designs, inquiry messages, AI budget)', () => {
    expect(callers.map((f) => f.slice(SRC.length + 1)).sort()).toEqual(['ai/propose/budget.ts', 'messaging/messaging.service.ts', 'rooms/designs.service.ts']);
  });

  it('no API source passes a rate card or reads an estimate', () => {
    for (const file of files(SRC)) {
      const text = readFileSync(file, 'utf8');
      // The reference card is legitimate in the config-line option checks (05a5a); it must not meet a cost summary.
      const summarises = text.includes('summarizeCost(');
      expect([file, /referencePrice\(|summarizeCost\([^;]*\bestimate\b/.test(text) || (summarises && /RENODA_REFERENCE_CARD|RateCardV1/.test(text))]).toEqual([file, false]);
    }
  });
});
