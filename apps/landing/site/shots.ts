// Image slots (handoff §2.3, design/Cekim.dc.html). The owner drops `public/shots/<ID>.(jpg|jpeg|png|webp|avif)`; the
// renderer derives AVIF/WebP/JPEG at full and half width and emits a <picture>. A missing file is a labelled placeholder
// with the same aspect ratio, so nothing moves when the file lands and the build never fails on a missing shot.
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { attrs, esc } from './html.ts';

export type Tone = 'sand' | 'stone' | 'clay' | 'dusk' | 'night' | 'umber' | 'cocoa';

export interface Slot {
  id: string;
  /** Delivery size from the shot list; the full-size variant is capped at the source width. */
  width: number;
  height: number;
  /** Placeholder fill, from the design canvas. */
  tone: Tone;
  /** `sizes` attribute for the layout the slot sits in. */
  sizes: string;
  /** True when the size is not in Cekim.dc.html and was inferred from the slot's ratio in the page design. */
  inferred?: boolean;
}

const FULL = '(min-width: 1240px) 1192px, calc(100vw - 32px)';
const HALF = '(min-width: 1240px) 586px, (min-width: 760px) 50vw, calc(100vw - 32px)';
const THIRD = '(min-width: 1240px) 384px, (min-width: 760px) 33vw, calc(100vw - 32px)';

export const SLOTS: readonly Slot[] = [
  { id: 'H1', width: 2400, height: 1275, tone: 'sand', sizes: FULL },
  { id: 'H2', width: 2400, height: 1275, tone: 'night', sizes: FULL },
  { id: 'H3', width: 1200, height: 1500, tone: 'sand', sizes: THIRD },
  { id: 'H4', width: 1200, height: 1500, tone: 'stone', sizes: THIRD },
  { id: 'H5', width: 1200, height: 1500, tone: 'dusk', sizes: THIRD },
  { id: 'H6', width: 1600, height: 1200, tone: 'sand', sizes: HALF },
  { id: 'H7', width: 1600, height: 1200, tone: 'clay', sizes: HALF },
  ...[1, 2, 3, 4, 5, 6].map((n): Slot => ({
    id: `H8-${n}`,
    width: 1200,
    height: 1200,
    tone: n % 2 ? 'sand' : 'stone',
    sizes: THIRD,
  })),
  { id: 'S1', width: 1600, height: 1200, tone: 'dusk', sizes: HALF },
  {
    id: 'S2',
    width: 2400,
    height: 1500,
    tone: 'umber',
    sizes: '(min-width: 1240px) 780px, calc(100vw - 32px)',
  },
  {
    id: 'S3',
    width: 1200,
    height: 1600,
    tone: 'cocoa',
    sizes: '(min-width: 1240px) 400px, calc(100vw - 32px)',
    inferred: true,
  },
  { id: 'S4', width: 1600, height: 1200, tone: 'cocoa', sizes: THIRD, inferred: true },
  { id: 'S5', width: 1920, height: 1200, tone: 'umber', sizes: THIRD, inferred: true },
  { id: 'S6', width: 1920, height: 1200, tone: 'dusk', sizes: THIRD, inferred: true },
  { id: 'V1', width: 1600, height: 1200, tone: 'stone', sizes: HALF, inferred: true },
  { id: 'V2', width: 1600, height: 1200, tone: 'clay', sizes: HALF, inferred: true },
  { id: 'V3', width: 1600, height: 1100, tone: 'sand', sizes: THIRD, inferred: true },
  { id: 'V4', width: 1600, height: 1100, tone: 'stone', sizes: THIRD, inferred: true },
  { id: 'V5', width: 1600, height: 1100, tone: 'clay', sizes: THIRD, inferred: true },
];

/**
 * Shots that show furniture models of Amazon Berkeley Objects (CC BY 4.0, docs/legal/abo-display-only.md section 5). A page
 * with one of them carries the picture credit. Must match the licence record in public/shots/README.md (a test checks it).
 */
export const ABO_SHOTS: ReadonlySet<string> = new Set([
  'H1',
  'H2',
  'H8-1',
  'H8-2',
  'H8-3',
  'H8-4',
  'H8-5',
  'H8-6',
  'S3',
]);

export function slot(id: string): Slot {
  const found = SLOTS.find((s) => s.id === id);
  if (!found) throw new Error(`unknown shot slot ${id}`);
  return found;
}

export const SOURCE_EXTENSIONS = ['avif', 'webp', 'png', 'jpg', 'jpeg'] as const;

/** One derived file set for a shot that exists. */
export interface ShotImage {
  id: string;
  /** Widths emitted (half, full), ascending, deduplicated. */
  widths: number[];
  /** Intrinsic size of the largest variant, for width/height attributes. */
  width: number;
  height: number;
}

export type ShotIndex = ReadonlyMap<string, ShotImage>;

/** `<ID>.<ext>` files in the shots dir, first matching extension in SOURCE_EXTENSIONS order wins. */
export async function findSources(shotsDir: string): Promise<Map<string, string>> {
  let names: string[];
  try {
    names = await readdir(shotsDir);
  } catch {
    return new Map();
  }
  const out = new Map<string, string>();
  for (const s of SLOTS) {
    for (const ext of SOURCE_EXTENSIONS) {
      const name = names.find(
        (n) => n === `${s.id}.${ext}` || n === `${s.id}.${ext.toUpperCase()}`,
      );
      if (name) {
        out.set(s.id, join(shotsDir, name));
        break;
      }
    }
  }
  return out;
}

/**
 * Derives `<ID>-<w>.(avif|webp|jpg)` for the half and full width of every shot that has a source, into
 * `<outDir>/shots/`, through a content-keyed cache so dev reloads stay fast. Also writes the Open Graph crops.
 */
export async function deriveShots(opts: {
  shotsDir: string;
  outDir: string;
  cacheDir: string;
}): Promise<ShotIndex> {
  const sources = await findSources(opts.shotsDir);
  const index = new Map<string, ShotImage>();
  if (sources.size === 0) return index;
  const target = join(opts.outDir, 'shots');
  await mkdir(target, { recursive: true });
  await mkdir(opts.cacheDir, { recursive: true });
  for (const [id, file] of sources) {
    const s = slot(id);
    const info = await stat(file);
    // The key covers the source, the slot size and the encoder settings (bump `enc` when they change).
    const key = createHash('sha1')
      .update(`${file}:${info.size}:${info.mtimeMs}:${s.width}x${s.height}:enc1`)
      .digest('hex')
      .slice(0, 12);
    const meta = await sharp(file).metadata();
    // EXIF orientations 5–8 rotate by 90°: the displayed width is the stored height (rotate() below applies it).
    const turned = (meta.orientation ?? 1) >= 5;
    const srcWidth = (turned ? meta.height : meta.width) ?? s.width;
    const srcHeight = (turned ? meta.width : meta.height) ?? s.height;
    // Never upscale in either direction: the crop is capped by the source width and by what its height allows.
    const full = Math.min(s.width, srcWidth, Math.floor((srcHeight * s.width) / s.height));
    const widths = [...new Set([Math.round(full / 2), full])].sort((a, b) => a - b);
    const height = Math.round((full * s.height) / s.width);
    for (const w of widths) {
      const h = Math.round((w * s.height) / s.width);
      for (const fmt of ['avif', 'webp', 'jpg'] as const) {
        const name = `${id}-${w}.${fmt}`;
        const cached = join(opts.cacheDir, `${key}-${name}`);
        try {
          await stat(cached);
        } catch {
          const pipeline = sharp(file)
            .rotate()
            .resize(w, h, { fit: 'cover', position: 'attention' });
          if (fmt === 'avif') await pipeline.avif({ quality: 55 }).toFile(cached);
          else if (fmt === 'webp') await pipeline.webp({ quality: 78 }).toFile(cached);
          else await pipeline.jpeg({ quality: 80, mozjpeg: true }).toFile(cached);
        }
        await copyFile(cached, join(target, name));
      }
    }
    index.set(id, { id, widths, width: full, height });
  }
  return index;
}

/** 1200×630 Open Graph crop of the first shot in `ids` that exists, as `og/<name>.jpg`; null if none exists. */
export async function deriveOgImage(opts: {
  shotsDir: string;
  outDir: string;
  ids: readonly string[];
  name: string;
}): Promise<string | null> {
  const sources = await findSources(opts.shotsDir);
  const id = opts.ids.find((i) => sources.has(i));
  if (!id) return null;
  await mkdir(join(opts.outDir, 'og'), { recursive: true });
  const rel = `og/${opts.name}.jpg`;
  await sharp(sources.get(id)!)
    .rotate()
    .resize(1200, 630, { fit: 'cover', position: 'attention' })
    .jpeg({ quality: 82, mozjpeg: true })
    .toFile(join(opts.outDir, rel));
  return `/${rel}`;
}

export interface PictureOptions {
  /** Accessible description (also the placeholder's visible label). */
  label: string;
  /** Visible "image coming" prefix on placeholders. */
  pendingText: string;
  eager?: boolean;
  className?: string;
  /** Rendered but `hidden` (Day/Night pair). */
  hidden?: boolean;
  /** Extra data attributes on the outer element. */
  data?: Record<string, string>;
}

function dataAttrs(data: Record<string, string> | undefined): string {
  if (!data) return '';
  return attrs(Object.fromEntries(Object.entries(data).map(([k, v]) => [`data-${k}`, v])));
}

/** `<picture>` for an existing shot, or a labelled placeholder box of the same ratio. */
export function picture(id: string, shots: ShotIndex, opts: PictureOptions): string {
  const s = slot(id);
  const img = shots.get(id);
  const cls = ['shot', `shot--${s.tone}`, opts.className].filter(Boolean).join(' ');
  const ratio = `ratio-${s.width}x${s.height}`;
  if (!img) {
    return `<div${attrs({ class: `${cls} shot--placeholder ${ratio}`, role: 'img', 'aria-label': opts.label, hidden: opts.hidden })}${dataAttrs(opts.data)}><span class="shot__label"><b>${esc(id)}</b> · ${esc(opts.pendingText)}<br>${esc(opts.label)}</span></div>`;
  }
  const set = (fmt: string) => img.widths.map((w) => `/shots/${id}-${w}.${fmt} ${w}w`).join(', ');
  const largest = img.widths[img.widths.length - 1]!;
  return (
    `<picture${attrs({ class: `${cls} ${ratio}`, hidden: opts.hidden })}${dataAttrs(opts.data)}>` +
    `<source${attrs({ type: 'image/avif', srcset: set('avif'), sizes: s.sizes })}>` +
    `<source${attrs({ type: 'image/webp', srcset: set('webp'), sizes: s.sizes })}>` +
    `<img${attrs({
      src: `/shots/${id}-${largest}.jpg`,
      srcset: set('jpg'),
      sizes: s.sizes,
      width: img.width,
      height: img.height,
      alt: opts.label,
      loading: opts.eager ? 'eager' : 'lazy',
      decoding: 'async',
      fetchpriority: opts.eager ? 'high' : undefined,
    })}>` +
    `</picture>`
  );
}
