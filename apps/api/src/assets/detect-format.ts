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
  const text = buffer.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '');
  // GENEL-07: markup is not a model. No glTF, OBJ or FBX statement starts with `<`; comments before it do not hide it.
  if (firstStatement(text).startsWith('<')) return null;
  const json = /^\s*\{/.test(text);
  if (json && /"asset"\s*:/.test(text)) return AssetSourceFormat.GLTF;
  if (/^(#|v\s|vn\s|vt\s|f\s|o\s|g\s|mtllib\s|usemtl\s)/m.test(text)) return AssetSourceFormat.OBJ;
  if (/; FBX \d/.test(text)) return AssetSourceFormat.FBX;
  // By name only where a real export can lack every mark above. A GLB always has its signature and a glTF is always JSON.
  const ext = extname(filename).toLowerCase();
  if (ext === '.gltf' && json) return AssetSourceFormat.GLTF;
  if (ext === '.obj') return AssetSourceFormat.OBJ;
  if (ext === '.fbx') return AssetSourceFormat.FBX;
  return null;
}

/** The first line that is neither blank nor a comment (`#` in OBJ, `;` in ASCII FBX), without its indentation; '' when there is none. */
function firstStatement(text: string): string {
  return text.split(/[\r\n]+/).map((line) => line.trimStart()).find((line) => line !== '' && !/^[#;]/.test(line)) ?? '';
}
