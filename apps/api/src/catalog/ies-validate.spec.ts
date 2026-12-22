import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_IES_BYTES, sanitiseIesFilename, validateIesFile, validateIesMetadata } from './ies-validate';

const IES_DIR = resolve(__dirname, '../../prisma/seed/ies');
const manifest = JSON.parse(readFileSync(resolve(IES_DIR, 'profiles.json'), 'utf8')) as {
  profiles: { id: string; file: string }[];
};

const MINIMAL_VALID_IES = [
  'IESNA:LM-63-2002',
  '[TEST] unit',
  'TILT=NONE',
  '1 500 1 3 1 1 2 0 0 0',
  '1.0 1.0 10',
  '0 45 90',
  '0',
  '100 50 0',
].join('\n');

const TILT_INCLUDE_IES = [
  'IESNA:LM-63-2002',
  'TILT=INCLUDE',
  '1',
  '2',
  '0 90',
  '1.0 0.8',
  '1 500 1 3 1 1 2 0 0 0',
  '1.0 1.0 10',
  '0 45 90',
  '0',
  '100 50 0',
].join('\n');

describe('S7-02 validateIesFile (LM-63)', () => {
  it('accepts all 24 Renoda-generated profiles', () => {
    expect(manifest.profiles).toHaveLength(24);
    for (const p of manifest.profiles) {
      const buf = readFileSync(resolve(IES_DIR, p.file));
      const res = validateIesFile(buf);
      expect(res.sha256, p.id).toMatch(/^[0-9a-f]{64}$/);
      expect(res.nVertical, p.id).toBeGreaterThanOrEqual(2);
      expect(res.nHorizontal, p.id).toBeGreaterThanOrEqual(1);
    }
  });

  it('accepts TILT=INCLUDE with valid tilt records', () => {
    const res = validateIesFile(Buffer.from(TILT_INCLUDE_IES, 'utf8'));
    expect(res.nVertical).toBe(3);
    expect(res.nHorizontal).toBe(1);
  });

  it('rejects external TILT=<filename>', () => {
    const external = MINIMAL_VALID_IES.replace('TILT=NONE', 'TILT=external.dat');
    expect(() => validateIesFile(Buffer.from(external, 'utf8'))).toThrow(/External TILT/);
  });

  it('rejects truncated files missing the 3 lamp factor numbers', () => {
    const truncated = [
      'IESNA:LM-63-2002',
      'TILT=NONE',
      '1 500 1 3 1 1 2 0 0 0',
      // Missing '1.0 1.0 10'
      '0 45 90',
      '0',
      '100 50 0',
    ].join('\n');
    expect(() => validateIesFile(Buffer.from(truncated, 'utf8'))).toThrow(/truncated|out of/);
  });

  it('rejects non-integer or oversized nVertical / nHorizontal', () => {
    const oversized = MINIMAL_VALID_IES.replace('1 500 1 3 1 1 2 0 0 0', '1 500 1 1000 1 1 2 0 0 0');
    expect(() => validateIesFile(Buffer.from(oversized, 'utf8'))).toThrow(/Vertical angle count/);

    const nonInt = MINIMAL_VALID_IES.replace('1 500 1 3 1 1 2 0 0 0', '1 500 1 3 1.5 1 2 0 0 0');
    expect(() => validateIesFile(Buffer.from(nonInt, 'utf8'))).toThrow(/Horizontal angle count/);
  });

  it('rejects empty, oversized (> 512 KB), binary/NUL, HTML, and negative candelas', () => {
    expect(() => validateIesFile(undefined)).toThrow();
    expect(() => validateIesFile(Buffer.alloc(0))).toThrow();
    expect(() => validateIesFile(Buffer.alloc(MAX_IES_BYTES + 1, 0x20))).toThrow(/byte limit/);
    expect(() => validateIesFile(Buffer.from('TILT=NONE\0binary', 'utf8'))).toThrow(/binary/);
    expect(() => validateIesFile(Buffer.from('<html>not ies</html>', 'utf8'))).toThrow(/TILT=/);
    const negCandela = MINIMAL_VALID_IES.replace('100 50 0', '100 -5 0');
    expect(() => validateIesFile(Buffer.from(negCandela, 'utf8'))).toThrow(/non-negative/);
  });
});

describe('S7-02 validateIesMetadata & sanitiseIesFilename', () => {
  it('accepts http/https sourceUrl and non-empty licenceTerms', () => {
    expect(
      validateIesMetadata({ sourceUrl: ' https://vendor.example/ies/lamp.ies ', licenceTerms: ' CC-BY-4.0 ' }),
    ).toEqual({
      sourceUrl: 'https://vendor.example/ies/lamp.ies',
      licenceTerms: 'CC-BY-4.0',
    });
  });

  it('rejects javascript:, data:, file:, malformed URLs, and missing terms', () => {
    for (const badUrl of ['javascript:alert(1)', 'data:text/plain,abc', 'file:///etc/passwd', 'not-a-url', '']) {
      expect(() => validateIesMetadata({ sourceUrl: badUrl, licenceTerms: 'OK' }), badUrl).toThrow();
    }
    expect(() => validateIesMetadata({ sourceUrl: 'https://example.com/a.ies', licenceTerms: '   ' })).toThrow();
  });

  it('sanitises filenames safely', () => {
    expect(sanitiseIesFilename('../../evil/my lamp (1).ies')).toBe('my_lamp__1_.ies');
    expect(sanitiseIesFilename('noext')).toBe('noext.ies');
  });
});
