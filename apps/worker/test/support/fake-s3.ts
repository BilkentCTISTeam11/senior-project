import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';

/**
 * Loopback fake S3 + public asset host for tests (path style `/bucket/key`). Honors `If-None-Match: *`
 * (412) unless told not to, records every request, and never touches a real store.
 */
export interface FakeObject {
  body: Buffer;
  contentType: string;
  cacheControl: string;
  sha256: string | undefined;
}
export interface FakeS3 {
  url: string;
  port: number;
  objects: Map<string, FakeObject>;
  log: { method: string; path: string; ifNoneMatch: string | undefined }[];
  options: {
    enforceConditional: boolean;
    notImplementedConditional: boolean;
    publicStatus: number;
  };
  close(): Promise<void>;
}
const readBody = (request: IncomingMessage) =>
  new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (c: Buffer) => chunks.push(c));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
/** Decodes `aws-chunked` bodies (SDK checksum trailers) when a client uses them. */
function decodeChunked(raw: Buffer): Buffer {
  const out: Buffer[] = [];
  let pos = 0;
  while (pos < raw.length) {
    const eol = raw.indexOf('\r\n', pos);
    const size = parseInt(raw.subarray(pos, eol).toString('latin1').split(';')[0]!, 16);
    pos = eol + 2;
    if (!size) break;
    out.push(raw.subarray(pos, pos + size));
    pos += size + 2;
  }
  return Buffer.concat(out);
}
export async function startFakeS3(bucket = 'keyif-catalog'): Promise<FakeS3> {
  const objects = new Map<string, FakeObject>();
  const log: FakeS3['log'] = [];
  const options = { enforceConditional: true, notImplementedConditional: false, publicStatus: 0 };
  const server: Server = createServer(async (request, response) => {
    const path = decodeURIComponent((request.url ?? '/').split('?')[0]!);
    const method = request.method ?? 'GET';
    const ifNoneMatch = request.headers['if-none-match'] as string | undefined;
    log.push({ method, path, ifNoneMatch });
    const prefix = `/${bucket}/`;
    const key = path.startsWith(prefix) ? path.slice(prefix.length) : null;
    const xml = (status: number, code: string) => {
      response.writeHead(status, { 'content-type': 'application/xml' });
      response.end(
        `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`,
      );
    };
    if (method === 'GET' && (path === `/${bucket}` || path === `/${bucket}/`)) {
      const query = new URL(request.url ?? '/', 'http://x').searchParams;
      const prefix = query.get('prefix') ?? '';
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      response.writeHead(200, { 'content-type': 'application/xml' });
      return response.end(
        `<?xml version="1.0"?><ListBucketResult><Name>${bucket}</Name><Prefix>${prefix}</Prefix><KeyCount>${keys.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>${keys
          .map(
            (k) =>
              `<Contents><Key>${k}</Key><Size>${objects.get(k)!.body.length}</Size></Contents>`,
          )
          .join('')}</ListBucketResult>`,
      );
    }
    if (key === null || !key) return xml(404, 'NoSuchBucket');
    if (method === 'PUT') {
      let body = await readBody(request);
      if (String(request.headers['x-amz-content-sha256'] ?? '').startsWith('STREAMING'))
        body = decodeChunked(body);
      if (ifNoneMatch !== undefined && options.notImplementedConditional)
        return xml(501, 'NotImplemented');
      if (ifNoneMatch === '*' && options.enforceConditional && objects.has(key))
        return xml(412, 'PreconditionFailed');
      objects.set(key, {
        body,
        contentType: String(request.headers['content-type'] ?? ''),
        cacheControl: String(request.headers['cache-control'] ?? ''),
        sha256: request.headers['x-amz-meta-sha256'] as string | undefined,
      });
      response.writeHead(200, { etag: `"${createHash('md5').update(body).digest('hex')}"` });
      return response.end();
    }
    if (method === 'DELETE') {
      objects.delete(key);
      response.writeHead(204);
      return response.end();
    }
    const found = objects.get(key);
    if (options.publicStatus && !request.headers.authorization) {
      response.writeHead(options.publicStatus);
      return response.end();
    }
    if (!found) {
      if (method === 'HEAD') {
        response.writeHead(404);
        return response.end();
      }
      return xml(404, 'NoSuchKey');
    }
    const headers: Record<string, string | number> = {
      'content-length': found.body.length,
      'content-type': found.contentType,
      'cache-control': found.cacheControl,
      etag: `"${createHash('md5').update(found.body).digest('hex')}"`,
    };
    if (found.sha256) headers['x-amz-meta-sha256'] = found.sha256;
    response.writeHead(200, headers);
    return response.end(method === 'HEAD' ? undefined : found.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    objects,
    log,
    options,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
