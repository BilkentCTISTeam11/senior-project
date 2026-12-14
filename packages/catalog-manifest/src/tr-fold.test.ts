import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { slugBase, trFold } from './tr-fold';

const file = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

describe('CV2-17 trFold / slugBase', () => {
  it.each([
    ['Altıgen Mozaik – Beyaz', 'altigen-mozaik-beyaz'],
    ['Ahşap Parke Balıksırtı – Açık Budaklı', 'ahsap-parke-baliksirti-acik-budakli'],
    ['İç Cephe Boyası', 'ic-cephe-boyasi'],
    ['IŞIK', 'isik'],
    ['ı İ I i', 'i-i-i-i'],
    ['ÇĞİÖŞÜ', 'cgiosu'],
    ['çğıöşü', 'cgiosu'],
    ['Kâse Îmaj Ûmit', 'kase-imaj-umit'],
    ['Café Crème', 'cafe-creme'],
    ['i\u0307stanbul', 'istanbul'], // decomposed dotted i
    ['I\u0307', 'i'], // decomposed İ
    ['İnci Yapı', 'inci-yapi'],
    ['Çalışma Odası', 'calisma-odasi'],
    ['Işıklı Şömine', 'isikli-somine'],
    ['ÇĞIİÖŞÜ', 'cgiiosu'],
    ['çğıiöşü', 'cgiiosu'],
  ])('%s → %s', (input, out) => {
    expect(slugBase(input, 80)).toBe(out);
  });

  it('NFC and NFD of the same name give the same slug', () => {
    for (const name of [
      'İç Cephe Boyası – Kar Beyazı',
      'Şömine Önü Halı',
      'Kâse',
      'Çiğdem Ölçü Ünite',
    ]) {
      expect(slugBase(name.normalize('NFD'), 80)).toBe(slugBase(name.normalize('NFC'), 80));
    }
  });

  it('repeats the ı replace after normalize and never leaves a combining mark', () => {
    expect(trFold('ı\u0301')).toBe('i'); // ı + combining acute: mark stripped, ı folded
    expect(trFold('İ')).toBe('i');
    expect(trFold('i\u0307')).toBe('i');
    expect(/\p{M}/u.test(trFold('Ş̧ç̈ğ̆'))).toBe(false);
  });

  it('documents the limit: ø æ ß ł (no NFKD decomposition) still become separators', () => {
    expect(slugBase('Øresund', 80)).toBe('resund');
    expect(slugBase('Straße', 80)).toBe('stra-e');
    expect(slugBase('Łódź', 80)).toBe('odz');
    expect(slugBase('Æble', 80)).toBe('ble');
  });

  it('trims, cuts at max without a trailing dash, and returns empty when nothing is left', () => {
    expect(slugBase('!!!', 60)).toBe('');
    expect(slugBase('  --Ahşap--  ', 60)).toBe('ahsap');
    const long = 'Ahşap '.repeat(30);
    for (const max of [10, 11, 12, 60, 70, 80]) {
      const out = slugBase(long, max);
      expect(out.length).toBeLessThanOrEqual(max);
      expect(out.endsWith('-')).toBe(false);
      expect(out).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });

  it('is locale-free (no toLocaleLowerCase): I folds to i, not ı', () => {
    expect(trFold('I')).toBe('i');
    expect(file('src/tr-fold.ts')).not.toMatch(/toLocale(Lower|Upper)Case/);
  });

  it('has zero imports and its own subpath + tsup entry', () => {
    expect(file('src/tr-fold.ts')).not.toMatch(/^import /m);
    const pkg = JSON.parse(file('package.json'));
    expect(pkg.exports['./tr-fold']).toMatchObject({
      import: './dist/tr-fold.js',
      require: './dist/tr-fold.cjs',
      types: './dist/tr-fold.d.ts',
    });
    expect(file('tsup.config.ts')).toContain("'src/tr-fold.ts'");
  });

  it('no toLocale*Case call without a locale in apps/*/src or packages/*/src (the lint rule, as a grep)', () => {
    const repo = new URL('../../../', import.meta.url).pathname;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (['node_modules', 'dist', 'generated', 'build', 'coverage'].includes(name)) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (
          /\.(ts|tsx|js|mjs|cjs)$/.test(name) &&
          /toLocale(Lower|Upper)Case\(\)/.test(readFileSync(path, 'utf8'))
        )
          offenders.push(path.slice(repo.length));
      }
    };
    for (const top of ['apps', 'packages'])
      for (const pkg of readdirSync(join(repo, top))) {
        const src = join(repo, top, pkg, 'src');
        try {
          if (statSync(src).isDirectory()) walk(src);
        } catch {
          // no src directory
        }
      }
    expect(offenders).toEqual([]);
  });
});
