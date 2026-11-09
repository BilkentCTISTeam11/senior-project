import { normalizeStairParams, STAIR_TURNED_NECK_WIDTH, type StairParams } from '@keyif/scene-schema';
import { radialHeadroom } from './stairRadial';
import { stairLayout, type StairInput, type StairLayout } from './stairs';

/**
 * P3-6e e3c: Turkish stair regulation check (Planlı Alanlar İmar Yönetmeliği, Md. 31 stairs, Md. 38 railings, Md. 30 ramps).
 * The numbers come from the consolidated text (01.07.2026) as summarised in the M9 research note
 * (P3-stairs-research-2026-11-09.md section 2); they must be verified against the current text. Every status is a
 * note for the user, never an error: an as-built stair may legitimately fail (spec rev 2 R3).
 */
export type StairComplianceStatus = 'OK' | 'FAIL' | 'UNKNOWN';
export type StairComplianceCode =
  | 'RISER_MAX'
  | 'GOING_MIN'
  | 'BLONDEL'
  | 'WIDTH_MIN'
  | 'NOSING'
  | 'WINDER_NARROW'
  | 'WINDER_WALKLINE'
  | 'EDGE_RAILING'
  | 'FLIGHT_RAILING'
  | 'BALUSTER_GAP'
  | 'WALL_HANDRAIL'
  /** P3-6f R1: escape-stair clear height (radial stairs only; UNKNOWN, verify the text). */
  | 'ESCAPE_HEADROOM';
export interface StairComplianceItem {
  code: StairComplianceCode;
  status: StairComplianceStatus;
  /** The measured worst value (m; Blondel: 2a + b in m); absent when nothing could be measured. */
  value?: number;
  /** The numeric limit; a string for a range or a rule without a number. */
  limit: number | string;
  /** Where the value was measured (Turkish, shown next to the item). */
  measuredAt: string;
  /** The article the rule comes from. */
  ref: string;
  /** Extra Turkish note, e.g. "metinden doğrula". */
  note?: string;
}
export interface StairComplianceContext {
  /** A lift serves the stair: riser limit 0.18 instead of 0.16 (not stored in the params, rev 2 R6). */
  hasLift?: boolean;
  /** false = common stair of an apartment building (width 1.20); default true (inside a dwelling, 1.00). */
  dwelling?: boolean;
}

/** Nominal baluster width used to turn the spacing into the clear gap (spacing - width). */
export const STAIR_BALUSTER_NOMINAL_WIDTH = 0.04;

const EPS = 1e-9;
/** Plan inset of a radial rail from the edge it follows (same as `RAILING_INSET` in stairRailings), m. */
const RADIAL_RAIL_INSET = 0.03;
/**
 * P3-6f R6: balusters per wedge of a radial rail so the arc length between them, at the rail radius, is at most `spacing`.
 * Shared by the railing mesh and the BALUSTER_GAP check.
 */
export function radialBalusterCount(railRadius: number, wedgeAngle: number, spacing: number): number {
  const arc = Math.max(0, railRadius) * Math.abs(wedgeAngle);
  return Math.max(1, Math.ceil(arc / Math.max(spacing, 1e-6) - 1e-9));
}
const VERIFY = 'metinden doğrula';

export function stairCompliance(
  params: StairInput,
  lowerY: number,
  upperY: number,
  ctx: StairComplianceContext = {},
): StairComplianceItem[] {
  const layout = stairLayout(params, lowerY, upperY);
  const p = normalizeStairParams(params as unknown as StairParams);
  const items: StairComplianceItem[] = [];
  const min = (a: number[]) => Math.min(...a);
  const max = (a: number[]) => Math.max(...a);

  // Riser: worst (highest) riser of all flights.
  const riserLimit = ctx.hasLift ? 0.18 : 0.16;
  const riserRef = 'PAİY Md. 31';
  if (layout.rises.length === 0) {
    items.push({ code: 'RISER_MAX', status: 'UNKNOWN', limit: riserLimit, measuredAt: 'merdiven geometrisi yok', ref: riserRef });
  } else {
    const worst = max(layout.rises);
    items.push({
      code: 'RISER_MAX',
      status: worst <= riserLimit + EPS ? 'OK' : 'FAIL',
      value: worst,
      limit: riserLimit,
      measuredAt: 'en yüksek basamak yüksekliği',
      ref: riserRef,
    });
  }

  // Treads: going = u1 - u0 (nosing excluded); flats are not treads. Rise belonging to tread i is risers[i].
  const goings: number[] = [];
  const blondel: number[] = [];
  for (const f of layout.flights) {
    f.treads.forEach((t, i) => {
      const going = t.u1 - t.u0;
      goings.push(going);
      const r = f.risers[i];
      if (r) blondel.push(2 * (r.y1 - r.y0) + going);
    });
  }
  if (layout.radial) {
    // P3-6f R4: the going rules are written for straight flights; a radial stair's walking-line going is shown, not judged.
    const wg = layout.winders.map((w) => w.walkingGoing);
    const r = layout.rises.length > 0 ? max(layout.rises) : undefined;
    const note = `spiral / helezon: ${VERIFY}`;
    items.push({ code: 'GOING_MIN', status: 'UNKNOWN', ...(wg.length > 0 ? { value: min(wg) } : {}), limit: 0.27, measuredAt: 'yürüme çizgisinde basamak genişliği (kama basamak)', ref: 'PAİY Md. 31', note });
    items.push({ code: 'BLONDEL', status: 'UNKNOWN', ...(wg.length > 0 && r !== undefined ? { value: 2 * r + min(wg) } : {}), limit: '0,60–0,64 m', measuredAt: 'yürüme çizgisinde 2a + b', ref: 'PAİY Md. 31', note });
  } else if (goings.length === 0) {
    items.push({ code: 'GOING_MIN', status: 'UNKNOWN', limit: 0.27, measuredAt: 'basamak genişliği ölçülemedi', ref: 'PAİY Md. 31' });
    items.push({ code: 'BLONDEL', status: 'UNKNOWN', limit: '0,60–0,64 m', measuredAt: 'basamak genişliği ölçülemedi', ref: 'PAİY Md. 31' });
  } else {
    const g = min(goings);
    items.push({
      code: 'GOING_MIN',
      status: g >= 0.27 - EPS ? 'OK' : 'FAIL',
      value: g,
      limit: 0.27,
      measuredAt: 'en dar basamak genişliği (sahanlık ve düz kısımlar hariç)',
      ref: 'PAİY Md. 31',
    });
    // Per run (flight): worst deviation from the 0.60–0.64 band; value = the 2a+b of that worst step.
    let worstDev = 0;
    let worstVal = blondel[0]!;
    for (const v of blondel) {
      const dev = v < 0.6 ? 0.6 - v : v > 0.64 ? v - 0.64 : 0;
      if (dev > worstDev + EPS) {
        worstDev = dev;
        worstVal = v;
      }
    }
    items.push({
      code: 'BLONDEL',
      status: worstDev <= EPS ? 'OK' : 'FAIL',
      value: worstDev <= EPS ? blondel.reduce((m, v) => (Math.abs(v - 0.62) > Math.abs(m - 0.62) ? v : m), blondel[0]!) : worstVal,
      limit: '0,60–0,64 m',
      measuredAt: 'her kolun basamaklarında 2a + b, en uygunsuz basamak',
      ref: 'PAİY Md. 31',
    });
  }

  // Width.
  const dwelling = ctx.dwelling !== false;
  const widthLimit = dwelling ? 1.0 : 1.2;
  const clearWidth = layout.radial ? layout.radial.outerR - layout.radial.innerR : params.width;
  items.push({
    code: 'WIDTH_MIN',
    status: clearWidth >= widthLimit - EPS ? 'OK' : 'FAIL',
    value: clearWidth,
    limit: widthLimit,
    measuredAt: layout.radial ? 'net yürüme genişliği (dış yarıçap − iç yarıçap)' : 'merdiven kol genişliği',
    ref: 'PAİY Md. 31',
    note: dwelling ? 'konut içi merdiven' : 'ortak merdiven',
  });

  // Nosing: none allowed.
  const nosing = params.nosing ?? 0;
  items.push({
    code: 'NOSING',
    status: nosing > EPS ? 'FAIL' : 'OK',
    value: nosing,
    limit: 0,
    measuredAt: 'basamak burnu çıkıntısı',
    ref: 'PAİY Md. 31',
    note: 'çıkıntısız basamak',
  });

  // Winders: thresholds (0.10 narrow end, 0.27 mid-tread) are not confirmed, so the status stays UNKNOWN.
  const winders = layout.radial ? [] : layout.winders;
  const narrow = winders.map((w) => w.narrowEnd);
  const walk = winders.map((w) => w.walkingGoing);
  const hasNarrow = narrow.length > 0;
  const hasWalk = walk.length > 0;
  items.push({
    code: 'WINDER_NARROW',
    status: 'UNKNOWN',
    ...(hasNarrow ? { value: min(narrow) } : {}),
    limit: 0.1,
    measuredAt: hasNarrow ? 'balansman basamaklarının dar ucu' : 'balansman yok veya ölçülemedi',
    ref: 'PAİY Md. 31',
    note: VERIFY,
  });
  items.push({
    code: 'WINDER_WALKLINE',
    status: 'UNKNOWN',
    ...(hasWalk ? { value: min(walk) } : {}),
    limit: 0.27,
    measuredAt: hasWalk ? 'balansman yürüme çizgisi (iç kenardan 0,5 × genişlik)' : 'balansman yok veya ölçülemedi',
    ref: 'PAİY Md. 31',
    note: VERIFY,
  });

  if (layout.radial) {
    const hr = radialHeadroom(params, lowerY, upperY);
    items.push({
      code: 'ESCAPE_HEADROOM',
      status: 'UNKNOWN',
      ...(hr !== null ? { value: hr } : {}),
      limit: 2.5,
      measuredAt: hr !== null ? 'bir tur üstteki basamağa net yükseklik (H·360/toplam açı − basamak kalınlığı)' : 'tek turdan az; üst üste binen tur yok',
      ref: 'BYKHY Md. 43(5)',
      note: `kaçış merdiveni için ${VERIFY}`,
    });
  }

  // Edge railing (landing, well, stairwell guard): one height for all, railings.edgeHeight. With the guard on, the
  // height is checked (>= 1.10); with the guard off no edge railing is modelled, so nothing can be said (UNKNOWN).
  const edge = p.railings.edgeHeight;
  if (p.railings.stairwellGuard) {
    items.push({
      code: 'EDGE_RAILING',
      status: edge >= 1.1 - EPS ? 'OK' : 'FAIL',
      value: edge,
      limit: 1.1,
      measuredAt: 'sahanlık, göz ve üst kat boşluğu korkuluk yüksekliği',
      ref: 'PAİY Md. 38',
    });
  } else {
    items.push({
      code: 'EDGE_RAILING',
      status: 'UNKNOWN',
      limit: 1.1,
      measuredAt: 'üst kat boşluğunda korkuluk yok (kapalı); boşluk kenarı başka yapıyla korunuyor olabilir',
      ref: 'PAİY Md. 38',
      note: VERIFY,
    });
  }

  // Flight railing height: not confirmed in the text.
  const flightKinds = [p.railings.inner, p.railings.outer].filter((r) => r.kind !== 'NONE');
  items.push({
    code: 'FLIGHT_RAILING',
    status: 'UNKNOWN',
    ...(flightKinds.length > 0 ? { value: min(flightKinds.map((r) => r.height)) } : {}),
    limit: '1,10 m (kol korkuluğu için doğrula)',
    measuredAt: flightKinds.length > 0 ? 'kol boyunca korkuluk yüksekliği' : 'kol korkuluğu yok',
    ref: 'PAİY Md. 38',
    note: VERIFY,
  });

  // Baluster gap = spacing - baluster width, worst (largest) over BALUSTER sides and the stairwell guard; other kinds cannot be
  // judged. A TURNED baluster is measured at its neck (STAIR_TURNED_NECK_WIDTH), a square one at its nominal width.
  const widthOf = (style: 'SQUARE' | 'TURNED' | undefined): number => (style === 'TURNED' ? STAIR_TURNED_NECK_WIDTH : STAIR_BALUSTER_NOMINAL_WIDTH);
  const baluster = [p.railings.inner, p.railings.outer].filter((r, i) => r.kind === 'BALUSTER' && !(layout.radial?.kind === 'SPIRAL' && i === 0));
  // The guard takes the outer side's kind and spacing (else the inner side's, else BALUSTER at 0.12 m), see `stairRailings`.
  const guardSide = p.railings.outer.kind !== 'NONE' ? p.railings.outer : p.railings.inner.kind !== 'NONE' ? p.railings.inner : null;
  const guardHasRail = guardSide !== null || (params as { railings?: { stairwellGuard?: unknown } }).railings?.stairwellGuard === true;
  const guardGap =
    p.railings.stairwellGuard && guardHasRail && (guardSide === null || guardSide.kind === 'BALUSTER')
      ? [(guardSide?.spacing ?? 0.12) - widthOf(p.railings.guard.style)]
      : [];
  if (baluster.length > 0 || guardGap.length > 0) {
    // Radial (P3-6f R6): the gap is the arc length between balusters at the rail's own radius (outer; HELICAL inner too).
    const rd = layout.radial;
    const wedge = rd && params.radial && params.riserCount > 0 ? (params.radial.totalAngle * Math.PI) / 180 / Math.round(params.riserCount) : 0;
    const arcSpacing = (spacing: number, radius: number): number => (radius * wedge) / radialBalusterCount(radius, wedge, spacing);
    const gap = rd
      ? max([
          ...(p.railings.outer.kind === 'BALUSTER' ? [arcSpacing(p.railings.outer.spacing, rd.outerR - RADIAL_RAIL_INSET) - widthOf(p.railings.outer.style)] : []),
          ...(p.railings.inner.kind === 'BALUSTER' && rd.kind === 'HELICAL' ? [arcSpacing(p.railings.inner.spacing, rd.innerR + RADIAL_RAIL_INSET) - widthOf(p.railings.inner.style)] : []),
          ...guardGap,
        ])
      : max([...baluster.map((r) => r.spacing - widthOf(r.style)), ...guardGap]);
    items.push({
      code: 'BALUSTER_GAP',
      status: gap <= 0.1 + EPS ? 'OK' : 'FAIL',
      value: gap,
      limit: 0.1,
      measuredAt: `baba arası net açıklık (aralık − baba genişliği: ${STAIR_BALUSTER_NOMINAL_WIDTH} m, biçimli babada boyun ${STAIR_TURNED_NECK_WIDTH} m)`,
      ref: 'PAİY Md. 38',
    });
  } else {
    items.push({
      code: 'BALUSTER_GAP',
      status: 'UNKNOWN',
      limit: 0.1,
      measuredAt: 'babalı korkuluk yok (cam / çubuk / korkuluksuz açıklık hesaplanmaz)',
      ref: 'PAİY Md. 38',
      note: VERIFY,
    });
  }

  // Wall handrail: Md. 30 is a ramp/landing rule, so it is not applied to stairs.
  items.push({
    code: 'WALL_HANDRAIL',
    status: 'UNKNOWN',
    limit: '0,90 m / 0,70 m, 32–45 mm',
    measuredAt: `duvar küpeştesi: ${p.railings.wallHandrail}`,
    ref: 'PAİY Md. 30',
    note: `Md. 30 rampa kuralıdır; ${VERIFY}`,
  });

  return items;
}
