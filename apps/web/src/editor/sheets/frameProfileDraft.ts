import { FRAME_PROFILE_MAX_STEPS } from '@keyif/scene-engine';
import type { CeilingFrame, FrameStep } from '@keyif/scene-schema';
import { cmText, cmText1 } from './raisedSideDraft';

/**
 * LV-8d (8d-1c): the "Kesit" (cross-section) of the ceiling frame row, kept apart from `areaListDraft.ts`. Pure (no React).
 *
 * Four options: `PLAIN` (Düz çerçeve: no profile, today's frame), `SALON` (a slope from the wall, then a flat ledge), `DOUBLE` (two
 * flat bands with a vertical step between them) and `CUSTOM` (Özel: the step list itself). All numbers are whole centimetres as typed;
 * the stored values are metres. A stored profile opens as the option whose pattern it matches, else as Özel.
 *
 * LV-8d-3 (8d-3b): "Gizli ışık dudağı" (a cove lip): `lip` is a thin slab entry `{run: S, drop: D, thickness: T}` appended after the last solid
 * flat band of Düz çerçeve (then written as a profile `[{0,D},{W,D},lip]`), Eğimli kenar and Çift kademe. Özel has the thickness as a
 * column of its LAST step instead. The lip needs a drop of at least 15 cm (C3: 15 to 25 cm of gap).
 */
export type FrameSection = 'PLAIN' | 'SALON' | 'DOUBLE' | 'CUSTOM';
export const FRAME_SECTIONS: readonly FrameSection[] = ['PLAIN', 'SALON', 'DOUBLE', 'CUSTOM'];
export type SalonTexts = [run: string, ledge: string, drop: string];
export type DoubleTexts = [width1: string, drop1: string, width2: string, drop2: string];
export interface StepText {
  run: string;
  drop: string;
  /** LV-8d-3: Özel only, the last step: the slab thickness in cm (absent or empty = solid). */
  thickness?: string;
}
/** LV-8d-3: the cove lip of a row (cm texts). `on` follows the checkbox; the texts survive an untick. */
export interface LipTexts {
  on: boolean;
  run: string;
  thickness: string;
}
/** The spec defaults (cm): dudak 7, kalınlık 3. The lip needs a drop of at least this many cm. */
export const DEFAULT_LIP: LipTexts = { on: false, run: '7', thickness: '3' };
export const LIP_MIN_DROP_CM = 15;
/** Why the checkbox is disabled: the row's last band is not a flat solid band (a slope on the frame), or it has no width. */
export type LipBlock = 'slope' | 'noLedge';

/** The estimates of the spec table (cm): the owner replaces them with his tape values. */
export const DEFAULT_SALON: SalonTexts = ['40', '30', '20'];
export const DEFAULT_DOUBLE: DoubleTexts = ['30', '25', '30', '12'];
export const MAX_STEPS = FRAME_PROFILE_MAX_STEPS;

/** The profile fields of a frame row; all absent for a plain frame (a row of a frame without a profile has none of these keys). */
export interface ProfileFields {
  section?: FrameSection;
  /** LV-8d-3: the cove lip (Düz çerçeve, Eğimli kenar, Çift kademe). */
  lip?: LipTexts;
  salon?: SalonTexts;
  double?: DoubleTexts;
  steps?: StepText[];
}

const EPS = 1e-6;
const near = (a: number, b: number) => Math.abs(a - b) < EPS;
const cm = (n: number) => cmText(n);
export const stepTexts = (profile: readonly FrameStep[]): StepText[] =>
  profile.map((s) => ({ run: cm(s.run), drop: cm(s.drop), ...(typeof s.thickness === 'number' ? { thickness: cmText1(s.thickness) } : {}) }));

/** The profile fields of a stored frame; Düz çerçeve (`plain`) only appears for a cove (`[{0,D},{W,D},lip]`): a plain tray without a lip is not a profile row. */
export type StoredFields = Required<Pick<ProfileFields, 'section' | 'steps'>> & ProfileFields & { plain?: { width: string; drop: string } };

/**
 * The option a stored profile stands for, with its texts. The salon is `[{R,D},{L,D}]`, the double tray `[{0,D1},{W1,D1},{0,D2},{W2,D2}]`.
 * LV-8d-3: a profile whose LAST entry carries a `thickness` is that option plus its lip (the lip texts, `on`); the tray
 * `[{0,D},{W,D}]` plus a lip opens as Düz çerçeve with the lip ticked. Anything else opens as Özel (its last step shows the thickness).
 */
export function fieldsFromProfile(profile: readonly FrameStep[]): StoredFields {
  const steps = stepTexts(profile);
  const last = profile[profile.length - 1];
  const hasLip = last !== undefined && typeof last.thickness === 'number';
  const base = hasLip ? profile.slice(0, -1) : profile;
  const [a, b, c, d] = base;
  const lip: Partial<ProfileFields> = hasLip ? { lip: { on: true, run: cm(last!.run), thickness: cmText1(last!.thickness!) } } : {};
  if (base.length === 2 && a!.run > 0 && a!.drop > 0 && b!.run > 0 && near(a!.drop, b!.drop) && (!hasLip || near(last!.drop, b!.drop)))
    return { section: 'SALON', salon: [cm(a!.run), cm(b!.run), cm(a!.drop)], steps, ...lip };
  if (hasLip && base.length === 2 && near(a!.run, 0) && a!.drop > 0 && b!.run > 0 && near(a!.drop, b!.drop) && near(last!.drop, b!.drop))
    return { section: 'PLAIN', plain: { width: cm(b!.run), drop: cm(b!.drop) }, steps, ...lip };
  if (base.length === 4 && near(a!.run, 0) && b!.run > 0 && near(a!.drop, b!.drop) && near(c!.run, 0) && d!.run > 0 && near(c!.drop, d!.drop) && (!hasLip || near(last!.drop, d!.drop)))
    return { section: 'DOUBLE', double: [cm(b!.run), cm(a!.drop), cm(d!.run), cm(c!.drop)], steps, ...lip };
  return { section: 'CUSTOM', steps };
}

const num = (text: string): number | null => {
  if (text.trim() === '') return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 ? n / 100 : null;
};

/** The lip entry of a row's texts, or `null` (no lip, or the lip is off). `'numbers'` when its texts are not numbers. */
function lipStep(fields: ProfileFields, drop: number): FrameStep | null | 'numbers' {
  if (!fields.lip?.on) return null;
  const run = num(fields.lip.run);
  const thickness = num(fields.lip.thickness);
  return run === null || thickness === null ? 'numbers' : { run, drop, thickness };
}

/**
 * The steps (metres) an option's texts stand for, or `'numbers'` when a text is not a number of at least 0. Düz çerçeve has no steps of
 * its own (`plain` gives its width and drop texts): without a lip it is the legacy frame and the caller never asks.
 */
export function profileFromFields(fields: ProfileFields, plain?: { width: string; elevation: string }): FrameStep[] | 'numbers' {
  const all = (texts: readonly string[]) => {
    const values = texts.map(num);
    return values.some((v) => v === null) ? null : (values as number[]);
  };
  const withLip = (steps: FrameStep[], drop: number): FrameStep[] | 'numbers' => {
    const lip = lipStep(fields, drop);
    return lip === 'numbers' ? 'numbers' : lip ? [...steps, lip] : steps;
  };
  if (fields.section === 'SALON') {
    const v = all(fields.salon ?? DEFAULT_SALON);
    return v ? withLip([{ run: v[0]!, drop: v[2]! }, { run: v[1]!, drop: v[2]! }], v[2]!) : 'numbers';
  }
  if (fields.section === 'DOUBLE') {
    const v = all(fields.double ?? DEFAULT_DOUBLE);
    return v ? withLip([{ run: 0, drop: v[1]! }, { run: v[0]!, drop: v[1]! }, { run: 0, drop: v[3]! }, { run: v[2]!, drop: v[3]! }], v[3]!) : 'numbers';
  }
  if (fields.section === 'PLAIN') {
    const v = plain ? all([plain.width, plain.elevation]) : null;
    return v ? withLip([{ run: 0, drop: v[1]! }, { run: v[0]!, drop: v[1]! }], v[1]!) : 'numbers';
  }
  const out: FrameStep[] = [];
  for (const s of fields.steps ?? []) {
    const v = all([s.run, s.drop]);
    if (!v) return 'numbers';
    const step: FrameStep = { run: v[0]!, drop: v[1]! };
    if (s.thickness !== undefined && s.thickness.trim() !== '') {
      const t = num(s.thickness);
      if (t === null) return 'numbers';
      step.thickness = t;
    }
    out.push(step);
  }
  return out;
}

/** The frame's `width` (sum of the runs) and `elevation` (largest drop), as the server derives them; micrometre-rounded like the server. */
export function derivedOf(profile: readonly FrameStep[]): { width: number; elevation: number } {
  const micro = (n: number) => Math.round(n * 1e6) / 1e6;
  return {
    width: micro(profile.reduce((s, e) => s + e.run, 0)),
    elevation: micro(profile.reduce((m, e) => Math.max(m, e.drop), 0)),
  };
}

/** Two profiles with the same numbers, so an untouched row returns the stored object. */
export const sameProfile = (a: readonly FrameStep[], b: readonly FrameStep[]) =>
  a.length === b.length && a.every((s, i) => s.run === b[i]!.run && s.drop === b[i]!.drop && s.thickness === b[i]!.thickness);

/**
 * PRO-V2-14: the row shows whole centimetres (a thickness to 1 mm). Every number of `typed` whose text is still the one shown for the
 * `stored` profile gets the stored value back; only a number the person changed is read from its text.
 */
function keepStoredSteps(typed: FrameStep[], stored: readonly FrameStep[] | null | undefined): FrameStep[] {
  if (!Array.isArray(stored)) return typed;
  const { plain, ...fields } = fieldsFromProfile(stored);
  const shown = profileFromFields(fields, plain && { width: plain.width, elevation: plain.drop });
  if (shown === 'numbers') return typed;
  return typed.map((step, i) => {
    const [was, exact] = [shown[i], stored[i] as FrameStep | undefined];
    if (!was || !exact) return step;
    return {
      run: step.run === was.run ? exact.run : step.run,
      drop: step.drop === was.drop ? exact.drop : step.drop,
      ...(step.thickness === undefined ? {} : { thickness: step.thickness === was.thickness ? exact.thickness! : step.thickness }),
    };
  });
}

/**
 * Switching the option: the target keeps the texts it already had; otherwise the table defaults. "Özel" starts from the profile the
 * row shows now (a plain frame is the tray `[{0,D},{W,D}]`), so nothing the person sees changes.
 */
export function switchSection(
  row: { width: string; elevation: string } & ProfileFields,
  section: FrameSection,
): { section: FrameSection } & ProfileFields {
  const next: { section: FrameSection } & ProfileFields = { section };
  if (row.salon) next.salon = row.salon;
  if (row.double) next.double = row.double;
  if (row.steps) next.steps = row.steps;
  if (row.lip) next.lip = row.lip;
  if (section === 'SALON') next.salon = row.salon ?? DEFAULT_SALON;
  if (section === 'DOUBLE') next.double = row.double ?? DEFAULT_DOUBLE;
  if (section === 'CUSTOM') {
    if (row.section === 'CUSTOM' && row.steps) next.steps = row.steps;
    else {
      // The lip (ticked) goes into Özel as the thickness of the last step.
      const from = row.section === 'SALON' || row.section === 'DOUBLE' ? profileFromFields(row) : row.lip?.on ? profileFromFields({ ...row, section: 'PLAIN' }, row) : plainAsProfile(row.width, row.elevation);
      next.steps = Array.isArray(from) ? stepTexts(from) : [{ run: '0', drop: row.elevation }, { run: row.width, drop: row.elevation }];
    }
  }
  return next;
}

/** `profileFromFields` for a PLAIN row is the tray the plain frame draws (used by "Özel" and the plan); `'numbers'` when width or drop are not numbers. */
export function plainAsProfile(width: string, elevation: string): FrameStep[] | 'numbers' {
  const w = num(width);
  const d = num(elevation);
  return w === null || d === null ? 'numbers' : [{ run: 0, drop: d }, { run: w, drop: d }];
}

/** The frame a row holds: a profile frame (width and elevation derived) or `null` when the row has no profile section. */
export function frameFromSection(
  fields: ProfileFields & { width?: string; elevation?: string; transition?: { kind: string; runCm?: string; storedRun?: number | null }; stored?: Pick<CeilingFrame, 'profile'> },
): Pick<CeilingFrame, 'width' | 'elevation' | 'profile'> | 'numbers' | 'lipSlope' | 'lipDrop' | null {
  if (!fields.section || (fields.section === 'PLAIN' && !fields.lip?.on)) return null;
  // The cove lip needs a flat solid ledge before it: a plain frame with a slope has none.
  if (fields.section === 'PLAIN' && fields.transition && fields.transition.kind !== 'NONE') return 'lipSlope';
  const typed = profileFromFields(fields, { width: fields.width ?? '', elevation: fields.elevation ?? '' });
  if (typed === 'numbers') return 'numbers';
  const profile = keepStoredSteps(typed, fields.stored?.profile);
  const slab = profile.find((s) => typeof s.thickness === 'number' && s.thickness > 0);
  // C3: a gap of 15 to 25 cm; a NEW or changed lip needs at least 15 cm of drop. An untouched stored lip (same profile) saves as it is.
  const untouched = Array.isArray(fields.stored?.profile) && sameProfile(profile, fields.stored!.profile!);
  if (slab && slab.drop < LIP_MIN_DROP_CM / 100 - 1e-9 && !untouched) return 'lipDrop';
  return { ...derivedOf(profile), profile };
}

/** Why the "Gizli ışık dudağı" checkbox of this row is disabled (its last band is not a flat solid band with width), or `null`. */
export function lipBlock(row: ProfileFields & { width: string; transition?: { kind: string; runCm?: string; storedRun?: number | null } }): LipBlock | null {
  const positive = (text: string | undefined) => num(text ?? '') !== null && Number(text) > 0;
  switch (row.section ?? 'PLAIN') {
    case 'PLAIN':
      return row.transition && row.transition.kind !== 'NONE' ? 'slope' : positive(row.width) ? null : 'noLedge';
    case 'SALON':
      return positive((row.salon ?? DEFAULT_SALON)[1]) ? null : 'noLedge';
    case 'DOUBLE':
      return positive((row.double ?? DEFAULT_DOUBLE)[2]) ? null : 'noLedge';
    default:
      return null;
  }
}

/** The i18n key of a frame issue's text: a profile reason, a ring reason, or the plain code as before. */
export function frameIssueKey(issue: { code: string; reason?: string }): string {
  if (issue.code === 'CEILING_FRAME_PROFILE_INVALID' && issue.reason) return `editor.ceilingFrame.errors.CEILING_FRAME_PROFILE_INVALID.${issue.reason}`;
  // LV-8d-3: a cove lip rule (the frame's slab issue has no area id).
  if (issue.code === 'CEILING_SLAB_INVALID' && issue.reason) return `editor.ceilingFrame.errors.CEILING_SLAB_INVALID.${issue.reason}`;
  if (issue.code === 'CEILING_FRAME_TOO_WIDE' && issue.reason) return `editor.ceilingFrame.errors.CEILING_FRAME_TOO_WIDE_RING.${issue.reason}`;
  return `editor.ceilingFrame.errors.${issue.code}`;
}

/**
 * The drop shown in the frame row's title ("Çerçeve · 20 cm"): the typed drop of a plain frame, else the largest drop of the current
 * profile draft (cm text). Falls back to the plain text while the profile texts are not numbers.
 */
export function frameTitleCm(row: { elevation: string } & ProfileFields): string {
  if (!row.section || row.section === 'PLAIN') return row.elevation;
  const profile = profileFromFields(row);
  return profile === 'numbers' ? row.elevation : String(Math.round(derivedOf(profile).elevation * 100));
}
