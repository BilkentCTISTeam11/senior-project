import { emptyScene, rectangularRoomPolygon, type CapturedObject, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from '../editor.api';
import type { MatchEntry, MatchOpening, MatchProposal, MatchSurfaceCandidate, MatchSurfaceItem } from './matchTypes';

/** Fixtures of the M9-4 P1c tests: a 6 x 4 m scanned room, catalogue products and proposal entries. */
export const obj = (id: string, category: string, x: number, z: number, extra: Partial<CapturedObject> = {}): CapturedObject => ({
  id, category, source: 'DETECTOR', width: 0.8, depth: 0.8, height: 0.9, position: { x, y: 0, z }, rotationY: 0, visible: true, userCorrected: false, ...extra,
});

export const scanRoom = (objects: CapturedObject[], extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 4), ceilingHeight: 2.7, openings: [],
  capturedObjects: objects, raisedAreas: [], ceilingAreas: [], ...extra,
});

export const product = (id: string, patch: Partial<EditorProduct> = {}): EditorProduct => ({
  id, slug: id, name: `Ürün ${id}`, width: 0.8, depth: 0.8, height: 0.9, price: 100, currency: 'TRY', anchorType: 'FLOOR', allowedAnchors: ['FLOOR'],
  carriesItems: false, fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [], assetVersion: undefined,
  assetVersions: [], asset: { id: `a-${id}`, version: 1, tier: 'TIER_1', glbUrl: `/${id}.glb` }, ...patch,
} as EditorProduct);

export const productMap = (...ps: EditorProduct[]): Record<string, EditorProduct> => Object.fromEntries(ps.map((p) => [p.id, p]));

export const cand = (productId: string, delta = 3) => ({ productId, score: 0.7, sizeDeltaCm: { w: delta, d: 0, h: 0 }, fits: true });

export const entry = (capturedId: string, patch: Partial<MatchEntry> = {}): MatchEntry => ({
  capturedId, groupId: null, kind: 'replace', tier: 'CHOOSE', approximate: false, basis: 'size', candidates: [cand('p1')], generic: null, conflict: null,
  question: null, mergedInto: null, place: null, reasonCode: 'MATCH', reasonTr: 'Fotoğraf yok: sadece ölçü ve renk', ...patch,
});

export const proposalOf = (entries: MatchEntry[], openings: MatchOpening[] = [], surface: MatchSurfaceItem[] = []): MatchProposal => ({ version: 1, roomId: 'room', docHash: 'h', pass: 'SIZE', entries, openings, surface });

export const scene = (patch: Partial<SceneDocument> = {}): SceneDocument => ({ ...emptyScene('room'), ...patch });

/** A door or window of the proposal's `openings[]` (P2). */
export const opening = (openingId: string, patch: Partial<MatchOpening> = {}): MatchOpening => ({
  key: `o-${openingId}`, openingId, type: 'DOOR', kind: 'DOOR', widthCm: 90, heightCm: 210, sillCm: 0, finish: null, candidates: [],
  reasonCode: 'NO_PRODUCT', reasonTr: 'Katalogda bu ölçüye uyan ürün yok: tarama ölçüsüyle çiziliyor', ...patch,
});

/** The deterministic id of the n-th surface item of the tests (a valid `s-` key). */
export const surfaceId = (n: number): string => `s-0198a000-0000-7000-8000-${String(n).padStart(12, '0')}`;

export const surfaceCand = (productId: string, delta = 2): MatchSurfaceCandidate => ({ productId, score: 0.8, sizeDeltaCm: { w: delta, d: 0 }, fits: true, approximate: true });

/** A lane item of the proposal's `surface[]` (P3): a 40 x 40 cm cushion on a sofa by default. */
export const surfaceItem = (n: number, patch: Partial<MatchSurfaceItem> = {}): MatchSurfaceItem => ({
  key: surfaceId(n), itemId: surfaceId(n).slice(2), cls: 'cushion', captureKey: 'textiles.cushion', slug: 'kirlent',
  carrier: { carrierId: 'sofa-1', carrierCategory: 'sofa', local: [0.3, 0] }, sizeCm: [40, 40], candidates: [surfaceCand('c1')], approximate: true, reasonCode: 'SIZE_ONLY', ...patch,
});
