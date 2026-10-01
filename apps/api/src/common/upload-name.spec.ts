import { describe, expect, it } from 'vitest';
import { uploadFileName } from './upload-name';

const asMulterSees = (name: string) => Buffer.from(name, 'utf8').toString('latin1');

describe('uploadFileName', () => {
  it('restores UTF-8 names that were decoded as latin1', () => {
    for (const name of ['vergi_levhası.pdf', 'Şirket Ruhsatı.png', 'çalışma-saatleri.jpg']) {
      expect(asMulterSees(name)).not.toBe(name);
      expect(uploadFileName(asMulterSees(name))).toBe(name);
    }
  });

  it('leaves correct and plain names alone', () => {
    expect(uploadFileName('vergi_levhası.pdf')).toBe('vergi_levhası.pdf');
    expect(uploadFileName('document.pdf')).toBe('document.pdf');
    expect(uploadFileName('résumé.pdf')).toBe('résumé.pdf');
  });
});
