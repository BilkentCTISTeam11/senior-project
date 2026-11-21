import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Seeding for the home specs (P3 gate 2 side, docs/tasks/mobile/P3-gates.md). Every test builds the home it needs through the API routes
 * that exist, as its own fresh user (tests own their data and tolerate parallel siblings):
 *
 *   POST /api/v1/auth/register                       a fresh customer
 *   POST /api/v1/users/me/plan { planCode }          premium (the capture route needs the plan; the same dev endpoint room-height.spec.ts uses)
 *   POST /api/v1/homes/capture/rooms                 one room into a home (first call without homeId creates the home); a placement x/z/rotationY
 *                                                    maps the submitted polygon into the home frame, so with 0/0/0 the polygon IS the home frame
 *   POST /api/v1/homes/:id/connections               a STAIR (params in the home frame, lower space must be a STAIR_HALL)
 *   PUT  /api/v1/homes/:id/capture-layout            declarative layout: used here only to give unplaced rooms a session pose (a pending block)
 *   GET  /api/v1/homes/:id                           read back
 *
 * UNVERIFIED (none of this was run, the dev stack was not started when it was written): the consent version (4 is the latest in
 * apps/api/src/users/consent.ts), whether `capture-layout` leaves spaces it does not list alone (all spaces are listed to be safe), and
 * the plan code. The first run of the specs tells; a failure here names the status and body.
 */

const API = '/api/v1';
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export interface Customer {
  accessToken: string;
  headers: { Authorization: string };
}

/** A fresh premium customer (premium: a home of several rooms is a capture, which the free plan does not have). */
export async function premiumCustomer(request: APIRequestContext, prefix = 'e2e-home'): Promise<Customer> {
  const registration = await request.post(`${API}/auth/register`, {
    data: { name: 'E2E Ev Kullanıcısı', email: `${prefix}-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok(), await registration.text()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const plan = await request.post(`${API}/users/me/plan`, { headers, data: { planCode: 'user_premium_monthly' } });
  expect(plan.ok(), await plan.text()).toBeTruthy();
  return { accessToken, headers };
}

/** Signs the browser in the way the other specs do (`keyif.auth` in localStorage), then leaves the page on `/`. */
export async function signIn(page: Page, customer: Customer): Promise<void> {
  await page.goto('/');
  await page.evaluate((token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })), customer.accessToken);
}

type Pt = [number, number];
export const rectPolygon = (x0: number, z0: number, w: number, d: number): Pt[] => [[x0, z0], [x0 + w, z0], [x0 + w, z0 + d], [x0, z0 + d]];

export interface CaptureSpec {
  name: string;
  polygon: Pt[];
  levelElevation?: number;
  levelName?: string;
  kind?: 'ROOM' | 'STAIR_HALL' | 'CORRIDOR' | 'OTHER' | 'OUTDOOR';
  roomType?: string | null;
  /** false: saved but not placed (a pending room); the pose is then the home origin. */
  placed?: boolean;
  homeId?: string;
  homeName?: string;
  /** The scanned openings of the room (default: one door on wall 0). */
  openings?: Record<string, unknown>[];
}
export interface Captured {
  homeId: string;
  spaceId: string;
  roomId: string;
  levelId: string;
  captureKey: string;
}

/** One room through the capture route. Throws (with the body) on anything but 201. */
export async function captureRoom(request: APIRequestContext, customer: Customer, spec: CaptureSpec): Promise<Captured> {
  const captureKey = randomUUID();
  const placed = spec.placed ?? true;
  const response = await request.post(`${API}/homes/capture/rooms`, {
    headers: customer.headers,
    data: {
      captureKey,
      name: spec.name,
      ceilingHeight: 2.6,
      floorPolygon: spec.polygon,
      openings: spec.openings ?? [{ type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, offset: 0.5 }],
      capturedObjects: [],
      consent: true,
      consentVersion: 4,
      levelElevation: spec.levelElevation ?? 0,
      levelName: spec.levelName ?? 'Zemin kat',
      kind: spec.kind ?? 'ROOM',
      roomType: spec.roomType === undefined ? 'LIVING' : spec.roomType,
      placed,
      ...(placed ? { x: 0, z: 0, rotationY: 0, elevation: 0 } : {}),
      ...(spec.homeId ? { homeId: spec.homeId } : { homeName: spec.homeName ?? 'E2E Ev' }),
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const body = (await response.json()) as { homeId: string; spaceId: string; levelId: string; room: { id: string } };
  return { homeId: body.homeId, spaceId: body.spaceId, roomId: body.room.id, levelId: body.levelId, captureKey };
}

/** The STAIR of roomStairTestKit (`STRAIGHT`): 14 risers of 0.2 m for a 2.8 m rise, 0.25 m treads, 1 m wide; home-frame origin and direction. */
export const straightStair = (origin: Pt, direction = 0) => ({ version: 1, type: 'STRAIGHT', origin, direction, width: 1, riserCount: 14, treadDepth: 0.25 });

export interface TwoLevelHome {
  homeId: string;
  hallId: string;
  upperId: string;
  salonId: string;
  stairId: string;
  lowerLevelName: string;
  upperLevelName: string;
}

/**
 * A two-level home that holds a stair: an 8 x 4 m stair hall and a 6 x 4 m salon beside it on the ground level, an 8 x 4 m bedroom above
 * the hall, a straight stair from the hall to the bedroom (x 1..4.25, z 1.5..2.5, well inside both rooms).
 */
export async function seedTwoLevelHome(request: APIRequestContext, customer: Customer): Promise<TwoLevelHome> {
  const hall = await captureRoom(request, customer, { name: 'Merdiven holü', polygon: rectPolygon(0, 0, 8, 4), kind: 'STAIR_HALL', roomType: null, homeName: 'E2E Ev' });
  const salon = await captureRoom(request, customer, { name: 'Salon', polygon: rectPolygon(8.2, 0, 6, 4), homeId: hall.homeId });
  const upper = await captureRoom(request, customer, { name: 'Yatak odası', polygon: rectPolygon(0, 0, 8, 4), levelElevation: 2.8, levelName: '1. kat', roomType: 'BEDROOM', homeId: hall.homeId });
  const response = await request.post(`${API}/homes/${hall.homeId}/connections`, {
    headers: customer.headers,
    data: { kind: 'STAIR', spaceAId: hall.spaceId, spaceBId: upper.spaceId, params: straightStair([1, 2], 0) },
  });
  expect(response.status(), await response.text()).toBe(201);
  const home = (await response.json()) as { connections: { id: string; kind: string }[] };
  const stair = home.connections.find((c) => c.kind === 'STAIR');
  expect(stair, 'the stair connection is in the answer').toBeDefined();
  return { homeId: hall.homeId, hallId: hall.spaceId, upperId: upper.spaceId, salonId: salon.spaceId, stairId: stair!.id, lowerLevelName: 'Zemin kat', upperLevelName: '1. kat' };
}

export interface NestedHome {
  homeId: string;
  bigId: string;
  smallId: string;
}

/** A 6 x 5 m salon with a 3 x 2.5 m kitchen scanned inside it (placed at 1/1): a NESTED pair (share 1, ratio 0.25, on one floor, no design). */
export async function seedNestedPair(request: APIRequestContext, customer: Customer): Promise<NestedHome> {
  const big = await captureRoom(request, customer, { name: 'Büyük Salon', polygon: rectPolygon(0, 0, 6, 5), homeName: 'E2E İç İçe Ev' });
  const small = await captureRoom(request, customer, { name: 'İçerdeki Mutfak', polygon: rectPolygon(1, 1, 3, 2.5), roomType: 'KITCHEN', homeId: big.homeId });
  return { homeId: big.homeId, bigId: big.spaceId, smallId: small.spaceId };
}

export interface PendingBlockHome {
  homeId: string;
  sessionKey: string;
  pendingIds: string[];
}

/**
 * A placed salon and two rooms of one later scan session that are not placed yet and carry a session pose: the card "2 yeni oda
 * yerleştirilmeyi bekliyor". The session pose can only be written through `capture-layout`, so the pending rooms are captured unplaced first
 * and the layout then names all three rooms (the placed one stays where it is).
 */
export async function seedPendingBlock(request: APIRequestContext, customer: Customer): Promise<PendingBlockHome> {
  const salon = await captureRoom(request, customer, { name: 'Salon', polygon: rectPolygon(0, 0, 5, 4), homeName: 'E2E Bekleyen Ev' });
  const a = await captureRoom(request, customer, { name: 'Yeni oda 1', polygon: rectPolygon(0, 0, 3.4, 3), roomType: 'BEDROOM', placed: false, homeId: salon.homeId });
  const b = await captureRoom(request, customer, { name: 'Yeni oda 2', polygon: rectPolygon(0, 0, 2.2, 2.4), roomType: 'BATHROOM', placed: false, homeId: salon.homeId });
  const sessionKey = randomUUID();
  const layout = await request.put(`${API}/homes/${salon.homeId}/capture-layout`, {
    headers: customer.headers,
    data: {
      levels: [{ elevation: 0, name: 'Zemin kat' }],
      spaces: [
        { captureKey: salon.captureKey, placed: true, levelElevation: 0, x: 0, z: 0, rotationY: 0, elevation: 0 },
        { captureKey: a.captureKey, placed: false, levelElevation: 0, elevation: 0, sessionPose: { key: sessionKey, x: 0, z: 0, rotationY: 0 } },
        { captureKey: b.captureKey, placed: false, levelElevation: 0, elevation: 0, sessionPose: { key: sessionKey, x: 3.6, z: 0.4, rotationY: 0.1 } },
      ],
      connections: [],
    },
  });
  expect(layout.ok(), await layout.text()).toBeTruthy();
  return { homeId: salon.homeId, sessionKey, pendingIds: [a.spaceId, b.spaceId] };
}

export interface StressOptions {
  /** Rooms, 10 x 8 m each, in a 3-wide grid of the ground level (default 17, the owner's home). */
  rooms?: number;
  /** Captured objects per room (default 150, the cap of the capture route; about 30 kB of body per room, under the 100 kB limit). */
  perRoom?: number;
}

/**
 * The "17 x 150" stress data of the furniture-boxes spec (docs/tasks/mobile/P3-3e3-furniture-boxes.md section 4, the data of the fps gate):
 * 17 rooms of 10 x 8 m on one level, 150 captured objects in each, as `stressHome()` of the engine fixtures. Objects are deterministic
 * (no random numbers), use the taxonomy keys of `homeContentsFixture.ts` and lie inside their room. NOT RUN: the category keys are
 * the ones the engine fixture keeps; the capture route validates them against the capture taxonomy, so a 400 here names the key to change.
 * The boxes cap is 400 per level, so only the largest 400 of the 2 550 objects are drawn (the rest is `truncated`): that IS the budget case.
 */
export async function seedStressHome(request: APIRequestContext, customer: Customer, options: StressOptions = {}): Promise<{ homeId: string; spaceIds: string[] }> {
  const rooms = options.rooms ?? 17;
  const perRoom = options.perRoom ?? 150;
  const categories = ['seating.sofa', 'tables.dining', 'storage.wardrobe', 'beds.bed', 'appliances.refrigerator', 'electronics.tv', 'decor.plant', 'kitchen.base_cabinet', 'bathroom.bathtub', 'seating.chair'];
  const frac = (n: number) => ((Math.sin(n * 12.9898) * 43758.5453) % 1 + 1) % 1; // a fixed pseudo-random sequence, no Math.random
  let homeId: string | undefined;
  const spaceIds: string[] = [];
  for (let i = 0; i < rooms; i++) {
    const w = 10, d = 8;
    const objects = Array.from({ length: perRoom }, (_, n) => ({
      category: categories[n % categories.length]!,
      width: 0.4 + frac(i * 1000 + n * 3) * 1.1,
      depth: 0.4 + frac(i * 1000 + n * 3 + 1) * 1.1,
      height: 0.4 + frac(i * 1000 + n * 3 + 2) * 1.4,
      position: { x: 0.8 + frac(i * 77 + n * 5) * (w - 1.6), y: 0, z: 0.8 + frac(i * 91 + n * 7) * (d - 1.6) },
      rotationY: frac(i * 13 + n) * Math.PI,
      visible: true,
      userCorrected: false,
    }));
    const response = await request.post(`${API}/homes/capture/rooms`, {
      headers: customer.headers,
      data: {
        captureKey: randomUUID(),
        name: `Oda ${i + 1}`,
        ceilingHeight: 2.7,
        floorPolygon: rectPolygon(0, 0, w, d),
        openings: [{ type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, offset: 0.5 }],
        capturedObjects: objects,
        consent: true,
        consentVersion: 4,
        levelElevation: 0,
        levelName: 'Zemin kat',
        kind: 'ROOM',
        roomType: 'LIVING',
        x: (i % 3) * (w + 0.2),
        z: Math.floor(i / 3) * (d + 0.2),
        rotationY: 0,
        elevation: 0,
        ...(homeId ? { homeId } : { homeName: 'E2E Stres Evi' }),
      },
    });
    expect(response.status(), await response.text()).toBe(201);
    const body = (await response.json()) as { homeId: string; spaceId: string };
    homeId ??= body.homeId;
    spaceIds.push(body.spaceId);
  }
  return { homeId: homeId!, spaceIds };
}

/** The home as the API tells it (for read-back assertions). */
export async function readHome(request: APIRequestContext, customer: Customer, homeId: string) {
  const response = await request.get(`${API}/homes/${homeId}`, { headers: customer.headers });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as {
    id: string;
    updatedAt: string;
    spaces: { id: string; room: { name: string } }[];
    connections: { id: string; kind: string; params: { width?: number } | null }[];
  };
}

/**
 * Console errors and uncaught exceptions of a page, collected from now on. WebGL in a headless browser may print driver warnings
 * (type 'warning', ignored here); the favicon request is not the app's.
 */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && !/favicon/i.test(message.text() + message.location().url)) errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  return errors;
}
