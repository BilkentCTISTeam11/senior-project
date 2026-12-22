import base from '../../eslint.config.mjs';

const NETWORK_MODULES = ['node:http', 'node:https', 'node:http2', 'node:net', 'node:tls', 'node:dgram', 'node:dns', 'http', 'https', 'http2', 'net', 'tls', 'dgram', 'dns', 'undici', 'undici/*'];

export default [
  ...base,
  {
    // OC-10a part 1b: the build is pure. It is given photo files as bytes and must not be able to reach anything
    // else: no environment, database, queue, storage, network or child process. Only `measure.ts` reads files.
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-globals': ['error', { globals: [{ name: 'fetch', message: 'The photo-model build never fetches anything.' }], checkGlobalObject: true }],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['dotenv', 'dotenv/*', 'bullmq', 'ioredis', '*prisma*', '@aws-sdk/*', 'pg', 'pg/*', 'node:child_process', 'child_process'], message: 'The photo-model build has no environment, database, queue, storage or child process.' },
            { group: NETWORK_MODULES, message: 'The photo-model build has no network access.' },
          ],
        },
      ],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/measure.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['dotenv', 'dotenv/*', 'bullmq', 'ioredis', '*prisma*', '@aws-sdk/*', 'pg', 'pg/*', 'node:child_process', 'child_process', 'node:fs', 'node:fs/*', 'fs', 'fs/*'], message: 'The photo-model build is given bytes: it reads no file and has no environment, database, queue, storage or child process.' },
            { group: NETWORK_MODULES, message: 'The photo-model build has no network access.' },
          ],
        },
      ],
    },
  },
];
