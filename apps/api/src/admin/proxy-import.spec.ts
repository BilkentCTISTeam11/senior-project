import { expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { CAPTURE_REGISTRY, CAPTURE_CATEGORY_SLUGS, getCaptureKeyDef } from '@keyif/scene-schema';
import { importProxyMeshes, validateProxyManifest, type ImportStorage } from './proxy-import';
import { type PrismaClient } from '../generated/prisma/client';
import { inspectGlb } from './glb-inspect';
import { assertCaptureKeys, parseCaptureKeys } from './proxy-fields';
const directory = path.resolve(__dirname, '../../../../seed/proxy-meshes');
const manifest = async () =>
  validateProxyManifest(JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8')));
it('ships live slugs and canonical keys, ordered ranges and checked GLBs within caps', async () => {
  const entries = await manifest();
  for (const entry of entries) {
    expect(CAPTURE_CATEGORY_SLUGS).toContain(entry.categorySlug);
    for (const key of entry.captureKeys!)
      expect(getCaptureKeyDef(key)?.allowedAnchors).toContain(entry.anchorType);
    const glb = inspectGlb(await readFile(path.join(directory, entry.file)));
    for (const [axis, metres] of Object.entries(glb.size)) {
      expect(entry[`${axis}MinCm` as keyof typeof entry]).toBe(
        Math.max(1, Math.round(metres * 100)),
      );
      expect(entry[`${axis}MaxCm` as keyof typeof entry]).toBe(
        Math.max(1, Math.round(metres * 100)),
      );
    }
    if (entry.code === 'kenney-basin') expect(glb.min[2]).toBeCloseTo(0);
    for (const key of entry.captureKeys!)
      expect(CAPTURE_REGISTRY.find((def) => def.key === key)?.deprecated).toBeUndefined();
  }
  const result = await importProxyMeshes(
    entries,
    { directory, dryRun: true, adminEmail: 'owner@example.com' },
    undefined,
    undefined,
    () => {},
  );
  expect(result).toEqual({ created: 0, skipped: 0, invalid: 0, wouldCreate: entries.length });
});
it('parses multipart arrays/csv and rejects unknown, aliases, prefixes and non-item roles', () => {
  expect(parseCaptureKeys('["seating.sofa"]')).toEqual(['seating.sofa']);
  for (const value of [
    '["seating.sofa","seating.sofa"]',
    'seating.sofa, seating.sofa',
    ['seating.sofa', 'seating.sofa'],
  ])
    expect(parseCaptureKeys(value)).toEqual(['seating.sofa']);
  expect(parseCaptureKeys('seating.sofa, seating.corner_sofa')).toEqual([
    'seating.sofa',
    'seating.corner_sofa',
  ]);
  assertCaptureKeys([]);
  assertCaptureKeys(['bathroom.toilet']);
  for (const value of [
    ['unknown'],
    ['structure.column'],
    ['openings.door'],
    ['surfaces.floor'],
    ['sofa'],
    ['seating.sofa.future'],
    '[broken',
    [12],
  ])
    expect(() => assertCaptureKeys(value)).toThrow();
});
it('aborts before any IO mutation for invalid entries unless partial import is explicit', async () => {
  const { db, storage } = stubs();
  const entry = (await manifest())[0]!;
  const options = { directory, dryRun: false, adminEmail: 'owner@example.com' };
  for (const invalid of [
    { ...entry, code: 'bad-asset', file: 'missing.glb' },
    { ...entry, code: 'bad-key', captureKeys: ['unknown'] },
  ]) {
    await expect(
      importProxyMeshes(
        [entry, invalid],
        options,
        db as unknown as PrismaClient,
        storage,
        () => {},
      ),
    ).rejects.toThrow('--allow-partial');
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(storage.checkBucket).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
  }
  const result = await importProxyMeshes(
    [entry, { ...entry, code: 'bad-asset', file: 'missing.glb' }],
    { ...options, allowPartial: true },
    db as unknown as PrismaClient,
    storage,
    () => {},
  );
  expect(result).toMatchObject({ created: 1, invalid: 1 });
  expect(storage.put).toHaveBeenCalledTimes(1);
});
it('requires the capture_keys migration before touching storage', async () => {
  const { db, storage } = stubs();
  db.$queryRaw.mockResolvedValueOnce([{ present: false }]);
  await expect(
    importProxyMeshes(
      [(await manifest())[0]!],
      { directory, dryRun: false, adminEmail: 'owner@example.com' },
      db as unknown as PrismaClient,
      storage,
      () => {},
    ),
  ).rejects.toThrow('apply the migration first');
  expect(storage.checkBucket).not.toHaveBeenCalled();
  expect(storage.put).not.toHaveBeenCalled();
});
it('rejects malformed manifests, reversed ranges, unsafe files and duplicate codes', async () => {
  const entry = (await manifest())[0]!;
  for (const value of [
    [{ ...entry, widthMinCm: entry.widthMaxCm + 1 }],
    [{ ...entry, file: '../sofa.glb' }],
    [{ ...entry, widthMinCm: 0 }],
    [{ ...entry, extra: 1 }],
    [entry, entry],
  ])
    expect(() => validateProxyManifest(value)).toThrow();
});
function stubs() {
  const storage: ImportStorage = {
    newKey: vi.fn(() => 'proxy-meshes/test.glb'),
    put: vi.fn(),
    delete: vi.fn(),
    checkBucket: vi.fn(),
  };
  const tx = {
    proxyMeshTemplate: {
      create: vi.fn().mockResolvedValue({ id: 'new', code: 'kenney-sofa', name: 'Sofa' }),
    },
    adminAuditLog: { create: vi.fn() },
  };
  const db = {
    $queryRaw: vi.fn().mockResolvedValue([{ present: true }]),
    user: {
      findFirst: vi.fn().mockResolvedValue({ id: 'admin', adminMember: { status: 'ACTIVE' } }),
    },
    category: { findUnique: vi.fn().mockResolvedValue({ id: 'category' }) },
    proxyMeshTemplate: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn(async (fn) => fn(tx)),
  };
  return { db, tx, storage };
}
it('dry-run touches neither injected database nor storage, and requires admin/production acknowledgement', async () => {
  const { db, storage } = stubs();
  const entries = await manifest();
  const options = { directory, dryRun: true, adminEmail: 'owner@example.com' };
  await importProxyMeshes(entries, options, db as unknown as PrismaClient, storage, () => {});
  expect(db.user.findFirst).not.toHaveBeenCalled();
  expect(storage.checkBucket).not.toHaveBeenCalled();
  expect(storage.put).not.toHaveBeenCalled();
  await expect(importProxyMeshes(entries, { ...options, adminEmail: '' })).rejects.toThrow(
    '--admin',
  );
  await expect(importProxyMeshes(entries, { ...options, production: true })).resolves.toMatchObject(
    { invalid: 0 },
  );
  await expect(
    importProxyMeshes(entries, { ...options, dryRun: false, production: true }),
  ).rejects.toThrow('--yes');
});
it('create-only skips admin edits and records successful imports atomically with stubbed IO', async () => {
  const { db, tx, storage } = stubs();
  const entry = (await manifest())[0]!;
  db.proxyMeshTemplate.findUnique.mockResolvedValueOnce({ id: 'existing' } as never);
  const result = await importProxyMeshes(
    [entry, { ...entry, code: 'another-sofa' }],
    { directory, dryRun: false, adminEmail: 'owner@example.com' },
    db as unknown as PrismaClient,
    storage,
    () => {},
  );
  expect(result.created).toBe(1);
  expect(result.skipped).toBe(1);
  expect(storage.put).toHaveBeenCalledTimes(1);
  expect(tx.adminAuditLog.create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ action: 'proxy_mesh.import', actorId: 'admin' }),
    }),
  );
  expect(tx.proxyMeshTemplate.create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ captureKeys: entry.captureKeys, createdById: 'admin' }),
    }),
  );
});
it('deletes an uploaded object when a create races, and never uploads invalid bytes', async () => {
  const { db, tx, storage } = stubs();
  const entry = (await manifest())[0]!;
  tx.proxyMeshTemplate.create.mockRejectedValueOnce({ code: 'P2002' });
  const options = { directory, dryRun: false, adminEmail: 'owner@example.com' };
  const result = await importProxyMeshes(
    [entry],
    options,
    db as unknown as PrismaClient,
    storage,
    () => {},
  );
  expect(result.skipped).toBe(1);
  expect(storage.delete).toHaveBeenCalledWith('proxy-meshes/test.glb');
  vi.mocked(storage.put).mockClear();
  const invalid = await importProxyMeshes(
    [{ ...entry, file: 'missing.glb' }],
    { ...options, allowPartial: true },
    db as unknown as PrismaClient,
    storage,
    () => {},
  );
  expect(invalid.invalid).toBe(1);
  expect(storage.put).not.toHaveBeenCalled();
});
