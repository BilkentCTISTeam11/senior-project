import { ABO_ATTRIBUTION, ABO_PHOTO_CHANGES } from '@keyif/catalog-manifest/display-only';

/**
 * CV2-05g: pure helpers for the public attribution surface. Provenance rows (`catalog_source_*`) hold the licence
 * block verbatim as JSON; everything below reads a fixed whitelist of fields out of it, validates types and URL
 * schemes, and never forwards the rest (appearance attestation, receipts, hashes, `private_name`, derivation).
 */

const LICENCE_NAMES: Record<string, string> = {
  'CC0-1.0': 'CC0 1.0',
  'CC-BY-2.0': 'CC BY 2.0',
  'CC-BY-4.0': 'CC BY 4.0',
  'LicenseRef-Meta-SAM': 'SAM License (Meta)',
};

const LICENCE_URLS: Record<string, string> = {
  'CC0-1.0': 'https://creativecommons.org/publicdomain/zero/1.0/',
  'CC-BY-2.0': 'https://creativecommons.org/licenses/by/2.0/',
  'CC-BY-4.0': 'https://creativecommons.org/licenses/by/4.0/',
};

export const CREDIT_SOURCES = ['abo', 'renoda-fixture', 'renoda-sam3d'] as const;
export type CreditSource = (typeof CREDIT_SOURCES)[number];

export const isCreditSource = (value: unknown): value is CreditSource =>
  typeof value === 'string' && (CREDIT_SOURCES as readonly string[]).includes(value);

/** Human-readable licence label; an unknown id is shown as recorded. */
export const licenceName = (id: string): string => LICENCE_NAMES[id] ?? id;

/** Only absolute http(s) URLs leave the API: a stored `javascript:` or `data:` value must never become a link. */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const maybeText = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null;

export interface ModelCreditRow {
  source: string;
  licence_id: string;
  licence_url: string;
  author: string;
  changes: string;
  source_url: string | null;
  generator_name: string | null;
  generator_terms_url: string | null;
  photo_author: string | null;
  photo_licence_id: string | null;
  photo_source_url: string | null;
  photo_changes: string | null;
}

export interface ImageCreditRow {
  role: string;
  licence_id: string | null;
  licence_url: string | null;
  author: string;
  source_url: string;
  changes: string;
}

export interface ImageCredit {
  role: string;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  author: string;
  attribution: string;
  sourceUrl: string | null;
  changes: string;
}

export interface PhotoCredit {
  author: string;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  sourceUrl: string | null;
  changes: string;
}

export interface ModelCredit {
  source: CreditSource;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  author: string;
  attribution: string;
  changes: string;
  sourceUrl: string | null;
  generator: { name: string; termsUrl: string | null } | null;
  /** SAM models: the CC-BY source photograph the model was generated from (credited, never published). */
  photo: PhotoCredit | null;
  images: ImageCredit[];
}

/**
 * The public credit line is built from structured fields, never echoed from the stored free-text `attribution`
 * (which is seed metadata and may name internal fields). A generated model names its generator and, when known,
 * the credited source photograph.
 */
export function creditLine(input: {
  author: string;
  generatorName: string | null;
  photoAuthor?: string | null;
  photoLicenceName?: string | null;
}): string {
  if (!input.generatorName) return input.author;
  const base = `Generated with ${input.generatorName}`;
  const photoAuthor = maybeText(input.photoAuthor);
  if (!photoAuthor && !input.photoLicenceName) return `${base}; source photos credited per product`;
  const photo = [
    photoAuthor && `by ${photoAuthor}`,
    input.photoLicenceName && `(${input.photoLicenceName})`,
  ]
    .filter(Boolean)
    .join(' ');
  return `${base} from a photo ${photo}`;
}

export function toPhotoCredit(
  row: Pick<
    ModelCreditRow,
    'photo_author' | 'photo_licence_id' | 'photo_source_url' | 'photo_changes'
  >,
): PhotoCredit | null {
  const licenceId = maybeText(row.photo_licence_id);
  if (!licenceId) return null;
  return {
    author: text(row.photo_author),
    licenceId,
    licenceName: licenceName(licenceId),
    licenceUrl: safeHttpUrl(LICENCE_URLS[licenceId]),
    sourceUrl: safeHttpUrl(row.photo_source_url),
    changes: text(row.photo_changes),
  };
}

export function toImageCredit(row: ImageCreditRow): ImageCredit {
  const licenceId = text(row.licence_id);
  return {
    role: row.role,
    licenceId,
    licenceName: licenceName(licenceId),
    licenceUrl: safeHttpUrl(row.licence_url) ?? safeHttpUrl(LICENCE_URLS[licenceId]),
    author: row.author,
    attribution: `${row.author} — ${licenceName(licenceId)}`,
    sourceUrl: safeHttpUrl(row.source_url),
    changes: row.changes,
  };
}

export function toModelCredit(row: ModelCreditRow, images: ImageCredit[]): ModelCredit | null {
  if (!isCreditSource(row.source)) return null;
  const generatorName = maybeText(row.generator_name);
  const photo = toPhotoCredit(row);
  return {
    source: row.source,
    licenceId: row.licence_id,
    licenceName: licenceName(row.licence_id),
    licenceUrl: safeHttpUrl(row.licence_url),
    author: row.author,
    // ABO items show the one fixed attribution line (CC BY 4.0); every other source keeps the built line.
    attribution:
      row.source === 'abo'
        ? ABO_ATTRIBUTION
        : creditLine({
            author: row.author,
            generatorName,
            photoAuthor: photo?.author,
            photoLicenceName: photo?.licenceName,
          }),
    changes: row.changes,
    sourceUrl: safeHttpUrl(row.source_url),
    generator: generatorName
      ? { name: generatorName, termsUrl: safeHttpUrl(row.generator_terms_url) }
      : null,
    photo,
    images: row.source === 'abo' ? images.map(aboPhotoCredit) : images,
  };
}

/** GENEL-16: the seed records call their photos "unmodified", but the importer resized and re-encoded every ABO photo. */
const aboPhotoCredit = (image: ImageCredit): ImageCredit =>
  image.changes.trim().toLowerCase() === 'unmodified'
    ? { ...image, changes: ABO_PHOTO_CHANGES }
    : image;

/**
 * CV2-16b1a §8 (16h-min): texture sources that are credited on `/credits`, mirroring their rows in
 * `packages/catalog-manifest/data/sources-cv216.json` (a unit test asserts equality). The public attribution line is this
 * fixed text, never a stored free-text field. Renoda's own sources (`renoda-*`, e.g. the generated paint thumbnails) are
 * not credited. Poly Haven joins in 16b1b; its rows store the asset's artist plus "Poly Haven" as `author`, which the
 * per-product line shows next to this fixed site attribution.
 */
export const TEXTURE_CREDIT_SOURCES = {
  ambientcg: {
    attribution: 'ambientCG (ambientcg.com) — CC0-1.0',
    licenceId: 'CC0-1.0',
    termsUrl: 'https://docs.ambientcg.com/license/',
  },
  polyhaven: {
    attribution: 'Poly Haven (polyhaven.com) — CC0-1.0',
    licenceId: 'CC0-1.0',
    termsUrl: 'https://polyhaven.com/license',
  },
} as const;
export type TextureCreditSource = keyof typeof TEXTURE_CREDIT_SOURCES;
export const TEXTURE_CREDIT_SOURCE_IDS = Object.keys(
  TEXTURE_CREDIT_SOURCES,
) as TextureCreditSource[];

export const isTextureCreditSource = (value: unknown): value is TextureCreditSource =>
  typeof value === 'string' && Object.hasOwn(TEXTURE_CREDIT_SOURCES, value);

/** The `catalog_source_textures` columns read for a credit line (never `sha256`, `object_key` or the image id). */
export interface TextureCreditRow {
  source: string;
  slot: string;
  licence_id: string;
  licence_url: string | null;
  author: string;
  source_url: string | null;
  changes: string;
}

export interface TextureCredit {
  source: TextureCreditSource;
  /** `color`, `normal`, `roughness` or `thumbnail`. */
  slot: string;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  author: string;
  attribution: string;
  sourceUrl: string | null;
  changes: string;
}

/**
 * A texture row becomes a public credit only for a whitelisted source whose recorded licence is that source's licence;
 * anything else (a `renoda-*` row, an unexpected licence) is dropped rather than shown with a wrong credit.
 */
export function toTextureCredit(row: TextureCreditRow): TextureCredit | null {
  if (!isTextureCreditSource(row.source)) return null;
  const entry = TEXTURE_CREDIT_SOURCES[row.source];
  if (row.licence_id !== entry.licenceId) return null;
  return {
    source: row.source,
    slot: row.slot,
    licenceId: row.licence_id,
    licenceName: licenceName(row.licence_id),
    licenceUrl: safeHttpUrl(row.licence_url) ?? safeHttpUrl(entry.termsUrl),
    author: text(row.author),
    attribution: entry.attribution,
    sourceUrl: safeHttpUrl(row.source_url),
    changes: text(row.changes),
  };
}

export interface TextureCreditGroup {
  source: TextureCreditSource;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  attribution: string;
  productCount: number;
}

export function toTextureCreditGroup(row: {
  source: string;
  licence_id: string;
  product_count: bigint | number;
}): TextureCreditGroup | null {
  if (!isTextureCreditSource(row.source)) return null;
  const entry = TEXTURE_CREDIT_SOURCES[row.source];
  if (row.licence_id !== entry.licenceId) return null;
  return {
    source: row.source,
    licenceId: row.licence_id,
    licenceName: licenceName(row.licence_id),
    licenceUrl: safeHttpUrl(entry.termsUrl),
    attribution: entry.attribution,
    productCount: Number(row.product_count),
  };
}
