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

  it('current is the newest version; v1 is released and names its controller', () => {
    expect(getCurrentLegalDocument('PRIVACY', 'tr')?.version).toBe(
      listLegalVersions('PRIVACY', 'tr')[0]?.version,
    );
    const doc = getLegalDocument('PRIVACY', 1, 'tr');
    expect(doc?.draft).toBe(false);
    expect(doc?.effectiveAt).toBe('2026-12-20');
    expect(doc?.markdown).toContain('Ulaş Çete');
    expect(doc?.markdown).toContain('info@renoda.app');
  });

  it('holds a released Turkish text for each of the four detector consents (M9-3b), hashed like the privacy notice', () => {
    for (const type of ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN', 'TRAINING'] as const) {
      const doc = getLegalDocument(type, 1, 'tr');
      expect(doc?.draft, type).toBe(false);
      expect(doc?.markdown.startsWith('# '), type).toBe(true);
      expect(sha(doc?.markdown ?? ''), type).toBe(doc?.sha256);
    }
    expect(getLegalDocument('TRAINING', 1, 'tr')?.markdown).toContain('silinmez ve yeniden eğitilmez');
    expect(getLegalDocument('OBJECT_PHOTOS_GEN', 1, 'tr')?.markdown).toContain('fal.ai');
  });

  it('holds the OC-08 OBJECT_CAPTURE text in tr and en: v1 and v2 drafts, v3 released', () => {
    // Version 2 (OC-10a part 2c) adds the product photos a model is built from; version 1 covers scan photos only.
    // Version 3 (OC-28 §10, way B, non-material) adds the line about photos chosen from the phone's library.
    for (const [locale, version] of (['tr', 'en'] as const).flatMap((l) => [[l, 1], [l, 2], [l, 3]] as const)) {
      const entry = LEGAL_INDEX.find((e) => e.type === 'OBJECT_CAPTURE' && e.version === version && e.locale === locale);
      // v1 and v2 keep their granted bytes (TODO lines included) and stay drafts; v3 is the released text.
      expect(entry, locale).toMatchObject(version === 3 ? { draft: false, effectiveAt: '2026-12-20' } : { draft: true, effectiveAt: null });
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

  it('holds the Turkish user agreement (App Store 1.2): age limit, community rules with reporting and blocking', () => {
    const doc = getLegalDocument('TERMS', 1, 'tr');
    expect(doc?.draft).toBe(false);
    expect(doc?.markdown.startsWith('# Kullanıcı Sözleşmesi')).toBe(true);
    expect(doc?.markdown).toContain('18 yaşını');
    expect(doc?.markdown).toContain('Topluluk Kuralları');
    // Objectionable content and how it is reported live in the community rules (Ek-1), blocking included.
    const rules = getLegalDocument('COMMUNITY', 1, 'tr')?.markdown ?? '';
    expect(rules).toContain('bildirim seçeneğini');
    expect(rules).toContain('engelleyebilir');
    expect(sha(doc?.markdown ?? '')).toBe(doc?.sha256);
  });

  it('the privacy notice names every outside service the code uses and has no placeholder left', () => {
    const md = getLegalDocument('PRIVACY', 1, 'tr')?.markdown ?? '';
    for (const name of ['Anthropic', 'Resend', 'MapTiler', 'iyzico', 'Cloudflare', 'fal.ai']) expect(md, name).toContain(name);
    expect(md).not.toMatch(/\[[^\]]*\](?!\()/);
    expect(md).toContain('standart sözleşme');
  });

  it('publishes the community rules, AI notice, licences, seller agreement and imprint, each with no placeholder', () => {
    for (const type of ['COMMUNITY', 'AI', 'LICENSES', 'SELLER', 'IMPRINT'] as const) {
      const doc = getLegalDocument(type, 1, 'tr');
      expect(doc, type).toMatchObject({ draft: false, effectiveAt: '2026-12-20' });
      expect(doc?.markdown.startsWith('# '), type).toBe(true);
      expect(doc?.markdown, type).not.toContain('TASLAK');
      expect(doc?.markdown, type).toContain('info@renoda.app');
    }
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
  const PINNED: Record<string, string> = {
    'PRIVACY:v1:tr': '209cbcf83ac8bd5e460e45876793334abb49399a5e0d9818c949d44f82f876f7',
    'DETECTOR:v1:tr': '2f82b80c4012edd88fcb39d4d03bdb48005b92f31e81b827e3ffeacc1a29ac98',
    'OBJECT_PHOTOS:v1:tr': 'bdd86a820d4ef42865f22db65dfa93c49aab31abd0466dfc56ae2fc34c811eb4',
    'OBJECT_PHOTOS_GEN:v1:tr': '2ba032d7e558f1b2ec2e7e3518d14e5a44ba8a428ebc4ad53486fbb64fbabc73',
    'TRAINING:v1:tr': '6681671d508dc84a144b7bac61cb43fd1ce063e7c2b39a8774e45ebe12dafb0a',
    'TERMS:v1:tr': '6cac1479df1ac08d175453a4a2e333215e9580d9b3cc8993854925b0315e06a6',
    'OBJECT_CAPTURE:v3:tr': 'b5ecc3ae7411ad434ad8b4d53b69ee96a81c0973ab6fcac86ab335f697eafe80',
    'OBJECT_CAPTURE:v3:en': 'a6464dc0ca85ac69c66aa87b72d8dd2f7461e9f09f032d1908f550cf68ad9147',
    'COMMUNITY:v1:tr': '352a2bae381aba2b9851e8c191e6ad52f095fad36727f04b932fbd5c20e96238',
    'AI:v1:tr': '035c0bb1ecb9114758276c5af1c2e2bcf7711f81fcd2ccae6c0d9dd2e20d68f7',
    'LICENSES:v1:tr': '7d589f43104f97dfce8fc9e444558520585329445cf7cf3f12a3ee8ca3d7265d',
    'SELLER:v1:tr': '4b416bd7a8c002f7376289ad556e96171cffaa31229d39e92d854f35fe4869ab',
    'IMPRINT:v1:tr': '82f81a75afcbc9e3b9c92c30463281f41aec507d4ac103993a3b3309be7f8e75',
  };
  it('pins the sha256 of every approved (draft: false) version', () => {
    for (const entry of LEGAL_INDEX.filter((e) => !e.draft)) {
      const key = `${entry.type}:v${entry.version}:${entry.locale}`;
      expect(PINNED[key], `${key} is approved but not pinned`).toBe(entry.sha256);
    }
  });
});
