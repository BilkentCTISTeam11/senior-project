/**
 * CV2-05b-3 minimal HTTP client for the importer: HEAD/GET of public asset URLs and the R2 mirror. Built on
 * `node:http(s)` so the importer-wide `fetch` ban stays intact. Policy per call: allowed protocols and
 * hosts, no userinfo/query/fragment, **no redirect is ever followed** (a 3xx is returned as a status),
 * a hard timeout and a body size cap.
 */
import http from 'node:http';
import https from 'node:https';
import { isLiveClass, LOCAL_PUBLIC_HOSTS, type ImportProfile } from './profile.js';

export interface HttpPolicy {
  protocols: readonly ('http:' | 'https:')[];
  hosts: readonly string[];
}
export interface HttpResult {
  status: number;
  /** Content-Length for HEAD, received length for GET. */
  bytes: number;
  body: Buffer | null;
}
export interface HttpOptions {
  maxBytes?: number;
  /** Socket idle timeout. */
  timeoutMs?: number;
  /** Total deadline for the whole exchange (a trickling server cannot defeat the idle timeout). */
  deadlineMs?: number;
}
const LOOPBACK = [...LOCAL_PUBLIC_HOSTS, '::1'];
export const LOCAL_HTTP_POLICY: HttpPolicy = { protocols: ['http:', 'https:'], hosts: LOOPBACK };
export const R2_HTTP_POLICY: HttpPolicy = { protocols: ['https:'], hosts: ['assets.renoda.app'] };

export function httpRequest(
  rawUrl: string,
  method: 'HEAD' | 'GET',
  policy: HttpPolicy,
  options: HttpOptions = {},
): Promise<HttpResult> {
  return new Promise((resolveRaw, rejectRaw) => {
    const timer: { handle?: NodeJS.Timeout } = {};
    const resolve = (value: HttpResult) => {
      clearTimeout(timer.handle);
      resolveRaw(value);
    };
    const reject = (error: Error) => {
      clearTimeout(timer.handle);
      rejectRaw(error);
    };
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return reject(new Error('http_url_invalid'));
    }
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !policy.protocols.includes(url.protocol as 'http:' | 'https:') ||
      !policy.hosts.includes(url.hostname)
    )
      return reject(new Error('http_host_not_allowed'));
    const maxBytes = options.maxBytes ?? 128 * 1024 * 1024;
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request(
      url,
      { method, timeout: options.timeoutMs ?? 20_000, agent: false },
      (response) => {
        const status = response.statusCode ?? 0;
        if (method === 'HEAD' || status !== 200) {
          response.resume();
          const length = Number(response.headers['content-length'] ?? 0);
          return resolve({ status, bytes: Number.isFinite(length) ? length : 0, body: null });
        }
        const chunks: Buffer[] = [];
        let total = 0;
        response.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            reject(new Error('http_body_too_large'));
            request.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          if (total <= maxBytes) resolve({ status, bytes: total, body: Buffer.concat(chunks) });
        });
        response.on('error', () => reject(new Error('http_request_failed')));
      },
    );
    timer.handle = setTimeout(() => {
      reject(new Error('http_timeout'));
      request.destroy();
    }, options.deadlineMs ?? 180_000);
    request.on('timeout', () => request.destroy(new Error('http_timeout')));
    request.on('error', (error) =>
      reject(/^http_/.test(error.message) ? error : new Error('http_request_failed')),
    );
    request.end();
  });
}

/** The apply preflight (F6): HEAD through the public URL, local profiles loopback only, live R2 only. */
export function publicVerifier(profile: ImportProfile, remoteAssets = false) {
  const policy = isLiveClass(profile) || remoteAssets ? R2_HTTP_POLICY : LOCAL_HTTP_POLICY;
  return async (input: { url: string; key: string; bytes: number }) => {
    const result = await httpRequest(input.url, 'HEAD', policy);
    return { status: result.status, bytes: result.bytes };
  };
}
