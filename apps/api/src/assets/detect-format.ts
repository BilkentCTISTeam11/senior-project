import { extname } from 'node:path';
import { AssetSourceFormat } from '../generated/prisma/client';

/** Content sniffing (NFR-SEC-04): the declared extension is only a hint. */
export function detectFormat(buffer: Buffer, filename: string): AssetSourceFormat | null {
  const head = buffer.subarray(0, 32);
  if (head.length >= 4 && head.toString('ascii', 0, 4) === 'glTF') return AssetSourceFormat.GLB;
  if (head.toString('ascii', 0, 18) === 'Kaydara FBX Binary') return AssetSourceFormat.FBX;
  // Check binary ZIP before text: an OBJ-looking line can occur inside an arbitrary ZIP.
  if (head[0] === 0x50 && head[1] === 0x4b) {
    if (buffer.length < 30 || !head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) || buffer.readUInt16LE(8) !== 0) return null;
    const nameLength = buffer.readUInt16LE(26);
    if (!nameLength || buffer.length < 30 + nameLength) return null;
    const firstName = buffer.toString('utf8', 30, 30 + nameLength);
    return /\.(usdc|usda|usd)$/i.test(firstName) ? AssetSourceFormat.USDZ : null;
  }
  if (extname(filename).toLowerCase() === '.usdz') return null;
  const text = buffer.subarray(0, 4096).toString('utf8');
  if (/^\s*\{/.test(text) && /"asset"\s*:/.test(text)) return AssetSourceFormat.GLTF;
  if (/^(#|v\s|vn\s|vt\s|f\s|o\s|g\s|mtllib\s|usemtl\s)/m.test(text)) return AssetSourceFormat.OBJ;
  if (/; FBX \d/.test(text)) return AssetSourceFormat.FBX;
  const ext = extname(filename).toLowerCase();
  return ({ '.glb': AssetSourceFormat.GLB, '.gltf': AssetSourceFormat.GLTF, '.obj': AssetSourceFormat.OBJ, '.fbx': AssetSourceFormat.FBX } as Record<string, AssetSourceFormat>)[ext] ?? null;
}
