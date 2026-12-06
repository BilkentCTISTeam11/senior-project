// S4.5 adjudication freeze: sha256 pins of the protocol, the fixtures, the witnesses and the results, plus the S4.4 original evidence (SHA256SUMS and every file it lists).
// An intended change after the first real run is an AMENDMENT (protocol.md section 9): new sha here, old results kept next to the new ones.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = new URL('.', import.meta.url).pathname;
const sha = (file: string): string => createHash('sha256').update(readFileSync(`${dir}${file}`)).digest('hex');

export const PINS: Readonly<Record<string, string>> = Object.freeze({
  'protocol.md': '5470f1b9e862f129e741568f8df549e14d1c666819791b1ddd2c5f5a81655560',
  'fixtures.json': '95b112d2abc566287105b9052b3a2c92d0715cfb21a80cec0a3721db72520823',
  'witnesses.ts': '5bcee5ea39203179da8e2ff05198c17f8a58c019707b862c7558bc2ed02addf0',
  'adjudication-results.json': 'cc80421c17069395180accb43023dab476ee4129e4d80d35e6fd7ed12dadf959',
  'synthetic.ts': 'ff17d8961aeb925db9179fc3861631db3368a7d837359a496f0fe84ed818f0d8',
  'adjudicate.ts': '35fc06949c57f3ed6f3756e5a6369ae266167e47e10f47729e6a278534fc2589',
  's44-original/SHA256SUMS': '58071cf2028477bb77f4312ccae46d65201a0c8f243a122e72d8c0f2052046b6',
});

describe('S4.5 adjudication freeze', () => {
  for (const [file, pin] of Object.entries(PINS)) it(`pins ${file}`, () => { expect(sha(file)).toBe(pin); });
  it('keeps every S4.4 original file listed in SHA256SUMS byte-identical', () => {
    const lines = readFileSync(`${dir}s44-original/SHA256SUMS`, 'utf8').split('\n').filter(Boolean);
    expect(lines.length).toBe(7);
    for (const line of lines) { const [hash, name] = line.split(/\s+/) as [string, string]; expect(sha(`s44-original/${name}`), name).toBe(hash); }
  });
  it('freezes the case list', () => {
    const f = JSON.parse(readFileSync(`${dir}fixtures.json`, 'utf8')) as { cases: { disputes: { categories: string[] }[] }[]; synthetic: unknown[] };
    const inFamily = (fam: string): number => f.cases.filter((c) => c.disputes.some((d) => d.categories.includes(fam))).length;
    expect([inFamily('i-46'), inFamily('ii-baseline30'), inFamily('iii-circ705-sample'), inFamily('iv-protectedRegions30'), inFamily('iv-protectedPoses4'), inFamily('iv-functionalFloor32')]).toEqual([46, 30, 60, 30, 4, 32]);
    expect(f.synthetic.length).toBeGreaterThanOrEqual(15);
  });
  it('keeps the /tmp artifact identical to the frozen results when present', () => {
    const tmp = '/tmp/renoda-s4-5/artifact/adjudication-results.json';
    if (existsSync(tmp)) expect(createHash('sha256').update(readFileSync(tmp)).digest('hex')).toBe(sha('adjudication-results.json'));
  });
});
