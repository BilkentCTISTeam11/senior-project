import base from '../../eslint.config.mjs';
const IMPORTER_FORBIDDEN = [
  'dotenv',
  'dotenv/*',
  '**/config*',
  '**/db*',
  '**/storage*',
  'bullmq',
  'ioredis',
  '*prisma*',
];
const NETWORK_MODULES = [
  'node:http',
  'node:https',
  'node:http2',
  'node:net',
  'node:tls',
  'node:dgram',
  'node:dns',
  'http',
  'https',
  'http2',
  'net',
  'tls',
  'dgram',
  'dns',
  'undici',
  'undici/*',
];
export default [
  ...base,
  {
    // M9-4 §3.1: the matcher container has its own settings, database role and bucket key. Importing the asset worker's config, pool or
    // storage (which hold the asset write key) would defeat that boundary.
    files: ['src/room-match/**/*.ts'],
    ignores: ['src/room-match/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../config*', '../db*', '../storage*', '../pipeline*', '../convert*', '../main*', '../repair*', '../blender*', '../photo-model*', '../catalog*', 'dotenv', 'dotenv/*', '*prisma*'],
              message: 'The matcher must not import the asset worker (config, db, storage, pipeline): it has its own settings, role and key (M9-4 §3.1).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/catalog/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          globals: [
            { name: 'fetch', message: 'Catalogue inspection must never fetch remote content.' },
          ],
          checkGlobalObject: true,
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/catalog-import*',
                '**/config*',
                '**/db*',
                '**/storage*',
                '**/pipeline*',
                '*prisma*',
                'dotenv',
                'dotenv/*',
                'bullmq',
                'ioredis',
                '@aws-sdk/*',
                'pg',
                'pg/*',
                'node:net',
                'node:http',
                'node:https',
                'node:http2',
                'node:tls',
                'node:dgram',
                'node:dns',
                'http2',
                'tls',
                'dgram',
                'dns',
                'net',
                'http',
                'https',
                'undici',
                'undici/*',
              ],
              message:
                'Catalogue inspection must not import environment, database, queue or storage clients.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/catalog-import/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          globals: [
            { name: 'fetch', message: 'Import preflight must be supplied by reviewed I/O.' },
          ],
          checkGlobalObject: true,
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: IMPORTER_FORBIDDEN,
              message: 'Importer must use explicit guarded target only.',
            },
            {
              group: NETWORK_MODULES,
              message:
                'Network access belongs to catalog-import/public-http.ts only (reviewed, allowlisted hosts, no redirects).',
            },
          ],
        },
      ],
    },
  },
  {
    // CV2-05b-3: the single reviewed network file (HEAD/GET of public asset URLs and the R2 mirror source).
    files: ['src/catalog-import/public-http.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: IMPORTER_FORBIDDEN,
              message: 'Importer must use explicit guarded target only.',
            },
          ],
        },
      ],
    },
  },
  {
    // Tests of the network layer run loopback servers; they may import the node HTTP modules.
    files: ['src/catalog-import/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: IMPORTER_FORBIDDEN,
              message: 'Importer must use explicit guarded target only.',
            },
          ],
        },
      ],
    },
  },
  {
    // OC-01: the photo-model spike and its Blender runner are pure tooling: no environment, database, queue,
    // storage or network. They must stay usable from a CLI and must not be pulled into the worker process by accident.
    files: ['src/photo-model/**/*.ts', 'src/blender/**/*.ts', 'src/repair/eval/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          globals: [
            { name: 'fetch', message: 'The photo-model tooling never fetches remote content.' },
          ],
          checkGlobalObject: true,
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                ...IMPORTER_FORBIDDEN,
                '**/pipeline*',
                '**/convert*',
                '@aws-sdk/*',
                'pg',
                'pg/*',
              ],
              message:
                'Photo-model tooling must not import environment, database, queue or storage clients.',
            },
            { group: NETWORK_MODULES, message: 'Photo-model tooling has no network access.' },
          ],
        },
      ],
    },
  },
  {
    // OC-17 part B2: the one photo-model file that opens a socket, the Unix socket of the `sculpt` sidecar (no network on
    // either side; the path must be absolute). Everything else of the rule above still holds for it.
    files: ['src/photo-model/sculpt-runner-adapter.ts', 'src/photo-model/sculpt-runner-adapter.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [...IMPORTER_FORBIDDEN, '**/pipeline*', '**/convert*', '@aws-sdk/*', 'pg', 'pg/*'],
              message: 'Photo-model tooling must not import environment, database, queue or storage clients.',
            },
            { group: NETWORK_MODULES.filter((name) => name !== 'node:net'), message: 'The sidecar adapter uses node:net for its Unix socket only.' },
          ],
        },
      ],
    },
  },
];
