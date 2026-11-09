import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import {
  NAME_PREFIX,
  assertApplicable,
  buildWithBlockLoop,
  curtainDoorSkipLine,
  parseArgs,
  runApply,
  runUndo,
  type DesignRead,
  type Ledger,
  type LedgerEntry,
} from './cli';
import { kitchenLabels, loadKitchenCatalog, type ApiLike } from './kitchen';
import {
  blockedObjects,
  type PlanGroup,
  type PlanObject,
  type TrialPlan,
  type TrialProduct,
  type TrialRow,
} from './trial-scene';

const ROOM_ID = '00000000-0000-4000-8000-0000000000aa';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scene = (over: Record<string, unknown> = {}): SceneDocument =>
  SceneDocumentSchema.parse({ schemaVersion: 1, roomId: ROOM_ID, items: [], ...over });

/** A recording fake of the API: `routes` answer `METHOD path-prefix`, every call is logged. */
function fakeApi(routes: Record<string, (body?: unknown) => unknown>) {
  const calls: { method: string; path: string; body?: unknown; capabilities?: boolean }[] = [];
  const api: ApiLike = {
    async call<T>(
      method: string,
      path: string,
      opts: { body?: unknown; capabilities?: boolean } = {},
    ) {
      calls.push({ method, path, body: opts.body, capabilities: opts.capabilities });
      const key = Object.keys(routes).find((k) => `${method} ${path}`.startsWith(k));
      if (!key) throw new Error(`no route for ${method} ${path}`);
      return routes[key]!(opts.body) as T;
    },
  };
  return { api, calls };
}

function memoryLedger(initial: string[] = []) {
  const entries: LedgerEntry[] = initial.map((id) => ({
    id,
    name: 'x',
    sourceDesignId: 's',
    api: 'a',
    createdAt: 'now',
  }));
  const ledger: Ledger = {
    has: async (id) => entries.some((e) => e.id === id),
    add: async (e) => {
      entries.push(e);
    },
  };
  return { ledger, entries };
}

describe('--api host', () => {
  it('accepts loopback hosts and refuses another host without --allow-remote-api', () => {
    for (const api of [
      'http://127.0.0.1:3500/api/v1',
      'http://localhost:3500/api/v1',
      'http://[::1]:3500/api/v1',
    ])
      expect(() => parseArgs(['--env', 'e', '--api', api])).not.toThrow();
    expect(() => parseArgs(['--env', 'e', '--api', 'https://api.renoda.app/api/v1'])).toThrow(
      'not loopback',
    );
    expect(() =>
      parseArgs(['--env', 'e', '--api', 'http://ulass-macbook-pro.local:3500/api/v1']),
    ).toThrow('--allow-remote-api');
    expect(
      parseArgs(['--env', 'e', '--api', 'https://x.example/api/v1', '--allow-remote-api']).api,
    ).toBe('https://x.example/api/v1');
    expect(() => parseArgs(['--env', 'e', '--api', 'not a url'])).toThrow('not a URL');
  });

  it('derives the ledger path from the room', () => {
    expect(parseArgs(['--env', 'e'], '/h').ledgerPath).toMatch(
      /^\/h\/m9-match-data\/trial\/.+\/build\/created\.jsonl$/,
    );
  });
});

describe('undo', () => {
  const args = { undoId: 'copy-1', designId: 'source', roomId: ROOM_ID };
  const design = (name: string, roomId = ROOM_ID): DesignRead => ({
    id: 'copy-1',
    roomId,
    name,
    version: 2,
    scene: {},
  });

  it('soft-deletes a ledgered copy with the trial name', async () => {
    const { api, calls } = fakeApi({
      'GET /designs/copy-1': () => design(`${NAME_PREFIX} 2026-11-09 10:00`),
      'DELETE /designs/copy-1': () => undefined,
    });
    const lines: string[] = [];
    await runUndo(
      { api, ledger: memoryLedger(['copy-1']).ledger, log: (l) => lines.push(l) },
      args,
    );
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /designs/copy-1',
      'DELETE /designs/copy-1',
    ]);
    expect(lines[0]).toContain('soft-deleted');
  });

  it('refuses when the id is not in the ledger, before any API call', async () => {
    const { api, calls } = fakeApi({});
    await expect(
      runUndo({ api, ledger: memoryLedger().ledger, log: () => {} }, args),
    ).rejects.toThrow('not in the ledger');
    expect(calls).toEqual([]);
  });

  it('refuses the source design, a foreign name and another room, and never deletes', async () => {
    const mk = (d: DesignRead) =>
      fakeApi({ 'GET /designs/copy-1': () => d, 'DELETE /designs/copy-1': () => undefined });
    const deps = (api: ApiLike) => ({
      api,
      ledger: memoryLedger(['copy-1', 'source']).ledger,
      log: () => {},
    });
    await expect(runUndo(deps(mk(design('x')).api), { ...args, undoId: 'source' })).rejects.toThrow(
      'source design',
    );
    const foreign = mk(design('Salon (kopya)'));
    await expect(runUndo(deps(foreign.api), args)).rejects.toThrow('not a trial copy');
    const other = mk(design(`${NAME_PREFIX} x`, 'another-room'));
    await expect(runUndo(deps(other.api), args)).rejects.toThrow('another room');
    for (const f of [foreign, other])
      expect(f.calls.some((c) => c.method === 'DELETE')).toBe(false);
  });
});

describe('apply', () => {
  const source = scene();
  const next = scene({ capturedEdits: [{ capturedId: 'a', hidden: true }] });
  const dup = (over: Partial<DesignRead> = {}): DesignRead => ({
    id: 'copy-1',
    roomId: ROOM_ID,
    name: 'Salon (kopya)',
    version: 1,
    scene: source,
    ...over,
  });
  const args = { web: 'http://web:5573', api: 'http://127.0.0.1:3500/api/v1' };
  const now = () => new Date('2026-11-09T10:05:00Z');

  it('duplicates, ledgers, saves with name, version and capability header, prints the editor url', async () => {
    const { api, calls } = fakeApi({
      'POST /designs/source/duplicate': () => dup(),
      'PUT /designs/copy-1': () => ({
        version: 2,
        validation: { issues: [{ severity: 'WARNING' }] },
      }),
    });
    const { ledger, entries } = memoryLedger();
    const lines: string[] = [];
    const out = await runApply(
      { api, ledger, log: (l) => lines.push(l), now },
      args,
      { id: 'source' },
      source,
      next,
    );
    expect(out).toEqual({ id: 'copy-1', name: `${NAME_PREFIX} 2026-11-09 10:05` });
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.body).toMatchObject({ baseVersion: 1, name: `${NAME_PREFIX} 2026-11-09 10:05` });
    expect(put.capabilities).toBe(true);
    expect(entries).toEqual([expect.objectContaining({ id: 'copy-1', sourceDesignId: 'source' })]);
    expect(lines).toContain('editor: http://web:5573/editor/copy-1');
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('soft-deletes the new copy when the save fails, and rethrows', async () => {
    const { api, calls } = fakeApi({
      'POST /designs/source/duplicate': () => dup(),
      'PUT /designs/copy-1': () => {
        throw new Error('400 PLACEMENT_BLOCKED');
      },
      'DELETE /designs/copy-1': () => undefined,
    });
    const lines: string[] = [];
    await expect(
      runApply(
        { api, ledger: memoryLedger().ledger, log: (l) => lines.push(l), now },
        args,
        { id: 'source' },
        source,
        next,
      ),
    ).rejects.toThrow('PLACEMENT_BLOCKED');
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([
      '/designs/copy-1',
    ]);
    expect(lines.some((l) => l.includes('soft-deleted again'))).toBe(true);
  });

  it('refuses to write when the copy does not hold the source scene, and removes the copy', async () => {
    const { api, calls } = fakeApi({
      'POST /designs/source/duplicate': () => dup({ scene: next }),
      'DELETE /designs/copy-1': () => undefined,
    });
    await expect(
      runApply(
        { api, ledger: memoryLedger().ledger, log: () => {}, now },
        args,
        { id: 'source' },
        source,
        next,
      ),
    ).rejects.toThrow('does not hold the source scene');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
  });

  it('never deletes the source if duplicate wrongly answers with its id', async () => {
    const { api, calls } = fakeApi({
      'POST /designs/source/duplicate': () => dup({ id: 'source' }),
    });
    await expect(
      runApply(
        { api, ledger: memoryLedger().ledger, log: () => {}, now },
        args,
        { id: 'source' },
        source,
        next,
      ),
    ).rejects.toThrow('source id');
    expect(calls.some((c) => c.method === 'DELETE' || c.method === 'PUT')).toBe(false);
  });

  it('assertApplicable refuses a server check that failed to answer unless it was switched off', () => {
    const ok = { schemaOk: true, blocks: [], warnings: [], placements: 0 };
    expect(() => assertApplicable(ok, { error: '500 boom' }, true)).toThrow('did not answer');
    expect(() => assertApplicable(ok, null, true)).toThrow('did not answer');
    expect(() => assertApplicable(ok, null, false)).not.toThrow();
    expect(() => assertApplicable(ok, { ok: false, blocks: [], warnings: [] }, true)).toThrow(
      'BLOCK',
    );
    expect(() => assertApplicable(ok, { ok: true, blocks: [], warnings: [] }, true)).not.toThrow();
    expect(() => assertApplicable({ ...ok, schemaOk: false }, null, false)).toThrow('schema error');
  });
});

describe('BLOCK loop', () => {
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'CAPTURE',
    originClass: 'A',
    floorPolygon: [
      [0, 0],
      [8, 0],
      [8, 5],
      [0, 5],
    ],
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [1, 2].map((n) => ({
      id: uuid(n),
      category: 'seating.chair',
      width: 0.5,
      depth: 0.6,
      height: 0.9,
      position: { x: 1 + n, y: 0, z: 1.5 },
      rotationY: 0,
      visible: true,
      userCorrected: false,
    })),
    raisedAreas: [],
    ceilingAreas: [],
  });
  const CHAIR: TrialProduct = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Chair',
    width: 0.5,
    depth: 0.55,
    height: 0.95,
    anchorType: 'FLOOR',
    fixtureType: 'NONE',
    categorySlug: 'sandalye',
    asset: {
      version: 1,
      glbUrl: 'https://a/b.glb',
      boundsWidth: 0.5,
      boundsDepth: 0.55,
      boundsHeight: 0.95,
    },
  };
  const obj = (n: number, group: string): PlanObject => ({
    object: `o${n}`,
    object_id: uuid(n),
    category: 'seating.chair',
    path: 'B',
    b_decision: 'benzer',
    group,
    group_size: 1,
  });
  const grp = (id: string, n: number, score: number): PlanGroup => ({
    id,
    category: 'seating.chair',
    members: [`o${n}`],
    member_ids: [uuid(n)],
    b_decision: 'benzer',
    candidates: [{ product_id: CHAIR.id, name: 'Chair', score }],
  });
  const plan: TrialPlan = {
    version: 1,
    room_id: ROOM_ID,
    objects: [obj(1, 'G1'), obj(2, 'G2')],
    groups: [grp('G1', 1, 0.9), grp('G2', 2, 0.6)],
  };
  const input = {
    designId: 'source',
    room,
    scene: scene(),
    plan,
    products: new Map([[CHAIR.id, CHAIR]]),
    exclude: new Set<string>(),
  };

  it('drops only the lower-scoring of two colliding replacements, one per iteration', async () => {
    // The fake server reports a BLOCK on both items while both are present, and nothing once one is gone.
    const { api, calls } = fakeApi({
      'POST /designs/source/check': (body) => {
        const items = (body as { scene: SceneDocument }).scene.items;
        return {
          validation: {
            ok: items.length < 2,
            issues:
              items.length < 2
                ? []
                : [{ severity: 'BLOCK', code: 'ITEM_OVERLAP', itemIds: items.map((i) => i.id) }],
          },
        };
      },
    });
    const out = await buildWithBlockLoop(api, { ...input, serverCheck: true });
    expect([...out.dropped]).toEqual([[uuid(2), 'BLOCK ITEM_OVERLAP']]);
    expect(out.build.scene.items).toHaveLength(1);
    expect(out.build.rows.map((r) => r.status)).toEqual(['replaced', 'skipped']);
    expect(out.serverCheck).toMatchObject({ ok: true });
    expect(calls.filter((c) => c.path.endsWith('/check'))).toHaveLength(2);
  });

  it('blockedObjects: lower score loses, a tie drops the later object, warnings and foreign ids are ignored', () => {
    const row = (n: number, score: number | null): TrialRow =>
      ({ objectId: uuid(n), itemId: `i${n}`, score }) as TrialRow;
    const rows = [row(1, 0.7), row(2, 0.7), row(3, null)];
    const both = (ids: string[]) => ({ severity: 'BLOCK' as const, code: 'X', itemIds: ids });
    expect([...blockedObjects(rows, [both(['i1', 'i2'])]).keys()]).toEqual([uuid(2)]);
    expect([...blockedObjects(rows, [both(['i1', 'i3'])]).keys()]).toEqual([uuid(3)]);
    expect([...blockedObjects(rows, [both(['i1', 'kitchen-1'])]).keys()]).toEqual([uuid(1)]);
    expect(blockedObjects(rows, [both(['kitchen-1'])]).size).toBe(0);
    expect(
      blockedObjects(rows, [{ ...both(['i1', 'i2']), severity: 'WARNING' as const }]).size,
    ).toBe(0);
  });

  it('reports a server check that errored instead of treating it as clean', async () => {
    const { api } = fakeApi({
      'POST /designs/source/check': () => {
        throw new Error('500 down');
      },
    });
    const out = await buildWithBlockLoop(api, { ...input, serverCheck: true });
    expect(out.serverCheck).toEqual({ error: '500 down' });
    expect(() => assertApplicable(out.validation, out.serverCheck, true)).toThrow('did not answer');
  });
});

describe('kitchen wiring', () => {
  it('maps owner labels: kitchen categories stay, anything else becomes NOT_KITCHEN, notes are skipped', () => {
    const plan = {
      version: 1,
      room_id: ROOM_ID,
      groups: [],
      objects: [
        { object: 'aaaaaaaa', object_id: uuid(1) },
        { object: 'bbbbbbbb', object_id: uuid(2) },
        { object: 'cccccccc', object_id: uuid(3) },
      ],
      owner_labels: {
        _notes: { source: 'x' },
        aaaaaaaa: { category: 'kitchen.base_cabinet', path: 'A-candidate' },
        bbbbbbbb: { category: 'tables.console', path: 'B' },
        zzzzzzzz: { category: 'kitchen.base_cabinet' },
        cccccccc: { label: 'no category' },
      },
    } as unknown as TrialPlan;
    expect([...kitchenLabels(plan)]).toEqual([
      [uuid(1), 'kitchen.base_cabinet'],
      [uuid(2), 'NOT_KITCHEN'],
    ]);
  });

  it('refuses a line that is not fully seeded or not ACTIVE', async () => {
    const palette = (status: string, slugs: string[]) => ({
      id: 'line',
      status,
      options: {},
      carcassDefaults: {},
      templates: slugs.map((slug, n) => ({
        productId: uuid(100 + n),
        slug,
        moduleType: 'BASE',
        currentRev: 1,
        payloadVersion: 1,
        payload: {},
      })),
    });
    const draft = fakeApi({ 'GET /config-lines/': () => palette('DRAFT', ['alt-dolap']) });
    await expect(loadKitchenCatalog(draft.api)).rejects.toThrow('not ACTIVE');
    const partial = fakeApi({
      'GET /config-lines/': () => palette('ACTIVE', ['alt-dolap']),
      'GET /products/batch': () => [],
    });
    await expect(loadKitchenCatalog(partial.api)).rejects.toThrow('has no template');
    expect(partial.calls[0]!.path).toBe('/config-lines/renoda-standart');
  });
});

describe('finish flags', () => {
  const base = ['--env', '/tmp/e.env'];
  it('are off by default, with the editor tolerance and the white panel style', () => {
    const a = parseArgs(base);
    expect(a).toMatchObject({
      doors: false, doorStyle: 'amerikan-panel', doorTolerance: 0.05, balconyDoorStyle: null,
      windows: false, windowStyle: 'beyaz', windowTolerance: 0.05, floor: null, floorVariant: null, floorSuggest: false,
    });
  });
  it('parse --doors, --door-style, --door-tolerance (cm), --floor, --floor-variant and --floor-suggest', () => {
    const a = parseArgs([
      ...base, '--doors', '--door-style', 'Camli', '--door-tolerance', '13', '--floor', 'parke-x', '--floor-variant', 'gri', '--floor-suggest',
    ]);
    expect(a).toMatchObject({
      doors: true, doorStyle: 'camli', floor: 'parke-x', floorVariant: 'gri', floorSuggest: true,
    });
    expect(a.doorTolerance).toBeCloseTo(0.13, 9);
  });
  it('parse --windows, --window-style, --window-tolerance (cm) and --balcony-door-style', () => {
    const a = parseArgs([
      ...base, '--doors', '--balcony-door-style', 'Beyaz', '--windows', '--window-style', 'Antrasit', '--window-tolerance', '13',
    ]);
    expect(a).toMatchObject({ doors: true, balconyDoorStyle: 'beyaz', windows: true, windowStyle: 'antrasit' });
    expect(a.windowTolerance).toBeCloseTo(0.13, 9);
    expect(a.doorTolerance).toBeCloseTo(0.05, 9);
  });
  it('reject a bad window tolerance', () => {
    expect(() => parseArgs([...base, '--window-tolerance', 'x'])).toThrow(/--window-tolerance is a number of centimetres/);
    expect(() => parseArgs([...base, '--window-tolerance', '51'])).toThrow(/centimetres/);
  });
  it('reject a bad tolerance and a variant without a floor', () => {
    expect(() => parseArgs([...base, '--door-tolerance', 'x'])).toThrow(/centimetres/);
    expect(() => parseArgs([...base, '--door-tolerance', '80'])).toThrow(/centimetres/);
    expect(() => parseArgs([...base, '--floor-variant', 'gri'])).toThrow(/needs --floor/);
  });
});

describe('curtainDoorSkipLine', () => {
  const row = (shortId: string, status: TrialRow['status'], reason: string): TrialRow =>
    ({ objectId: shortId, shortId, category: 'textiles.curtain', status, reason }) as TrialRow;

  it('is a separate, labelled line naming each curtain box dropped over a door', () => {
    const line = curtainDoorSkipLine([
      row('aaaa1111', 'skipped', 'curtain box over a door (detector false positive): door d0 90x210 cm on wall 0 (rule: door < 120 cm, >= 50% of the box over it)'),
      row('bbbb2222', 'skipped', 'product not returned by the catalogue'),
      row('cccc3333', 'replaced', ''),
    ]);
    expect(line).toMatch(/^CURTAIN BOXES DROPPED OVER A DOOR \(1;/);
    expect(line).toContain('aaaa1111 textiles.curtain -> door d0 90x210 cm on wall 0');
    expect(line).not.toContain('bbbb2222');
  });

  it('is null when no curtain box was dropped over a door', () => {
    expect(curtainDoorSkipLine([row('a', 'skipped', 'object is not in the room document')])).toBeNull();
  });
});
