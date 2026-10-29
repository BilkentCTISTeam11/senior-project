import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isAbsolute, relative, resolve } from 'node:path';
import { safeRelativePath, type AssetFacts, type ImageFacts } from '@keyif/catalog-manifest';
import { inspectionCode } from './errors.js';
import { IS_INSPECTOR_BUNDLE, INSPECTION_CHILD_ARG } from './runtime.js';
import type { InspectionOptions } from './inspect-core.js';
export {
  DEFAULT_READ_CAP,
  MAX_INPUT_PIXELS,
  readUnderRoot,
  writeExclusive,
  writeOutputs,
  type InspectionOptions,
} from './inspect-core.js';
export function normalizedPath(root: string, path: string): string {
  if (path.includes('\\') || path.split('/').includes('..')) throw new Error('unsafe_path');
  const normalized = isAbsolute(path)
    ? relative(resolve(root), resolve(path))
    : relative(resolve(root), resolve(root, path));
  if (!safeRelativePath(normalized)) throw new Error('unsafe_path');
  return normalized;
}
async function isolated<T>(
  root: string,
  path: string,
  kind: 'model' | 'image',
  role?: ImageFacts['role'],
  options: InspectionOptions = {},
): Promise<T> {
  const normalized = normalizedPath(root, path);
  const timeout = options.timeoutMs ?? 10000;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 10000)
    throw new Error('invalid_timeout');
  const source = !IS_INSPECTOR_BUNDLE && import.meta.url.endsWith('.ts');
  const entry = fileURLToPath(
    IS_INSPECTOR_BUNDLE
      ? import.meta.url
      : new URL(source ? './inspect-child.ts' : './inspect-child.js', import.meta.url),
  );
  return new Promise<T>((resolveResult, reject) => {
    const child = fork(entry, IS_INSPECTOR_BUNDLE ? [INSPECTION_CHILD_ARG] : [], {
      execArgv: ['--max-old-space-size=256', ...(source ? ['--import', 'tsx'] : [])],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let done = false;
    const finish = (result?: T, error?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      if (error) reject(new Error(error));
      else resolveResult(result!);
    };
    const timer = setTimeout(() => finish(undefined, 'inspection_timeout'), timeout);
    child.on('error', (error) => finish(undefined, inspectionCode(error)));
    child.on('exit', () => {
      if (!done) finish(undefined, 'inspection_child_failed');
    });
    child.on('message', (message: { result?: T; error?: string }) => {
      if (message.error)
        finish(
          undefined,
          /^[a-z][a-z0-9_]*$/.test(message.error) ? message.error : 'inspection_failed',
        );
      else finish(message.result);
    });
    child.send({ root, path: normalized, kind, role, options }, (error) => {
      if (error) finish(undefined, 'inspection_child_failed');
    });
  });
}
export const inspectModel = (root: string, path: string, options?: InspectionOptions) =>
  isolated<AssetFacts>(root, path, 'model', undefined, options);
export const inspectImage = (
  root: string,
  path: string,
  role: ImageFacts['role'],
  options?: InspectionOptions,
) => isolated<Omit<ImageFacts, 'licence'>>(root, path, 'image', role, options);
