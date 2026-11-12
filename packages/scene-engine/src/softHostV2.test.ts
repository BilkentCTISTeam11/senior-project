import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostAcceptsGuest, softSeatFraction } from './softHost';
import type { ProductDims } from './validation';

/** CV2-24 §3.2: the frozen v2 rules (the single source the migration and the seed are generated from) drive the engine's host/guest rule. */
type Rule = { guests: string[]; seatFraction: number };
const v2 = JSON.parse(
  readFileSync(resolve(__dirname, '../../../apps/api/prisma/seed/category-soft-host-v2.json'), 'utf8'),
) as { hosts: Record<string, { from: Rule | null; to: Rule }> };

const host = (slug: string): ProductDims => {
  const rule = v2.hosts[slug]?.to;
  return {
    productId: slug,
    width: 1.6,
    depth: 2,
    height: 0.9,
    anchorType: 'FLOOR',
    categorySlug: slug,
    carriesItems: false,
    ...(rule ? { softHostGuests: rule.guests, softHostSeatFraction: rule.seatFraction } : {}),
  };
};
const guest = (slug: string): ProductDims => ({
  productId: `g-${slug}`,
  width: 0.5,
  depth: 0.5,
  height: 0.1,
  anchorType: 'SURFACE',
  categorySlug: slug,
});

describe('CV2-24 soft-host rules v2 in the engine', () => {
  it('a yorgan-nevresim guest is accepted on yatak and cocuk-karyolasi', () => {
    expect(hostAcceptsGuest(host('yatak'), 'FLOOR', guest('yorgan-nevresim'))).toBe(true);
    expect(hostAcceptsGuest(host('cocuk-karyolasi'), 'FLOOR', guest('yorgan-nevresim'))).toBe(true);
  });
  it('a yorgan-nevresim guest is refused on ranza and kanepe', () => {
    expect(hostAcceptsGuest(host('ranza'), 'FLOOR', guest('yorgan-nevresim'))).toBe(false);
    expect(hostAcceptsGuest(host('kanepe'), 'FLOOR', guest('yorgan-nevresim'))).toBe(false);
  });
  it('a battaniye guest is accepted on kanepe and koltuk', () => {
    expect(hostAcceptsGuest(host('kanepe'), 'FLOOR', guest('battaniye'))).toBe(true);
    expect(hostAcceptsGuest(host('koltuk'), 'FLOOR', guest('battaniye'))).toBe(true);
  });
  it('every bedding guest is accepted on both beds, and the cushion stays accepted everywhere it was', () => {
    for (const bed of ['yatak', 'cocuk-karyolasi'])
      for (const g of ['kirlent', 'yastik', 'yorgan-nevresim', 'yatak-ortusu', 'battaniye'])
        expect(hostAcceptsGuest(host(bed), 'FLOOR', guest(g)), `${bed} ${g}`).toBe(true);
    for (const h of Object.keys(v2.hosts)) expect(hostAcceptsGuest(host(h), 'FLOOR', guest('kirlent')), h).toBe(true);
  });
  it('sofas and armchairs refuse the other bedding; a desk-like host with no rule refuses every one', () => {
    for (const h of ['kanepe', 'moduler-kanepe', 'koltuk', 'berjer'])
      for (const g of ['yastik', 'yorgan-nevresim', 'yatak-ortusu']) expect(hostAcceptsGuest(host(h), 'FLOOR', guest(g)), `${h} ${g}`).toBe(false);
    for (const g of ['yastik', 'yorgan-nevresim', 'yatak-ortusu', 'battaniye']) expect(hostAcceptsGuest(host('masa'), 'FLOOR', guest(g))).toBe(false);
  });
  it('the seat fraction is unchanged from v1 (on a bed 0.45 stays the mattress top)', () => {
    for (const [slug, h] of Object.entries(v2.hosts)) if (h.from) expect(h.to.seatFraction, slug).toBe(h.from.seatFraction);
    expect(softSeatFraction(host('yatak'), 'FLOOR', guest('yorgan-nevresim'))).toBe(0.45);
    expect(softSeatFraction(host('cocuk-karyolasi'), 'FLOOR', guest('yastik'))).toBe(0.45);
  });
});
