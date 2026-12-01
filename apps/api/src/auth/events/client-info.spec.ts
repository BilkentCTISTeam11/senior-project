import { describe, expect, it } from 'vitest';
import { clientInfo, countryFromHeader, deviceKey, deviceLabel, ipPrefix } from './client-info';

describe('M3 client info is coarse', () => {
  it('keeps an IPv4 /24 and an IPv6 /48, never the full address', () => {
    expect(ipPrefix('203.0.113.57')).toBe('203.0.113.0/24');
    expect(ipPrefix('::ffff:198.51.100.9')).toBe('198.51.100.0/24');
    expect(ipPrefix('2001:db8:abcd:12:1:2:3:4')).toBe('2001:db8:abcd::/48');
    expect(ipPrefix('2001:db8::1')).toBe('2001:db8:0::/48');
    expect(ipPrefix('::1')).toBe('0:0:0::/48');
    expect(ipPrefix('not-an-ip')).toBeNull();
    expect(ipPrefix(undefined)).toBeNull();
  });

  it('takes the Cloudflare country only when it is two letters, and drops "unknown"', () => {
    expect(countryFromHeader('tr')).toBe('TR');
    expect(countryFromHeader(['DE'])).toBe('DE');
    expect(countryFromHeader('XX')).toBeNull();
    expect(countryFromHeader('Turkey')).toBeNull();
    expect(countryFromHeader(undefined)).toBeNull();
  });

  it('labels browsers and the phone app without versions', () => {
    const chromeMac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const chromeMacNext = chromeMac.replace('131.0.0.0', '132.0.1.2');
    expect(deviceLabel(chromeMac)).toBe('Chrome · macOS');
    expect(deviceLabel(chromeMacNext)).toBe(deviceLabel(chromeMac));
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')).toBe('Safari · iOS');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0')).toBe('Edge · Windows');
    expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe('Firefox · Linux');
    expect(deviceLabel('Renoda/12 CFNetwork/1568.100.1 Darwin/24.0.0')).toBe('Renoda app · iOS');
    expect(deviceLabel('okhttp/4.12.0')).toBe('Renoda app · Android');
    expect(deviceLabel('curl/8.4.0')).toBe('Unknown device');
    expect(deviceLabel(undefined)).toBe('Unknown device');
  });

  it('recognises a device by account and label only', () => {
    expect(deviceKey('u1', 'Chrome · macOS')).toBe(deviceKey('u1', 'Chrome · macOS'));
    expect(deviceKey('u1', 'Chrome · macOS')).not.toBe(deviceKey('u2', 'Chrome · macOS'));
    expect(deviceKey('u1', 'Chrome · macOS')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reads a request', () => {
    const info = clientInfo({ ip: '203.0.113.57', headers: { 'user-agent': 'okhttp/4.12.0', 'cf-ipcountry': 'TR' } });
    expect(info).toMatchObject({ ip: '203.0.113.57', ipPrefix: '203.0.113.0/24', country: 'TR', deviceLabel: 'Renoda app · Android' });
  });
});
