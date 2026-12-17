#!/usr/bin/env node
/* global process, console */
/**
 * S7-06: prints the statistics the bake acceptance uses for one or more lightmap WebP / PNG files:
 * size, WebP chunk (VP8L = lossless, VP8 = lossy), texels used (not the empty-atlas colour), clipped (max channel >= 254)
 * and near black (luminance < 32), all over USED texels, plus the share of rows that hold any used texel.
 *
 * Usage (sharp comes from apps/api): node tools/lightmap-stats/lightmap-stats.mjs a.webp [b.webp]
 * "Used" = the texel differs from the atlas' most common colour (the empty background after dilation is uniform black).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../../apps/api/package.json'));
const sharp = require('sharp');

function webpChunk(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return 'not-webp';
  return buf.toString('ascii', 12, 16).trim();
}

export async function lightmapStats(file) {
  const buf = readFileSync(file);
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const n = width * height;
  const counts = new Map();
  for (let i = 0; i < n; i++) {
    const key = (data[i * 3] << 16) | (data[i * 3 + 1] << 8) | data[i * 3 + 2];
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let bg = 0;
  let bgCount = -1;
  for (const [key, c] of counts) if (c > bgCount) { bg = key; bgCount = c; }
  // A uniform background only counts as empty when it is (near) black: a fully covered atlas has no background.
  const bgIsEmpty = ((bg >> 16) & 255) + ((bg >> 8) & 255) + (bg & 255) <= 6 && bgCount > n * 0.02;
  let used = 0;
  let clipped = 0;
  let dark = 0;
  let lastUsedRow = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const r = data[i * 3];
      const g = data[i * 3 + 1];
      const b = data[i * 3 + 2];
      if (bgIsEmpty && ((r << 16) | (g << 8) | b) === bg) continue;
      used++;
      lastUsedRow = y;
      if (Math.max(r, g, b) >= 254) clipped++;
      if (0.2126 * r + 0.7152 * g + 0.0722 * b < 32) dark++;
    }
  }
  const pct = (v, of) => (of > 0 ? Math.round((v / of) * 1000) / 10 : 0);
  return {
    file: path.basename(file),
    bytes: buf.length,
    chunk: webpChunk(buf),
    size: `${width}x${height}`,
    usedPct: pct(used, n),
    clippedPct: pct(clipped, used),
    nearBlackPct: pct(dark, used),
    usedRowsPct: pct(lastUsedRow + 1, height),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error('usage: node tools/lightmap-stats/lightmap-stats.mjs <lightmap.webp> [...]');
    process.exit(2);
  }
  for (const f of files) console.log(JSON.stringify(await lightmapStats(f)));
}
