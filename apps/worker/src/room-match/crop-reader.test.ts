import { describe, expect, it, vi } from 'vitest';
import { CROP_READ_MAX_BYTES, createCropReader, isCropKeyOf, makeCropReader } from './crop-reader.js';

const U = '0198f1a2-0000-7000-8000-000000000001';
const R = '0198f1a2-0000-7000-8000-000000000002';
const O = '0198f1a2-3b4c-7d5e-8f60-123456789abc';
const scope = { userId: U, roomId: R };
const key = (suffix = `${O}/0.jpg`, user = U, room = R) => `u/${user}/rooms/${room}/crops/${suffix}`;

describe('crop reader boundary (M9-4 §3.1)', () => {
  it('accepts exactly the crop keys of this account and room (MATCH and GEN)', () => {
    expect(isCropKeyOf(key(), scope)).toBe(true);
    expect(isCropKeyOf(key(`${O}/gen-3.jpg`), scope)).toBe(true);
  });
  it('refuses another room, another account, other prefixes, traversal and non-crop objects', () => {
    expect(isCropKeyOf(key(undefined, U, '0198f1a2-0000-7000-8000-000000000009'), scope)).toBe(false);
    expect(isCropKeyOf(key(undefined, '0198f1a2-0000-7000-8000-000000000009'), scope)).toBe(false);
    for (const bad of [`detector/model.aar`, `u/${U}/rooms/${R}/crops/../../x.jpg`, `u/${U}/rooms/${R}/crops/${O}/0.png`, `u/${U}/rooms/${R}/generated/${O}.glb`, `${key()}/extra`, ` ${key()}`]) {
      expect(isCropKeyOf(bad, scope)).toBe(false);
    }
  });
  it('reads through the injected client, only after the key check, with the private bucket', async () => {
    const send = vi.fn(async () => ({ Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) }, ContentLength: 3 }));
    const reader = makeCropReader('renoda-private', send as never);
    expect([...(await reader.read(key(), scope))]).toEqual([1, 2, 3]);
    expect((send.mock.calls[0] as unknown as [{ input: { Bucket: string; Key: string } }])[0].input).toEqual({ Bucket: 'renoda-private', Key: key() });
    await expect(reader.read('detector/model.aar', scope)).rejects.toThrow(/outside the room prefix/);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('refuses an object over the size cap, announced or actual', async () => {
    const big = new Uint8Array(CROP_READ_MAX_BYTES + 1);
    await expect(makeCropReader('b', (async () => ({ Body: { transformToByteArray: async () => big } })) as never).read(key(), scope)).rejects.toThrow(/too large/);
    await expect(makeCropReader('b', (async () => ({ Body: { transformToByteArray: async () => new Uint8Array(1) }, ContentLength: CROP_READ_MAX_BYTES + 1 })) as never).read(key(), scope)).rejects.toThrow(/too large/);
  });
  it('is absent without the private bucket settings', () => {
    expect(createCropReader({ S3_REGION: 'auto', S3_FORCE_PATH_STYLE: true } as never)).toBeUndefined();
    expect(createCropReader({ S3_PRIVATE_BUCKET: 'b', S3_MATCHER_ACCESS_KEY_ID: 'k', S3_MATCHER_SECRET_ACCESS_KEY: 's', S3_ENDPOINT: 'http://localhost:9000', S3_REGION: 'auto', S3_FORCE_PATH_STYLE: true } as never)).toBeDefined();
  });
});
