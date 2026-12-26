import { crc32 } from './xlsx';

/** Reads a store-only zip back, checking each entry's CRC and the UTF-8 flag (test helper). */
export function unzipStored(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const out = new Map<string, string>();
  for (let at = 0; view.getUint32(at, true) === 0x04034b50; ) {
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const name = decoder.decode(bytes.subarray(at + 30, at + 30 + nameLength));
    const data = bytes.subarray(at + 30 + nameLength, at + 30 + nameLength + size);
    if (crc32(data) !== view.getUint32(at + 14, true) || view.getUint16(at + 6, true) !== 0x0800) throw new Error(`bad entry ${name}`);
    out.set(name, decoder.decode(data));
    at += 30 + nameLength + size;
  }
  return out;
}
