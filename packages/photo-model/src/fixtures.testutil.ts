/** Test helpers: the sample of `sample.ts`, and a GLB read by hand. */
export { ALL_ON, RICH_DRAFT, fronted, striped } from './sample.js';

/** The JSON chunk and the binary chunk of a GLB, read by hand. */
export function parseGlb(glb: Uint8Array): { json: Record<string, any>; bin: Buffer; jsonLength: number; total: number } { // eslint-disable-line @typescript-eslint/no-explicit-any
  const bytes = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength);
  if (bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(4) !== 2) throw new Error('not a GLB');
  const jsonLength = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== 0x4e4f534a) throw new Error('no JSON chunk');
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength)) as Record<string, unknown>;
  const at = 20 + jsonLength;
  const bin = at < bytes.length ? bytes.subarray(at + 8, at + 8 + bytes.readUInt32LE(at)) : Buffer.alloc(0);
  return { json, bin, jsonLength, total: bytes.readUInt32LE(8) };
}
