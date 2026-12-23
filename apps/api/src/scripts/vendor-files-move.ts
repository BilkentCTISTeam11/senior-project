import { PrismaPg } from '@prisma/adapter-pg';
import { type AppConfigService } from '../config/app-config.service';
import { PrismaClient } from '../generated/prisma/client';
import { type PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from '../storage/private-storage.service';
import { StorageService } from '../storage/storage.service';
import { findUnreferenced, moveOldVendorFile, OLD_VENDOR_FILES_PREFIX, parseVendorFileKey, referencedVendorFileKeys, VENDOR_FILES_PREFIX } from '../storage/vendor-files';
import { isLocalEndpoint, resolveTarget, type Target } from './purge-user';

/**
 * GENEL-04: moves vendor documents and appeal files stored before GENEL-04 from the public asset bucket to the private one, and
 * reports what is left. Runbook: docs/ops/vendor-documents-private.md.
 *
 *   vendor-files-move --expect-database NAME --expect-bucket NAME --expect-private-bucket NAME [--allow-remote]
 *                     [--delete-unreferenced] [--yes]
 *
 * Same guards as purge-user: no .env file is read, the database and both buckets must be the expected ones, and an S3_ENDPOINT that
 * is not this machine needs `--allow-remote`. Without `--yes` it is a dry run that writes and deletes nothing. Each original is
 * deleted only after its copy was read back and is the same, byte for byte. It never changes the database. Safe to run again.
 * `--delete-unreferenced` also deletes files no row points at (documents that were deleted, but whose file stayed), in both buckets.
 * The output is counts only: no key, name, id or link.
 * Exit codes: 0 done or dry run, 1 refused or something was kept or failed (run again), 2 usage.
 */
export interface CliArgs {
  expectDatabase: string;
  expectBucket: string;
  expectPrivateBucket: string;
  allowRemote: boolean;
  deleteUnreferenced: boolean;
  yes: boolean;
}

export class UsageError extends Error {}
const USAGE = 'usage: vendor-files-move --expect-database NAME --expect-bucket NAME --expect-private-bucket NAME [--allow-remote] [--delete-unreferenced] [--yes]';

export function parseArgs(argv: readonly string[]): CliArgs {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (['--yes', '--allow-remote', '--delete-unreferenced'].includes(arg)) flags.add(arg);
    else if (['--expect-database', '--expect-bucket', '--expect-private-bucket'].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new UsageError(`${arg} needs a value`);
      values[arg] = value;
    } else throw new UsageError(arg === '--help' || arg === '-h' ? 'help' : `unknown option ${arg}`);
  }
  const required = (name: string): string => {
    if (!values[name]) throw new UsageError(`${name} NAME is required`);
    return values[name];
  };
  return {
    expectDatabase: required('--expect-database'), expectBucket: required('--expect-bucket'), expectPrivateBucket: required('--expect-private-bucket'),
    allowRemote: flags.has('--allow-remote'), deleteUnreferenced: flags.has('--delete-unreferenced'), yes: flags.has('--yes'),
  };
}

export interface Opened {
  currentDatabase(): Promise<string>;
  /** Every key a row holds. */
  references(): Promise<string[]>;
  asset: Pick<StorageService, 'listKeys' | 'readObject' | 'deleteStrict'>;
  priv: Pick<PrivateStorageService, 'list' | 'head' | 'read' | 'put' | 'delete'>;
  close(): Promise<void>;
}
export interface Deps {
  open: (target: Target) => Opened;
  out: (line: string) => void;
  err: (line: string) => void;
}

export const defaultDeps: Deps = {
  open(target) {
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.url }) });
    return {
      async currentDatabase() {
        const [row] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
        return row!.db;
      },
      references: () => referencedVendorFileKeys(prisma as unknown as PrismaService),
      asset: new StorageService({ s3: { ...target.asset, publicUrl: 'http://localhost/unused' }, assetCorsOrigins: [] } as unknown as AppConfigService),
      priv: new PrivateStorageService(target.private),
      close: () => prisma.$disconnect(),
    };
  },
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What is where. The buckets are listed before the rows are read, so a file uploaded in between is never taken for a leftover. */
async function survey({ asset, priv, references }: Opened) {
  const oldObjects = (await asset.listKeys(OLD_VENDOR_FILES_PREFIX)).filter((key) => parseVendorFileKey(key));
  const privateObjects = await priv.list(VENDOR_FILES_PREFIX);
  const rows = await references();
  const held = new Set(rows);
  const objects = new Set([...oldObjects, ...privateObjects]);
  const known = rows.filter((key) => parseVendorFileKey(key));
  return {
    rows: rows.length,
    toMove: oldObjects.filter((key) => held.has(key)),
    oldLeft: oldObjects.length,
    oldUnreferenced: findUnreferenced(oldObjects, rows),
    privateFiles: privateObjects.length,
    privateUnreferenced: findUnreferenced(privateObjects, rows),
    withoutFile: known.filter((key) => !objects.has(key) && !objects.has(parseVendorFileKey(key)!.privateKey)).length,
    unknownKey: rows.length - known.length,
  };
}

export async function main(argv: readonly string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env, deps: Deps = defaultDeps): Promise<number> {
  const { out, err } = deps;
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    err(`vendor-files-move: ${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  const refuse = (why: string) => {
    err(`vendor-files-move: refused: ${why}`);
    return 1;
  };
  const target = resolveTarget(env);
  if ('refusal' in target) return refuse(target.refusal);
  if (target.asset.bucket !== args.expectBucket || target.private.bucket !== args.expectPrivateBucket) {
    return refuse(`the buckets in the environment ("${target.asset.bucket}", "${target.private.bucket}") are not the expected ones`);
  }
  if (!args.allowRemote && !isLocalEndpoint(target.asset.endpoint)) {
    return refuse('S3_ENDPOINT is not this machine; add --allow-remote only for a live run the owner approved');
  }
  const opened = deps.open(target);
  try {
    const database = await opened.currentDatabase();
    if (database !== args.expectDatabase) return refuse(`connected to database "${database}", expected "${args.expectDatabase}"`);
    out(`vendor-files-move: database ${database}, asset bucket ${target.asset.bucket}, private bucket ${target.private.bucket}`);

    const before = await survey(opened);
    out(`rows: ${count(before.rows, 'document or appeal file', 'documents and appeal files')}; ${count(before.withoutFile, 'row')} without a file; ${count(before.unknownKey, 'row')} with an unknown key`);
    out(`asset bucket: ${count(before.toMove.length, 'old file')} to move; ${count(before.oldUnreferenced.length, 'old file')} no row points at`);
    out(`private bucket: ${count(before.privateFiles, 'file')}; ${before.privateUnreferenced.length} of them no row points at (files of the last hour are not judged)`);
    if (!args.yes) {
      out('dry run: nothing copied or deleted; run again with --yes to apply');
      return 0;
    }

    let moved = 0;
    let kept = 0;
    let failed = 0;
    for (const key of before.toMove) {
      try {
        const result = await moveOldVendorFile(opened.asset, opened.priv, key);
        if (result === 'moved') moved++;
        else if (result === 'different') kept++;
      } catch {
        failed++; // the SDK's message can name the key
      }
    }
    out(`${moved} moved, ${kept} kept because the copy differs, ${failed} failed`);
    // A row this code cannot read may mean one of these files.
    const unsure = args.deleteUnreferenced && before.unknownKey > 0;
    if (unsure) out(`files without a row were not deleted: ${count(before.unknownKey, 'row')} with an unknown key`);
    else if (args.deleteUnreferenced) {
      let deleted = 0;
      const remove = async (keys: string[], fn: (key: string) => Promise<void>) => {
        for (const key of keys) await fn(key).then(() => deleted++, () => failed++);
      };
      await remove(before.oldUnreferenced, (key) => opened.asset.deleteStrict(key));
      await remove(before.privateUnreferenced, (key) => opened.priv.delete(key));
      out(`${count(deleted, 'file')} without a row deleted`);
    }

    const after = await survey(opened);
    out(`checked again: ${count(after.oldLeft, 'old file')} left in the asset bucket (${after.toMove.length} to move, ${after.oldUnreferenced.length} no row points at)`);
    return kept || failed || unsure || after.toMove.length ? 1 : 0;
  } catch (error) {
    err(`vendor-files-move: failed: ${(error as Error)?.name ?? 'error'}`);
    return 1;
  } finally {
    await opened.close();
  }
}

if (require.main === module) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
