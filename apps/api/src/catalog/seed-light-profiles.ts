import { readFileSync } from 'node:fs';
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

export function defaultIesSeedDir(): string {
  return resolve(__dirname, '../../prisma/seed/ies');
}

export function s3PublicUrl(env: NodeJS.ProcessEnv, key: string): string {
  const publicBase = env.S3_PUBLIC_URL?.replace(/\/$/, '');
  if (publicBase) return `${publicBase}/${key}`;
  const endpoint = (env.S3_ENDPOINT ?? 'http://localhost:9010').replace(/\/$/, '');
  const bucket = env.S3_BUCKET ?? 'keyif';
  return `${endpoint}/${bucket}/${key}`;
}

export async function createEnvLightProfileStorage(env: NodeJS.ProcessEnv): Promise<SeedLightProfilesStorage> {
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
  await ensureBucket(client, bucket);
  return {
    async put(key: string, body: Buffer, contentType: string): Promise<string> {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: 'public, max-age=31536000, immutable',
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
