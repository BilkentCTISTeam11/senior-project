export function safeReturnTo(value: unknown): `/${string}` {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\') ||
    [...value].some((character) => character.charCodeAt(0) < 32)) return '/';
  return value as `/${string}`;
}
