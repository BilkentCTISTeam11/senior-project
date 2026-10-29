import { describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
const eslint = new ESLint();
const filePath = fileURLToPath(new URL('./blocked.ts', import.meta.url));
describe('F3 effective inspector ESLint network guards', () => {
  it.each(['node:http2', 'node:tls', 'node:dgram', 'node:dns', 'http2', 'tls', 'dgram', 'dns'])(
    'blocks %s imports',
    async (name) => {
      const [result] = await eslint.lintText(`import '${name}';`, { filePath });
      expect(result!.messages.some((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
    },
  );
  it.each(['fetch', 'globalThis.fetch', 'globalThis["fetch"]'])(
    'blocks %s without making a request',
    async (expression) => {
      const [result] = await eslint.lintText(`void ${expression};`, { filePath });
      expect(result!.messages.some((m) => m.ruleId === 'no-restricted-globals')).toBe(true);
    },
  );
});
