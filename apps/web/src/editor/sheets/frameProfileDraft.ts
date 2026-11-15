import { FRAME_PROFILE_MAX_STEPS } from '@keyif/scene-engine';
import type { CeilingFrame, FrameStep } from '@keyif/scene-schema';
import { cmText } from './raisedSideDraft';

/**
 * LV-8d (8d-1c): the "Kesit" (cross-section) of the ceiling frame row, kept apart from `areaListDraft.ts`. Pure (no React).
 *
 * Four options: `PLAIN` (Düz çerçeve: no profile, today's frame), `SALON` (a slope from the wall, then a flat ledge), `DOUBLE` (two
 * flat bands with a vertical step between them) and `CUSTOM` (Özel: the step list itself). All numbers are whole centimetres as typed;
 * the stored values are metres. A stored profile opens as the option whose pattern it matches, else as Özel.
 */
export type FrameSection = 'PLAIN' | 'SALON' | 'DOUBLE' | 'CUSTOM';
export const FRAME_SECTIONS: readonly FrameSection[] = ['PLAIN', 'SALON', 'DOUBLE', 'CUSTOM'];
export type SalonTexts = [run: string, ledge: string, drop: string];
export type DoubleTexts = [width1: string, drop1: string, width2: string, drop2: string];
export interface StepText {
  run: string;
  drop: string;
}

/** The estimates of the spec table (cm): the owner replaces them with his tape values. */
export const DEFAULT_SALON: SalonTexts = ['40', '30', '20'];
export const DEFAULT_DOUBLE: DoubleTexts = ['30', '25', '30', '12'];
export const MAX_STEPS = FRAME_PROFILE_MAX_STEPS;

/** The profile fields of a frame row; all absent for a plain frame (a row of a frame without a profile has none of these keys). */
export interface ProfileFields {
  section?: FrameSection;
  salon?: SalonTexts;
  double?: DoubleTexts;
  steps?: StepText[];
}

const EPS = 1e-6;
const near = (a: number, b: number) => Math.abs(a - b) < EPS;
const cm = (n: number) => cmText(n);
export const stepTexts = (profile: readonly FrameStep[]): StepText[] => profile.map((s) => ({ run: cm(s.run), drop: cm(s.drop) }));

/** The option a stored profile stands for, with its texts. The salon is `[{R,D},{L,D}]`, the double tray `[{0,D1},{W1,D1},{0,D2},{W2,D2}]`. */
export function fieldsFromProfile(profile: readonly FrameStep[]): Required<Pick<ProfileFields, 'section' | 'steps'>> & ProfileFields {
  const steps = stepTexts(profile);
  const [a, b, c, d] = profile;
  if (profile.length === 2 && a!.run > 0 && a!.drop > 0 && b!.run > 0 && near(a!.drop, b!.drop))
    return { section: 'SALON', salon: [cm(a!.run), cm(b!.run), cm(a!.drop)], steps };
  if (profile.length === 4 && near(a!.run, 0) && b!.run > 0 && near(a!.drop, b!.drop) && near(c!.run, 0) && d!.run > 0 && near(c!.drop, d!.drop))
    return { section: 'DOUBLE', double: [cm(b!.run), cm(a!.drop), cm(d!.run), cm(c!.drop)], steps };
  return { section: 'CUSTOM', steps };
}

const num = (text: string): number | null => {
  if (text.trim() === '') return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 ? n / 100 : null;
};

/** The steps (metres) an option's texts stand for, or `'numbers'` when a text is not a number of at least 0. */
export function profileFromFields(fields: ProfileFields): FrameStep[] | 'numbers' {
  const all = (texts: readonly string[]) => {
    const values = texts.map(num);
    return values.some((v) => v === null) ? null : (values as number[]);
  };
  if (fields.section === 'SALON') {
    const v = all(fields.salon ?? DEFAULT_SALON);
    return v ? [{ run: v[0]!, drop: v[2]! }, { run: v[1]!, drop: v[2]! }] : 'numbers';
  }
  if (fields.section === 'DOUBLE') {
    const v = all(fields.double ?? DEFAULT_DOUBLE);
    return v ? [{ run: 0, drop: v[1]! }, { run: v[0]!, drop: v[1]! }, { run: 0, drop: v[3]! }, { run: v[2]!, drop: v[3]! }] : 'numbers';
  }
  const out: FrameStep[] = [];
  for (const s of fields.steps ?? []) {
    const v = all([s.run, s.drop]);
    if (!v) return 'numbers';
    out.push({ run: v[0]!, drop: v[1]! });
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

/** Two profiles equal at whole-centimetre precision (what the row shows), so an untouched row returns the stored object. */
export const sameProfileCm = (a: readonly FrameStep[], b: readonly FrameStep[]) =>
  a.length === b.length && a.every((s, i) => Math.round(s.run * 100) === Math.round(b[i]!.run * 100) && Math.round(s.drop * 100) === Math.round(b[i]!.drop * 100));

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
  if (section === 'SALON') next.salon = row.salon ?? DEFAULT_SALON;
  if (section === 'DOUBLE') next.double = row.double ?? DEFAULT_DOUBLE;
  if (section === 'CUSTOM') {
    if (row.section === 'CUSTOM' && row.steps) next.steps = row.steps;
    else {
      const from = row.section === 'SALON' || row.section === 'DOUBLE' ? profileFromFields(row) : plainAsProfile(row.width, row.elevation);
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
export function frameFromSection(fields: ProfileFields): Pick<CeilingFrame, 'width' | 'elevation' | 'profile'> | 'numbers' | null {
  if (!fields.section || fields.section === 'PLAIN') return null;
  const profile = profileFromFields(fields);
  if (profile === 'numbers') return 'numbers';
  return { ...derivedOf(profile), profile };
}

/** The i18n key of a frame issue's text: a profile reason, a ring reason, or the plain code as before. */
export function frameIssueKey(issue: { code: string; reason?: string }): string {
  if (issue.code === 'CEILING_FRAME_PROFILE_INVALID' && issue.reason) return `editor.ceilingFrame.errors.CEILING_FRAME_PROFILE_INVALID.${issue.reason}`;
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
