import { expect, it } from 'vitest';
import { redactUrl } from './redact-url';

it.each([
  ['/api/v1/public/shares/secret', '/api/v1/public/shares/[REDACTED]'],
  ['/api/v1/copy-invites/secret', '/api/v1/copy-invites/[REDACTED]'],
  ['/api/v1/copy-invites/secret/accept', '/api/v1/copy-invites/[REDACTED]/accept'],
  ['/api/v1/public/shares/secret?view=3d', '/api/v1/public/shares/[REDACTED]?view=3d'],
  ['/api/v1/designs/id/copy-invites', '/api/v1/designs/id/copy-invites'],
  ['/api/v1/products/id', '/api/v1/products/id'],
  ['/api/v1/public/project-shares/secret/responses', '/api/v1/public/project-shares/[REDACTED]/responses'],
  ['/api/v1/auth/vendor-invites/secret', '/api/v1/auth/vendor-invites/[REDACTED]'],
  ['/api/v1/auth/admin-invites/secret?x=1', '/api/v1/auth/admin-invites/[REDACTED]?x=1'],
  ['/api/v1/public//shares//secret', '/api/v1/public//shares//[REDACTED]'],
  ['/api/v1/any?token[]=secret&refreshToken=secret', '/api/v1/any?token[]=[REDACTED]&refreshToken=[REDACTED]'],
  ['/api/v1/any?a=1&token=secret&b=2', '/api/v1/any?a=1&token=[REDACTED]&b=2'],
  ['/API/v1/commerce/iyzico/callback/?token=secret', '/API/v1/commerce/iyzico/callback/'],
  ['/api/v1/commerce/iyzico/webhook?token=secret', '/api/v1/commerce/iyzico/webhook'],
])('redacts URL secrets in %s', (url, expected) => {
  expect(redactUrl(url)).toBe(expected);
});

it('stays fast for an address made to slow it down', () => {
  const nasty = [`/api/v1/x?${'&token['.repeat(20_000)}`, `/api/v1/${'public/shares/'.repeat(10_000)}`, `/api/v1/public${'/'.repeat(120_000)}`];
  const start = performance.now();
  for (const url of nasty) redactUrl(url);
  expect(performance.now() - start).toBeLessThan(500);
});
