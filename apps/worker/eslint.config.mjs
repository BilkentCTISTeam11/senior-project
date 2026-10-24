import base from '../../eslint.config.mjs';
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
];
