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

  it('current is the newest version; v1 is a draft with placeholders and no personal data', () => {
    expect(getCurrentLegalDocument('PRIVACY', 'tr')?.version).toBe(
      listLegalVersions('PRIVACY', 'tr')[0]?.version,
    );
    const doc = getLegalDocument('PRIVACY', 1, 'tr');
    expect(doc?.draft).toBe(true);
    expect(doc?.effectiveAt).toBeNull();
    expect(doc?.markdown).toContain('[VERİ SORUMLUSU AD SOYAD]');
    expect(doc?.markdown).toContain('[ADRES]');
    expect(doc?.markdown).toContain('[E-POSTA]');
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
