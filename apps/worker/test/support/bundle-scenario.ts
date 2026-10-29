import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { stableJson, type AssetFacts, type CatalogManifest } from '@keyif/catalog-manifest';
import { seedScenario } from '../../../../packages/catalog-manifest/src/testing/seed-synthetic';
import {
  aboRecord,
  fixtureRecord,
  samRecord,
} from '../../../../packages/catalog-manifest/src/testing/a09-synthetic';
import { buildMobileDerivative, buildParametricBox, readGlb } from '../../src/glb.js';
import { inspectModelBuffer } from '../../src/catalog/inspect-core.js';
import { buildTar } from './tar.js';

export const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

async function solid(color: string, format: 'jpeg' | 'png') {
  const base = sharp({ create: { width: 1000, height: 1000, channels: 3, background: color } });
  return format === 'jpeg' ? base.jpeg().toBuffer() : base.png().toBuffer();
}

/**
 * A synthetic S-shaped input set whose assets are REAL: parametric-box GLBs and solid-colour images, with
 * the manifest facts replaced by the measured ones so the gate, `verify` and `measure` all agree.
 * Three records: ABO table (own mobile file), fixture radiator (own mobile file), SAM washer (mobile pending).
 */
export async function realScenario(
  options: {
    corruptBundle?: (files: Map<string, Buffer>) => void;
    /** Applied to the manifest records after the real facts were written (to forge a mismatch). */
    tamperFacts?: (record: CatalogManifest['records'][number]) => void;
    tamperIndex?: (index: { files: Record<string, { format: string }> }) => void;
  } = {},
) {
  const records = [aboRecord(), fixtureRecord(), samRecord()];
  const files = new Map<string, Buffer>();
  const facts = new Map<string, AssetFacts>();
  const images = new Map<string, { sha: string; bytes: number; format: 'jpeg' | 'png' }>();
  const photo = await sharp({
    create: { width: 600, height: 400, channels: 3, background: '#c9643a' },
  })
    .jpeg()
    .toBuffer();
  let colour = 1;
  for (const record of records) {
    const dims = record.dimensions!;
    const primary = await buildParametricBox(dims, record.source === 'abo' ? photo : undefined);
    files.set(sha(primary), primary);
    facts.set(
      `${record.source}:${record.modelId}:primary`,
      await inspectModelBuffer(primary, record.primary!.path),
    );
    if (record.mobile) {
      const mobile = (
        await buildMobileDerivative(
          await readGlb(primary),
          { maxTriangles: 25_000, maxTexturePx: 1024 },
          primary.length,
        )
      ).buffer;
      files.set(sha(mobile), mobile);
      facts.set(
        `${record.source}:${record.modelId}:mobile`,
        await inspectModelBuffer(mobile, 'mobile.glb'),
      );
    }
    for (const [i, image] of record.images.entries()) {
      const format = record.source === 'abo' ? 'jpeg' : 'png';
      const buffer = await solid(`#${(colour++ * 1118481).toString(16).padStart(6, '0')}`, format);
      files.set(sha(buffer), buffer);
      images.set(`${record.source}:${record.modelId}:${i}`, {
        sha: sha(buffer),
        bytes: buffer.length,
        format,
      });
      void image;
    }
  }
  const mutate = (manifests: CatalogManifest[]) => {
    for (const record of manifests.flatMap((m) => m.records)) {
      if (!record.selectedSeed) continue;
      const key = `${record.source}:${record.modelId}`;
      const keep = (old: AssetFacts, next: AssetFacts): AssetFacts => ({
        ...next,
        path: old.path,
        front: old.front,
      });
      record.primary = keep(record.primary!, facts.get(`${key}:primary`)!);
      if (record.mobile && !('derivation' in record.mobile))
        record.mobile = keep(record.mobile, facts.get(`${key}:mobile`)!);
      record.images = record.images.map((image, i) => {
        const real = images.get(`${key}:${i}`)!;
        return { ...image, sha256: real.sha, bytes: real.bytes, width: 1000, height: 1000 };
      });
      options.tamperFacts?.(record);
    }
  };
  const s = seedScenario({ records: undefined, mutateManifests: mutate });
  const imageFormats: Record<string, string> = {};
  for (const v of images.values()) imageFormats[v.sha] = v.format;
  // Export index and tar, in the exact shape of the Python export tool.
  const required = new Map<
    string,
    { bytes: number; kind: 'glb' | 'image'; format: string; refs: { id: string; role: string }[] }
  >();
  for (const record of s.manifests.flatMap((m) => m.records).filter((r) => r.selectedSeed)) {
    const id = `${record.source}:${record.modelId}`;
    const add = (
      hash: string,
      bytes: number,
      kind: 'glb' | 'image',
      role: string,
      format: string,
    ) => {
      const entry = required.get(hash) ?? { bytes, kind, format, refs: [] };
      entry.refs.push({ id, role });
      required.set(hash, entry);
    };
    add(record.primary!.sha256, record.primary!.bytes, 'glb', 'primary', 'glb');
    if (record.mobile && !('derivation' in record.mobile))
      add(record.mobile.sha256, record.mobile.bytes, 'glb', 'mobile', 'glb');
    for (const image of record.images)
      add(image.sha256, image.bytes, 'image', image.role, imageFormats[image.sha256]!);
  }
  const index = {
    schema: 'keyif.cv2-05b-export/1',
    files: Object.fromEntries([...required.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
  };
  const bundleFiles = new Map([...required.keys()].map((h) => [h, files.get(h)!]));
  options.corruptBundle?.(bundleFiles);
  options.tamperIndex?.(index as never);
  const tar = (extra: { name: string; data: Buffer }[] = []) =>
    buildTar(
      [
        ...[...bundleFiles.entries()].map(([h, data]) => ({ name: `files/${h}`, data })),
        ...extra,
        { name: 'index.json', data: Buffer.from(JSON.stringify(index)) },
      ].sort((a, b) => (a.name < b.name ? -1 : 1)),
    );
  /** Writes `in/`, `bundle/` of a scratch directory exactly as the owner's scp would leave them. */
  const writeScratch = (dir: string, tarBytes: Buffer = tar()) => {
    for (const sub of ['in', 'bundle', 'out'])
      mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, 'in', 'manifests.json'), s.bytes.manifests);
    writeFileSync(join(dir, 'in', 'registry.json'), s.bytes.registry);
    writeFileSync(join(dir, 'in', 'report.json'), s.bytes.report);
    writeFileSync(join(dir, 'bundle', 'seed-export.tar'), tarBytes);
    writeFileSync(
      join(dir, 'bundle', 'seed-export.tar.sha256'),
      `${sha(tarBytes)}  seed-export.tar\n`,
    );
  };
  void stableJson;
  return { s, files, bundleFiles, index, tar, writeScratch, imageFormats };
}
export type RealScenario = Awaited<ReturnType<typeof realScenario>>;
