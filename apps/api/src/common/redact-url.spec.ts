import { expect, it } from 'vitest';
import { redactUrl } from './redact-url';

it.each([
  ['/api/v1/public/shares/secret', '/api/v1/public/shares/[REDACTED]'],
  ['/api/v1/copy-invites/secret', '/api/v1/copy-invites/[REDACTED]'],
  ['/api/v1/copy-invites/secret/accept', '/api/v1/copy-invites/[REDACTED]/accept'],
  ['/api/v1/public/shares/secret?view=3d', '/api/v1/public/shares/[REDACTED]?view=3d'],
  ['/api/v1/designs/id/copy-invites', '/api/v1/designs/id/copy-invites'],
  ['/api/v1/products/id', '/api/v1/products/id'],
  ['/API/v1/commerce/iyzico/callback/?token=secret', '/API/v1/commerce/iyzico/callback/'],
  ['/api/v1/commerce/iyzico/webhook?token=secret', '/api/v1/commerce/iyzico/webhook'],
])('redacts URL secrets in %s', (url, expected) => {
  expect(redactUrl(url)).toBe(expected);
});
