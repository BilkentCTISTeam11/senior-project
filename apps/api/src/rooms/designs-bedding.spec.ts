import { emptyScene, rectangularRoomPolygon, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import { DesignsService } from './designs.service';
import { EmptyModularCatalogProvider } from './modular-catalog.provider';

/**
 * 66-D parity: the bedding rules (layers do not overlap-warn, a `carriesItems` host refuses bedding) live in the shared scene-engine
 * validation, so the server's real validator must give the editor's answers.
 */
const room = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 3, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const BEDDING = ['yatak-ortusu', 'yorgan-nevresim', 'battaniye', 'yastik'];
interface Row { id: string; slug: string; w: number; d: number; h: number; anchor: 'FLOOR' | 'SURFACE'; rule: Record<string, unknown> }
const rows: Row[] = [
  { id: 'bed', slug: 'yatak', w: 1.6, d: 2.05, h: 1.1, anchor: 'FLOOR', rule: { allowedAnchors: ['FLOOR'], softHostGuests: BEDDING, softHostSeatFraction: 0.45 } },
  { id: 'desk', slug: 'calisma-masasi', w: 2, d: 1.5, h: 0.75, anchor: 'FLOOR', rule: { allowedAnchors: ['FLOOR'], carriesItems: true } },
  { id: 'duvet', slug: 'yorgan-nevresim', w: 1.625, d: 1.32, h: 0.05, anchor: 'SURFACE', rule: { allowedAnchors: ['SURFACE'] } },
  { id: 'duvet2', slug: 'yorgan-nevresim', w: 1.625, d: 1.32, h: 0.05, anchor: 'SURFACE', rule: { allowedAnchors: ['SURFACE'] } },
  { id: 'cot', slug: 'cocuk-karyolasi', w: 0.8, d: 1.5, h: 0.9, anchor: 'FLOOR', rule: { allowedAnchors: ['FLOOR'], softHostGuests: BEDDING, softHostSeatFraction: 0.45 } },
  { id: 'throw', slug: 'battaniye', w: 0.65, d: 0.45, h: 0.05, anchor: 'SURFACE', rule: { allowedAnchors: ['SURFACE'] } },
  { id: 'pillow2', slug: 'yastik', w: 0.7, d: 0.5, h: 0.13, anchor: 'SURFACE', rule: { allowedAnchors: ['SURFACE'] } },
  { id: 'pillow', slug: 'yastik', w: 0.7, d: 0.5, h: 0.13, anchor: 'SURFACE', rule: { allowedAnchors: ['SURFACE'] } },
];
const item = (id: string, productId: string, y: number, z: number, anchor: PlacedItem['anchor'], parentItemId?: string): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, position: { x: 3, y, z }, rotationY: 0, anchor, origin: 'MANUAL', ...(parentItemId ? { parentItemId } : {}) });
const seat = 0.45 * 1.1;

function setup() {
  const stored = { id: 'd', roomId: 'r', userId: 'u', name: 'Bedding', scene: emptyScene('r'), version: 1, itemCount: 0, thumbnailUrl: null, createdAt: new Date(), updatedAt: new Date() };
  const prisma = {
    productConfigTemplate: { findMany: vi.fn(async () => []) },
    design: { findFirst: vi.fn(async () => stored), findUniqueOrThrow: vi.fn(async () => stored) },
    room: { findUniqueOrThrow: vi.fn(async () => ({ document: room })) },
    $queryRaw: vi.fn(async () => []),
    vendorProfile: { findMany: vi.fn(async () => []) },
    product: {
      findMany: vi.fn(async () => rows.map((r) => ({
        id: r.id, kind: 'OBJECT', isBundle: false, name: r.id, width: r.w, depth: r.d, height: r.h, anchorType: r.anchor,
        category: { slug: r.slug, placementRule: r.rule }, assets: [], price: 10, currency: 'TRY',
        status: 'ACTIVE', vendor: { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED' }, variants: [],
      }))),
    },
    interactionEvent: { createMany: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  return new DesignsService(
    prisma as unknown as PrismaService,
    { assertUser: vi.fn() } as unknown as EntitlementsService,
    { get: () => false } as unknown as AppConfigService,
    new EmptyModularCatalogProvider(),
    {} as never,
  );
}
const check = async (items: PlacedItem[]) => {
  const scene: SceneDocument = { ...emptyScene('r'), items };
  return (await setup().check('u', 'd', scene)).validation.issues;
};

describe('server bedding validation parity (66-D)', () => {
  it('a pillow over a duvet overlaps without a warning; two duvets still warn', async () => {
    const bed = item('h', 'bed', 0, 3, 'FLOOR');
    const duvet = item('d', 'duvet', seat, 3 + 1.025 - 0.66, 'SURFACE', 'h');
    const pillow = item('p', 'pillow', seat + 0.05, 3 + 0.2, 'SURFACE', 'h');
    expect(await check([bed, duvet, pillow])).toEqual([]);
    expect(await check([bed, duvet, { ...item('d2', 'duvet2', seat, 3 + 1.025 - 0.66, 'SURFACE', 'h') }])).toEqual([
      expect.objectContaining({ code: 'ITEM_OVERLAP', severity: 'WARNING', details: { kind: 'surface-guests' } }),
    ]);
  });
  it('a carriesItems desk refuses a duvet and a pillow (host-disabled), a soft bed accepts them', async () => {
    const desk = item('h', 'desk', 0, 3, 'FLOOR');
    for (const guest of ['duvet', 'pillow'])
      expect(await check([desk, item('g', guest, 0.75, 3, 'SURFACE', 'h')])).toEqual([
        expect.objectContaining({ code: 'ANCHOR_SURFACE', severity: 'BLOCK', details: { reason: 'host-disabled' } }),
      ]);
    expect(await check([item('h', 'bed', 0, 3, 'FLOOR'), item('g', 'pillow', seat, 3, 'SURFACE', 'h')])).toEqual([]);
  });
  it('the throw layer sits between duvet and pillow: every pair order overlaps without a warning, the same layer still warns', async () => {
    const bed = item('h', 'bed', 0, 3, 'FLOOR');
    const duvet = item('d', 'duvet', seat, 3 + 1.025 - 0.66, 'SURFACE', 'h');
    const throwOnDuvet = item('t', 'throw', seat + 0.05, 3 + 0.5, 'SURFACE', 'h');
    const pillowOnThrow = item('p', 'pillow', seat + 0.1, 3 + 0.5, 'SURFACE', 'h');
    for (const order of [[duvet, throwOnDuvet, pillowOnThrow], [pillowOnThrow, throwOnDuvet, duvet], [throwOnDuvet, pillowOnThrow, duvet]])
      expect(await check([bed, ...order])).toEqual([]);
    // two pillows (same layer) overlap-warn whatever the id order
    const twin = item('p0', 'pillow2', seat, 3 + 0.2, 'SURFACE', 'h');
    const one = item('p1', 'pillow', seat, 3 + 0.2, 'SURFACE', 'h');
    for (const pair of [[one, twin], [twin, one]])
      expect(await check([bed, ...pair])).toEqual([expect.objectContaining({ code: 'ITEM_OVERLAP', severity: 'WARNING' })]);
  });
  it('a cocuk-karyolasi-like soft host takes a pillow and a throw layered, like the bed', async () => {
    const cot = item('h', 'cot', 0, 3, 'FLOOR');
    const cotSeat = 0.45 * 0.9;
    const pillow = item('p', 'pillow', cotSeat + 0.05, 3 - 0.3, 'SURFACE', 'h');
    const throwUnder = item('t', 'throw', cotSeat, 3 - 0.3, 'SURFACE', 'h');
    expect(await check([cot, pillow, throwUnder])).toEqual([]);
    expect(await check([cot, throwUnder, pillow])).toEqual([]);
  });
});
