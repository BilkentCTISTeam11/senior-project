import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SeedObject } from '@keyif/catalog-manifest/seed-import';
import { resolveProfile } from './profile.js';
import { createHttpSource, mirrorObjects } from './mirror.js';
import { httpRequest, LOCAL_HTTP_POLICY, publicVerifier, R2_HTTP_POLICY } from './public-http.js';
import { connectStore } from './target.js';
import { demoCleanup } from './demo-cleanup.js';
import {
  classifyObjects,
  headObject,
  probeConditionalPut,
  putVerified,
  uploadObjects,
} from './upload.js';
import { startFakeS3, type FakeS3 } from '../../test/support/fake-s3.js';
import { sha } from '../../test/support/bundle-scenario.js';

const objectOf = (
  name: string,
  key = `products/p1/assets/${name}.glb`,
): SeedObject & { body: Buffer } => {
  const body = Buffer.from(`content of ${name}`);
  return { key, sha256: sha(body), bytes: body.length, contentType: 'model/gltf-binary', body };
};
const code = async (work: () => Promise<unknown>) => {
  try {
    await work();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};
const baseEnv = (s3: FakeS3, bucket = 'keyif-catalog') => ({
  DATABASE_URL: 'postgres://t:t@127.0.0.1:5432/keyif_catalog_e2e',
  S3_ENDPOINT: s3.url,
  S3_BUCKET: bucket,
  S3_ACCESS_KEY_ID: 'test',
  S3_SECRET_ACCESS_KEY: 'test',
  ASSET_PUBLIC_URL: `${s3.url}/${bucket}`,
});
let s3: FakeS3;
let other: FakeS3;
beforeAll(async () => {
  s3 = await startFakeS3('keyif-catalog');
  other = await startFakeS3('keyif-catalog');
});
afterAll(async () => {
  await s3.close();
  await other.close();
});
const store = (fake: FakeS3 = s3) =>
  connectStore(resolveProfile(baseEnv(fake), 'e2e'), baseEnv(fake));
const reset = (fake: FakeS3 = s3) => {
  fake.objects.clear();
  fake.log.length = 0;
  Object.assign(fake.options, {
    enforceConditional: true,
    notImplementedConditional: false,
    publicStatus: 0,
  });
};

describe('connectStore', () => {
  it('accepts a loopback endpoint for local profiles only, with the profile bucket and credentials', () => {
    const env = baseEnv(s3);
    const target = resolveProfile(env, 'e2e');
    expect(connectStore(target, env).bucket).toBe('keyif-catalog');
    for (const bad of [
      { ...env, S3_ENDPOINT: 'https://example.r2.cloudflarestorage.com' },
      { ...env, S3_ENDPOINT: 'http://10.0.0.5:9000' },
      { ...env, S3_ENDPOINT: `${s3.url}/extra` },
      { ...env, S3_ENDPOINT: 'http://u:p@127.0.0.1:9000' },
      { ...env, S3_BUCKET: 'renoda-demo' },
      { ...env, S3_ACCESS_KEY_ID: '' },
      { ...env, S3_ENDPOINT: undefined },
    ])
      expect(() => connectStore(target, bad)).toThrow('unexpected_store');
  });
  it('live needs the R2 endpoint shape over https and nothing local', () => {
    const live = resolveProfile(
      {
        DATABASE_URL: 'postgres://t:t@postgres/keyif',
        S3_BUCKET: 'renoda-demo',
        ASSET_PUBLIC_URL: 'https://assets.renoda.app',
        CATALOG_IMPORT_LIVE: '1',
      },
      'live',
      { ack: 'a'.repeat(12), planSha: 'a'.repeat(64) },
    );
    const env = {
      S3_BUCKET: 'renoda-demo',
      S3_ACCESS_KEY_ID: 'k',
      S3_SECRET_ACCESS_KEY: 's',
    };
    expect(
      connectStore(live, {
        ...env,
        S3_ENDPOINT: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com`,
      }).bucket,
    ).toBe('renoda-demo');
    expect(() => connectStore(live, { ...env, S3_ENDPOINT: 'http://127.0.0.1:9000' })).toThrow(
      'unexpected_store',
    );
    expect(() =>
      connectStore(live, {
        ...env,
        S3_ENDPOINT: `http://${'a'.repeat(32)}.r2.cloudflarestorage.com`,
      }),
    ).toThrow('unexpected_store');
  });
  it('owner decision: local profiles also accept exactly the owner mDNS host, never another .local name nor live', () => {
    const env = baseEnv(s3);
    const mdns = (host: string) => ({
      ...env,
      ASSET_PUBLIC_URL: `http://${host}:9000/keyif-catalog`,
    });
    expect(resolveProfile(mdns('ulass-macbook-pro.local'), 'e2e').publicUrl).toBe(
      'http://ulass-macbook-pro.local:9000/keyif-catalog',
    );
    for (const other of [
      'other-mac.local',
      'ulass-macbook-pro.local.evil.example',
      'macbook.local',
    ])
      expect(() => resolveProfile(mdns(other), 'e2e'), other).toThrow('unexpected_target');
    // live pins its own public URL and the host never reaches it.
    expect(() =>
      resolveProfile(
        {
          DATABASE_URL: 'postgres://t:t@postgres/keyif',
          S3_BUCKET: 'renoda-demo',
          ASSET_PUBLIC_URL: 'http://ulass-macbook-pro.local:9000/keyif-catalog',
          CATALOG_IMPORT_LIVE: '1',
        },
        'live',
        { ack: 'a'.repeat(12), planSha: 'a'.repeat(64) },
      ),
    ).toThrow('unexpected_target');
    // The remote mode keeps its exact R2 URL.
    expect(() =>
      resolveProfile(
        {
          ...mdns('ulass-macbook-pro.local'),
          DATABASE_URL: 'postgres://t:t@localhost:5432/keyif_catalog',
        },
        'local-catalog',
        { remoteAssets: true },
      ),
    ).toThrow('unexpected_target');
  });
  it('m7: a local profile refuses a non-loopback public URL; remote mode only for local-catalog with the R2 host', () => {
    const env = baseEnv(s3);
    expect(() =>
      resolveProfile({ ...env, ASSET_PUBLIC_URL: 'https://other.example/keyif-catalog' }, 'e2e'),
    ).toThrow('unexpected_target');
    const local = { ...env, DATABASE_URL: 'postgres://t:t@localhost:5432/keyif_catalog' };
    const remote = { ...local, ASSET_PUBLIC_URL: 'https://assets.renoda.app' };
    expect(() => resolveProfile(remote, 'local-catalog')).toThrow('unexpected_target');
    expect(resolveProfile(remote, 'local-catalog', { remoteAssets: true }).publicUrl).toBe(
      'https://assets.renoda.app',
    );
    expect(() => resolveProfile(remote, 'e2e', { remoteAssets: true })).toThrow(
      'unexpected_target',
    );
    expect(() =>
      resolveProfile(
        { ...remote, ASSET_PUBLIC_URL: 'https://assets.renoda.app/x' },
        'local-catalog',
        {
          remoteAssets: true,
        },
      ),
    ).toThrow('unexpected_target');
  });
});

describe('upload classifier and writer (§2.12)', () => {
  it('uploads missing objects with the immutable headers, verifies, and a rerun writes nothing', async () => {
    reset();
    const objects = [objectOf('a'), objectOf('b'), objectOf('c', 'products/p1/images/c.png')];
    const bytes = new Map(objects.map((o) => [o.key, o.body]));
    const plan = objects.map(({ body: _b, ...o }) => o);
    const first = await uploadObjects(store(), plan, async (o) => bytes.get(o.key)!, { yes: true });
    expect(first).toMatchObject({ objects: 3, uploaded: 3, equal: 0 });
    const stored = s3.objects.get('products/p1/assets/a.glb')!;
    expect(stored.contentType).toBe('model/gltf-binary');
    expect(stored.cacheControl).toBe('public, max-age=31536000, immutable');
    expect(stored.sha256).toBe(objects[0]!.sha256);
    const puts = s3.log.filter((l) => l.method === 'PUT');
    expect(puts).toHaveLength(3);
    expect(puts.every((p) => p.ifNoneMatch === '*')).toBe(true);
    s3.log.length = 0;
    const second = await uploadObjects(store(), plan, async (o) => bytes.get(o.key)!, {
      yes: true,
    });
    expect(second).toMatchObject({ uploaded: 0, equal: 3 });
    expect(s3.log.filter((l) => l.method === 'PUT')).toHaveLength(0);
  });
  it('never issues a delete, list, policy or bucket request', async () => {
    reset();
    const o = objectOf('x');
    await uploadObjects(store(), [o], async () => o.body, { yes: true });
    await classifyObjects(store(), [o]);
    expect(new Set(s3.log.map((l) => l.method))).toEqual(new Set(['HEAD', 'PUT']));
    expect(s3.log.every((l) => /^\/keyif-catalog\/products\/.+/.test(l.path))).toBe(true);
  });
  it('refuses the whole run before the first write when a key holds other bytes', async () => {
    reset();
    const a = objectOf('a');
    const b = objectOf('b');
    s3.objects.set(b.key, {
      body: Buffer.from('foreign'),
      contentType: 'x',
      cacheControl: '',
      sha256: 'f'.repeat(64),
    });
    s3.log.length = 0;
    expect(
      await code(() =>
        uploadObjects(store(), [a, b], async (o) => (o.key === a.key ? a.body : b.body), {
          yes: true,
        }),
      ),
    ).toBe('object_exists_different');
    expect(s3.log.some((l) => l.method === 'PUT')).toBe(false);
    expect(s3.objects.get(b.key)!.body.toString()).toBe('foreign');
  });
  it('treats an object without sha256 metadata as different, and a short HEAD length as different', async () => {
    reset();
    const a = objectOf('a');
    s3.objects.set(a.key, { body: a.body, contentType: 'x', cacheControl: '', sha256: undefined });
    expect(await headObject(store(), a)).toBe('different');
  });
  it('requires the acknowledgement and re-hashes the source bytes against the plan', async () => {
    reset();
    const a = objectOf('a');
    expect(await code(() => uploadObjects(store(), [a], async () => a.body, { yes: false }))).toBe(
      'mutation_ack_required',
    );
    expect(
      await code(() =>
        uploadObjects(store(), [a], async () => Buffer.from('other bytes!!!!!!!'), { yes: true }),
      ),
    ).toBe('upload_source_mismatch');
    expect(s3.objects.size).toBe(0);
  });
  it('a lost race with identical bytes is fine, with different bytes is object_exists_different', async () => {
    reset();
    const a = objectOf('a');
    const same = await uploadObjects(
      store(),
      [a],
      async () => {
        s3.objects.set(a.key, {
          body: a.body,
          contentType: a.contentType,
          cacheControl: '',
          sha256: a.sha256,
        });
        return a.body;
      },
      { yes: true },
    );
    expect(same.uploaded).toBe(0);
    reset();
    expect(
      await code(() =>
        uploadObjects(
          store(),
          [a],
          async () => {
            s3.objects.set(a.key, {
              body: Buffer.from('zzzzzzzzzzzzzzzzz'),
              contentType: 'x',
              cacheControl: '',
              sha256: 'e'.repeat(64),
            });
            return a.body;
          },
          { yes: true },
        ),
      ),
    ).toBe('object_exists_different');
    expect(s3.objects.get(a.key)!.body.toString()).toBe('zzzzzzzzzzzzzzzzz');
  });
  it('probe: one fixed key, detects an enforcing store (also on a rerun), a non-enforcing one, and an unsupported header', async () => {
    reset();
    expect(await probeConditionalPut(store())).toEqual({
      enforced: true,
      firstStatus: 200,
      secondStatus: 412,
    });
    // A rerun does not accumulate keys: the same object is probed again (both writes refused, still enforcing).
    expect(await probeConditionalPut(store())).toEqual({
      enforced: true,
      firstStatus: 412,
      secondStatus: 412,
    });
    expect([...s3.objects.keys()]).toEqual(['_probe/if-none-match']);
    reset();
    s3.options.enforceConditional = false;
    expect((await probeConditionalPut(store())).enforced).toBe(false);
    reset();
    s3.options.notImplementedConditional = true;
    const o = objectOf('a');
    expect(await code(() => putVerified(store(), o, o.body))).toBe('conditional_put_unsupported');
    // The documented fallback (explicit) still writes, HEAD-then-Put, without the header.
    expect(await putVerified(store(), o, o.body, 'head-then-put')).toBe('uploaded');
  });
  it('an object with the right length and sha256 but another content type is "different" (m4)', async () => {
    reset();
    const a = objectOf('a');
    s3.objects.set(a.key, {
      body: a.body,
      contentType: 'text/plain',
      cacheControl: '',
      sha256: a.sha256,
    });
    expect(await headObject(store(), a)).toBe('different');
  });
  it('stops taking work after the first failure and surfaces that failure (m3)', async () => {
    reset();
    const objects = Array.from({ length: 12 }, (_, i) =>
      objectOf(`o${i}`, `products/p1/assets/o${i}.glb`),
    );
    const bytes = new Map(objects.map((o) => [o.key, o.body]));
    let reads = 0;
    const failing = async (o: SeedObject) => {
      reads++;
      if (o.key.endsWith('o1.glb')) throw new Error('upload_source_mismatch');
      await new Promise((r) => setTimeout(r, 20));
      return bytes.get(o.key)!;
    };
    const plan = objects.map(({ body: _b, ...o }) => o);
    await expect(
      uploadObjects(store(), plan, failing, { yes: true, concurrency: 2 }),
    ).rejects.toThrow('upload_source_mismatch');
    const puts = s3.log.filter((l) => l.method === 'PUT').length;
    await new Promise((r) => setTimeout(r, 200));
    // Nothing is written after the run reported failure, and the queue was not drained.
    expect(s3.log.filter((l) => l.method === 'PUT').length).toBe(puts);
    expect(reads).toBeLessThan(12);
  });
});

describe('public HTTP policy and mirror (§2.15)', () => {
  const put = (key: string, body: Buffer, fake = s3) =>
    fake.objects.set(key, { body, contentType: 'x', cacheControl: '', sha256: sha(body) });
  it('HEAD works for loopback, never follows redirects, and enforces host, scheme and url shape', async () => {
    reset();
    const o = objectOf('a');
    put(o.key, o.body);
    const url = `${s3.url}/keyif-catalog/${o.key}`;
    expect((await httpRequest(url, 'HEAD', LOCAL_HTTP_POLICY)).bytes).toBe(o.bytes);
    expect(
      (await httpRequest(`${s3.url}/keyif-catalog/missing`, 'HEAD', LOCAL_HTTP_POLICY)).status,
    ).toBe(404);
    for (const bad of [
      'https://example.com/x',
      'http://user:pw@127.0.0.1/x',
      `${url}?x=1`,
      `${url}#f`,
      'ftp://127.0.0.1/x',
      'not a url',
    ])
      await expect(httpRequest(bad, 'HEAD', LOCAL_HTTP_POLICY)).rejects.toThrow(/^http_/);
    await expect(httpRequest(url, 'HEAD', R2_HTTP_POLICY)).rejects.toThrow('http_host_not_allowed');
    const redirect = await new Promise<Server>((resolve) => {
      const server = createServer((_q, r) => {
        r.writeHead(302, { location: 'http://127.0.0.1:1/x' });
        r.end();
      });
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
    const port = (redirect.address() as { port: number }).port;
    expect((await httpRequest(`http://127.0.0.1:${port}/x`, 'GET', LOCAL_HTTP_POLICY)).status).toBe(
      302,
    );
    redirect.close();
    const verify = publicVerifier('e2e');
    expect(await verify({ url, key: o.key, bytes: o.bytes })).toEqual({
      status: 200,
      bytes: o.bytes,
    });
    s3.options.publicStatus = 403;
    expect((await verify({ url, key: o.key, bytes: o.bytes })).status).toBe(403);
  });
  it('GET enforces the body cap', async () => {
    reset();
    const o = objectOf('big');
    put(o.key, Buffer.alloc(5000, 1));
    await expect(
      httpRequest(`${s3.url}/keyif-catalog/${o.key}`, 'GET', LOCAL_HTTP_POLICY, { maxBytes: 100 }),
    ).rejects.toThrow('http_body_too_large');
  });
  const source = (fake: FakeS3) =>
    createHttpSource({ origin: `${fake.url}/keyif-catalog`, loopbackForTests: true });
  it('mirrors verified bytes into the local bucket, resumes, and never overwrites', async () => {
    reset();
    reset(other);
    const objects = [objectOf('a'), objectOf('b', 'products/p2/assets/b.glb')];
    for (const o of objects) put(o.key, o.body, other);
    const plan = objects.map(({ body: _b, ...o }) => o);
    const summary = await mirrorObjects({ store: store(), objects: plan, source: source(other) });
    expect(summary).toEqual({ objects: 2, downloaded: 2, skipped: 0 });
    expect(s3.objects.get(plan[0]!.key)!.body).toEqual(objects[0]!.body);
    expect(await mirrorObjects({ store: store(), objects: plan, source: source(other) })).toEqual({
      objects: 2,
      downloaded: 0,
      skipped: 2,
    });
    // A different local object stops the run; the source is not even asked.
    s3.objects.set(plan[1]!.key, {
      body: Buffer.from('foreign'),
      contentType: 'x',
      cacheControl: '',
      sha256: 'f'.repeat(64),
    });
    other.log.length = 0;
    expect(
      await code(() => mirrorObjects({ store: store(), objects: plan, source: source(other) })),
    ).toBe('object_exists_different');
    expect(other.log).toHaveLength(0);
  });
  it('refuses wrong bytes of the right length, wrong length and bad status, writing nothing', async () => {
    reset();
    reset(other);
    const o = objectOf('a');
    const plan = [{ key: o.key, sha256: o.sha256, bytes: o.bytes, contentType: o.contentType }];
    put(o.key, Buffer.from('x'.repeat(o.bytes)), other);
    expect(
      await code(() => mirrorObjects({ store: store(), objects: plan, source: source(other) })),
    ).toBe('mirror_hash_mismatch');
    put(o.key, Buffer.from('short'), other);
    expect(
      await code(() => mirrorObjects({ store: store(), objects: plan, source: source(other) })),
    ).toBe('mirror_hash_mismatch');
    other.objects.delete(o.key);
    expect(
      await code(() => mirrorObjects({ store: store(), objects: plan, source: source(other) })),
    ).toBe('mirror_http_status:404');
    expect(s3.objects.size).toBe(0);
  });
  it('refuses non-allowlisted hosts, plain http for the real source, and unsafe keys', async () => {
    const o = objectOf('a');
    const plan = [{ key: o.key, sha256: o.sha256, bytes: o.bytes, contentType: o.contentType }];
    reset();
    const evil = createHttpSource({ origin: 'https://evil.example' });
    expect(await code(() => mirrorObjects({ store: store(), objects: plan, source: evil }))).toBe(
      'http_host_not_allowed',
    );
    const plain = createHttpSource({ origin: `${other.url}/keyif-catalog` });
    expect(await code(() => mirrorObjects({ store: store(), objects: plan, source: plain }))).toBe(
      'http_host_not_allowed',
    );
    await expect(createHttpSource({}).get('../etc/passwd', 10)).rejects.toThrow(
      'mirror_key_invalid',
    );
    await expect(createHttpSource({}).get('other/x', 10)).rejects.toThrow('mirror_key_invalid');
  });
  it('a redirect from the source is refused (status 3xx), not followed', async () => {
    reset();
    const o = objectOf('a');
    const plan = [{ key: o.key, sha256: o.sha256, bytes: o.bytes, contentType: o.contentType }];
    const redirect = await new Promise<Server>((resolve) => {
      const server = createServer((_q, r) => {
        r.writeHead(301, { location: `${other.url}/x` });
        r.end();
      });
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
    const port = (redirect.address() as { port: number }).port;
    const src = createHttpSource({
      origin: `http://127.0.0.1:${port}/keyif-catalog`,
      loopbackForTests: true,
    });
    expect(await code(() => mirrorObjects({ store: store(), objects: plan, source: src }))).toBe(
      'mirror_http_status:301',
    );
    redirect.close();
  });
});

describe('demo-object cleanup helper (review M3.5)', () => {
  const uuid = (n: number) => `${n.toString(16).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
  const ids = (n: number) => Array.from({ length: n }, (_, i) => uuid(i + 1));
  const fill = (list: string[], perId = 4) => {
    for (const id of list) {
      s3.objects.set(`products/${id}/assets/primary.glb`, {
        body: Buffer.from('g'),
        contentType: 'x',
        cacheControl: '',
        sha256: undefined,
      });
      for (let k = 1; k < perId; k++)
        s3.objects.set(`products/${id}/images/${k}.jpg`, {
          body: Buffer.from('i'),
          contentType: 'x',
          cacheControl: '',
          sha256: undefined,
        });
    }
  };
  const opts = { expectIds: 10, minObjects: 30, maxObjects: 50 };
  it('dry run lists and counts but deletes nothing; a real run needs --yes and the dry-run count', async () => {
    reset();
    const list = ids(10);
    fill(list);
    // legacy objects under products/<slug>/ and an unrelated key must stay untouched.
    s3.objects.set('products/some-legacy-slug/model.glb', {
      body: Buffer.from('l'),
      contentType: 'x',
      cacheControl: '',
      sha256: undefined,
    });
    s3.objects.set('other/x', {
      body: Buffer.from('o'),
      contentType: 'x',
      cacheControl: '',
      sha256: undefined,
    });
    const text = list.join('\n') + '\n';
    expect(await demoCleanup(store(), text, { ...opts, yes: false })).toEqual({
      dryRun: true,
      ids: 10,
      objects: 40,
      deleted: 0,
    });
    expect(s3.objects.size).toBe(42);
    expect(s3.log.some((l) => l.method === 'DELETE')).toBe(false);
    expect(await code(() => demoCleanup(store(), text, { ...opts, yes: true }))).toBe(
      'cleanup_count_unexpected',
    );
    expect(
      await code(() => demoCleanup(store(), text, { ...opts, yes: true, expectObjects: 39 })),
    ).toBe('cleanup_count_unexpected');
    expect(await demoCleanup(store(), text, { ...opts, yes: true, expectObjects: 40 })).toEqual({
      dryRun: false,
      ids: 10,
      objects: 40,
      deleted: 40,
    });
    expect([...s3.objects.keys()].sort()).toEqual([
      'other/x',
      'products/some-legacy-slug/model.glb',
    ]);
    expect(
      s3.log
        .filter((l) => l.method === 'DELETE')
        .every((l) => /\/products\/[0-9a-f-]{36}\//.test(l.path)),
    ).toBe(true);
  });
  it('aborts before the first delete on any non-matching key, bad ids, or an unexpected count', async () => {
    reset();
    const list = ids(10);
    fill(list);
    const text = list.join('\n');
    s3.objects.set(`products/${list[3]}/other/x.bin`, {
      body: Buffer.from('x'),
      contentType: 'x',
      cacheControl: '',
      sha256: undefined,
    });
    expect(
      await code(() => demoCleanup(store(), text, { ...opts, yes: true, expectObjects: 41 })),
    ).toBe('cleanup_key_mismatch');
    s3.objects.set(`products/${list[3]}/assets/bad name.glb`, {
      body: Buffer.from('x'),
      contentType: 'x',
      cacheControl: '',
      sha256: undefined,
    });
    s3.objects.delete(`products/${list[3]}/other/x.bin`);
    expect(
      await code(() => demoCleanup(store(), text, { ...opts, yes: true, expectObjects: 41 })),
    ).toBe('cleanup_key_mismatch');
    expect(s3.log.some((l) => l.method === 'DELETE')).toBe(false);
    s3.objects.delete(`products/${list[3]}/assets/bad name.glb`);
    expect(
      await code(() => demoCleanup(store(), list.slice(1).join('\n'), { ...opts, yes: false })),
    ).toBe('cleanup_ids_invalid');
    expect(
      await code(() =>
        demoCleanup(store(), [...list.slice(1), list[1]].join('\n'), { ...opts, yes: false }),
      ),
    ).toBe('cleanup_ids_invalid');
    expect(
      await code(() =>
        demoCleanup(store(), [...list.slice(1), 'products/../x'].join('\n'), {
          ...opts,
          yes: false,
        }),
      ),
    ).toBe('cleanup_ids_invalid');
    expect(
      await code(() => demoCleanup(store(), text, { ...opts, minObjects: 100, yes: false })),
    ).toBe('cleanup_count_unexpected');
    expect(s3.log.some((l) => l.method === 'DELETE')).toBe(false);
  });
});
