import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type APIRequestContext } from '@playwright/test';

/**
 * Login for the modular specs. The login route is rate-limited, so a 429 is retried with backoff (honouring `Retry-After`)
 * for up to `LOGIN_RETRY_MS`, then it throws: a throttled login is never read as "the fixture is missing". Only a 401 (the
 * fixture user does not exist) says the fixture is absent.
 */
const LOGIN_RETRY_MS = 90_000;
const tokens = new Map<string, string>();

/**
 * Each Playwright project runs in its own worker, and the login route allows only a few calls a minute, so the tokens are also
 * kept in a small file (per base URL) that every worker and every back-to-back run shares. A cached token is used only after a
 * cheap authenticated read proves it still belongs to a live user (the fixture re-creates its users, which voids old tokens).
 */
const CACHE_FILE = join(tmpdir(), `renoda-e2e-modular-tokens-${Buffer.from(process.env.E2E_BASE_URL ?? 'default').toString('hex').slice(0, 24)}.json`);
function readFileCache(): Record<string, string> {
  try {
    return existsSync(CACHE_FILE) ? (JSON.parse(readFileSync(CACHE_FILE, 'utf8')) as Record<string, string>) : {};
  } catch {
    return {};
  }
}
function remember(email: string, token: string) {
  tokens.set(email, token);
  try {
    writeFileSync(CACHE_FILE, JSON.stringify({ ...readFileCache(), [email]: token }));
  } catch {
    // The file cache is an optimisation only.
  }
}

export type LoginResult = { ok: true; token: string } | { ok: false; reason: 'absent' };

export async function loginWithRetry(request: APIRequestContext, email: string, password: string): Promise<LoginResult> {
  const cached = tokens.get(email) ?? readFileCache()[email];
  if (cached) {
    const probe = await request.get('/api/v1/users/me', { headers: { authorization: `Bearer ${cached}` } });
    if (probe.ok()) {
      tokens.set(email, cached);
      return { ok: true, token: cached };
    }
    tokens.delete(email);
  }
  const deadline = Date.now() + LOGIN_RETRY_MS;
  for (let attempt = 0; ; attempt++) {
    const res = await request.post('/api/v1/auth/login', { data: { email, password } });
    if (res.ok()) {
      const token = ((await res.json()) as { accessToken: string }).accessToken;
      remember(email, token);
      return { ok: true, token };
    }
    if (res.status() === 401) return { ok: false, reason: 'absent' };
    if (res.status() !== 429) throw new Error(`login of ${email} failed with ${res.status()}`);
    const retryAfter = Number(res.headers()['retry-after']);
    const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(2000 * 2 ** attempt, 15_000);
    if (Date.now() + wait > deadline) throw new Error(`login of ${email} stayed rate-limited (429) for ${LOGIN_RETRY_MS / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** The token of a user that must exist. */
export async function tokenOrThrow(request: APIRequestContext, email: string, password: string): Promise<string> {
  const result = await loginWithRetry(request, email, password);
  if (!result.ok) throw new Error(`login of ${email} was refused (401)`);
  return result.token;
}

/** Skips (fixture missing); with E2E_REQUIRE_MODULAR=1 a skip is a failure instead. */
export function skipOrFail(reason: string): void {
  if (process.env.E2E_REQUIRE_MODULAR === '1') throw new Error(`E2E_REQUIRE_MODULAR=1: ${reason}`);
  test.skip(true, reason);
}
