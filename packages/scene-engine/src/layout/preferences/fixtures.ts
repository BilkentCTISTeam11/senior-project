import { PREFERENCE_PROFILE_VERSION, validateDesignPreferenceProfile, type DesignPreferenceProfile } from './profile';

const AT = '2026-01-01T00:00:00Z';
/** An immutable, valid fixture profile. Overrides are merged shallowly and the result is validated (throws when invalid). */
export function profileFixture(overrides: Partial<DesignPreferenceProfile> = {}): DesignPreferenceProfile {
  const raw = {
    version: PREFERENCE_PROFILE_VERSION, ownerId: 'owner-fixture', revision: 1,
    balance: { provenance: 'explicit', value: 'symmetric', source: 'fixture-message', at: AT },
    openness: { provenance: 'accepted_suggestion', value: 0.7, source: 'fixture-suggestion', at: AT },
    rhythm: { provenance: 'unspecified' },
    ...overrides,
  };
  const checked = validateDesignPreferenceProfile(JSON.parse(JSON.stringify(raw)));
  if (!checked.ok) throw new Error(`invalid fixture profile: ${checked.issues.map((i) => `${i.path}:${i.code}`).join(', ')}`);
  return checked.profile;
}
