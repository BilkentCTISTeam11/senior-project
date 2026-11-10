import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { hostname as osHostname } from 'node:os';
import { PrismaPg } from '@prisma/adapter-pg';
import { z } from 'zod';
import { DETECTOR_COMPUTE_UNITS, DETECTOR_MAX_BYTES, DETECTOR_VERSION, SHA256_HEX, detectorStorageKey } from '../capture/detector-registry';
import { privateBucketCredentials, privateStorageProblems, type PrivateS3Options } from '../config/private-storage.config';
import { Prisma, PrismaClient } from '../generated/prisma/client';
import { PrivateObjectExistsError, PrivateStorageService, type PrivateObjectHead } from '../storage/private-storage.service';

/**
 * M9-1a §5: registers an on-device detector model in the private bucket and the `detector_models` table.
 *
 *   detector-register <archive.aar> <model.json> [--activate] [--expect-database NAME] [--yes]
 *   detector-register --deactivate <version> [--expect-database NAME] [--yes]
 *   detector-register --activate-version <version> [--expect-database NAME] [--yes]     (rollback without the archive on disk)
 *
 * `--local-only` (M9-1g) refuses unless DATABASE_URL and S3_ENDPOINT point at this machine (loopback or its own hostname); it is
 * opt-in because the same CLI is the live path (infra/detector-register.sh).
 *
 * Local: `pnpm --filter @keyif/api detector:register -- ...`. Live: only through infra/detector-register.sh (the api image,
 * `node /app/api/dist/scripts/detector-register.js`, archive and sidecar mounted read-only; docs/ops/deploy-ai-server.md).
 *
 * - No .env file is loaded: DATABASE_URL, S3_ENDPOINT and S3_PRIVATE_BUCKET must be set explicitly in the environment, plus
 *   the private token (S3_PRIVATE_ACCESS_KEY_ID / S3_PRIVATE_SECRET_ACCESS_KEY; outside production the asset token
 *   S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY may stand in). The rules of config/private-storage.config.ts apply.
 * - Without `--yes` it is a dry run: it checks everything, prints the plan and writes nothing.
 * - The archive and the sidecar `model.json` come from ml/detector-train/tools/make_model_bundle.py; the sidecar is:
 *     { "version": "m42-2026-10-30", "archiveSha256": "<sha256 of the .aar>", "classOrderSha256": "<sha256 of the compact
 *       JSON label list>", "labels": ["chair", ...], "runId": "...", "trainingExport": "...", "epoch": 42, "contract": {...},
 *       "bytes": 16598384, "computeUnits": "cpuAndGPU" }
 *   `computeUnits` is optional (M9-1g): the Core ML compute units the phone must load this model with; absent = the phone default.
 *   The archive's sha256 must equal `archiveSha256` and its size `bytes` (when given); `classOrderSha256` must be the sha256
 *   of JSON.stringify(labels) (the value export_coreml.py writes into the model metadata as `class_order_sha256`).
 * - The object is looked up (HeadObject, read-only) in the dry run too, so a wrong token or bucket shows before `--yes`.
 * - Versions are immutable: a version already registered with the same archive is only (re)activated with `--activate`
 *   (the rollback path), and only while the stored object still has its size and sha256; with another archive it is refused.
 * - New objects are written with `If-None-Match: *`; an object an earlier failed run left is reused when it holds exactly this
 *   archive and refused otherwise. Production makes no bucket-level call (the owner provisions the bucket).
 * - `--activate` deactivates the active model in the same transaction (at most one is active, partial unique index).
 * - `--deactivate <version>`: the endpoint then answers DETECTOR_NONE until another model is activated.
 * Exit codes: 0 done or dry run, 1 refused or failed, 2 usage.
 */

export type CliArgs =
  | { mode: 'register'; archive: string; sidecar: string; activate: boolean; yes: boolean; expectDatabase?: string; localOnly: boolean }
  | { mode: 'deactivate'; version: string; yes: boolean; expectDatabase?: string; localOnly: boolean }
  | { mode: 'activate'; version: string; yes: boolean; expectDatabase?: string; localOnly: boolean };

export class UsageError extends Error {}

const USAGE =
  'usage: detector-register <archive.aar> <model.json> [--activate] [--expect-database NAME] [--yes]\n' +
  '       detector-register --deactivate <version> [--expect-database NAME] [--yes]\n' +
  '       detector-register --activate-version <version> [--expect-database NAME] [--yes]\n' +
  '       (any form) --local-only: refuse unless the database and the storage endpoint are on this machine';

export function parseArgs(argv: readonly string[]): CliArgs {
  const positional: string[] = [];
  let activate = false;
  let yes = false;
  let deactivate: string | undefined;
  let activateVersion: string | undefined;
  let localOnly = false;
  let expectDatabase: string | undefined;
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  const valueOf = (name: string, i: number): string => {
    const value = args[i];
    if (!value || value.startsWith('--')) throw new UsageError(`${name} needs a value`);
    return value;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--help' || arg === '-h') throw new UsageError('help');
    else if (arg === '--activate') activate = true;
    else if (arg === '--yes') yes = true;
    else if (arg === '--local-only') localOnly = true;
    else if (arg === '--activate-version') {
      if (activateVersion !== undefined) throw new UsageError('--activate-version is given twice');
      activateVersion = valueOf('--activate-version', ++i);
    }
    else if (arg === '--deactivate') {
      if (deactivate !== undefined) throw new UsageError('--deactivate is given twice');
      deactivate = valueOf('--deactivate', ++i);
    } else if (arg === '--expect-database') expectDatabase = valueOf('--expect-database', ++i);
    else if (arg.startsWith('-')) throw new UsageError(`unknown option ${arg}`);
    else positional.push(arg);
  }
  if (deactivate !== undefined && activateVersion !== undefined) throw new UsageError('--deactivate and --activate-version exclude each other');
  if (deactivate !== undefined) {
    if (positional.length || activate) throw new UsageError('--deactivate takes no archive, sidecar or --activate');
    if (!DETECTOR_VERSION.test(deactivate)) throw new UsageError(`version must match ${DETECTOR_VERSION.source}`);
    return { mode: 'deactivate', version: deactivate, yes, expectDatabase, localOnly };
  }
  if (activateVersion !== undefined) {
    if (positional.length || activate) throw new UsageError('--activate-version takes no archive, sidecar or --activate');
    if (!DETECTOR_VERSION.test(activateVersion)) throw new UsageError(`version must match ${DETECTOR_VERSION.source}`);
    return { mode: 'activate', version: activateVersion, yes, expectDatabase, localOnly };
  }
  if (positional.length !== 2) throw new UsageError('expected <archive.aar> <model.json>');
  const [archive, sidecar] = positional as [string, string];
  if (!archive.endsWith('.aar')) throw new UsageError('the archive must be an Apple Archive (.aar)');
  if (!sidecar.endsWith('.json')) throw new UsageError('the sidecar must be a .json file');
  return { mode: 'register', archive, sidecar, activate, yes, expectDatabase, localOnly };
}

/** Printable ASCII, so Python's json.dumps (export_coreml.py) and JSON.stringify give the same bytes. */
const LABEL = /^[\x20-\x7e]{1,64}$/;
/** Printable ASCII only: these are printed to the operator's terminal and stored (no control, bidi or format characters). */
const PRINTABLE = /^[\x20-\x7e]+$/;

export const sidecarSchema = z.object({
  version: z.string().regex(DETECTOR_VERSION, `must match ${DETECTOR_VERSION.source}`),
  archiveSha256: z.string().regex(SHA256_HEX, 'must be a lower-case hex sha256'),
  classOrderSha256: z.string().regex(SHA256_HEX, 'must be a lower-case hex sha256'),
  labels: z
    .array(z.string().regex(LABEL, 'must be 1-64 printable ASCII characters'))
    .min(1)
    .max(1000)
    .refine((labels) => new Set(labels).size === labels.length, 'must be unique'),
  runId: z.string().trim().min(1).max(200).regex(PRINTABLE, 'must be printable ASCII'),
  trainingExport: z.string().trim().min(1).max(500).regex(PRINTABLE, 'must be printable ASCII'),
  /** Written by make_model_bundle.py; when present it must equal the archive's size. */
  bytes: z.number().int().positive().optional(),
  epoch: z.number().int().nonnegative(),
  /** M9-1g: Core ML compute units the phone must use for this model; absent = the phone default. */
  computeUnits: z.enum(DETECTOR_COMPUTE_UNITS).optional(),
  contract: z.record(z.string(), z.unknown()),
});
export type Sidecar = z.infer<typeof sidecarSchema>;

const SIDECAR_MAX_BYTES = 1024 * 1024;

export const sha256Hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

export interface Artefact {
  sidecar: Sidecar;
  archive: Buffer;
  sha256: string;
  bytes: number;
}

/** Reads and checks the archive and its sidecar; throws a message for the operator on any mismatch. */
export async function readArtefact(archivePath: string, sidecarPath: string): Promise<Artefact> {
  const sidecarStat = await stat(sidecarPath);
  if (!sidecarStat.isFile() || sidecarStat.size > SIDECAR_MAX_BYTES) throw new Error(`${sidecarPath}: not a file of at most 1 MB`);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(sidecarPath, 'utf8'));
  } catch {
    throw new Error(`${sidecarPath}: not valid JSON`);
  }
  const parsed = sidecarSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${sidecarPath}: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'} ${i.message}`).join('; ')}`);
  }
  const sidecar = parsed.data;
  if (sha256Hex(JSON.stringify(sidecar.labels)) !== sidecar.classOrderSha256) {
    throw new Error(`${sidecarPath}: classOrderSha256 is not the sha256 of the label list`);
  }
  const archiveStat = await stat(archivePath);
  if (!archiveStat.isFile()) throw new Error(`${archivePath}: not a file`);
  if (archiveStat.size < 1 || archiveStat.size > DETECTOR_MAX_BYTES) {
    throw new Error(`${archivePath}: ${archiveStat.size} bytes; the archive must be 1 byte to ${DETECTOR_MAX_BYTES} bytes (64 MB)`);
  }
  const archive = await readFile(archivePath);
  const sha256 = sha256Hex(archive);
  if (sha256 !== sidecar.archiveSha256) {
    throw new Error(`archive sha256 ${sha256} does not match the sidecar's archiveSha256 ${sidecar.archiveSha256}`);
  }
  if (sidecar.bytes !== undefined && sidecar.bytes !== archive.length) {
    throw new Error(`archive is ${archive.length} bytes, the sidecar says ${sidecar.bytes}`);
  }
  return { sidecar, archive, sha256, bytes: archive.length };
}

export interface RegistryRow {
  id: string;
  version: string;
  sha256: string;
  bytes: number;
  classOrderSha256: string;
  computeUnits: string | null;
  active: boolean;
}

export interface NewModel {
  version: string;
  sha256: string;
  bytes: number;
  storageKey: string;
  classOrderSha256: string;
  labelsCount: number;
  runId: string;
  trainingExport: string;
  computeUnits: string | null;
}

/** The database operations the CLI needs (Prisma in production; a fake in the unit tests). */
export interface RegistryDb {
  currentDatabase(): Promise<string>;
  findByVersion(version: string): Promise<RegistryRow | null>;
  findActive(): Promise<RegistryRow | null>;
  /** Inserts the row; with `activate` the previously active row is deactivated in the same transaction. */
  insert(model: NewModel, activate: boolean): Promise<void>;
  /** Activates an existing row, deactivating the previously active one in the same transaction. */
  activate(version: string): Promise<void>;
  /** true when a row was active and is now inactive. */
  deactivate(version: string): Promise<boolean>;
  close(): Promise<void>;
}

export type RegistryStorage = Pick<PrivateStorageService, 'put' | 'head' | 'ensureBucket'>;

export interface Deps {
  openDb: (url: string) => RegistryDb;
  openStorage: (options: PrivateS3Options) => RegistryStorage;
  out: (line: string) => void;
  err: (line: string) => void;
}

const ROW_SELECT = { id: true, version: true, sha256: true, bytes: true, classOrderSha256: true, computeUnits: true, active: true } as const;

export function prismaRegistryDb(url: string): RegistryDb {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  // Serializable: two concurrent activations cannot both pass; the partial unique index is the backstop.
  const tx = <T>(fn: (db: Prisma.TransactionClient) => Promise<T>) =>
    prisma.$transaction(fn, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  return {
    async currentDatabase() {
      const [row] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
      return row!.db;
    },
    findByVersion: (version) => prisma.detectorModel.findUnique({ where: { version }, select: ROW_SELECT }),
    findActive: () => prisma.detectorModel.findFirst({ where: { active: true }, select: ROW_SELECT }),
    insert: (model, activate) =>
      tx(async (db) => {
        if (activate) await db.detectorModel.updateMany({ where: { active: true }, data: { active: false } });
        await db.detectorModel.create({ data: { ...model, active: activate } });
      }),
    activate: (version) =>
      tx(async (db) => {
        await db.detectorModel.updateMany({ where: { active: true, version: { not: version } }, data: { active: false } });
        await db.detectorModel.update({ where: { version }, data: { active: true } });
      }),
    deactivate: async (version) =>
      (await prisma.detectorModel.updateMany({ where: { version, active: true }, data: { active: false } })).count === 1,
    close: () => prisma.$disconnect(),
  };
}

export const defaultDeps: Deps = {
  openDb: prismaRegistryDb,
  openStorage: (options) => new PrivateStorageService(options),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

/** Host and database of a connection string, never the credentials. */
function describeDatabase(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || '5432'}${parsed.pathname}`;
  } catch {
    return '(unparsable DATABASE_URL)';
  }
}

/** Hosts that are this machine: loopback, `localhost` and the machine's own hostname (with or without `.local`). */
export function isLocalHost(host: string, machine: string = osHostname()): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, '');
  const own = machine.toLowerCase();
  return name === 'localhost' || name === '::1' || /^127(\.\d{1,3}){3}$/.test(name) || name === own || `${name}.local` === own || name === `${own}.local`;
}

/** `--local-only`: a reason to refuse when the database or the storage endpoint is not on this machine. */
export function localOnlyProblem(url: string, endpoint: string, machine?: string): string | null {
  const hostOf = (value: string): string | null => {
    try {
      return new URL(value).hostname;
    } catch {
      return null;
    }
  };
  for (const [what, value] of [['DATABASE_URL', url], ['S3_ENDPOINT', endpoint]] as const) {
    const host = hostOf(value);
    if (!host || !isLocalHost(host, machine)) return `--local-only: ${what} host "${host ?? '(unparsable)'}" is not this machine`;
  }
  return null;
}

/** Explicit settings only; returns the private store's options or a reason to refuse. */
export function resolveTarget(env: NodeJS.ProcessEnv): { url: string; storage: PrivateS3Options } | { refusal: string } {
  const missing = ['DATABASE_URL', 'S3_ENDPOINT', 'S3_PRIVATE_BUCKET'].filter((name) => !env[name]?.trim());
  if (missing.length) {
    return { refusal: `set ${missing.join(', ')} explicitly in the environment (no .env file is read)` };
  }
  const problems = privateStorageProblems(env);
  if (problems.length) return { refusal: problems.map((p) => `${p.path}: ${p.message}`).join('; ') };
  const credentials = privateBucketCredentials(env)!;
  return {
    url: env.DATABASE_URL!.trim(),
    storage: {
      ...credentials,
      endpoint: env.S3_ENDPOINT!.trim(),
      region: env.S3_REGION?.trim() || 'auto',
      forcePathStyle: !['false', '0'].includes(env.S3_FORCE_PATH_STYLE?.trim() ?? ''),
      production: env.NODE_ENV === 'production',
    },
  };
}

export async function main(argv: readonly string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env, deps: Deps = defaultDeps): Promise<number> {
  const { out, err } = deps;
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    err(`detector-register: ${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const target = resolveTarget(env);
  if ('refusal' in target) {
    err(`detector-register: refused: ${target.refusal}`);
    return 1;
  }

  if (args.localOnly) {
    const problem = localOnlyProblem(target.url, target.storage.endpoint);
    if (problem) {
      err(`detector-register: refused: ${problem}`);
      return 1;
    }
  }

  let artefact: Artefact | undefined;
  if (args.mode === 'register') {
    try {
      artefact = await readArtefact(args.archive, args.sidecar);
    } catch (error) {
      err(`detector-register: refused: ${(error as Error).message}`);
      return 1;
    }
  }

  const db = deps.openDb(target.url);
  try {
    const database = await db.currentDatabase();
    if (args.expectDatabase !== undefined && database !== args.expectDatabase) {
      err(`detector-register: refused: connected to database "${database}", expected "${args.expectDatabase}"`);
      return 1;
    }
    out(`detector-register: database ${describeDatabase(target.url)} (current_database=${database}) NODE_ENV=${env.NODE_ENV ?? '(unset)'}`);
    out(`detector-register: private bucket ${target.storage.bucket} at ${new URL(target.storage.endpoint).host}`);
    const active = await db.findActive();
    out(`detector-register: active model now: ${active ? `${active.version} (${active.sha256})` : 'none'}`);

    if (args.mode === 'deactivate') {
      const row = await db.findByVersion(args.version);
      if (!row) {
        err(`detector-register: refused: version ${args.version} is not registered`);
        return 1;
      }
      if (!row.active) {
        out(`detector-register: ${args.version} is already inactive; nothing to do`);
        return 0;
      }
      out(`plan: deactivate ${args.version}; the endpoint answers DETECTOR_NONE until another model is activated`);
      if (!args.yes) {
        out('dry run: nothing written; run again with --yes to apply');
        return 0;
      }
      out((await db.deactivate(args.version)) ? `done: ${args.version} deactivated` : `done: ${args.version} was no longer active`);
      return 0;
    }

    if (args.mode === 'activate') {
      const row = await db.findByVersion(args.version);
      if (!row) {
        err(`detector-register: refused: version ${args.version} is not registered`);
        return 1;
      }
      if (row.active) {
        out(`detector-register: ${args.version} is already active; nothing to do`);
        return 0;
      }
      // Never point phones at an object that is gone or differs (they would loop on downloads): the same check as --activate.
      const key = detectorStorageKey(row.version);
      const object = await deps.openStorage(target.storage).head(key);
      out(`detector-register: object ${key}: ${object ? `present, ${object.bytes} bytes, sha256 metadata ${object.metadata.sha256 ?? '(none)'}` : 'absent'}`);
      if (!object || object.bytes !== row.bytes || object.metadata.sha256 !== row.sha256) {
        err(`detector-register: refused: the stored object ${key} is ${object ? 'not this archive' : 'missing'}; ${row.version} cannot be activated`);
        return 1;
      }
      out(`plan: ${active ? `deactivate ${active.version}; ` : ''}activate ${row.version} (computeUnits ${row.computeUnits ?? 'default'})`);
      if (!args.yes) {
        out('dry run: nothing written; run again with --yes to apply');
        return 0;
      }
      await db.activate(row.version);
      out(`done: activated ${row.version}`);
      return 0;
    }

    const { sidecar, archive, sha256, bytes } = artefact!;
    const key = detectorStorageKey(sidecar.version);
    const existing = await db.findByVersion(sidecar.version);
    if (existing && (existing.sha256 !== sha256 || existing.bytes !== bytes || existing.classOrderSha256 !== sidecar.classOrderSha256 ||
        existing.computeUnits !== (sidecar.computeUnits ?? null))) {
      err(`detector-register: refused: version ${sidecar.version} is already registered with another archive (${existing.sha256}); versions are immutable, choose a new version`);
      return 1;
    }
    out(`model: version ${sidecar.version}, sha256 ${sha256}, ${bytes} bytes, ${sidecar.labels.length} labels, classOrderSha256 ${sidecar.classOrderSha256}, computeUnits ${sidecar.computeUnits ?? 'default'}`);
    out(`model: runId ${sidecar.runId}, trainingExport ${sidecar.trainingExport}, epoch ${sidecar.epoch}, licence INTERNAL_TEST_ONLY`);

    // Read-only, in the dry run too: proves the private token and the bucket, and finds what an earlier run left behind.
    const storage = deps.openStorage(target.storage);
    // The sha256 is the writer's own metadata, not a server-verified checksum: fine with this CLI as the only writer (fix review 7).
    const isArchive = (head: PrivateObjectHead | null): boolean => head !== null && head.bytes === bytes && head.metadata.sha256 === sha256;
    const object = await storage.head(key);
    out(`detector-register: object ${key}: ${object ? `present, ${object.bytes} bytes, sha256 metadata ${object.metadata.sha256 ?? '(none)'}` : 'absent'}`);

    const steps: string[] = [];
    if (!existing) {
      if (object && !isArchive(object)) {
        err(`detector-register: refused: ${key} already holds other bytes (left by an earlier failed run?); delete that object or choose a new version`);
        return 1;
      }
      steps.push(object ? `reuse ${key} (an earlier run uploaded exactly this archive)` : `upload ${key} to ${target.storage.bucket}`);
      steps.push(`insert detector_models row ${sidecar.version}${args.activate ? ' (active)' : ' (inactive)'}`);
    } else {
      out(`detector-register: ${sidecar.version} is already registered with this archive${existing.active ? ' and active' : ''}`);
    }
    if (args.activate && active && active.version !== sidecar.version) steps.push(`deactivate ${active.version}`);
    if (args.activate && existing && !existing.active) {
      // Code review finding 6: never point phones at an object that is gone or differs (they would loop on downloads).
      if (!isArchive(object)) {
        err(`detector-register: refused: the stored object ${key} is ${object ? 'not this archive' : 'missing'}; ${sidecar.version} cannot be activated`);
        return 1;
      }
      steps.push(`activate ${sidecar.version}`);
    }
    if (!steps.length) {
      out('detector-register: nothing to do');
      return 0;
    }
    for (const step of steps) out(`plan: ${step}`);
    if (!args.yes) {
      out('dry run: nothing written; run again with --yes to apply');
      return 0;
    }

    if (existing) {
      await db.activate(sidecar.version);
      out(`done: activated ${sidecar.version}`);
      return 0;
    }
    if (!object) {
      // Production: the owner provisions the bucket, and a bucket-scoped token may not be allowed HeadBucket (finding 5).
      if (!target.storage.production) await storage.ensureBucket();
      try {
        await storage.put(key, archive, 'application/octet-stream', { metadata: { sha256 }, ifNoneMatch: true });
        out(`done: uploaded ${key}`);
      } catch (error) {
        // Security finding F3: a concurrent run got there first. Continue only when it stored exactly this archive.
        if (!(error instanceof PrivateObjectExistsError)) throw error;
        if (!isArchive(await storage.head(key))) {
          err(`detector-register: refused: ${key} was written by someone else meanwhile with other bytes; no row was written`);
          return 1;
        }
        out(`done: ${key} already holds this archive`);
      }
    }
    if (!isArchive(await storage.head(key))) {
      err(`detector-register: failed: the object ${key} does not read back with ${bytes} bytes and sha256 ${sha256}; no row was written`);
      return 1;
    }
    try {
      await db.insert(
        {
          version: sidecar.version,
          sha256,
          bytes,
          storageKey: key,
          classOrderSha256: sidecar.classOrderSha256,
          computeUnits: sidecar.computeUnits ?? null,
          labelsCount: sidecar.labels.length,
          runId: sidecar.runId,
          trainingExport: sidecar.trainingExport,
        },
        args.activate,
      );
    } catch (error) {
      err(`detector-register: failed: ${(error as Error).message}`);
      err(`detector-register: the object ${key} is stored but no row was written; rerunning the same command is safe (it reuses the object)`);
      return 1;
    }
    out(`done: registered ${sidecar.version}${args.activate ? ' and activated it' : ' (inactive; run again with --activate to serve it)'}`);
    return 0;
  } catch (error) {
    err(`detector-register: failed: ${(error as Error).message}`);
    return 1;
  } finally {
    await db.close();
  }
}

if (require.main === module) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
