import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { PrismaClient } from '../generated/prisma/client';
import { ensureBucket } from '../storage/ensure-bucket';
import { validateIesFile } from './ies-validate';

/**
 * S7-02 (Işık-2): Idempotent seeder for the 24 Renoda-generated CC0-1.0 IES light profiles
 * and the 13 LightProfileType → allowed profiles mappings.
 * Unconditionally uploads all 24 `.ies` files (~100 KB total) to S3/R2 under `light-profiles/<id>.ies`
 * and upserts `light_profiles` and `light_type_profiles` in a single transaction.
 */

export interface SeedProfilesManifest {
  version: number;
  generated: string;
  licence: string;
  profiles: {
    id: string;
    name: { tr: string; en: string };
    file: string;
    symmetric: boolean;
    lumens: number;
    cct: number;
  }[];
  types: Record<string, string[]>;
}

export interface SeedLightProfilesStorage {
  put(key: string, body: Buffer, contentType: string): Promise<string>;
}

/**
 * The IES files: in the production image a runtime asset (`/app/api/assets/light-profiles`, copied by infra/docker/api.Dockerfile
 * from the seed directory, which the image drops), in the repo `prisma/seed/ies`. The same relative paths work from `src/catalog`
 * and from `dist/catalog`.
 */
export function defaultIesSeedDir(candidates: readonly string[] = [
  resolve(__dirname, '../../assets/light-profiles'),
  resolve(__dirname, '../../prisma/seed/ies'),
]): string {
  const found = candidates.find((dir) => existsSync(resolve(dir, 'profiles.json')));
  if (!found) throw new Error(`light-profiles: no profiles.json in ${candidates.join(' or ')}`);
  return found;
}

/**
 * The public URL of a seeded file: `ASSET_PUBLIC_URL/<key>`, the same base the API's StorageService serves every asset from
 * (in production the public custom domain of the bucket; the S3 endpoint itself is not publicly readable). Without it (a bare
 * dev script) the path-style endpoint URL, as before.
 */
export function s3PublicUrl(env: NodeJS.ProcessEnv, key: string): string {
  const publicBase = env.ASSET_PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (publicBase) return `${publicBase}/${key}`;
  const endpoint = (env.S3_ENDPOINT ?? 'http://localhost:9010').replace(/\/$/, '');
  const bucket = env.S3_BUCKET ?? 'keyif';
  return `${endpoint}/${bucket}/${key}`;
}

/** Settings the production seed must have: no development default (endpoint, bucket, `keyifadmin`) may stand in for them. */
const PRODUCTION_STORAGE_SETTINGS = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'ASSET_PUBLIC_URL'] as const;

export function missingProductionStorageSettings(env: NodeJS.ProcessEnv): string[] {
  if (env.NODE_ENV !== 'production') return [];
  return PRODUCTION_STORAGE_SETTINGS.filter((name) => !env[name]?.trim());
}

/**
 * The files keep fixed keys (`light-profiles/<id>.ies`), so a day rather than a year `immutable`: a corrected file reaches the
 * browsers within a day of a re-seed.
 */
export const LIGHT_PROFILE_CACHE_CONTROL = 'public, max-age=86400';

export async function createEnvLightProfileStorage(env: NodeJS.ProcessEnv): Promise<SeedLightProfilesStorage> {
  const missing = missingProductionStorageSettings(env);
  if (missing.length) throw new Error(`light-profiles: production storage settings missing: ${missing.join(', ')}`);
  const bucket = env.S3_BUCKET ?? 'keyif';
  const client = new S3Client({
    endpoint: env.S3_ENDPOINT || undefined,
    region: env.S3_REGION ?? 'auto',
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID ?? 'keyifadmin',
      secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? 'keyifsecret',
    },
    forcePathStyle: (env.S3_FORCE_PATH_STYLE ?? 'true') !== 'false',
  });
  // Production never creates or reconfigures the bucket (ensure-bucket.ts): the R2 asset token may be object-scoped.
  if (env.NODE_ENV !== 'production') await ensureBucket(client, bucket);
  return {
    async put(key: string, body: Buffer, contentType: string): Promise<string> {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: LIGHT_PROFILE_CACHE_CONTROL,
        }),
      );
      return s3PublicUrl(env, key);
    },
  };
}

export function assertExpectedDatabase(databaseUrl: string, expectDatabase: string | undefined): void {
  if (!expectDatabase || !expectDatabase.trim()) {
    throw new Error('Refusing to seed light profiles without --expect-database <name>.');
  }
  const actual = new URL(databaseUrl).pathname.replace(/^\//, '');
  if (actual !== expectDatabase.trim()) {
    throw new Error(`Database mismatch: DATABASE_URL points to "${actual}", expected "${expectDatabase.trim()}".`);
  }
}

/**
 * What `seedLightProfiles` would write, without writing: reads the manifest, checks every file exists and passes
 * `validateIesFile`, and every type mapping names a profile of the manifest. Throws on the first problem (the CLI dry run).
 */
export function inspectSeedProfiles(iesDir: string = defaultIesSeedDir()): { profiles: number; typeMappings: number } {
  const manifest = JSON.parse(readFileSync(resolve(iesDir, 'profiles.json'), 'utf8')) as SeedProfilesManifest;
  const ids = new Set<string>();
  for (const entry of manifest.profiles) {
    validateIesFile(readFileSync(resolve(iesDir, entry.file)));
    ids.add(entry.id);
  }
  let typeMappings = 0;
  for (const [lightType, profileIds] of Object.entries(manifest.types)) {
    for (const id of profileIds) {
      if (!ids.has(id)) throw new Error(`light-profiles: type ${lightType} names unknown profile ${id}`);
      typeMappings++;
    }
  }
  return { profiles: manifest.profiles.length, typeMappings };
}

export async function seedLightProfiles(
  prisma: PrismaClient,
  storage: SeedLightProfilesStorage,
  iesDir: string = defaultIesSeedDir(),
): Promise<{ profiles: number; typeMappings: number }> {
  const manifest = JSON.parse(readFileSync(resolve(iesDir, 'profiles.json'), 'utf8')) as SeedProfilesManifest;

  const prepared: {
    id: string;
    nameTr: string;
    nameEn: string;
    iesKey: string;
    iesUrl: string;
    sha256: string;
    symmetric: boolean;
    lumens: number;
    cct: number;
    licence: string;
    sortOrder: number;
  }[] = [];

  for (let i = 0; i < manifest.profiles.length; i++) {
    const entry = manifest.profiles[i]!;
    const bytes = readFileSync(resolve(iesDir, entry.file));
    const validated = validateIesFile(bytes);
    const iesKey = `light-profiles/${entry.id}.ies`;
    const iesUrl = await storage.put(iesKey, bytes, 'text/plain; charset=utf-8');
    prepared.push({
      id: entry.id,
      nameTr: entry.name.tr,
      nameEn: entry.name.en,
      iesKey,
      iesUrl,
      sha256: validated.sha256,
      symmetric: entry.symmetric,
      lumens: entry.lumens,
      cct: entry.cct,
      licence: 'CC0-1.0',
      sortOrder: i,
    });
  }

  const mappings: { lightType: string; profileId: string; sortOrder: number }[] = [];
  for (const [lightType, profileIds] of Object.entries(manifest.types)) {
    for (let i = 0; i < profileIds.length; i++) {
      mappings.push({ lightType, profileId: profileIds[i]!, sortOrder: i });
    }
  }

  await prisma.$transaction(async (tx) => {
    for (const p of prepared) {
      await tx.lightProfile.upsert({
        where: { id: p.id },
        create: p,
        update: {
          nameTr: p.nameTr,
          nameEn: p.nameEn,
          iesKey: p.iesKey,
          iesUrl: p.iesUrl,
          sha256: p.sha256,
          symmetric: p.symmetric,
          lumens: p.lumens,
          cct: p.cct,
          licence: p.licence,
          sortOrder: p.sortOrder,
        },
      });
    }
    await tx.lightTypeProfile.deleteMany({});
    if (mappings.length > 0) {
      await tx.lightTypeProfile.createMany({ data: mappings });
    }
  });

  return { profiles: prepared.length, typeMappings: mappings.length };
}
