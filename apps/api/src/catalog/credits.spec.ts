import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { publicContactPrefs } from './contact-prefs';
import {
  creditLine,
  licenceName,
  safeHttpUrl,
  toImageCredit,
  toModelCredit,
  type ModelCreditRow,
} from './credits';

const base: ModelCreditRow = {
  source: 'abo',
  licence_id: 'CC-BY-4.0',
  licence_url: 'https://creativecommons.org/licenses/by/4.0/',
  author: 'Amazon.com',
  changes: 'origin translation; optimisation',
  source_url: 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html',
  generator_name: null,
  generator_terms_url: null,
  photo_author: null,
  photo_licence_id: null,
  photo_source_url: null,
  photo_changes: null,
};

describe('credit helpers (CV2-05g)', () => {
  it('names the recorded licences and falls back to the id', () => {
    expect(licenceName('CC-BY-4.0')).toBe('CC BY 4.0');
    expect(licenceName('CC0-1.0')).toBe('CC0 1.0');
    expect(licenceName('LicenseRef-Meta-SAM')).toBe('SAM License (Meta)');
    expect(licenceName('Custom-1')).toBe('Custom-1');
  });

  it('lets only absolute http(s) URLs out', () => {
    expect(safeHttpUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('data:text/html,x')).toBeNull();
    expect(safeHttpUrl('/relative')).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
    expect(safeHttpUrl(42)).toBeNull();
  });

  it('builds an ABO model credit without generator or photo', () => {
    const credit = toModelCredit(base, []);
    expect(credit).toMatchObject({
      source: 'abo',
      licenceName: 'CC BY 4.0',
      author: 'Amazon.com',
      generator: null,
      photo: null,
      images: [],
    });
  });

  it('builds a SAM credit with generator terms and the credited source photo, never a private field', () => {
    const credit = toModelCredit(
      {
        ...base,
        source: 'renoda-sam3d',
        licence_id: 'LicenseRef-Meta-SAM',
        licence_url: 'https://github.com/facebookresearch/sam-3d-objects/blob/main/LICENSE',
        generator_name: 'fal-ai/sam-3/3d-objects',
        generator_terms_url: 'https://fal.ai/legal/terms-of-service',
        photo_author: 'Vivilia .com',
        photo_licence_id: 'CC-BY-2.0',
        photo_source_url: 'https://open-images-dataset.s3.amazonaws.com/test/77525ddb3b77cc02.jpg',
        photo_changes: 'brand logos painted out of the model input',
      },
      [],
    );
    expect(credit?.generator).toEqual({
      name: 'fal-ai/sam-3/3d-objects',
      termsUrl: 'https://fal.ai/legal/terms-of-service',
    });
    expect(credit?.photo).toMatchObject({
      author: 'Vivilia .com',
      licenceName: 'CC BY 2.0',
      licenceUrl: 'https://creativecommons.org/licenses/by/2.0/',
    });
    expect(Object.keys(credit!).sort()).toEqual([
      'attribution',
      'author',
      'changes',
      'generator',
      'images',
      'licenceId',
      'licenceName',
      'licenceUrl',
      'photo',
      'source',
      'sourceUrl',
    ]);
  });

  it('builds the credit line from structured fields, never from stored free text', () => {
    expect(creditLine({ author: 'Amazon.com', generatorName: null })).toBe('Amazon.com');
    expect(creditLine({ author: 'Renoda', generatorName: 'fal-ai/sam-3/3d-objects' })).toBe(
      'Generated with fal-ai/sam-3/3d-objects; source photos credited per product',
    );
    expect(
      creditLine({
        author: 'Renoda',
        generatorName: 'fal-ai/sam-3/3d-objects',
        photoAuthor: 'Vivilia .com',
        photoLicenceName: 'CC BY 2.0',
      }),
    ).toBe('Generated with fal-ai/sam-3/3d-objects from a photo by Vivilia .com (CC BY 2.0)');
    const sam = toModelCredit(
      {
        ...base,
        source: 'renoda-sam3d',
        generator_name: 'fal-ai/sam-3/3d-objects',
        photo_author: 'Vivilia .com',
        photo_licence_id: 'CC-BY-2.0',
      },
      [],
    );
    expect(sam?.attribution).not.toMatch(/photoProvenance/);
    expect(sam?.attribution).toContain('Vivilia .com');
  });

  it('drops an unsafe stored URL and an unknown source', () => {
    expect(
      toModelCredit({ ...base, licence_url: 'javascript:x', source_url: 'ftp://x' }, []),
    ).toMatchObject({ licenceUrl: null, sourceUrl: null });
    expect(toModelCredit({ ...base, source: 'other' }, [])).toBeNull();
    expect(
      toImageCredit({
        role: 'catalogue_photo',
        licence_id: 'CC-BY-4.0',
        licence_url: null,
        author: 'A',
        source_url: 'javascript:1',
        changes: 'unmodified',
      }),
    ).toMatchObject({
      licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
      sourceUrl: null,
    });
  });

  it('never selects private provenance columns in the public SQL (contract)', () => {
    const source = readFileSync(resolve(__dirname, 'credits.service.ts'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    for (const forbidden of [
      'private_name',
      'record_sha256',
      'derivation',
      'scale_evidence',
      'appearance',
      'receipt',
      'sm.*',
      'si.*',
      'sm.attribution',
      'sha256',
      'object_key',
    ]) {
      expect(source, forbidden).not.toContain(forbidden);
    }
    // No wildcard column lists of any kind.
    expect(source).not.toMatch(/\w\.\*|select\s+\*|,\s*\*\s/i);
  });
});

describe('public contact prefs (F15)', () => {
  it('defaults every option on and hides only on an explicit false', () => {
    expect(publicContactPrefs(null)).toEqual({ inquiry: true, directions: true, website: true });
    expect(publicContactPrefs({})).toEqual({ inquiry: true, directions: true, website: true });
    expect(publicContactPrefs({ inquiry: false })).toEqual({
      inquiry: false,
      directions: true,
      website: true,
    });
    expect(publicContactPrefs({ inquiry: 'no', website: 0 })).toEqual({
      inquiry: true,
      directions: true,
      website: true,
    });
    expect(publicContactPrefs([false])).toEqual({ inquiry: true, directions: true, website: true });
  });
});
