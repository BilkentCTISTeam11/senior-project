// @vitest-environment jsdom
/// <reference types="node" />
/**
 * CV2-21d report (skipped where the frozen files are absent): the real frozen G3a curtains, primary and mobile derivative, split exactly into
 * two panels per material by `splitCurtainPanels`, and what the split costs. The files live in the G3a freeze folder of the orchestrator's machine.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Group } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { splitCurtainPanels } from './curtainPanels';

const ROOT = process.env.G3A_FREEZE ?? '/private/tmp/claude-501/g3a-freeze';

/** The GLB without textures (their decode never settles in jsdom): nodes and geometry are untouched. */
function stripTextures(buf: Buffer): ArrayBuffer {
  const jsonLen = buf.readUInt32LE(12);
  const js = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8')) as Record<string, unknown> & { materials?: Record<string, unknown>[] };
  delete js.images;
  delete js.textures;
  delete js.samplers;
  const drop = (o: Record<string, unknown>) => {
    for (const k of Object.keys(o)) if (k.endsWith('Texture')) delete o[k];
  };
  for (const m of js.materials ?? []) {
    drop(m);
    if (m.pbrMetallicRoughness) drop(m.pbrMetallicRoughness as Record<string, unknown>);
    for (const e of Object.values((m.extensions ?? {}) as Record<string, Record<string, unknown>>)) drop(e);
  }
  const strip = (k: 'extensionsUsed' | 'extensionsRequired') => {
    if (Array.isArray(js[k])) js[k] = (js[k] as string[]).filter((e) => e !== 'EXT_texture_webp');
  };
  strip('extensionsUsed');
  strip('extensionsRequired');
  const rest = buf.subarray(20 + jsonLen);
  let json = Buffer.from(JSON.stringify(js));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.write('glTF', 0, 'ascii');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + json.length + rest.length, 8);
  head.writeUInt32LE(json.length, 12);
  head.write('JSON', 16, 'ascii');
  const out = Buffer.concat([head, json, rest]);
  const copy = new ArrayBuffer(out.byteLength);
  new Uint8Array(copy).set(out);
  return copy;
}

// Vitest still runs a skipped describe body to collect its tests, so the file reads must be guarded too.
const FROZEN = existsSync(`${ROOT}/in/glb`) && existsSync(`${ROOT}/out/objects`);

describe.skipIf(!FROZEN)('frozen G3a curtains split into two panels', () => {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const load = (file: string) => new Promise<{ scene: Group }>((res, rej) => loader.parse(stripTextures(readFileSync(file)), '', res as never, rej));
  const primaries = !FROZEN ? [] : readdirSync(`${ROOT}/in/glb`).map((f: string) => `${ROOT}/in/glb/${f}`);
  const primarySha = new Set(primaries.map((f) => createHash('sha256').update(readFileSync(f)).digest('hex')));
  const mobiles = !FROZEN ? [] : readdirSync(`${ROOT}/out/objects`)
    .filter((f: string) => !primarySha.has(f) && readFileSync(`${ROOT}/out/objects/${f}`).subarray(0, 4).toString() === 'glTF')
    .map((f: string) => `${ROOT}/out/objects/${f}`);

  for (const [label, files] of [['primary', primaries], ['mobile derivative', mobiles]] as const) {
    it(`${label}: all ${files.length} split exactly (no fallback), with the cost of the split`, async () => {
      const stats: { ms: number; triangles: number; marks: number; ties: number }[] = [];
      for (const file of files) {
        const { scene } = await load(file);
        const split = splitCurtainPanels(scene);
        expect(split, file).not.toBeNull();
        stats.push(split!.stats);
      }
      expect(files.length).toBe(33);
      const ms = stats.map((s) => s.ms);
      const report = {
        files: files.length,
        msMean: +(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(2),
        msMax: +Math.max(...ms).toFixed(2),
        trianglesMax: Math.max(...stats.map((s) => s.triangles)),
        marksMax: Math.max(...stats.map((s) => s.marks)),
        tiesTotal: stats.reduce((a, s) => a + s.ties, 0),
      };
      console.log(`CV2-21d split ${label}: ${JSON.stringify(report)}`);
    }, 120_000);
  }
});
