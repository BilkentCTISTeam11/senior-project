import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ABO_DATASET_BUILDERS } from './display-only';

/**
 * GENEL-16: Amazon Berkeley Objects (ABO) is CC BY 4.0 (docs/legal/abo-display-only.md, section 1). This test fails when a current
 * file calls it non-commercial again. Task documents are history and are not read.
 */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SCANNED = [
  'apps',
  'packages',
  'infra',
  'scripts',
  'seed',
  'docs/legal',
  'docs/strategy',
  'docs/ops',
  ':(glob)*.md',
];
const TEXT_FILE = /\.(ts|tsx|js|cjs|mjs|json|md|html|css|sql|sh|yml|yaml|py|prisma|txt)$/;

/** Files that may name both, with the reason. */
const ALLOWED: Record<string, string> = {
  'docs/legal/abo-display-only.md': 'tells the history of the licence',
  'packages/catalog-manifest/src/display-only.ts': 'tells the history of the licence',
  'packages/catalog-manifest/src/abo-licence.guard.test.ts': 'this test',
  'apps/worker/test/room-match.db-check.ts':
    'a refused example: an ABO photo recorded with a foreign licence',
};

const ABO = /\babo\b|amazon berkeley|açık katalog/i;
const NON_COMMERCIAL = /\bby[-\s]nc\b|non-?commercial|ticari olmayan/i;

/** Lines that call ABO non-commercial; a sentence may wrap, so the lines next to it count too. */
function nonCommercialAbo(text: string): number[] {
  const lines = text.split('\n');
  return lines.flatMap((line, i) =>
    NON_COMMERCIAL.test(line) && ABO.test(lines.slice(Math.max(0, i - 1), i + 2).join('\n'))
      ? [i + 1]
      : [],
  );
}

describe('GENEL-16: ABO is CC BY 4.0 everywhere', () => {
  it('finds the wrong wording, also over a line break, and leaves the right one alone', () => {
    expect(nonCommercialAbo('a display product (Açık Katalog / ABO, CC BY-NC)')).toEqual([1]);
    expect(nonCommercialAbo('The ABO data set\nis non-commercial.')).toEqual([2]);
    expect(nonCommercialAbo('ABO, CC BY 4.0\n\n\nUniDepthV2 is CC BY-NC')).toEqual([]);
  });

  it('no current file calls ABO non-commercial', () => {
    const files = execFileSync('git', ['ls-files', '-z', '--', ...SCANNED], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64e6,
    })
      .split('\0')
      .filter((file) => TEXT_FILE.test(file) && !(file in ALLOWED));
    expect(files.length).toBeGreaterThan(1000);
    const found = files.flatMap((file) => {
      const text = readFileSync(`${ROOT}${file}`, 'utf8');
      return NON_COMMERCIAL.test(text)
        ? nonCommercialAbo(text).map((line) => `${file}:${line}`)
        : [];
    });
    expect(found).toEqual([]);
  });

  it.each(['web', 'mobile'])(
    'the %s credits page names the builders of the dataset in both languages',
    (app) => {
      for (const locale of ['tr', 'en']) {
        const texts = JSON.parse(
          readFileSync(`${ROOT}apps/${app}/src/i18n/locales/${locale}.json`, 'utf8'),
        ) as {
          credits: { aboBuilders: string };
        };
        for (const name of ABO_DATASET_BUILDERS) expect(texts.credits.aboBuilders).toContain(name);
      }
    },
  );
});
