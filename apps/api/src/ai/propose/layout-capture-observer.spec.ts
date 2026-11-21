import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import type { LayoutInput, LayoutResult } from '@keyif/scene-engine';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppConfigService } from '../../config/app-config.service';
import { validateEnv, type Env } from '../../config/env.schema';
import { insideGitCheckout, layoutCaptureDirError } from '../../config/layout-capture-dir';
import { createLayoutCaptureObserver, LAYOUT_CAPTURE_KEEP, layoutCaptureRecord } from './layout-capture-observer';
import { deserialiseLayoutInput } from './layout-capture-serialise';
import type { LayoutCapture } from './pipeline';

/** AI-19 F (rev 2 item 11): every limit of the env-gated dev/phone layout capture. */
const ENV_BASE = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/x',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
  ASSET_PUBLIC_URL: 'http://localhost:9000/b',
};
const REPO = resolve(__dirname, '../../../../..');
const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai19-capture-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const room = {
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.6,
  openings: [],
} as unknown as LayoutInput['room'];
const capture = (relations: unknown, operationId = 'prop-0123456789ab'): LayoutCapture => ({
  input: {
    room, scene: emptyScene('00000000-0000-4000-8000-000000000001'),
    products: new Map([['p1', { width: 1, depth: 1, height: 1, categorySlug: 'kanepe' }]]),
    fixtures: new Map(),
    requests: [{ itemId: 'r1', productId: 'p1', variantId: null, assetVersion: 1, anchor: 'FLOOR' }],
    relations,
  } as unknown as LayoutInput,
  result: { status: 'COMPLETE' } as unknown as LayoutResult,
  solveMs: 12,
  operationId,
});

describe('AI-19 F AI_CAPTURE_LAYOUT_DIR', () => {
  it('is off by default and the config getter returns null', () => {
    const env = validateEnv(ENV_BASE);
    expect(env.AI_CAPTURE_LAYOUT_DIR).toBe('');
    expect(new AppConfigService(new ConfigService<Env, true>(env)).layoutCaptureDir).toBeNull();
  });

  it('review 1: a whitespace-only value is off (never a relative directory named by spaces)', () => {
    const env = validateEnv({ ...ENV_BASE, AI_CAPTURE_LAYOUT_DIR: '   ' });
    expect(env.AI_CAPTURE_LAYOUT_DIR).toBe('');
    expect(new AppConfigService(new ConfigService<Env, true>(env)).layoutCaptureDir).toBeNull();
  });

  it('accepts an absolute directory outside any git checkout in development', () => {
    const dir = scratch();
    const env = validateEnv({ ...ENV_BASE, AI_CAPTURE_LAYOUT_DIR: dir });
    expect(new AppConfigService(new ConfigService<Env, true>(env)).layoutCaptureDir).toBe(dir);
  });

  it('fails closed in production, for a relative path and inside a git checkout', () => {
    const dir = scratch();
    expect(() => validateEnv({ ...ENV_BASE, NODE_ENV: 'production', CONSENT_EVIDENCE_HMAC_KEY: 'c'.repeat(32), AI_CAPTURE_LAYOUT_DIR: dir })).toThrow(/refused in production/);
    expect(() => validateEnv({ ...ENV_BASE, AI_CAPTURE_LAYOUT_DIR: 'tmp/captures' })).toThrow(/absolute/);
    expect(() => validateEnv({ ...ENV_BASE, AI_CAPTURE_LAYOUT_DIR: join(REPO, 'apps/api/tmp-captures') })).toThrow(/outside any git checkout/);
    expect(insideGitCheckout(join(REPO, 'does/not/exist'))).toBe(true);
    expect(layoutCaptureDirError('', 'production')).toBeNull();
    // A nested checkout found through a `.git` entry anywhere above the directory.
    const fake = scratch();
    writeFileSync(join(fake, '.git'), 'gitdir: elsewhere');
    expect(layoutCaptureDirError(join(fake, 'a', 'b'), 'development')).toMatch(/outside any git checkout/);
  });

  it('is not in the infra templates or the example env', () => {
    const files = ['infra/docker-compose.prod.yml', 'infra/docker-compose.tunnel.yml', 'infra/docker-compose.yml', 'infra/deploy.sh', '.env.example'];
    for (const f of files) expect(readFileSync(join(REPO, f), 'utf8')).not.toContain('AI_CAPTURE_LAYOUT_DIR');
  });
});

describe('AI-19 F layout capture observer', () => {
  const relations = { zones: [{ id: 'z1', polygon: [[0, 0], [2, 0], [2, 2], [0, 2]] }], items: [{ item: 'r1', zone: 'z1' }] };

  it('writes the kept solve input only (ids and numbers), under a hashed operation id, asynchronously', async () => {
    const dir = join(scratch(), 'nested');
    const observer = createLayoutCaptureObserver(dir, { now: () => new Date('2026-11-03T10:00:00.000Z') });
    observer.layout(capture(relations));
    await observer.flush();
    const files = readdirSync(dir);
    const hash = createHash('sha256').update('prop-0123456789ab').digest('hex').slice(0, 16);
    expect(files).toEqual([`layout-20261103T100000000Z-${hash}.json`]);
    const raw = readFileSync(join(dir, files[0]!), 'utf8');
    expect(raw).not.toContain('prop-0123456789ab');
    const record = JSON.parse(raw);
    expect(Object.keys(record).sort()).toEqual(['capturedAt', 'input', 'kind', 'operation', 'solveMs', 'version']);
    expect(record.input.relations).toEqual(relations);
    expect(record).not.toHaveProperty('result');
    const input = deserialiseLayoutInput(record.input);
    expect(input.products.get('p1')?.categorySlug).toBe('kanepe');
    expect(input.requests).toHaveLength(1);
  });

  it('stores null relations when they do not parse strictly (no free text reaches the file)', () => {
    const record = layoutCaptureRecord(capture({ zones: [], items: [{ item: 'r1', note: 'my secret living room' }] }), new Date(0));
    expect(record.input.relations).toBeNull();
    expect(JSON.stringify(record)).not.toContain('secret');
  });

  it('keeps only the newest files', async () => {
    const dir = scratch();
    let t = Date.parse('2026-11-03T10:00:00.000Z');
    const observer = createLayoutCaptureObserver(dir, { keep: 3, now: () => new Date((t += 1000)) });
    for (let i = 0; i < 5; i++) observer.layout(capture(relations, `prop-${i}`));
    await observer.flush();
    const files = readdirSync(dir).sort();
    expect(files).toHaveLength(3);
    expect(files[0]).toContain('20261103T100003000Z');
    expect(LAYOUT_CAPTURE_KEEP).toBe(50);
  });

  it('is best-effort: a write error goes to onError and never throws', async () => {
    const parent = scratch();
    const blocked = join(parent, 'file');
    writeFileSync(blocked, 'x');
    const errors: unknown[] = [];
    const observer = createLayoutCaptureObserver(join(blocked, 'sub'), { onError: (e) => errors.push(e) });
    expect(() => observer.layout(capture(relations))).not.toThrow();
    await observer.flush();
    expect(errors).toHaveLength(1);
    // The observer keeps working after an error.
    mkdirSync(join(parent, 'ok'));
    const ok = createLayoutCaptureObserver(join(parent, 'ok'));
    ok.layout(capture(relations));
    await ok.flush();
    expect(readdirSync(join(parent, 'ok'))).toHaveLength(1);
  });
});
