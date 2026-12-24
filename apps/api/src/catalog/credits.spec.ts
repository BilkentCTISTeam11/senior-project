import { ABO_ATTRIBUTION, ABO_PHOTO_CHANGES } from '@keyif/catalog-manifest/display-only';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { publicContactPrefs } from './contact-prefs';
import {
  creditLine,
  licenceName,
  safeHttpUrl,
  TEXTURE_CREDIT_SOURCES,
  toImageCredit,
  toModelCredit,
  toTextureCredit,
  toTextureCreditGroup,
  type ModelCreditRow,
  type TextureCreditRow,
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

  it('shows the one fixed ABO attribution line on an ABO model credit', () => {
    expect(toModelCredit(base, [])?.attribution).toBe(ABO_ATTRIBUTION);
    expect(toModelCredit({ ...base, source: 'renoda-fixture' }, [])?.attribution).toBe('Amazon.com');
  });

  it('GENEL-16: a seed photo recorded as "unmodified" is credited as changed, unless it is the official file; other notes stay', () => {
    const image = (changes: string, id: string) =>
      toImageCredit({
        role: 'catalogue_photo',
        licence_id: 'CC-BY-4.0',
        licence_url: null,
        author: 'Amazon.com',
        source_url: `https://amazon-berkeley-objects.s3.amazonaws.com/images/original/${id}.jpg`,
        changes,
      });
    // Smaller than the source, and the same bytes as the source (2560 px).
    const [resized, same] = ['16/16ecbbcc', '65/65401ce8'];
    const abo = toModelCredit(base, [
      image('unmodified', resized),
      image('unmodified', same),
      image('texture re-encoding', resized),
    ]);
    expect(abo?.images.map((i) => i.changes)).toEqual([
      ABO_PHOTO_CHANGES,
      'unmodified',
      'texture re-encoding',
    ]);
    const other = toModelCredit({ ...base, source: 'renoda-fixture' }, [image('unmodified', resized)]);
    expect(other?.images[0]?.changes).toBe('unmodified');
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
      'st.*',
      'st.product_image_id',
      'st.asset_id',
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

describe('texture credits (CV2-16b1a)', () => {
  const texture: TextureCreditRow = {
    source: 'ambientcg',
    slot: 'normal',
    licence_id: 'CC0-1.0',
    licence_url: 'https://docs.ambientcg.com/license/',
    author: 'ambientCG',
    source_url: 'https://ambientcg.com/view?id=PaintedPlaster017',
    changes: 'resized to 1024 px',
  };

  it('mirrors the credited rows of sources-cv216.json exactly', () => {
    const file = JSON.parse(
      readFileSync(
        resolve(__dirname, '../../../../packages/catalog-manifest/data/sources-cv216.json'),
        'utf8',
      ),
    ) as { sources: { id: string; attribution: string; licenceId: string; termsUrl: string }[] };
    for (const [id, entry] of Object.entries(TEXTURE_CREDIT_SOURCES)) {
      const row = file.sources.find((s) => s.id === id);
      expect(row, id).toBeDefined();
      expect(entry).toEqual({
        attribution: row!.attribution,
        licenceId: row!.licenceId,
        termsUrl: row!.termsUrl,
      });
    }
    expect(Object.keys(TEXTURE_CREDIT_SOURCES)).toEqual(['ambientcg', 'polyhaven']);
  });

  it('credits an ambientCG row with the fixed attribution and safe URLs', () => {
    expect(toTextureCredit(texture)).toEqual({
      source: 'ambientcg',
      slot: 'normal',
      licenceId: 'CC0-1.0',
      licenceName: 'CC0 1.0',
      licenceUrl: 'https://docs.ambientcg.com/license/',
      author: 'ambientCG',
      attribution: 'ambientCG (ambientcg.com) — CC0-1.0',
      sourceUrl: 'https://ambientcg.com/view?id=PaintedPlaster017',
      changes: 'resized to 1024 px',
    });
    const unsafe = toTextureCredit({
      ...texture,
      licence_url: 'javascript:x',
      source_url: 'data:x',
    });
    expect(unsafe).toMatchObject({
      licenceUrl: 'https://docs.ambientcg.com/license/',
      sourceUrl: null,
    });
  });

  it('credits a Poly Haven row (16b1b): the stored author names the artist, the attribution the site', () => {
    const polyhaven: TextureCreditRow = {
      source: 'polyhaven',
      slot: 'color',
      licence_id: 'CC0-1.0',
      licence_url: 'https://polyhaven.com/license',
      author: 'Rob Tuytel / Poly Haven',
      source_url: 'https://polyhaven.com/a/wood_floor_deck',
      changes: 'resized to 1024 px, AO baked into colour, WebP',
    };
    const credit = toTextureCredit(polyhaven);
    expect(credit).toEqual({
      source: 'polyhaven',
      slot: 'color',
      licenceId: 'CC0-1.0',
      licenceName: 'CC0 1.0',
      licenceUrl: 'https://polyhaven.com/license',
      author: 'Rob Tuytel / Poly Haven',
      attribution: 'Poly Haven (polyhaven.com) — CC0-1.0',
      sourceUrl: 'https://polyhaven.com/a/wood_floor_deck',
      changes: 'resized to 1024 px, AO baked into colour, WebP',
    });
    expect(credit!.author).toContain('Rob Tuytel');
    expect(credit!.attribution).toContain('polyhaven.com');
    expect(toTextureCredit({ ...polyhaven, licence_url: null })?.licenceUrl).toBe(
      'https://polyhaven.com/license',
    );
    expect(toTextureCredit({ ...polyhaven, licence_id: 'CC-BY-4.0' })).toBeNull();
    expect(
      toTextureCreditGroup({ source: 'polyhaven', licence_id: 'CC0-1.0', product_count: 4n }),
    ).toEqual({
      source: 'polyhaven',
      licenceId: 'CC0-1.0',
      licenceName: 'CC0 1.0',
      licenceUrl: 'https://polyhaven.com/license',
      attribution: 'Poly Haven (polyhaven.com) — CC0-1.0',
      productCount: 4,
    });
  });

  it('never credits Renoda rows, unknown sources or an unexpected licence', () => {
    for (const source of ['renoda-paint', 'renoda-blender', 'abo', 'nope'])
      expect(toTextureCredit({ ...texture, source }), source).toBeNull();
    expect(toTextureCredit({ ...texture, licence_id: 'CC-BY-4.0' })).toBeNull();
    expect(
      toTextureCreditGroup({
        source: 'renoda-paint',
        licence_id: 'LicenseRef-Renoda',
        product_count: 3n,
      }),
    ).toBeNull();
  });

  it('summarises a texture group with the whitelist text and a numeric count', () => {
    expect(
      toTextureCreditGroup({ source: 'ambientcg', licence_id: 'CC0-1.0', product_count: 60n }),
    ).toEqual({
      source: 'ambientcg',
      licenceId: 'CC0-1.0',
      licenceName: 'CC0 1.0',
      licenceUrl: 'https://docs.ambientcg.com/license/',
      attribution: 'ambientCG (ambientcg.com) — CC0-1.0',
      productCount: 60,
    });
    expect(
      toTextureCreditGroup({ source: 'ambientcg', licence_id: 'CC-BY-4.0', product_count: 1n }),
    ).toBeNull();
  });
});
