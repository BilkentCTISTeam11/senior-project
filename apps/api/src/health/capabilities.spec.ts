import { describe, expect, it } from 'vitest';
import { AUTH_MFA_CAPABILITY, AREA_OUTLINE_CAPABILITY, AREA_OUTLINE_CAPABILITY_PUBLISHED, BUILDING_EXTERIOR_CAPABILITY_PUBLISHED, CATALOG_CAPABILITIES, HOME_DESIGN_APPLY_CAPABILITY, HOME_DESIGN_APPLY_CAPABILITY_PUBLISHED, HOME_DESIGN_CAPABILITY_PUBLISHED } from './capabilities';

describe('CATALOG_CAPABILITIES', () => {
  it('lists well-formed unique keys', () => {
    expect(new Set(CATALOG_CAPABILITIES).size).toBe(CATALOG_CAPABILITIES.length);
    for (const key of CATALOG_CAPABILITIES) expect(key).toMatch(/^[a-z][a-z0-9-]*@[1-9][0-9]*$/);
  });

  it('reports the family read contract of 05v-2a and the one-card-per-family collapse of 05v-2b', () => {
    expect(CATALOG_CAPABILITIES).toContain('family-read@1');
    expect(CATALOG_CAPABILITIES).toContain('family-collapse@1');
  });

  it('P3-2m: area-outline@1 is defined but NOT published (the phone step is native and waits for the P3-1c walk)', () => {
    expect(AREA_OUTLINE_CAPABILITY).toBe('area-outline@1');
    expect(AREA_OUTLINE_CAPABILITY_PUBLISHED).toBe(false);
    expect(CATALOG_CAPABILITIES).not.toContain('area-outline@1');
  });

  it('M2a: reports auth-mfa@1 (the second sign-in step exists; whether it is asked is a runtime setting)', () => {
    expect(AUTH_MFA_CAPABILITY).toBe('auth-mfa@1');
    expect(CATALOG_CAPABILITIES).toContain('auth-mfa@1');
  });

  it('reports the hanging-wall schema of P3-2g-i', () => {
    expect(CATALOG_CAPABILITIES).toContain('structure-drop@1');
  });

  it('reports the room zones of P3-4 and the merge endpoint of P3-4d', () => {
    expect(CATALOG_CAPABILITIES).toContain('room-zones@1');
    expect(CATALOG_CAPABILITIES).toContain('home-merge@1');
  });

  it('reports the capture blocks of P3-5 5b (session pose and the block placement endpoint)', () => {
    expect(CATALOG_CAPABILITIES).toContain('capture-blocks@1');
  });

  it('reports the home furniture boxes of P3-3e-3 S2 (GET /homes/:id/contents)', () => {
    expect(CATALOG_CAPABILITIES).toContain('home-contents@1');
  });

  it('reports the rooms read of the ceiling plan (PRO-V2-11: GET /homes/:id/plan-rooms and GET /home-designs/:id/plan-rooms)', () => {
    expect(CATALOG_CAPABILITIES).toContain('home-plan-rooms@1');
  });

  it('reports the building massing of P3-8a Rev 3 (GET /buildings/:id/massing, PATCH /buildings/:id/placements, warnings on the detail)', () => {
    expect(CATALOG_CAPABILITIES).toContain('building-massing@1');
  });

  it('reports the home exterior of P3-9 S5 (`exterior` on PATCH and GET /homes/:id)', () => {
    expect(CATALOG_CAPABILITIES).toContain('home-exterior@1');
  });

  it('publishes building-exterior@1 now that the web slice S5 has landed (P3-8e), and lists it exactly when the constant is true', () => {
    expect(BUILDING_EXTERIOR_CAPABILITY_PUBLISHED).toBe(true);
    expect(CATALOG_CAPABILITIES).toContain('building-exterior@1');
    expect(CATALOG_CAPABILITIES.includes('building-exterior@1')).toBe(BUILDING_EXTERIOR_CAPABILITY_PUBLISHED);
  });

  it('reports the home design sets of P3-7 S1-S4 (published once all four landed, Rev 4)', () => {
    expect(HOME_DESIGN_CAPABILITY_PUBLISHED).toBe(true);
    expect(CATALOG_CAPABILITIES).toContain('home-design@1');
  });

  it('publishes home-design-apply@1 (P3-7 S6) now that the web dialog landed, and lists it exactly when the constant is true', () => {
    expect(HOME_DESIGN_APPLY_CAPABILITY).toBe('home-design-apply@1');
    expect(HOME_DESIGN_APPLY_CAPABILITY_PUBLISHED).toBe(true);
    expect(CATALOG_CAPABILITIES).toContain('home-design-apply@1');
    expect(CATALOG_CAPABILITIES.includes('home-design-apply@1')).toBe(HOME_DESIGN_APPLY_CAPABILITY_PUBLISHED);
  });
});
