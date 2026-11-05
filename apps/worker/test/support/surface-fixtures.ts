/**
 * CV2-16b1b test fixtures: real (tiny) WebP maps and 512² thumbnails for the 27 fixture items of
 * `packages/catalog-manifest/src/testing/surface-textured-synthetic.ts`, and the W1b-shaped set built from them with the manifest's own
 * `buildTexturedSet`. They stand in for the owner's fetch + derive run in the DB-check and the scratch runner (the real W1b set stays
 * unpinned); never frozen into the repository.
 *
 * The plank-probe product (`FIXTURE_PROBE_KEY`, repeat 0.5 m) has a colour map whose left half is dark and right half light, so a 4 m floor
 * shows exactly 8 dark/light periods along X; its variants keep the pattern in other tones.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp, { type WebpOptions } from 'sharp';
import { sha256, stableJson } from '@keyif/catalog-manifest';
import {
  buildTexturedSet,
  computeSurfaceSetPin,
  loadSurfaceSet,
  serializeSurfaceSet,
  type DerivedSurfaceItem,
  type LoadedSurfaceSet,
  type TexturedSelectionFields,
} from '@keyif/catalog-manifest/surface-import';
import {
  FIXTURE_PROBE_KEY,
  SURFACE_FIXTURE_ITEMS as ITEMS,
} from '../../../../packages/catalog-manifest/src/testing/surface-textured-synthetic.js';

/** The fixture item shape, typed against the package's own export (the synthetic module is read through vitest's transpile). */
export type FixtureItem = TexturedSelectionFields & {
  upstreamId: string;
  size: number;
  authors?: string[];
};
export const SURFACE_FIXTURE_ITEMS = ITEMS as unknown as readonly FixtureItem[];
export { FIXTURE_PROBE_KEY };
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const MAP_PX = 128;

/** A stable per-item base colour (distinct hues, so every map and thumbnail has its own sha). */
function baseColour(index: number, variant = 0): [number, number, number] {
  const h = ((index * 47 + variant * 113) % 360) / 360;
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    return Math.round(255 * (0.55 - 0.35 * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}
function colourMap(index: number, variant: number, probe: boolean): Buffer {
  const out = Buffer.alloc(MAP_PX * MAP_PX * 3);
  const [r, g, b] = baseColour(index, variant);
  for (let y = 0; y < MAP_PX; y++)
    for (let x = 0; x < MAP_PX; x++) {
      const p = (y * MAP_PX + x) * 3;
      // Probe: one dark and one light half per tile; others: a soft tileable checker.
      const k = probe ? (x < MAP_PX / 2 ? 0.35 : 1) : 0.9 + 0.1 * (((x >> 4) + (y >> 4)) % 2);
      out[p] = Math.round(r * k);
      out[p + 1] = Math.round(g * k);
      out[p + 2] = Math.round(b * k);
    }
  return out;
}
function normalMap(index: number): Buffer {
  const out = Buffer.alloc(MAP_PX * MAP_PX * 3);
  for (let y = 0; y < MAP_PX; y++)
    for (let x = 0; x < MAP_PX; x++) {
      const p = (y * MAP_PX + x) * 3;
      const t = Math.sin((2 * Math.PI * (x + index)) / MAP_PX);
      out[p] = Math.round(128 + 40 * t);
      out[p + 1] = 128;
      out[p + 2] = 245;
    }
  return out;
}
const webp = (raw: Buffer, px: number, opts: WebpOptions) =>
  sharp(raw, { raw: { width: px, height: px, channels: 3 } })
    .webp({ effort: 4, smartSubsample: false, ...opts })
    .toBuffer();
/** The 512² thumbnail: the colour map tiled at its true repeat over 1.2 m (nearest sampling). */
async function thumbnail(colour: Buffer, repeat: number) {
  const px = 512;
  const out = Buffer.alloc(px * px * 3);
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++) {
      const u = (((x / px) * 1.2) / repeat) % 1;
      const v = (((y / px) * 1.2) / repeat) % 1;
      const s = (Math.floor(v * MAP_PX) * MAP_PX + Math.floor(u * MAP_PX)) * 3;
      colour.copy(out, (y * px + x) * 3, s, s + 3);
    }
  return webp(out, px, { quality: 85 });
}

export interface SurfaceFixture {
  loaded: LoadedSurfaceSet;
  text: string;
  /** sha256 → bytes of every object of the set (maps and thumbnails). */
  files: Map<string, Buffer>;
  /** `<source>:<key>` → the derive facts (what `prepare` writes as derive.json). */
  derived: Record<string, DerivedSurfaceItem>;
}
/** Builds the maps, thumbnails, derived facts and the loaded W1b fixture set (pinned to its own shas). */
export async function buildSurfaceFixture(
  items: readonly FixtureItem[] = SURFACE_FIXTURE_ITEMS,
): Promise<SurfaceFixture> {
  const files = new Map<string, Buffer>();
  const put = (bytes: Buffer, px?: number) => {
    const s = sha(bytes);
    files.set(s, bytes);
    return { sha256: s, bytes: bytes.length, ...(px ? { width: px, height: px } : {}) };
  };
  const derived: Record<string, DerivedSurfaceItem> = {};
  for (const [index, item] of items.entries()) {
    const probe = item.key === FIXTURE_PROBE_KEY;
    const colour = colourMap(index, 0, probe);
    const normal = normalMap(index);
    const rough = Buffer.alloc(MAP_PX * MAP_PX * 3, 150 + (index % 50));
    const map = async (raw: Buffer, o: WebpOptions) =>
      put(await webp(raw, MAP_PX, o), MAP_PX) as {
        sha256: string;
        bytes: number;
        width: number;
        height: number;
      };
    derived[`${item.source}:${item.key}`] = {
      key: item.key,
      source: item.source,
      upstreamId: item.upstreamId,
      upstreamUrl:
        item.source === 'polyhaven'
          ? `https://polyhaven.com/a/${item.upstreamId}`
          : `https://ambientcg.com/view?id=${item.upstreamId}`,
      zipSha256: item.source === 'ambientcg' ? sha(Buffer.from(`zip:${item.key}`)) : null,
      physicalSize: { x: item.size, y: item.size, unit: 'm', evidence: 'stated' },
      ...(item.authors ? { authors: [...item.authors] } : {}),
      colorChanges: 'resized to 1024 px, AO baked into colour, WebP',
      maps: {
        color: await map(colour, { quality: 85 }),
        normal: await map(normal, { lossless: true }),
        roughness: await map(rough, { lossless: true }),
      },
      thumbnail: put(await thumbnail(colour, item.size)),
      variants: await Promise.all(
        (item.variants ?? []).map(async (v, vi) => {
          const c = colourMap(index, vi + 1, probe);
          return {
            key: v.key,
            color: await map(c, { quality: 85 }),
            thumbnail: put(await thumbnail(c, item.size)),
            changes:
              'resized to 1024 px, AO baked into colour, recoloured (Lab hue/chroma shift), WebP',
          };
        }),
      ),
    };
  }
  const set = buildTexturedSet(items, derived);
  const text = serializeSurfaceSet(set);
  return { loaded: loadSurfaceSet(text, computeSurfaceSetPin(text), 'w1b'), text, files, derived };
}
/** Writes every object as `<dir>/objects/<sha256>.webp` (the scratch layout of verify/upload). */
export function writeSurfaceFixtureObjects(fixture: SurfaceFixture, dir: string) {
  mkdirSync(join(dir, 'objects'), { recursive: true, mode: 0o700 });
  for (const [s, bytes] of fixture.files)
    writeFileSync(join(dir, 'objects', `${s}.webp`), bytes, { mode: 0o600 });
}
/** A selection file shaped like the owner's for the fixture items (accepted, stated sizes, recolour variants). */
export function fixtureSelection(items: readonly FixtureItem[] = SURFACE_FIXTURE_ITEMS) {
  return {
    schemaVersion: 1 as const,
    wave: 'w1b' as const,
    revision: 'fixture',
    note: 'CV2-16b1b test fixture',
    items: items.map((i) => ({
      key: i.key,
      source: i.source,
      upstreamId: i.upstreamId,
      leaf: i.leaf as 'parke',
      bucket: 'fixture',
      tier: i.tier,
      nameTr: i.nameTr,
      materials: [...i.materials],
      colours: [...i.colours],
      styleTags: [...i.styleTags],
      targets: [...i.targets],
      tags: [],
      physicalSize: { x: i.size, y: i.size, unit: 'm' as const },
      scaleEvidence: 'stated' as const,
      variants: (i.variants ?? []).map((v) => ({
        key: v.key,
        nameTr: v.nameTr,
        colours: [...v.colours],
        kind: 'recolour' as const,
        hueShiftDeg: 30,
        chromaScale: 1,
      })),
      review: { by: 'fixture', verdict: 'accept' as const, note: '' },
    })),
  };
}
/**
 * Writes a derive directory as `prepare` would: `<dir>/<source>/<key>/derive.json`, `<dir>/objects/` and a clean whole-selection
 * `<dir>/report.json` for `fixtureSelection()` (`report` overrides fields, e.g. a dropped item).
 */
export function writeSurfaceFixtureDerive(
  fixture: SurfaceFixture,
  dir: string,
  report: Record<string, unknown> = {},
) {
  writeSurfaceFixtureObjects(fixture, dir);
  writeFileSync(
    join(dir, 'report.json'),
    stableJson({
      schemaVersion: 1,
      kind: 'surface-derive-report',
      selectionSha256: sha256(stableJson(fixtureSelection())),
      only: null,
      derived: [],
      dropped: [],
      nearDuplicates: [],
      mergeCandidates: [],
      aoSkipped: [],
      integrityGaps: [],
      sampleSheet: null,
      setError: null,
      ...report,
    }),
    { mode: 0o600 },
  );
  for (const d of Object.values(fixture.derived)) {
    mkdirSync(join(dir, d.source, d.key), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, d.source, d.key, 'derive.json'), JSON.stringify(d), { mode: 0o600 });
  }
}
