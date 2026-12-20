import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  getCurrentLegalDocument,
  getLegalDocument,
  LEGAL_INDEX,
  listLegalVersions,
  type LegalDocumentEntry,
} from './index';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('legal documents', () => {
  it('index.json sha256 matches every Markdown file', () => {
    const index = JSON.parse(
      readFileSync(resolve(root, 'index.json'), 'utf8'),
    ) as LegalDocumentEntry[];
    expect(index.length).toBeGreaterThan(0);
    for (const entry of index) {
      const file = resolve(
        root,
        'documents',
        entry.type.toLowerCase(),
        entry.locale,
        `v${entry.version}.md`,
      );
      expect(entry.sha256, `${entry.type} v${entry.version} ${entry.locale}`).toBe(
        sha(readFileSync(file, 'utf8')),
      );
    }
  });

  it('the embedded bodies and index are up to date (generate --check)', () => {
    expect(() =>
      execFileSync('node', ['scripts/generate.mjs', '--check'], { cwd: root, stdio: 'pipe' }),
    ).not.toThrow();
  });

  it('loads a version and the embedded text hashes to the indexed sha256', () => {
    const doc = getLegalDocument('PRIVACY', 1, 'tr');
    expect(doc?.markdown).toContain('KVKK Aydınlatma Metni');
    expect(sha(doc?.markdown ?? '')).toBe(doc?.sha256);
  });

  it('returns null for an unknown version or locale', () => {
    expect(getLegalDocument('PRIVACY', 99, 'tr')).toBeNull();
    expect(getLegalDocument('PRIVACY', 1, 'xx')).toBeNull();
    expect(getCurrentLegalDocument('PRIVACY', 'xx')).toBeNull();
  });

  it('current is the newest version; v1 is a draft naming its controller', () => {
    expect(getCurrentLegalDocument('PRIVACY', 'tr')?.version).toBe(
      listLegalVersions('PRIVACY', 'tr')[0]?.version,
    );
    const doc = getLegalDocument('PRIVACY', 1, 'tr');
    expect(doc?.draft).toBe(true);
    expect(doc?.effectiveAt).toBeNull();
    expect(doc?.markdown).toContain('Ulaş Çete');
    expect(doc?.markdown).toContain('info@renoda.app');
  });

  it('holds a draft Turkish text for each of the four detector consents (M9-3b), hashed like the privacy notice', () => {
    for (const type of ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN', 'TRAINING'] as const) {
      const doc = getLegalDocument(type, 1, 'tr');
      expect(doc?.draft, type).toBe(true);
      expect(doc?.markdown.startsWith('# '), type).toBe(true);
      expect(sha(doc?.markdown ?? ''), type).toBe(doc?.sha256);
    }
    expect(getLegalDocument('TRAINING', 1, 'tr')?.markdown).toContain('silinmez ve yeniden eğitilmez');
    expect(getLegalDocument('OBJECT_PHOTOS_GEN', 1, 'tr')?.markdown).toContain('fal.ai');
  });

  it('holds the OC-08 OBJECT_CAPTURE text in tr and en: drafts without an effective date, with the provider placeholder open', () => {
    // Version 2 (OC-10a part 2c) adds the product photos a model is built from; version 1 covers scan photos only.
    // Version 3 (OC-28 §10, way B, non-material) adds the line about photos chosen from the phone's library.
    for (const [locale, version] of (['tr', 'en'] as const).flatMap((l) => [[l, 1], [l, 2], [l, 3]] as const)) {
      const entry = LEGAL_INDEX.find((e) => e.type === 'OBJECT_CAPTURE' && e.version === version && e.locale === locale);
      expect(entry, locale).toMatchObject({ draft: true, effectiveAt: null });
      expect(getCurrentLegalDocument('OBJECT_CAPTURE', locale)?.version, locale).toBe(3);
      const doc = getLegalDocument('OBJECT_CAPTURE', version, locale);
      expect(doc?.markdown.startsWith('# '), locale).toBe(true);
      expect(sha(doc?.markdown ?? ''), locale).toBe(entry?.sha256);
      // Version 1 still has the provider placeholder open; version 2 states Anthropic's retention from its terms.
      // Versions 1 and 2 keep their granted bytes (TODO lines included); version 3 states Anthropic's retention.
      if (version < 3) expect(doc?.markdown, locale).toMatch(/^- TODO\(owner, lawyer\): /m);
      else expect(doc?.markdown, locale).not.toMatch(/TODO\(/);
      expect(doc?.markdown, locale).toContain('Claude');
      expect(doc?.markdown, locale).toContain('30');
      expect(doc?.markdown, locale).not.toContain('\u2014'); // no em dash
    }
    expect(listLegalVersions('OBJECT_CAPTURE', 'tr').map((e) => e.version).sort()).toEqual([1, 2, 3]);
    // Version 2 says what version 1 does not: models built from product photos, and pieces of photos in a published model.
    for (const locale of ['tr', 'en'] as const) {
      const v2 = getLegalDocument('OBJECT_CAPTURE', 2, locale)?.markdown ?? '';
      expect(v2.match(/^- TODO\(owner, lawyer\): /gm), locale).toHaveLength(2);
      expect(getLegalDocument('OBJECT_CAPTURE', 1, locale)?.markdown, locale).not.toBe(v2);
      // Version 3 is version 2 plus the library line, with the Anthropic TODO filled and the owner's note removed.
      const v3 = getLegalDocument('OBJECT_CAPTURE', 3, locale)?.markdown ?? '';
      expect(v3, locale).not.toMatch(/TODO\(/);
      const v2Kept = v2.split('\n').filter((line) => !line.startsWith('- TODO('));
      const added = v3.split('\n').filter((line) => !v2Kept.includes(line));
      expect(added, locale).toHaveLength(2);
      expect(added[0], locale).toMatch(locale === 'tr' ? /^- \*\*Galeriden seçtiğin fotoğraflar:\*\* .*gönderilmeden önce silinir\.$/ : /^- \*\*Photos you choose from your library:\*\* .*is removed before it is sent\.$/);
      expect(added[1], locale).toMatch(/Anthropic/);
      expect(v3.split('\n').filter((line) => !added.includes(line)).join('\n'), locale).toBe(v2Kept.join('\n'));
    }
  });

  it('holds the Turkish terms of use (App Store 1.2): zero tolerance, report and block, an age limit', () => {
    const doc = getLegalDocument('TERMS', 1, 'tr');
    expect(doc?.draft).toBe(true);
    expect(doc?.markdown.startsWith('# Kullanım Koşulları')).toBe(true);
    expect(doc?.markdown).toContain('sıfır tolerans');
    expect(doc?.markdown).toContain('Şikayet');
    expect(doc?.markdown).toContain('18 yaşını');
    expect(sha(doc?.markdown ?? '')).toBe(doc?.sha256);
  });

  it('the privacy notice names every outside service the code uses and has no placeholder left', () => {
    const md = getLegalDocument('PRIVACY', 1, 'tr')?.markdown ?? '';
    for (const name of ['Anthropic', 'Resend', 'MapTiler', 'iyzico', 'Cloudflare', 'fal.ai']) expect(md, name).toContain(name);
    expect(md).not.toMatch(/\[[^\]]*\](?!\()/);
    expect(md).toContain('standart sözleşme');
  });

  // A placeholder left for the owner or the lawyer must never reach a released text: flipping `draft` alone is not enough.
  it('has no TODO line and no [placeholder] in any approved (draft: false) text', () => {
    for (const entry of LEGAL_INDEX.filter((e) => !e.draft)) {
      const doc = getLegalDocument(entry.type, entry.version, entry.locale);
      const key = `${entry.type}:v${entry.version}:${entry.locale}`;
      expect(doc?.markdown, key).not.toMatch(/TODO\(/);
      expect(doc?.markdown, key).not.toMatch(/\[[^\]]*\](?!\()/);
    }
  });

  // Once a version is approved (draft: false) its text is frozen. Add its sha256 here when it goes live; any later
  // edit then fails this test and must become a new version instead.
  const PINNED: Record<string, string> = {};
  it('pins the sha256 of every approved (draft: false) version', () => {
    for (const entry of LEGAL_INDEX.filter((e) => !e.draft)) {
      const key = `${entry.type}:v${entry.version}:${entry.locale}`;
      expect(PINNED[key], `${key} is approved but not pinned`).toBe(entry.sha256);
    }
  });
});
