import type { Prisma } from '../src/generated/prisma/client';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { adminToken, bearer, createTestApp, type TestApp, unique } from './helpers/app';
import { StorageService } from '../src/storage/storage.service';
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});
let t: TestApp;
let admin: string;
const stamp = unique('proxy');
const ids: string[] = [];
const storage = {
  put: vi.fn(),
  delete: vi.fn(),
  newKey: () => `proxy-meshes/${unique('test')}.glb`,
  publicUrlFor: (key: string) => `${process.env.ASSET_PUBLIC_URL}/${key}`,
};
beforeAll(async () => {
  t = await createTestApp([{ token: StorageService, useValue: storage }]);
  admin = await adminToken(t);
});
afterAll(async () => {
  if (t) {
    await t.prisma.proxyMeshTemplate.deleteMany({ where: { id: { in: ids } } });
    await t.close();
  }
});
async function upload(keys: string) {
  const file = await readFile(resolve(__dirname, '../../../seed/proxy-meshes/sofa.glb'));
  return t
    .http()
    .post('/api/v1/admin/proxy-meshes')
    .set(bearer(admin))
    .field('code', unique('proxy').slice(0, 40))
    .field('name', stamp)
    .field('widthMinCm', '100')
    .field('widthMaxCm', '400')
    .field('depthMinCm', '40')
    .field('depthMaxCm', '200')
    .field('heightMinCm', '40')
    .field('heightMaxCm', '200')
    .field('anchorType', 'FLOOR')
    .field('captureKeys', keys)
    .attach('file', file, 'sofa.glb');
}
it('accepts multipart JSON and csv keys, persists edits, and uses public immutable uploads', async () => {
  for (const keys of ['["seating.sofa"]', 'seating.sofa, seating.corner_sofa']) {
    const response = await upload(keys);
    expect(response.status).toBe(201);
    ids.push(response.body.id);
    expect(response.body.captureKeys).toContain('seating.sofa');
  }
  await t
    .http()
    .patch(`/api/v1/admin/proxy-meshes/${ids[0]}`)
    .set(bearer(admin))
    .send({ captureKeys: ['seating.armchair'] })
    .expect(200);
  expect(storage.put).toHaveBeenCalledWith(
    expect.stringMatching(/^proxy-meshes\//),
    expect.any(Buffer),
    'model/gltf-binary',
    'public, max-age=31536000, immutable',
  );
});
it('rejects unknown and structure keys before upload, including PATCH', async () => {
  const before = storage.put.mock.calls.length;
  for (const keys of [
    'unknown',
    'structure.column',
    'openings.door',
    'surfaces.floor',
    'seating.sofa.future',
    '[broken',
  ]) {
    const response = await upload(keys);
    expect(response.status).toBe(400);
  }
  await t
    .http()
    .patch(`/api/v1/admin/proxy-meshes/${ids[0]}`)
    .set(bearer(admin))
    .send({ captureKeys: ['unknown'] })
    .expect(400);
  expect(storage.put.mock.calls.length).toBe(before);
});
it('lists ACTIVE only without a token, ordered by code and with safe fields and ASSET_PUBLIC_URL', async () => {
  const template = await t.prisma.proxyMeshTemplate.findUniqueOrThrow({ where: { id: ids[0]! } });
  for (const status of ['INVALID', 'ARCHIVED'] as const) {
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...data } = template;
    const row = await t.prisma.proxyMeshTemplate.create({
      data: {
        ...data,
        checks: template.checks as Prisma.InputJsonValue,
        code: unique('hidden'),
        glbKey: unique('private'),
        status,
      },
    });
    ids.push(row.id);
  }
  const response = await t.http().get('/api/v1/proxy-meshes').expect(200);
  const row = response.body.find((r: { id: string }) => r.id === template.id);
  expect(row).toEqual({
    id: template.id,
    code: template.code,
    categorySlug: null,
    captureKeys: ['seating.armchair'],
    anchorType: 'FLOOR',
    fixtureType: 'NONE',
    bounds: { w: template.boundsWidth, d: template.boundsDepth, h: template.boundsHeight },
    ranges: {
      widthMinCm: 100,
      widthMaxCm: 400,
      depthMinCm: 40,
      depthMaxCm: 200,
      heightMinCm: 40,
      heightMaxCm: 200,
    },
    glbUrl: `${process.env.ASSET_PUBLIC_URL}/${template.glbKey}`,
  });
  const codes = response.body.map((r: { code: string }) => r.code);
  expect(codes).toEqual([...codes].sort());
  for (const id of ids.slice(2))
    expect(response.body.some((r: { id: string }) => r.id === id)).toBe(false);
  for (const field of ['glbKey', 'checks', 'createdById', 'fileSize'])
    expect(row).not.toHaveProperty(field);
});
