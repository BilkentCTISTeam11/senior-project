/**
 * CV2-25a1: the skirting profile registry (ids only for now; the cross-sections arrive with 25b1). `BaseboardSchema.profile`
 * is a bounded string (architect review 2 F1), so any well-formed id parses; the registry decides what it renders as.
 * Ids are stable; a visual change means a new id. An id the registry does not know renders as flat.
 */
export const SKIRTING_PROFILE_IDS = ['flat', 'chamfered', 'bullnose'] as const;
export type SkirtingProfileId = (typeof SKIRTING_PROFILE_IDS)[number];

export const DEFAULT_SKIRTING_PROFILE: SkirtingProfileId = 'flat';

/** True when the registry knows the id. */
export function isKnownSkirtingProfile(id: string): id is SkirtingProfileId {
  return (SKIRTING_PROFILE_IDS as readonly string[]).includes(id);
}

/** The registry id to draw for a stored profile: absent or unknown = `flat`. Never throws. */
export function resolveSkirtingProfile(id: string | undefined): SkirtingProfileId {
  return id !== undefined && isKnownSkirtingProfile(id) ? id : DEFAULT_SKIRTING_PROFILE;
}
