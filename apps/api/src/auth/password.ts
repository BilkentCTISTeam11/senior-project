import { randomBytes } from 'node:crypto';
import { argon2id, argon2Verify } from 'hash-wasm';

/**
 * Argon2id password hashing. Uses the native `argon2` addon when it loads, and
 * falls back to the WASM build in `hash-wasm` when it does not (e.g. Windows
 * Smart App Control blocks the unsigned prebuilt .node file). Both read and
 * write the same `$argon2id$v=19$m=65536,t=3,p=4$...` strings, so hashes are
 * interchangeable.
 */
type NativeArgon2 = {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
};

function loadNative(): NativeArgon2 | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('argon2') as NativeArgon2;
  } catch {
    return null;
  }
}

const native = loadNative();

export async function hashPassword(password: string): Promise<string> {
  if (native) return native.hash(password);
  // The native addon's defaults: argon2id, 64 MiB, 3 passes, 4 lanes, 32-byte hash.
  return argon2id({
    password,
    salt: randomBytes(16),
    parallelism: 4,
    iterations: 3,
    memorySize: 65536,
    hashLength: 32,
    outputType: 'encoded',
  });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  if (native) return native.verify(hash, password);
  return argon2Verify({ hash, password });
}
