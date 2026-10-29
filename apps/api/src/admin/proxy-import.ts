import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ProxyMeshFields } from './admin-proxy-meshes.controller';
import { assertCaptureKeys, assertRanges } from './proxy-fields';
import { allPassed, inspectGlb, proxyChecks } from './glb-inspect';
import { type PrismaClient, type Prisma, FixtureType } from '../generated/prisma/client';
import { type StorageService } from '../storage/storage.service';

export interface ProxyManifestEntry extends Omit<ProxyMeshFields, 'categoryId'> {
  file: string;
  categorySlug: string | null;
}
export function validateProxyManifest(value: unknown): ProxyManifestEntry[] {
  if (!Array.isArray(value) || !value.length || value.length > 40)
    throw new Error('Manifest must contain 1–40 templates');
  const codes = new Set<string>();
  return value.map((entry) => {
    const { file, categorySlug, ...fields } = entry as ProxyManifestEntry;
    if (typeof file !== 'string' || !/^[a-z0-9-]+\.glb$/.test(file))
      throw new Error('Unsafe GLB path');
    if (
      categorySlug !== null &&
      (typeof categorySlug !== 'string' || !/^[a-z0-9-]+$/.test(categorySlug))
    )
      throw new Error('Invalid category slug');
    const dto = plainToInstance(ProxyMeshFields, fields);
    const errors = validateSync(dto, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length) throw new Error(`Invalid fields: ${fields.code ?? file}`);
    assertRanges(dto);
    assertCaptureKeys(dto.captureKeys ?? []);
    if (codes.has(dto.code)) throw new Error(`Duplicate code: ${dto.code}`);
    codes.add(dto.code);
    return { ...dto, file, categorySlug };
  });
}

export interface ImportOptions {
  directory: string;
  dryRun: boolean;
  adminEmail: string;
  production?: boolean;
  yes?: boolean;
  ensureBucket?: boolean;
  allowPartial?: boolean;
}
export type ImportStorage = Pick<StorageService, 'newKey' | 'put' | 'delete'> & {
  checkBucket: (options: Pick<ImportOptions, 'production' | 'ensureBucket'>) => Promise<void>;
};
/** All IO is injected: tests never reach a database or a bucket. Dry-run only reads local files. */
export async function importProxyMeshes(
  entries: unknown,
  options: ImportOptions,
  db?: PrismaClient,
  storage?: ImportStorage,
  print: (line: string) => void = console.log,
) {
  if (!options.adminEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(options.adminEmail))
    throw new Error('--admin <email> is required');
  if (!options.dryRun && options.production && !options.yes)
    throw new Error('Production requires --yes');
  if (!Array.isArray(entries) || !entries.length || entries.length > 40)
    throw new Error('Manifest must contain 1–40 templates');
  const counts = { created: 0, skipped: 0, invalid: 0, wouldCreate: 0 };
  const codes = new Set<string>();
  const validated = entries.flatMap((entry) => {
    try {
      const valid = validateProxyManifest([entry])[0]!;
      if (codes.has(valid.code)) throw new Error(`Duplicate code: ${valid.code}`);
      codes.add(valid.code);
      return [valid];
    } catch (error) {
      counts.invalid++;
      print(`invalid manifest entry: ${String(error)}`);
      return [];
    }
  });
  // Validate every asset before any upload or policy mutation.
  let total = 0;
  const assets = await Promise.all(
    validated.map(async (entry) => {
      try {
        const bytes = await readFile(path.join(options.directory, entry.file));
        const glb = inspectGlb(bytes);
        const checks = proxyChecks(glb, bytes.length, entry, entry.anchorType);
        total += bytes.length;
        if (!allPassed(checks) || bytes.length > 100 * 1024 || glb.triangles > 5000)
          throw new Error('GLB checks or starter caps failed');
        return { entry, bytes, glb, checks };
      } catch (error) {
        counts.invalid++;
        print(`invalid ${entry.code}: ${String(error)}`);
        return null;
      }
    }),
  );
  if (total > 2 * 1024 * 1024) throw new Error('Starter library exceeds 2 MB');
  if (options.dryRun) {
    for (const asset of assets)
      if (asset) {
        counts.wouldCreate++;
        print(`dry-run valid ${asset.entry.code}`);
      }
    print(
      `created 0 / skipped 0 / invalid ${counts.invalid} / would-create ${counts.wouldCreate} (offline; existing codes and admin checked on import)`,
    );
    return counts;
  }
  if (counts.invalid && !options.allowPartial)
    throw new Error(
      `${counts.invalid} invalid entries; no uploads performed. Fix them or use --allow-partial.`,
    );
  if (!db || !storage) throw new Error('Database and storage required for import');
  const columns = await db.$queryRaw<{ present: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
      AND table_name = 'proxy_mesh_templates' AND column_name = 'capture_keys') AS present
  `;
  if (!columns[0]?.present)
    throw new Error('Proxy capture_keys column is missing; apply the migration first.');
  const admin = await db.user.findFirst({
    where: { email: options.adminEmail, role: 'ADMIN', status: 'ACTIVE', deletedAt: null },
    select: { id: true, adminMember: { select: { status: true } } },
  });
  if (!admin || admin.adminMember?.status !== 'ACTIVE')
    throw new Error('An active admin account is required');
  const categories = new Map<string, string>();
  for (const asset of assets) {
    if (!asset?.entry.categorySlug) continue;
    const category = await db.category.findUnique({
      where: { slug: asset.entry.categorySlug },
      select: { id: true },
    });
    if (!category) throw new Error(`Unknown category slug: ${asset.entry.categorySlug}`);
    categories.set(asset.entry.categorySlug, category.id);
  }
  await storage.checkBucket(options);
  for (const asset of assets) {
    if (!asset) continue;
    const { entry, bytes, glb, checks } = asset;
    if (
      await db.proxyMeshTemplate.findUnique({ where: { code: entry.code }, select: { id: true } })
    ) {
      counts.skipped++;
      print(`skipped ${entry.code}`);
      continue;
    }
    const key = storage.newKey('proxy-meshes', 'glb');
    await storage.put(key, bytes, 'model/gltf-binary', 'public, max-age=31536000, immutable');
    try {
      await db.$transaction(async (tx) => {
        const row = await tx.proxyMeshTemplate.create({
          data: {
            code: entry.code,
            name: entry.name.trim(),
            captureKeys: entry.captureKeys ?? [],
            categoryId: entry.categorySlug ? categories.get(entry.categorySlug)! : null,
            widthMinCm: entry.widthMinCm,
            widthMaxCm: entry.widthMaxCm,
            depthMinCm: entry.depthMinCm,
            depthMaxCm: entry.depthMaxCm,
            heightMinCm: entry.heightMinCm,
            heightMaxCm: entry.heightMaxCm,
            anchorType: entry.anchorType,
            fixtureType: entry.fixtureType ?? FixtureType.NONE,
            glbKey: key,
            fileSize: bytes.length,
            triangleCount: glb.triangles,
            boundsWidth: glb.size.width,
            boundsDepth: glb.size.depth,
            boundsHeight: glb.size.height,
            status: 'ACTIVE',
            checks: { ...checks },
            createdById: admin.id,
          },
        });
        await tx.adminAuditLog.create({
          data: {
            actorId: admin.id,
            action: 'proxy_mesh.import',
            targetType: 'proxy_mesh',
            targetId: row.id,
            targetLabel: row.name,
            metadata: { code: row.code, checks: { ...checks } } as Prisma.InputJsonValue,
          },
        });
      });
      counts.created++;
      print(`created ${entry.code}`);
    } catch (error) {
      await storage.delete(key);
      if ((error as { code?: string }).code === 'P2002') {
        counts.skipped++;
        print(`skipped ${entry.code} (concurrent insert)`);
      } else throw error;
    }
  }
  print(`created ${counts.created} / skipped ${counts.skipped} / invalid ${counts.invalid}`);
  return counts;
}
