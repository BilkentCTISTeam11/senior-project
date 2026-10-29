/** Codes only: never echo parser snippets, native paths or decoder diagnostics. */
export function inspectionCode(error: unknown): string {
  const native = error as { code?: string; message?: string };
  const fsCodes: Record<string, string> = {
    ENOENT: 'file_missing',
    EACCES: 'access_denied',
    EPERM: 'access_denied',
    ELOOP: 'symlink_not_allowed',
    ENOTDIR: 'invalid_directory',
    EEXIST: 'output_exists',
    ENXIO: 'not_regular_file',
  };
  if (native?.code && Object.hasOwn(fsCodes, native.code)) return fsCodes[native.code]!;
  if (native?.message && /^[a-z][a-z0-9_]{0,79}$/.test(native.message)) return native.message;
  if (error instanceof SyntaxError) return 'invalid_json';
  return 'inspection_failed';
}
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('invalid_json');
  }
}

/** Intentionally omit the native cause: it may contain absolute paths or input snippets. */
export function inspectionError(error: unknown): Error {
  return new Error(inspectionCode(error));
}
