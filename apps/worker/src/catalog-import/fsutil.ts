import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile } from 'node:fs/promises';

/** Creates a new private file (0600, exclusive, no symlink follow). Never overwrites. */
export async function writeNewFile(path: string, data: string | Uint8Array): Promise<void> {
  const handle = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
/** Private directory (0700). Existing directories are accepted only when they are real directories. */
export async function ensurePrivateDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('scratch_not_directory');
}
/** Reads a regular, non-symlink file with a size cap. */
export async function readRegular(path: string, cap = 64 * 1024 * 1024): Promise<Buffer> {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('not_regular_file');
  if (info.size > cap) throw new Error('read_cap_exceeded');
  return readFile(path);
}
