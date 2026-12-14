/**
 * OC-17 part B2 (spec §10): the vendored Sculta files are the ones recorded in infra/vendor/forma/SOURCE.md, and the image
 * and the worker pin the same forma. The GPL source travels with the binary; a different byte is a different file.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FORMA_BINARY_SHA256, FORMA_TARBALL_SHA256, FORMA_VERSION } from './sculpt-local.js';

const infra = (path: string): Buffer => readFileSync(fileURLToPath(new URL(`../../../../infra/${path}`, import.meta.url)));
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

describe('infra/vendor/forma', () => {
  it('holds the release tarball, the source of the same tag, its licence and the language text, by sha256', () => {
    expect(sha256(infra('vendor/forma/forma-linux-x86_64-musl-0.4.6.tar.gz'))).toBe(FORMA_TARBALL_SHA256);
    expect(sha256(infra('vendor/forma/sculta-0.4.6-source.tar.gz'))).toBe('66a0a325c7e7391ad8e2dfd92cc96bfec973f6e72e68e56cc74ff317089afb79');
    expect(sha256(infra('vendor/forma/LICENSE'))).toBe('3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986');
    expect(infra('vendor/forma/LICENSE').toString('utf8')).toContain('GNU GENERAL PUBLIC LICENSE\n                       Version 3, 29 June 2007');
    // The first line names the source; the rest is `forma spec` of the pinned binary, byte for byte (the image build checks it against the binary too).
    const spec = infra('vendor/forma/spec-0.4.6.txt');
    const body = spec.subarray(spec.indexOf(0x0a) + 1);
    expect(sha256(body)).toBe('490c058375d8074cabb1f0fe84a030d2c796797bcc57c0a78d8a71063ec6036e');
    expect(spec.toString('utf8', 0, spec.indexOf(0x0a))).toContain(FORMA_BINARY_SHA256);
  });

  it('is pinned the same way by the image, the sidecar and the local sandbox', () => {
    const dockerfile = infra('docker/sculpt.Dockerfile').toString('utf8');
    expect(dockerfile).toContain(`ARG FORMA_TARBALL_SHA256=${FORMA_TARBALL_SHA256}`);
    expect(dockerfile).toContain(`ARG FORMA_SHA256=${FORMA_BINARY_SHA256}`);
    expect(dockerfile).toMatch(/^FROM debian:bookworm-slim@sha256:[0-9a-f]{64}$/m);
    expect(infra('docker/sculpt-runner.py').toString('utf8')).toContain(`FORMA_VERSION = '${FORMA_VERSION}'`);
    const source = infra('vendor/forma/SOURCE.md').toString('utf8');
    for (const pin of [FORMA_TARBALL_SHA256, FORMA_BINARY_SHA256, '66a0a325c7e7391ad8e2dfd92cc96bfec973f6e72e68e56cc74ff317089afb79', '490c058375d8074cabb1f0fe84a030d2c796797bcc57c0a78d8a71063ec6036e']) {
      expect(source).toContain(pin);
    }
  });
});
