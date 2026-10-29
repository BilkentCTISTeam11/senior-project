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
];
