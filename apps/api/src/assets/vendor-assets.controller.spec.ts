import { describe, expect, it } from 'vitest';
import { detectFormat } from './vendor-assets.controller';

const firstEntry = (name: string, content = 'USD', compression = 0): Buffer => {
  const filename = Buffer.from(name);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(compression, 8);
  header.writeUInt16LE(filename.length, 26);
  return Buffer.concat([header, filename, Buffer.from(content)]);
};
describe('vendor model content sniffing', () => {
  it.each(['model.usdc', 'nested/model.usda', 'model.usd'])('accepts an uncompressed first USD entry %s based on content', (name) => {
    expect(detectFormat(firstEntry(name), 'scan.bin')).toBe('USDZ');
  });
  it('recognizes USDZ before OBJ text embedded in its binary data', () => {
    expect(detectFormat(firstEntry('model.usdc', '\nv 0 0 0\nf 1 2 3\n'), 'scan.usdz')).toBe('USDZ');
  });
  it('rejects other ZIPs even with USDZ/OBJ extensions and OBJ-looking payloads', () => {
    expect(detectFormat(firstEntry('photo.png', '\nv 0 0 0\n'), 'model.usdz')).toBeNull();
    expect(detectFormat(firstEntry('photo.png', '\nv 0 0 0\n'), 'model.obj')).toBeNull();
    expect(detectFormat(Buffer.from([0x50, 0x4b, 0x05, 0x06]), 'model.glb')).toBeNull();
  });
  it('rejects compressed USD entries', () => {
    expect(detectFormat(firstEntry('model.usdc', 'USD', 8), 'model.usdz')).toBeNull();
  });
  it('rejects a truncated header, filename, or empty entry name', () => {
    const zip = firstEntry('model.usdc');
    expect(detectFormat(zip.subarray(0, 20), 'scan.usdz')).toBeNull();
    expect(detectFormat(zip.subarray(0, 32), 'scan.usdz')).toBeNull();
    expect(detectFormat(firstEntry(''), 'scan.usdz')).toBeNull();
  });
  it('never accepts USDZ by extension or text fallback', () => {
    expect(detectFormat(Buffer.from('not USDZ'), 'scan.usdz')).toBeNull();
    expect(detectFormat(Buffer.from('v 0 0 0\nf 1 2 3'), 'scan.usdz')).toBeNull();
  });
  it('retains existing GLB, FBX, glTF and OBJ content detection', () => {
    expect(detectFormat(Buffer.from('glTF'), 'model.bin')).toBe('GLB');
    expect(detectFormat(Buffer.from('Kaydara FBX Binary'), 'model.bin')).toBe('FBX');
    expect(detectFormat(Buffer.from('{"asset":{"version":"2.0"}}'), 'model.bin')).toBe('GLTF');
    expect(detectFormat(Buffer.from('v 0 0 0\nf 1 2 3'), 'model.bin')).toBe('OBJ');
  });
});
