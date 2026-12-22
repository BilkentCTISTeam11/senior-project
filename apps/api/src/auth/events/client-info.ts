import { createHash } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';

/**
 * M3 (docs/architecture/mobile-admin-vendor-access.md O6): what a sign-in record keeps about the client, kept coarse on purpose
 * (KVKK data minimisation). No full IP address, no raw user agent, no device identifier: M5 brings a real device key.
 */
export interface ClientInfo {
  /** Full address, used only in memory (login backoff key); never stored. */
  ip?: string;
  /** IPv4 /24 or IPv6 /48, e.g. `203.0.113.0/24`. */
  ipPrefix: string | null;
  /** ISO country from Cloudflare (`CF-IPCountry`), or null. */
  country: string | null;
  /** Coarse device label, e.g. `Chrome · macOS` or `Renoda app · iOS`; no versions, so a browser update is not a new device. */
  deviceLabel: string;
  userAgent?: string;
}

/** IPv4 /24, IPv6 /48 (an IPv4-mapped IPv6 address counts as IPv4). Anything else is null. */
export function ipPrefix(ip: string | undefined | null): string | null {
  if (!ip) return null;
  const raw = ip.trim().replace(/^::ffff:/i, '');
  if (isIPv4(raw)) {
    const [a, b, c] = raw.split('.');
    return `${a}.${b}.${c}.0/24`;
  }
  if (isIPv6(raw)) {
    const groups = expandIPv6(raw.split('%')[0]!);
    if (!groups) return null;
    return `${groups.slice(0, 3).join(':')}::/48`;
  }
  return null;
}

function expandIPv6(ip: string): string[] | null {
  const [head, tail, ...rest] = ip.split('::');
  if (rest.length) return null;
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  if (tail === undefined && h.length !== 8) return null;
  const fill = 8 - h.length - t.length;
  if (fill < 0) return null;
  return [...h, ...Array<string>(tail === undefined ? 0 : fill).fill('0'), ...t].map((g) => (parseInt(g || '0', 16) || 0).toString(16));
}

/**
 * Cloudflare's country header. Only two capital letters are kept; `XX` (unknown) is dropped. The API is reached only through
 * the Cloudflare tunnel in production, so the header is Cloudflare's; elsewhere it is usually missing and the value is null.
 */
export function countryFromHeader(value: string | string[] | undefined): string | null {
  const v = (Array.isArray(value) ? value[0] : value)?.trim().toUpperCase();
  return v && /^[A-Z][A-Z0-9]$/.test(v) && v !== 'XX' ? v : null;
}

/** A coarse device label from a user agent: browser or app, and the operating system. */
export function deviceLabel(userAgent: string | undefined | null): string {
  const ua = (userAgent ?? '').slice(0, 500);
  if (!ua) return 'Unknown device';
  const os = /iPhone|iPad|iPod/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /CrOS/.test(ua)
        ? 'ChromeOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Mac OS X|Macintosh/.test(ua)
            ? 'macOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : null;
  // The phone app's own HTTP stack (React Native): CFNetwork on iOS, okhttp on Android; no "Mozilla" in either.
  if (!/Mozilla/.test(ua)) {
    if (/CFNetwork|Darwin/.test(ua)) return 'Renoda app · iOS';
    if (/okhttp/i.test(ua)) return 'Renoda app · Android';
    if (/Expo|Renoda/i.test(ua)) return os ? `Renoda app · ${os}` : 'Renoda app';
    return 'Unknown device';
  }
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /SamsungBrowser/.test(ua)
        ? 'Samsung Internet'
        : /Firefox\/|FxiOS/.test(ua)
          ? 'Firefox'
          : /Chrome\/|CriOS/.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : 'Browser';
  return os ? `${browser} · ${os}` : browser;
}

/** How a device is recognised again: the account and the coarse label, hashed. */
export function deviceKey(userId: string, label: string): string {
  return createHash('sha256').update(`${userId}\n${label}`).digest('hex');
}

/** The client of an Express-like request (`req.ip` honours `trust proxy`). */
export function clientInfo(req: { ip?: string; headers: Record<string, string | string[] | undefined> }): ClientInfo {
  const ua = req.headers['user-agent'];
  const userAgent = Array.isArray(ua) ? ua[0] : ua;
  return {
    ip: req.ip,
    ipPrefix: ipPrefix(req.ip),
    country: countryFromHeader(req.headers['cf-ipcountry']),
    deviceLabel: deviceLabel(userAgent),
    userAgent,
  };
}
