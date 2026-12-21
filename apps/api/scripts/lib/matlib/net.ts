/**
 * OC-30 step 1 (spec S4, A16, A17): the ingest's only way to the network. https only; a fixed host allowlist checked on
 * every URL and on every redirect hop (manual redirects, at most `MAX_REDIRECTS`); one request at a time with at least
 * `paceMs` between requests to one host; two retries with back-off; a response size cap; a User-Agent from
 * `MATLIB_USER_AGENT` (default generic; Poly Haven asks for an identifying one, which the owner sets before L1).
 */
export const ALLOWED_HOSTS: readonly string[] = [
  'api.polyhaven.com', 'dl.polyhaven.org', 'polyhaven.com',
  'ambientcg.com', 'docs.ambientcg.com', 'acg-download.struffelproductions.com',
];
export const DEFAULT_USER_AGENT = 'matlib-ingest/0.1 (offline CC0 import; paced)';
export const MAX_REDIRECTS = 3;
export const MAX_RESPONSE_BYTES = 200 * 1024 * 1024;

/** Throws unless `url` is https on an allowed host. */
export function assertAllowedUrl(url: string): URL {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error(`refused (not https): ${url}`);
  if (!ALLOWED_HOSTS.includes(u.hostname)) throw new Error(`refused (host not allowed): ${u.hostname}`);
  return u;
}

export interface FetchLike { (url: string, init: { headers: Record<string, string>; redirect: 'manual' }): Promise<{ status: number; headers: { get(name: string): string | null }; arrayBuffer(): Promise<ArrayBuffer> }> }

export class PacedFetcher {
  private last = new Map<string, number>();
  readonly log: { url: string; status: number; bytes: number; at: string }[] = [];
  constructor(
    private readonly options: { userAgent?: string; paceMs?: number; maxBytes?: number; fetch?: FetchLike; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
  ) {}

  private get ua(): string { return this.options.userAgent ?? DEFAULT_USER_AGENT; }
  private async pace(host: string): Promise<void> {
    const now = this.options.now ?? Date.now;
    const sleep = this.options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const wait = (this.last.get(host) ?? -Infinity) + (this.options.paceMs ?? 4000) - now();
    if (wait > 0) await sleep(wait);
    this.last.set(host, now());
  }

  /** GET with the rules above; returns the body. */
  async get(url: string): Promise<Buffer> {
    const doFetch = this.options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        let current = url;
        for (let hop = 0; ; hop++) {
          const u = assertAllowedUrl(current);
          await this.pace(u.hostname);
          const res = await doFetch(current, { headers: { 'user-agent': this.ua }, redirect: 'manual' });
          if (res.status >= 300 && res.status < 400) {
            if (hop >= MAX_REDIRECTS) throw new Error(`too many redirects: ${url}`);
            const location = res.headers.get('location');
            if (!location) throw new Error(`redirect without location: ${current}`);
            current = new URL(location, current).toString();
            this.log.push({ url: u.toString(), status: res.status, bytes: 0, at: new Date().toISOString() });
            continue;
          }
          const length = Number(res.headers.get('content-length') ?? '0');
          if (length > (this.options.maxBytes ?? MAX_RESPONSE_BYTES)) throw new Error(`response too large (${length}): ${current}`);
          if (res.status !== 200) throw new Error(`HTTP ${res.status}: ${current}`);
          const body = Buffer.from(await res.arrayBuffer());
          if (body.byteLength > (this.options.maxBytes ?? MAX_RESPONSE_BYTES)) throw new Error(`response too large: ${current}`);
          this.log.push({ url: u.toString(), status: res.status, bytes: body.byteLength, at: new Date().toISOString() });
          return body;
        }
      } catch (error) {
        lastError = error;
        if (/refused|too many redirects|too large/.test((error as Error).message)) throw error;
        const sleep = this.options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
        await sleep(2000 * (attempt + 1) ** 2);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

/** The licence pages and the texts their recorded sha256 are of (A16: the extracted text, not the whole HTML). */
export const LICENCE_PAGES = {
  POLYHAVEN: { url: 'https://polyhaven.com/license', htmlSha256: 'eb743810b31e6a72c8bb8a847b98124cc06cb85314dc12119880aa708d490823' },
  AMBIENTCG: { url: 'https://docs.ambientcg.com/license/', htmlSha256: '86d690c1384e979c84fcb607c66dcd4802ff75f917a2fbef1658add632d1b11b' },
} as const;

/** The visible text of an HTML page (scripts, styles and tags removed, whitespace folded): what the licence hash is of. */
export function licenceText(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
