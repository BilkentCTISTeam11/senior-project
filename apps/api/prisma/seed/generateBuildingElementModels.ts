/**
 * Generates small, procedural GLB models (plus placeholder photos) for the seed catalog's door /
 * window / wallpaper / curtain products (task 18, "yapi-elemanlari"). The geometry lives in
 * `buildingElementModels.ts`; this script only writes it out. Pure geometry and generated SVG — no
 * external assets — so it is idempotent and licence-free (CC0), same approach as
 * `generateFixtureModels.ts` (task 11). Run: `pnpm --filter @keyif/api generate:building-elements`
 * (writes into `seed/assets/models/` and `seed/assets/images/`).
 */
import { NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';
import path from 'node:path';
import { buildingElementModels as models } from './buildingElementModels';

const outDir = path.resolve(__dirname, '../../../../seed/assets/models');
const imagesOutDir = path.resolve(__dirname, '../../../../seed/assets/images');

/** A plain placeholder photo — a vertical gradient in the product's own tone — for seed products
 * whose real vendor photography doesn't exist yet (matches the 1200×900 size of the other seed
 * images). */
async function placeholderPhoto(file: string, top: string, bottom: string): Promise<void> {
  const svg = `<svg width="1200" height="900" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${top}" />
        <stop offset="100%" stop-color="${bottom}" />
      </linearGradient>
    </defs>
    <rect width="1200" height="900" fill="url(#g)" />
  </svg>`;
  await sharp(Buffer.from(svg)).jpeg({ quality: 82 }).toFile(path.join(imagesOutDir, file));
}

const images: { file: string; top: string; bottom: string }[] = [
  { file: 'beyaz-lake-ic-kapi-1.jpg', top: '#f4f1ec', bottom: '#c9c4b8' },
  { file: 'camli-ic-kapi-1.jpg', top: '#5a6068', bottom: '#22242a' },
  { file: 'gri-panel-kapi-1.jpg', top: '#9a9a9c', bottom: '#4a4a4c' },
  { file: 'tek-kanat-pvc-pencere-1.jpg', top: '#cfe6f0', bottom: '#8fb4c8' },
  { file: 'cift-kanat-pencere-1.jpg', top: '#d6ecf4', bottom: '#9cc0d2' },
  { file: 'buyuk-vitrin-penceresi-1.jpg', top: '#e2eef2', bottom: '#7d9aa8' },
  { file: 'geometrik-desenli-duvar-kagidi-1.jpg', top: '#aebccb', bottom: '#5c6b7d' },
  { file: 'yaprak-desenli-duvar-kagidi-1.jpg', top: '#a9c2a3', bottom: '#4f6b4a' },
  { file: 'blackout-perde-1.jpg', top: '#6b6b6f', bottom: '#2a2a2c' },
  { file: 'tul-perde-1.jpg', top: '#fbfaf6', bottom: '#e2ddd0' },
  { file: 'desenli-perde-1.jpg', top: '#8fae83', bottom: '#3f5a3a' },
];

async function main() {
  const io = new NodeIO();
  for (const model of models) {
    const doc = model.build();
    const outPath = path.join(outDir, model.file);
    await io.write(outPath, doc);
    console.log(`wrote ${outPath}`);
  }
  for (const image of images) {
    await placeholderPhoto(image.file, image.top, image.bottom);
    console.log(`wrote ${path.join(imagesOutDir, image.file)}`);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
