/** Test-only ustar writer, mirroring what tools/catalog-cv2/export-cv2-05b.py emits, with knobs for malformed archives. */
export interface TarEntry {
  name: string;
  data: Buffer;
  typeflag?: string;
  uid?: number;
  gid?: number;
  mtime?: number;
  linkname?: string;
  prefix?: string;
  magic?: string;
  /** Skip the checksum fix-up (corrupt header). */
  badChecksum?: boolean;
}
const field = (value: string | number, length: number, octal = true) => {
  const text = octal ? value.toString(8).padStart(length - 1, '0') : String(value);
  const buf = Buffer.alloc(length);
  buf.write(text.slice(0, length - 1), 'latin1');
  return buf;
};
export function header(entry: TarEntry): Buffer {
  const block = Buffer.alloc(512);
  block.write(entry.name, 0, 100, 'latin1');
  field(0o644, 8).copy(block, 100);
  field(entry.uid ?? 0, 8).copy(block, 108);
  field(entry.gid ?? 0, 8).copy(block, 116);
  field(entry.data.length, 12).copy(block, 124);
  field(entry.mtime ?? 0, 12).copy(block, 136);
  block.fill(0x20, 148, 156);
  block.write(entry.typeflag ?? '0', 156, 1, 'latin1');
  if (entry.linkname) block.write(entry.linkname, 157, 100, 'latin1');
  block.write(entry.magic ?? 'ustar\0', 257, 6, 'latin1');
  block.write('00', 263, 2, 'latin1');
  field(0, 8).copy(block, 329);
  field(0, 8).copy(block, 337);
  if (entry.prefix) block.write(entry.prefix, 345, 155, 'latin1');
  let sum = 0;
  for (const b of block) sum += b;
  const text = entry.badChecksum ? '0000000' : sum.toString(8).padStart(6, '0');
  block.write(`${text}\0 `, 148, 8, 'latin1');
  return block;
}
export function buildTar(
  entries: TarEntry[],
  options: { trailer?: boolean; garbage?: boolean } = {},
) {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    parts.push(header(entry), entry.data);
    const pad = (512 - (entry.data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  if (options.trailer !== false) parts.push(Buffer.alloc(1024));
  let tar = Buffer.concat(parts);
  // tarfile pads to a 10240 record.
  const record = (10240 - (tar.length % 10240)) % 10240;
  tar = Buffer.concat([tar, Buffer.alloc(record)]);
  if (options.garbage) tar[tar.length - 1] = 1;
  return tar;
}
