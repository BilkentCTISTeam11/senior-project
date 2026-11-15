import { MATCHER_EMBEDDING } from '@keyif/jobs';
import { DetectionSummarySchema, RoomDocumentSchema } from '@keyif/scene-schema';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { CatalogueData, CatalogueReader } from './catalogue.js';
import { Gallery, type Product } from './core/score.js';
import { MATCH_LIMITS, runMatch, type MatchInput } from './engine.js';
import type { CropRow } from './db.js';
import type { MatchProposal } from './proposal.js';
import type { ImageEmbedder } from './vectors.js';

const CROP_BYTES = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#808080' } }).jpeg().toBuffer();
const noYield = async () => undefined;
const obj = (id: string, category: string, w: number, h: number, d: number, extra: Record<string, unknown> = {}) => ({
  id, category, width: w, height: h, depth: d, position: { x: 1, y: h / 2, z: 1 }, rotationY: 0, visible: true, userCorrected: false, source: 'ROOMPLAN', ...extra,
});
const roomOf = (capturedObjects: unknown[]) => RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.6, capturedObjects });
const inputOf = (room: ReturnType<typeof roomOf>, pass: 'SIZE' | 'PHOTO' = 'SIZE', crops: CropRow[] = []): MatchInput => ({
  run: { id: 'r', roomId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222', pass, docHash: 'dh', cropHash: pass === 'SIZE' ? 'none' : 'ch', matcherVersion: 'v' },
  room, crops, limits: MATCH_LIMITS,
});

const prod = (productId: string, slug: string, w: number, h: number, d: number): Product => ({ productId, slug, familyId: null, dims: [w, h, d], anchor: 'FLOOR', boundsOk: true });
function catalogue(products: Product[], opts: { gallery?: Gallery; galleryRows?: Array<{ productId: string; imageId: string; sortOrder: number; vec: Float32Array }>; colours?: Map<string, readonly [number, number, number]> } = {}): CatalogueReader & { loads: number; galleries: number } {
  const data: CatalogueData = { products, childrenOf: new Map(), colours: new Map(opts.colours ?? []), proxyTemplates: [], version: 'v1' };
  const reader = { loads: 0, galleries: 0, slugs: new Set<string>(), async load(slugsOf: (c: Map<string, string[]>) => ReadonlySet<string>) { reader.loads++; for (const s of slugsOf(new Map())) reader.slugs.add(s); return data; }, async gallery(ids: readonly string[]) { reader.galleries++; return opts.galleryRows ? Gallery.fromRows(opts.galleryRows.filter((r) => ids.includes(r.productId))) : (opts.gallery ?? Gallery.fromRows([])); } };
  return reader;
}
const proposalOf = (r: Awaited<ReturnType<typeof runMatch>>): MatchProposal => { if (r.kind !== 'proposal') throw new Error('expected a proposal'); return r.proposal as MatchProposal; };

describe('matcher engine (P1b)', () => {
  const chairs = [obj('c1', 'seating.chair', 0.5, 0.9, 0.5), obj('c2', 'seating.chair', 0.5, 0.9, 0.5)];

  it('carries the per-room budget of the spec', () => {
    expect(MATCH_LIMITS).toEqual({ maxCropsPerObject: 8, maxObjects: 64, maxCandidates: 3 });
  });

  it('throws (infrastructure) without a catalogue reader instead of faking a result', async () => {
    await expect(runMatch(inputOf(roomOf(chairs)), { crops: undefined })).rejects.toThrow('catalogue');
  });

  it('SIZE: groups two identical chairs, offers the product as CHOOSE (never AUTO) with ids and numbers only', async () => {
    const cat = catalogue([prod('p-chair', 'sandalye', 0.5, 0.9, 0.5), prod('p-big', 'sandalye', 0.9, 0.9, 0.9)]);
    const res = await runMatch(inputOf(roomOf(chairs)), { crops: undefined, catalogue: cat, yieldFn: noYield });
    const p = proposalOf(res);
    expect(p).toMatchObject({ version: 1, pass: 'SIZE', roomId: '11111111-1111-4111-8111-111111111111', docHash: 'dh' });
    expect(p.entries).toHaveLength(2);
    for (const e of p.entries) {
      expect(e).toMatchObject({ groupId: 'G01', kind: 'replace', tier: 'CHOOSE', basis: 'size', reasonCode: 'MATCH' });
      expect(e.candidates[0]).toMatchObject({ productId: 'p-chair', fits: true, sizeDeltaCm: { w: 0, d: 0, h: 0 } });
      expect(e.reasonTr).toContain('Fotoğraf yok');
    }
    expect(res.kind === 'proposal' && res.counts).toMatchObject({ choose: 2, keep: 0, auto: 0, groups: 1, objects: 2 });
    expect(res.kind === 'proposal' && res.catalogueVersion).toBe('v1');
    expect(res.kind === 'proposal' && res.partial).toBeUndefined();
    expect(res.kind === 'proposal' && res.params).toMatchObject({ rankBy: 'raw', tAuto: null, embedding: MATCHER_EMBEDDING });
    const json = JSON.stringify(res);
    expect(Buffer.byteLength(json)).toBeLessThan(262_144);
    expect(json).not.toMatch(/https?:|name|storage_key|\.glb/);
  });

  it('is deterministic', async () => {
    const cat = catalogue([prod('p-chair', 'sandalye', 0.5, 0.9, 0.5)]);
    const a = await runMatch(inputOf(roomOf(chairs)), { crops: undefined, catalogue: cat, yieldFn: noYield });
    const b = await runMatch(inputOf(roomOf([...chairs].reverse())), { crops: undefined, catalogue: cat, yieldFn: noYield });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('shows the nearest-size product as approximate (Q2a) when it does not fit, and keeps the box when the category has no product', async () => {
    const room = roomOf([...chairs, obj('proj', 'electronics.projector', 0.3, 0.2, 0.3, { position: { x: 3, y: 2.4, z: 2 } })]);
    const res = await runMatch(inputOf(room), { crops: undefined, catalogue: catalogue([prod('p-big', 'sandalye', 0.6, 0.9, 0.6)]), yieldFn: noYield });
    const p = proposalOf(res);
    const chair = p.entries.find((e) => e.capturedId === 'c1')!;
    expect(chair).toMatchObject({ tier: 'CHOOSE', approximate: true });
    expect(chair.reasonTr).toMatch(/^Yaklaşık/);
    expect(p.entries.find((e) => e.capturedId === 'proj')).toMatchObject({ tier: 'KEEP', candidates: [], reasonCode: 'NO_PRODUCT' });
  });

  it('offers no approximate product when even the nearest is far off in size (a floor), and orders approximate candidates by size, not by look', async () => {
    const far = await runMatch(inputOf(roomOf(chairs)), { crops: undefined, catalogue: catalogue([prod('huge', 'sandalye', 0.9, 0.9, 0.9)]), yieldFn: noYield });
    expect(proposalOf(far).entries[0]).toMatchObject({ tier: 'KEEP', candidates: [] });
    const cat = catalogue([prod('close', 'sandalye', 0.6, 0.9, 0.6), prod('closer', 'sandalye', 0.55, 0.9, 0.55)]);
    expect(proposalOf(await runMatch(inputOf(roomOf(chairs)), { crops: undefined, catalogue: cat, yieldFn: noYield })).entries[0]!.candidates.map((c) => c.productId)).toEqual(['closer', 'close']);
  });

  it('R1: a hood with no hob and an AC beside it is decided (matched as an air conditioner); alone it is a question with no preselected answer; a kitchen run is a kitchen-config entry', async () => {
    const hoodBox = obj('hood', 'appliances.range_hood', 0.98, 0.52, 0.2, { source: 'DETECTOR', position: { x: 5.5, y: 2.1, z: 4 } });
    const acBox = obj('ac', 'climate.air_conditioner', 0.9, 0.3, 0.2, { source: 'DETECTOR', position: { x: 5.4, y: 2.2, z: 4 } });
    const base = obj('base', 'kitchen.base_cabinet', 0.6, 0.9, 0.6, { position: { x: 1, y: 0, z: 1 } });
    const cat = catalogue([prod('hood-p', 'davlumbaz', 0.9, 0.5, 0.5), prod('klima-p', 'klima', 0.9, 0.3, 0.2)]);
    const withAc = proposalOf(await runMatch(inputOf(roomOf([hoodBox, acBox, base])), { crops: undefined, catalogue: cat, yieldFn: noYield }));
    expect(cat.slugs.has('klima')).toBe(true); // a hood in the room loads the air-conditioner products for the photo evidence and the re-class
    // The separate AC object stands for the unit: the hood box keeps its box (no second AC card), the real AC carries the match.
    expect(withAc.entries.find((e) => e.capturedId === 'hood')).toMatchObject({
      kind: 'replace', tier: 'KEEP', candidates: [], reasonCode: 'R1_AC_DUPLICATE', conflict: { rule: 'R1', decision: 'decided', chosen: 'climate.air_conditioner' },
    });
    expect(withAc.entries.find((e) => e.capturedId === 'ac')!.candidates[0]!.productId).toBe('klima-p');
    expect(withAc.entries.find((e) => e.capturedId === 'base')).toMatchObject({ kind: 'kitchen-config', tier: 'KEEP', question: { key: 'kitchen-modules' } });
    const alone = proposalOf(await runMatch(inputOf(roomOf([hoodBox, base])), { crops: undefined, catalogue: cat, yieldFn: noYield }));
    expect(alone.entries.find((e) => e.capturedId === 'hood')).toMatchObject({
      kind: 'question', tier: 'KEEP', question: { key: 'which-one', options: ['appliances.range_hood', 'climate.air_conditioner', 'none'] },
      conflict: { rule: 'R1', decision: 'question', default: null, chosen: null }, reasonCode: 'R1',
    });
    // An undecided R1 question preselects nothing: no product, no approximate flag, no generic model (that would be a silent hood choice).
    const q = alone.entries.find((e) => e.capturedId === 'hood')!;
    expect(q.candidates).toEqual([]);
    expect(q.approximate).toBeUndefined();
    expect(q.generic).toBeUndefined();
  });

  it('R1 decided as a hood keeps the hood and matches it as one (reason R1_HOOD)', async () => {
    const hood = obj('hood', 'appliances.range_hood', 0.6, 0.5, 0.45, { position: { x: 3, y: 1.35, z: 1 } });
    const hob = obj('hob', 'appliances.hob', 0.6, 0.9, 0.6, { position: { x: 3, y: 0, z: 2 } }); // 1 m away, gap 0.45 m: near but outside the 0.5 to 1.2 window
    const cab = (id: string, x: number) => obj(id, 'kitchen.wall_cabinet', 0.6, 0.7, 0.35, { position: { x, y: 1.4, z: 1 } });
    const p = proposalOf(await runMatch(inputOf(roomOf([hood, hob, cab('l', 2.4), cab('r', 3.6)])), { crops: undefined, catalogue: catalogue([prod('hood-p', 'davlumbaz', 0.6, 0.5, 0.45)]), yieldFn: noYield }));
    expect(p.entries.find((e) => e.capturedId === 'hood')).toMatchObject({ kind: 'replace', tier: 'CHOOSE', reasonCode: 'R1_HOOD', conflict: { decision: 'decided', chosen: 'appliances.range_hood' } });
  });

  // S1c (owner Q1 (c)): R3 no longer gives a curtain over an interior door up silently: it is asked about (a question) when there is a curtain product to ask with, and
  // is a plain box with the usual reason when there is none. R4 is unchanged.
  it('R4 keeps the box of a detector box inside another box and leaves it out of the groups; a curtain over an interior door is a question (R3 turned into the question, S1c)', async () => {
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.6,
      openings: [{ id: 'd1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.0, swing: 'NONE' }],
      capturedObjects: [
        obj('curt', 'textiles.curtain', 0.9, 2.2, 0.1, { source: 'DETECTOR', position: { x: 1.45, y: 1.2, z: 0.05 } }),
        obj('tv', 'storage.tv_unit', 1.6, 0.6, 0.5, { position: { x: 4, y: 0.3, z: 3 } }),
        obj('plant', 'decor.plant', 0.3, 0.4, 0.3, { source: 'DETECTOR', position: { x: 4.2, y: 0.4, z: 3 } }),
      ],
    });
    const res = await runMatch(inputOf(room), { crops: undefined, catalogue: catalogue([prod('tvu', 'tv-unitesi', 1.6, 0.6, 0.5)]), yieldFn: noYield });
    const p = proposalOf(res);
    // No curtain product: nothing to ask with, so the curtain is an ordinary box (no R3 any more).
    expect(p.entries.find((e) => e.capturedId === 'curt')).toMatchObject({ tier: 'KEEP', reasonCode: 'CURTAIN_NO_PHOTO' });
    expect(p.entries.find((e) => e.capturedId === 'curt')!.reasonCode).not.toBe('R3');
    expect(p.entries.find((e) => e.capturedId === 'plant')).toMatchObject({ tier: 'KEEP', reasonCode: 'R4', groupId: null });
    expect(res.kind === 'proposal' && res.counts).toMatchObject({ demoted: 1, groups: 2 });
    // With a curtain product the same box is the question, with its candidate kept.
    const withCurtain = proposalOf(await runMatch(inputOf(room), { crops: undefined, catalogue: catalogue([prod('tvu', 'tv-unitesi', 1.6, 0.6, 0.5), prod('perde', 'perde', 1.6, 2.4, 0.1)]), yieldFn: noYield }));
    expect(withCurtain.entries.find((e) => e.capturedId === 'curt')).toMatchObject({ kind: 'question', tier: 'KEEP', reasonCode: 'CURTAIN_BEHIND', question: { key: 'curtain-behind', options: ['window', 'balcony-door', 'none'] }, approximate: true });
    expect(withCurtain.entries.find((e) => e.capturedId === 'curt')!.candidates.map((c) => c.productId)).toEqual(['perde']);
  });

  it('caps the room at 64 objects and ends PARTIAL', async () => {
    const many = Array.from({ length: 70 }, (_, i) => obj(`o${String(i).padStart(2, '0')}`, 'seating.chair', 0.5 + i * 0.01, 0.9, 0.5));
    const res = await runMatch(inputOf(roomOf(many)), { crops: undefined, catalogue: catalogue([prod('p', 'sandalye', 0.5, 0.9, 0.5)]), yieldFn: noYield });
    expect(res).toMatchObject({ kind: 'proposal', partial: true, counts: { objects: 64, objectsCapped: 6 } });
  });

  it('refuses a room whose captured object id the proposal cannot carry (control character, empty, over 64 chars) as INVALID_INPUT, not a retry', async () => {
    for (const id of ['a\u0000b', 'x'.repeat(65), 'tab\there']) {
      const res = await runMatch(inputOf(roomOf([obj(id, 'seating.chair', 0.5, 0.9, 0.5)])), { crops: undefined, catalogue: catalogue([]), yieldFn: noYield });
      expect(res).toEqual({ kind: 'failed', errorCode: 'INVALID_INPUT' });
    }
  });

  it('stops with an error (a retry) when the per-job deadline has passed', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(runMatch(inputOf(roomOf(chairs)), { crops: undefined, catalogue: catalogue([prod('p', 'sandalye', 0.5, 0.9, 0.5)]), signal: ac.signal })).rejects.toThrow('aborted');
  });

  it('reports how many catalogue products had a colour, so a run says whether colour took part', async () => {
    const cat = catalogue([prod('p', 'sandalye', 0.5, 0.9, 0.5)], { colours: new Map([['p', [50, 0, 0] as const]]) });
    expect(await runMatch(inputOf(roomOf(chairs)), { crops: undefined, catalogue: cat, yieldFn: noYield })).toMatchObject({ counts: { productsWithColour: 1 } });
  });

  it('yields to the event loop between groups', async () => {
    let yields = 0;
    const room = roomOf([obj('a', 'seating.chair', 0.5, 0.9, 0.5), obj('b', 'seating.sofa', 2, 0.9, 0.9)]);
    await runMatch(inputOf(room), { crops: undefined, catalogue: catalogue([]), yieldFn: async () => { yields++; } });
    expect(yields).toBeGreaterThanOrEqual(2);
  });

  describe('PHOTO', () => {
    const crop = (ref: string, index: number): CropRow => ({ object_ref: ref, kind: 'MATCH', index, storage_key: `u/22222222-2222-4222-8222-222222222222/rooms/11111111-1111-4111-8111-111111111111/crops/33333333-3333-4333-8333-333333333333/${index}.jpg`, sha256: createHash('sha256').update(CROP_BYTES).digest('hex'), bytes: 1, width: 64, height: 64, azimuth_bin: index, meta: { boxInCrop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } } });
    const reader = async () => CROP_BYTES;
    /** Deterministic test embedder: a fixed unit vector (the real one is the ONNX SigLIP 2). */
    const embedder = (vec: number[], over: Partial<ImageEmbedder> = {}): ImageEmbedder => ({ ...MATCHER_EMBEDDING, embed: async () => Float32Array.from(vec), ...over });
    const pad = (a: number, b: number) => [a, b, ...new Array<number>(766).fill(0)];
    const ctxOf = (cat: CatalogueReader, emb?: ImageEmbedder) => ({ crops: emb ? { read: reader } : undefined, catalogue: cat, embedder: emb, yieldFn: noYield });

    it('scores appearance from the crops against the catalogue photos', async () => {
      const gallery = Gallery.fromRows([
        { productId: 'look-alike', imageId: 'img-a', sortOrder: 0, vec: Float32Array.from(pad(1, 0)) },
        { productId: 'other', imageId: 'img-b', sortOrder: 0, vec: Float32Array.from(pad(0, 1)) },
      ]);
      const cat = catalogue([prod('other', 'sandalye', 0.5, 0.9, 0.5), prod('look-alike', 'sandalye', 0.5, 0.9, 0.5)], { gallery });
      const res = await runMatch(inputOf(roomOf([chairs[0]!]), 'PHOTO', [crop('c1', 0), crop('c1', 1)]), ctxOf(cat, embedder(pad(1, 0))));
      const p = proposalOf(res);
      expect(res).toMatchObject({ kind: 'proposal', counts: { photoObjects: 1, photoCrops: 2 } });
      expect(res.kind === 'proposal' && res.partial).toBeUndefined();
      expect(p.entries[0]).toMatchObject({ basis: 'photo', tier: 'CHOOSE' });
      expect(p.entries[0]!.candidates[0]).toMatchObject({ productId: 'look-alike', imageId: 'img-a' });
      expect(p.entries[0]!.candidates[0]!.components.appearance).toBe(1);
      expect(cat.galleries).toBe(1);
    });

    describe('AUTO tier (P1d-2): only the owner-approved table, photo basis, rank 1, never approximate', () => {
      const OWNER = '22222222-2222-4222-8222-222222222222';
      const table = (tAuto: Record<string, number>, users = [OWNER]) => ({ configId: 'cfg-1', thresholds: { version: 1 as const, tAuto, embedder: `${MATCHER_EMBEDDING.model}@${MATCHER_EMBEDDING.revision}`, basis: 'photo' as const, autoApply: true as const, sourceUserIds: users } });
      const gallery = () => Gallery.fromRows([{ productId: 'look-alike', imageId: 'img-a', sortOrder: 0, vec: Float32Array.from(pad(1, 0)) }, { productId: 'other', imageId: 'img-b', sortOrder: 0, vec: Float32Array.from(pad(0, 1)) }]);
      const run = async (auto: ReturnType<typeof table> | undefined, over: { chairs?: unknown[]; cat?: CatalogueReader } = {}) => {
        const cat = over.cat ?? catalogue([prod('other', 'sandalye', 0.5, 0.9, 0.5), prod('look-alike', 'sandalye', 0.5, 0.9, 0.5)], { gallery: gallery() });
        const input = { ...inputOf(roomOf((over.chairs ?? [chairs[0]!]) as never), 'PHOTO', [crop('c1', 0)]), ...(auto ? { auto } : {}) };
        return runMatch(input, ctxOf(cat, embedder(pad(1, 0))));
      };

      it('a candidate above its family threshold becomes AUTO for the owner account, with the table recorded in params and counts', async () => {
        const res = await run(table({ seating: 0.5 }));
        const e = proposalOf(res).entries[0]!;
        expect(e).toMatchObject({ tier: 'AUTO', reasonCode: 'AUTO', basis: 'photo', kind: 'replace' });
        expect(e.candidates[0]).toMatchObject({ productId: 'look-alike', fits: true });
        expect(res).toMatchObject({ counts: { auto: 1, choose: 0 }, params: { tAuto: { seating: 0.5 }, autoConfigId: 'cfg-1' } });
      });

      it('a group of identical chairs: every member is AUTO together (they share one candidate list)', async () => {
        const input = { ...inputOf(roomOf(chairs), 'PHOTO', [crop('c1', 0), crop('c2', 0)]), auto: table({ seating: 0.5 }) };
        const cat = catalogue([prod('look-alike', 'sandalye', 0.5, 0.9, 0.5)], { gallery: gallery() });
        const p = proposalOf(await runMatch(input, ctxOf(cat, embedder(pad(1, 0)))));
        expect(p.entries.map((e) => e.tier)).toEqual(['AUTO', 'AUTO']);
      });

      it('never AUTO for an entry in a plausibility conflict (a hood box decided as an air conditioner keeps its R1 reason)', async () => {
        const hoodBox = obj('hood', 'appliances.range_hood', 0.98, 0.52, 0.2, { source: 'DETECTOR', position: { x: 5.5, y: 2.1, z: 4 } });
        const galleryRows = [
          { productId: 'klima-p', imageId: 'img-ac', sortOrder: 0, vec: Float32Array.from(pad(1, 0)) },
          { productId: 'hood-p', imageId: 'img-hood', sortOrder: 0, vec: Float32Array.from(pad(0, 1)) },
        ];
        const cat = catalogue([prod('hood-p', 'davlumbaz', 0.9, 0.5, 0.5), prod('klima-p', 'klima', 0.9, 0.3, 0.2)], { galleryRows });
        const p = proposalOf(await runMatch({ ...inputOf(roomOf([hoodBox]), 'PHOTO', [crop('hood', 0)]), auto: table({ appliances: 0.01 }) }, ctxOf(cat, embedder(pad(1, 0)))));
        expect(p.entries[0]).toMatchObject({ reasonCode: 'R1_AC', conflict: { decision: 'decided' } });
        expect(p.entries[0]!.tier).not.toBe('AUTO');
      });

      it('stays CHOOSE: no table, a threshold above the score, a family without a threshold, another account, a size-only run', async () => {
        expect(proposalOf(await run(undefined)).entries[0]!.tier).toBe('CHOOSE');
        const imperfect = catalogue([prod('look-alike', 'sandalye', 0.55, 0.9, 0.5)], { gallery: gallery() });
        expect(proposalOf(await run(table({ seating: 0.5 }), { cat: imperfect })).entries[0]!.tier).toBe('AUTO');
        expect(proposalOf(await run(table({ seating: 0.995 }), { cat: imperfect })).entries[0]!.tier).toBe('CHOOSE'); // the score is below the threshold
        expect(proposalOf(await run(table({ tables: 0.5 }))).entries[0]!.tier).toBe('CHOOSE');
        expect(proposalOf(await run(table({ seating: 0.5 }, ['99999999-9999-4999-8999-999999999999']))).entries[0]!.tier).toBe('CHOOSE');
        const sizeOnly = await runMatch({ ...inputOf(roomOf([chairs[0]!])), auto: table({ seating: 0.1 }) }, { crops: undefined, catalogue: catalogue([prod('p', 'sandalye', 0.5, 0.9, 0.5)]), yieldFn: noYield });
        expect(proposalOf(sizeOnly).entries[0]).toMatchObject({ basis: 'size', tier: 'CHOOSE' });
      });

      it('never AUTO for an approximate product, a product that does not fit, a product without a vector, or a match-only key', async () => {
        const approx = await run(table({ seating: 0.01 }), { cat: catalogue([prod('big', 'sandalye', 0.6, 0.9, 0.6)], { gallery: gallery() }) });
        expect(proposalOf(approx).entries[0]).toMatchObject({ tier: 'CHOOSE', approximate: true });
        // a vendor product has no vector: scored without appearance, held to the size-only bar, never AUTO
        const noVec = await run(table({ seating: 0.01 }), { cat: catalogue([prod('vendor-only', 'sandalye', 0.5, 0.9, 0.5)], { gallery: Gallery.fromRows([]) }) });
        expect(proposalOf(noVec).entries[0]!.tier).toBe('CHOOSE');
        const decor = await runMatch({ ...inputOf(roomOf([obj('c1', 'decor.sculpture', 0.3, 0.3, 0.3)]), 'PHOTO', [crop('c1', 0)]), auto: table({ decor: 0.01 }) }, ctxOf(catalogue([prod('look-alike', 'vazo-obje', 0.3, 0.3, 0.3)], { gallery: gallery() }), embedder(pad(1, 0))));
        expect(proposalOf(decor).entries.every((e) => e.tier !== 'AUTO')).toBe(true);
      });
    });

    it('R1 photo evidence: a crop that looks like catalogue air conditioners decides the hood box as an AC; one that looks like a hood keeps the question', async () => {
      const hoodBox = obj('hood', 'appliances.range_hood', 0.98, 0.52, 0.2, { source: 'DETECTOR', position: { x: 5.5, y: 2.1, z: 4 } });
      const galleryRows = [
        { productId: 'klima-p', imageId: 'img-ac', sortOrder: 0, vec: Float32Array.from(pad(1, 0)) },
        { productId: 'hood-p', imageId: 'img-hood', sortOrder: 0, vec: Float32Array.from(pad(0, 1)) },
      ];
      const cat = catalogue([prod('hood-p', 'davlumbaz', 0.9, 0.5, 0.5), prod('klima-p', 'klima', 0.9, 0.3, 0.2)], { galleryRows });
      const looksAc = proposalOf(await runMatch(inputOf(roomOf([hoodBox]), 'PHOTO', [crop('hood', 0)]), ctxOf(cat, embedder(pad(1, 0)))));
      expect(looksAc.entries[0]).toMatchObject({ kind: 'replace', reasonCode: 'R1_AC', conflict: { decision: 'decided' } });
      expect(looksAc.entries[0]!.candidates[0]).toMatchObject({ productId: 'klima-p', imageId: 'img-ac' }); // matched as an air conditioner
      expect(looksAc.entries[0]!.conflict!.evidence!.map((e) => e.term)).toContain('photo');
      const looksHood = proposalOf(await runMatch(inputOf(roomOf([hoodBox]), 'PHOTO', [crop('hood', 0)]), ctxOf(cat, embedder(pad(0, 1)))));
      expect(looksHood.entries[0]).toMatchObject({ kind: 'question', candidates: [], conflict: { decision: 'question', default: null } });
      // no air-conditioner product in the catalogue: decided as an AC but nothing to offer, so the reason is not "matched"
      const noAcProduct = proposalOf(await runMatch(inputOf(roomOf([hoodBox]), 'PHOTO', [crop('hood', 0)]), ctxOf(catalogue([prod('hood-p', 'davlumbaz', 0.9, 0.5, 0.5)], { galleryRows }), embedder(pad(1, 0)))));
      expect(noAcProduct.entries[0]).toMatchObject({ candidates: [], tier: 'KEEP' });
      expect(noAcProduct.entries[0]!.reasonCode).not.toMatch(/^R1_AC/);
    });

    it('is PARTIAL and equals the SIZE result without an embedder or a bucket', async () => {
      const cat = catalogue([prod('p', 'sandalye', 0.5, 0.9, 0.5)]);
      const noEmbedder = await runMatch(inputOf(roomOf([chairs[0]!]), 'PHOTO', [crop('c1', 0)]), ctxOf(cat));
      expect(noEmbedder).toMatchObject({ kind: 'proposal', partial: true });
      expect(proposalOf(noEmbedder).entries[0]).toMatchObject({ basis: 'size', tier: 'CHOOSE' });
      const wrongRevision = await runMatch(inputOf(roomOf([chairs[0]!]), 'PHOTO', [crop('c1', 0)]), ctxOf(cat, embedder(pad(1, 0), { revision: 'other' })));
      expect(wrongRevision).toMatchObject({ partial: true });
    });

    it('counts an unreadable crop and ends PARTIAL; throws when no crop at all can be embedded (infrastructure)', async () => {
      const cat = catalogue([prod('p', 'sandalye', 0.5, 0.9, 0.5)], { gallery: Gallery.fromRows([{ productId: 'p', imageId: 'i', sortOrder: 0, vec: Float32Array.from(pad(1, 0)) }]) });
      let n = 0;
      const flaky = { read: async () => { if (n++ === 0) throw new Error('boom'); return reader(); } };
      const res = await runMatch(inputOf(roomOf([chairs[0]!]), 'PHOTO', [crop('c1', 0), crop('c1', 1)]), { ...ctxOf(cat, embedder(pad(1, 0))), crops: flaky });
      expect(res).toMatchObject({ kind: 'proposal', partial: true, counts: { photoCrops: 1, photoCropsFailed: 1 } });
      const dead = { read: async () => { throw new Error('bucket down'); } };
      await expect(runMatch(inputOf(roomOf([chairs[0]!]), 'PHOTO', [crop('c1', 0)]), { ...ctxOf(cat, embedder(pad(1, 0))), crops: dead })).rejects.toThrow();
    });

    it('ends PARTIAL with the SIZE result when every crop is an undecodable image (a deterministic problem is not a retry)', async () => {
      const cat = catalogue([prod('p', 'sandalye', 0.5, 0.9, 0.5)]);
      const garbage = { read: async () => Buffer.from('definitely not an image') };
      const res = await runMatch(inputOf(roomOf([chairs[0]!]), 'PHOTO', [crop('c1', 0)]), { ...ctxOf(cat, embedder(pad(1, 0))), crops: garbage });
      expect(res).toMatchObject({ kind: 'proposal', partial: true, counts: { photoCrops: 0, photoCropsFailed: 1 } });
    });

    it('never reads a crop of an object that is not in the room, and reads at most 8 per object', async () => {
      const cat = catalogue([prod('p', 'sandalye', 0.5, 0.9, 0.5)]);
      let reads = 0;
      const counting = { read: async () => { reads++; return reader(); } };
      const crops = [...Array.from({ length: 10 }, (_, i) => crop('c1', i % 8)), crop('ghost', 0)];
      await runMatch(inputOf(roomOf([chairs[0]!]), 'PHOTO', crops), { ...ctxOf(cat, embedder(pad(1, 0))), crops: counting });
      expect(reads).toBe(8);
    });
  });
});

describe('matcher engine: openings (P2)', () => {
  const withOpenings = (capturedObjects: unknown[], openings: unknown[]) =>
    RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.6, capturedObjects, openings });
  const door = { id: 'd1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' };
  const window = { id: 'w1', wallIndex: 1, type: 'WINDOW', width: 1.0, height: 1.2, sillHeight: 0.9, offset: 1 };
  const openingProducts = async () => [{ productId: 'door-90', width: 0.9, height: 2.1, spec: { openingType: 'DOOR' as const, operation: 'SINGLE_LEAF' as const } }];

  it('adds an additive openings[] to the proposal (finish, fitting product, glass question) and counts; the entries are unchanged', async () => {
    const base = catalogue([prod('p-chair', 'sandalye', 0.5, 0.9, 0.5)]);
    const cat = Object.assign(base, { openingProducts });
    const res = await runMatch(inputOf(withOpenings([obj('c1', 'seating.chair', 0.5, 0.9, 0.5)], [door, window])), { crops: undefined, catalogue: cat, yieldFn: noYield });
    const p = proposalOf(res);
    expect(p.entries).toHaveLength(1);
    expect(p.openings?.map((o) => o.key)).toEqual(['o-d1', 'o-w1']);
    expect(p.openings![0]!.candidates[0]).toMatchObject({ productId: 'door-90', fit: 'EXACT', edits: [] });
    expect(p.openings![1]).toMatchObject({ candidates: [], finish: { style: 'SINGLE' } });
    expect(res.kind === 'proposal' && res.counts).toMatchObject({ openings: 2, openingsWithCandidates: 1, openingsFinish: 1, openingsSkipped: 0 });
    expect(Buffer.byteLength(JSON.stringify(res))).toBeLessThan(262_144);
  });

  it('a failed opening-products read (no grant) keeps the objects, drops the openings and ends PARTIAL with the reason', async () => {
    const cat = Object.assign(catalogue([prod('p-chair', 'sandalye', 0.5, 0.9, 0.5)]), { openingProducts: async () => { throw Object.assign(new Error('permission denied for table product_opening_specs'), { code: '42501' }); } });
    const res = await runMatch(inputOf(withOpenings([obj('c1', 'seating.chair', 0.5, 0.9, 0.5)], [door])), { crops: undefined, catalogue: cat, yieldFn: noYield });
    expect(res).toMatchObject({ kind: 'proposal', partial: true, params: { partialReasons: ['door and window products could not be read (42501)'] }, counts: { openings: 0 } });
    const p = proposalOf(res);
    expect(p.entries).toHaveLength(1);
    expect('openings' in p).toBe(false);
  });

  it('a read that fails for another reason (a dropped connection, a timeout) is infrastructure: the run throws and the job retries', async () => {
    const cat = Object.assign(catalogue([]), { openingProducts: async () => { throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }); } });
    await expect(runMatch(inputOf(withOpenings([], [door])), { crops: undefined, catalogue: cat, yieldFn: noYield })).rejects.toThrow('statement timeout');
  });

  it('the worst case (64 scanned objects and 64 openings with 3 products each) stays under the run limit; if it ever would not, the openings give way, not the objects', async () => {
    const doors = Array.from({ length: 64 }, (_, i) => ({ ...door, id: `0198a000-0000-7000-8000-${String(i).padStart(12, '0')}`, offset: 0.1 + (i % 2) * 2 }));
    const objects = Array.from({ length: 64 }, (_, i) => obj(`0198a000-0000-7000-9000-${String(i).padStart(12, '0')}`, 'seating.chair', 0.5, 0.9, 0.5));
    const products = Array.from({ length: 3 }, (_, i) => ({ productId: `0198a000-0000-7000-a000-00000000000${i}`, width: 0.9 + i * 0.01, height: 2.1, spec: { openingType: 'DOOR' as const, operation: 'SINGLE_LEAF' as const } }));
    const cat = Object.assign(catalogue([prod('p-chair', 'sandalye', 0.5, 0.9, 0.5)]), { openingProducts: async () => products });
    const res = await runMatch(inputOf(withOpenings(objects, doors)), { crops: undefined, catalogue: cat, yieldFn: noYield });
    const p = proposalOf(res);
    expect(p.entries).toHaveLength(64);
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThan(235_000);
    expect(p.openings?.length ?? 0).toBeGreaterThan(0);
  });

  it('a room with only windows and no scanned objects still gets its openings', async () => {
    const res = await runMatch(inputOf(withOpenings([], [window])), { crops: undefined, catalogue: Object.assign(catalogue([]), { openingProducts }), yieldFn: noYield });
    const p = proposalOf(res);
    expect(p.entries).toEqual([]);
    expect(p.openings?.map((o) => o.key)).toEqual(['o-w1']);
  });

  it('a room without doors or windows has no openings key and never asks the catalogue for opening products; a reader without the method has none', async () => {
    let asked = 0;
    const cat = Object.assign(catalogue([]), { openingProducts: async () => { asked++; return []; } });
    const plain = proposalOf(await runMatch(inputOf(withOpenings([], [])), { crops: undefined, catalogue: cat, yieldFn: noYield }));
    expect('openings' in plain).toBe(false);
    expect(asked).toBe(0);
    const noMethod = proposalOf(await runMatch(inputOf(withOpenings([], [door])), { crops: undefined, catalogue: catalogue([]), yieldFn: noYield }));
    expect(noMethod.openings?.[0]).toMatchObject({ candidates: [], reasonCode: 'NO_PRODUCT' });
  });
});

describe('surface items from the detection summary (M9-4 P3)', () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const sofa = obj('sofa-id', 'seating.sofa', 2, 0.9, 0.9, { rawCategory: 'sofa' });
  const chairs = [obj('c1', 'seating.chair', 0.5, 0.9, 0.5), obj('c2', 'seating.chair', 0.5, 0.9, 0.5, { position: { x: 3, y: 0.45, z: 3 } })];
  const cushion = (n: number, extra: Record<string, unknown> = {}) => ({ id: uuid(n), size: [0.4, 0.4], ...extra });
  const lane = (...rows: Array<{ cls: string; key: string; items: unknown[] }>) => ({
    kind: 'ok' as const,
    summary: DetectionSummarySchema.parse({ version: 1, lane: rows.map((r) => ({ ...r, count: r.items.length, approx: false })) }),
  });
  const cushions = lane({ cls: 'cushion', key: 'textiles.cushion', items: [cushion(1, { carrierId: 'sofa-id', local: [0.4, 0.1] }), cushion(2)] });
  const surfaceProducts = [prod('k-fit', 'kirlent', 0.4, 0.1, 0.4), prod('k-big', 'kirlent', 0.5, 0.1, 0.45), prod('chair-p', 'sandalye', 0.5, 0.9, 0.5)];
  const run = (room: ReturnType<typeof roomOf>, detection?: MatchInput['detection'], cat = catalogue(surfaceProducts), pass: 'SIZE' | 'PHOTO' = 'SIZE') =>
    runMatch({ ...inputOf(room, pass), ...(detection ? { detection } : {}) }, { crops: undefined, catalogue: cat, yieldFn: noYield });

  it('with a summary: one surface entry per item, size-only approximate candidates from the lane slug, a live carrier link; MATCHER_VERSION is untouched', async () => {
    const cat = catalogue(surfaceProducts);
    const res = await run(roomOf([sofa]), cushions, cat);
    const p = proposalOf(res);
    expect(p.surface).toHaveLength(2);
    expect(p.surface![0]).toMatchObject({
      key: `s-${uuid(1)}`, cls: 'cushion', slug: 'kirlent', carrierId: 'sofa-id', carrierCategory: 'sofa', local: [0.4, 0.1], sizeCm: [40, 40], reasonCode: 'SIZE_ONLY', approximate: true,
    });
    expect(p.surface![0]!.candidates.map((c) => c.productId)).toEqual(['k-fit', 'k-big']);
    expect(p.surface![1]).not.toHaveProperty('carrierId');
    expect(cat.slugs.has('kirlent')).toBe(true);
    expect(res.kind === 'proposal' && res.counts).toMatchObject({ surface: 2, surfaceWithCandidates: 2, surfaceSkipped: 0 });
    expect(res.kind === 'proposal' && res.partial).toBeUndefined();
    expect(p.version).toBe(1);
  });

  it('without a summary the proposal is byte-identical to one made with a summary that proposes nothing, and no lane slug is loaded', async () => {
    const room = roomOf([sofa, ...chairs]);
    const bare = await run(room, undefined, catalogue(surfaceProducts));
    const catNone = catalogue(surfaceProducts);
    const placeholders = await run(room, lane({ cls: 'box', key: 'decor', items: [cushion(1)] }, { cls: 'cushion', key: 'textiles.cushion', items: [] }), catNone);
    expect(JSON.stringify(proposalOf(placeholders))).toBe(JSON.stringify(proposalOf(bare)));
    expect('surface' in proposalOf(bare)).toBe(false);
    expect('surface' in proposalOf(placeholders)).toBe(false);
    const catBare = catalogue(surfaceProducts);
    await run(room, undefined, catBare);
    expect(catBare.slugs.has('kirlent')).toBe(false);
    expect(catNone.slugs.has('kirlent')).toBe(false); // count-only and placeholder rows need no products either
    expect(proposalOf(bare).entries.length).toBe(3);
  });

  it('the object entries are the same with and without the summary (the lane never touches them)', async () => {
    const room = roomOf([sofa, ...chairs]);
    const a = proposalOf(await run(room));
    const b = proposalOf(await run(room, cushions));
    expect(JSON.stringify(b.entries)).toBe(JSON.stringify(a.entries));
  });

  it('a room with a summary and no scanned objects still gets its surface rows (a table-top scene with only lane items)', async () => {
    const p = proposalOf(await run(roomOf([]), cushions));
    expect(p.entries).toEqual([]);
    expect(p.surface).toHaveLength(2);
  });

  it('a class with no product is NO_PRODUCT; a placeholder class and count-only rows are counted, not proposed', async () => {
    const res = await run(roomOf([]), lane(
      { cls: 'decoration', key: 'decor', items: [cushion(3)] }, { cls: 'box', key: 'decor', items: [cushion(4)] }, { cls: 'table_lamp', key: 'lighting.table_lamp', items: [] },
    ));
    const p = proposalOf(res);
    expect(p.surface).toEqual([expect.objectContaining({ cls: 'decoration', candidates: [], reasonCode: 'NO_PRODUCT' })]);
    expect(res.kind === 'proposal' && res.counts).toMatchObject({ surface: 1, surfaceWithCandidates: 0, surfaceSkipped: 1 });
  });

  it('a summary that failed validation is ignored and counted, the run is not PARTIAL', async () => {
    const res = await run(roomOf([sofa]), { kind: 'invalid' });
    expect('surface' in proposalOf(res)).toBe(false);
    expect(res.kind === 'proposal' && res.counts).toMatchObject({ detectionSummaryInvalid: 1 });
    expect(res.kind === 'proposal' && res.partial).toBeUndefined();
  });

  it('a summary that could not be read (grant missing) ends PARTIAL with a reason, no surface key, the rest of the proposal unchanged', async () => {
    const room = roomOf([sofa, ...chairs]);
    const bare = await run(room);
    const res = await run(room, { kind: 'unreadable', code: '42501' });
    expect(res.kind === 'proposal' && res.partial).toBe(true);
    expect(res.kind === 'proposal' && (res.params.partialReasons as string[])).toEqual(['detection summary could not be read (42501)']);
    expect(JSON.stringify(proposalOf(res))).toBe(JSON.stringify(proposalOf(bare)));
    expect(res.kind === 'proposal' && res.counts).not.toHaveProperty('surface');
  });

  it('doors and windows and surface rows live side by side; a failed opening-products read does not touch the surface rows', async () => {
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.6, capturedObjects: [sofa],
      openings: [{ id: 'd1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE' }],
    });
    const cat = Object.assign(catalogue(surfaceProducts), { openingProducts: async () => { throw Object.assign(new Error('denied'), { code: '42501' }); } });
    const res = await run(room, cushions, cat);
    expect(proposalOf(res).surface).toHaveLength(2);
    expect('openings' in proposalOf(res)).toBe(false);
    expect(res.kind === 'proposal' && res.partial).toBe(true);
  });

  it('size guard: the lane proposals are dropped first (PARTIAL), the objects and the openings stay', async () => {
    // Long product ids make each candidate heavy: 64 objects fill most of the 225 000 bytes, 30 surface entries would not fit beside them.
    const long = (s: string) => `${s}-${'x'.repeat(860)}`;
    const heavy = [prod(long('a'), 'sandalye', 0.5, 0.9, 0.5), prod(long('b'), 'sandalye', 0.52, 0.9, 0.5), prod(long('c'), 'sandalye', 0.54, 0.9, 0.5),
      ...['a', 'b', 'c'].map((n, i) => prod(long(`k${n}`), 'kirlent', 0.4 + i * 0.01, 0.1, 0.4))];
    const many = Array.from({ length: 64 }, (_, i) => obj(`c${String(i).padStart(2, '0')}`, 'seating.chair', 0.5, 0.9, 0.5, { position: { x: 0.5 + (i % 8) * 0.7, y: 0.45, z: 0.5 + Math.floor(i / 8) * 0.6 } }));
    const bareRes = await run(roomOf(many), undefined, catalogue(heavy));
    const bareSize = Buffer.byteLength(JSON.stringify(proposalOf(bareRes)));
    expect(bareSize).toBeLessThan(225_000);
    expect(bareSize).toBeGreaterThan(200_000); // the objects alone nearly fill the limit
    const items = Array.from({ length: 6 }, (_, i) => cushion(i + 1));
    const big = lane(
      { cls: 'cushion', key: 'textiles.cushion', items }, { cls: 'decoration', key: 'decor', items: items.map((c, i) => ({ ...c, id: uuid(i + 10) })) },
      { cls: 'table_lamp', key: 'lighting.table_lamp', items: items.slice(0, 4).map((c, i) => ({ ...c, id: uuid(i + 20) })) },
    );
    const res = await run(roomOf(many), big, catalogue(heavy));
    const p = proposalOf(res);
    expect(p.entries).toHaveLength(64); // the objects stay whole
    expect('surface' in p).toBe(false); // the lane proposals gave way
    expect(res.kind === 'proposal' && res.partial).toBe(true);
    expect(res.kind === 'proposal' && (res.params.partialReasons as string[])).toContain('table and shelf item proposals dropped: proposal too large');
    expect(JSON.stringify(p)).toBe(JSON.stringify(proposalOf(bareRes))); // exactly the proposal without the summary
    expect(res.kind === 'proposal' && res.counts).toMatchObject({ surface: 0, surfaceDropped: 16 });
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(225_000);
  });
});
