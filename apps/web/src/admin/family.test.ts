import { describe, expect, it } from 'vitest';
import {
  type AdminFamilyMember,
  ADMIN_FAMILY_AXES,
  axisAllowsColour,
  checkDraft,
  cleanLabel,
  draftOf,
  labelProblem,
  nameDiverges,
  sameLabel,
  normaliseHex,
} from './family';

const member = (over: Partial<AdminFamilyMember> = {}): AdminFamilyMember => ({
  id: 'p1',
  slug: 'koltuk-gri',
  name: 'Koltuk, Gri',
  label: 'Gri',
  axis: 'COLOUR',
  colourHex: '#8e8e8e',
  isDefault: false,
  sortOrder: 1,
  status: 'ACTIVE',
  takenDown: false,
  visible: true,
  thumbnailUrl: null,
  ...over,
});

describe('label rules (mirror of the server)', () => {
  it.each([
    ['', 'required'],
    ['   ', 'required'],
    ['a'.repeat(41), 'length'],
    ['Gri\nBej', 'characters'],
    ['Gri​Bej', 'characters'],
    ['Gri Bej', 'characters'],
    ['Gri\tBej', 'characters'],
  ] as const)('%j is refused as %s', (label, problem) => {
    expect(labelProblem(label)).toBe(problem);
  });

  it('accepts 1..40 code points, trims spaces and counts code points not UTF-16 units', () => {
    expect(labelProblem('  Gri ')).toBeNull();
    expect(labelProblem('a'.repeat(40))).toBeNull();
    expect(labelProblem('😀'.repeat(40))).toBeNull();
    expect(labelProblem('😀'.repeat(41))).toBe('length');
    expect(cleanLabel('  Gri ')).toBe('Gri');
    expect(cleanLabel('Café')).toBe('Café');
  });
});

describe('colour', () => {
  it('normalises to lowercase #rrggbb and refuses everything else', () => {
    expect(normaliseHex('#ABC123')).toBe('#abc123');
    expect(normaliseHex('abc123')).toBe('#abc123');
    expect(normaliseHex(' #aBc123 ')).toBe('#abc123');
    for (const bad of ['', '#fff', 'red', '#12345g', '#1234567']) expect(normaliseHex(bad), bad).toBeNull();
  });

  it('only the axes with a colour flag carry a swatch', () => {
    expect(ADMIN_FAMILY_AXES.filter(axisAllowsColour)).toEqual(['COLOUR', 'COLOUR_MATERIAL', 'COLOUR_SIZE', 'COLOUR_MATERIAL_SIZE']);
    expect(ADMIN_FAMILY_AXES).not.toContain('MOUNT');
    expect(ADMIN_FAMILY_AXES).toHaveLength(8);
  });
});

describe('name and label divergence', () => {
  it('flags a creation-time "Anchor, Label" name whose tail is not the label (case-insensitive, Turkish)', () => {
    expect(nameDiverges('Koltuk, Gri', 'Gri')).toBe(false);
    expect(nameDiverges('Koltuk, GRİ', 'gri')).toBe(false);
    expect(nameDiverges('Koltuk, Gri', 'Koyu Gri')).toBe(true);
    expect(nameDiverges('Üç Kişilik Koltuk, Gri', 'Antrasit')).toBe(true);
  });
  it('treats the Turkish and the default case fold alike (KOYU GRI = Koyu Gri = KOYU GRİ)', () => {
    expect(nameDiverges('Koltuk, Koyu Gri', 'KOYU GRI')).toBe(false);
    expect(nameDiverges('Koltuk, Koyu Gri', 'KOYU GRİ')).toBe(false);
    expect(sameLabel('SILVER', 'Silver')).toBe(true);
    expect(sameLabel('Gri', 'Bej')).toBe(false);
  });
  it('does not flag an anchor name without a ", " tail', () => {
    expect(nameDiverges('Mercan İkili Kanepe', 'Gri')).toBe(false);
  });
});

describe('checkDraft', () => {
  it('an untouched draft has no patch', () => {
    const m = member();
    expect(checkDraft(m, draftOf(m))).toMatchObject({ valid: true, changed: false, patch: null });
  });

  it('sends only the changed fields, cleaned', () => {
    const m = member();
    const result = checkDraft(m, { ...draftOf(m), label: '  Koyu Gri ', colour: '#8E8E8F', sortOrder: '4' });
    expect(result.patch).toEqual({ label: 'Koyu Gri', colourHex: '#8e8e8f', sortOrder: 4 });
  });

  it('clearing the colour sends null; an axis without colour drops it and says so', () => {
    const m = member();
    expect(checkDraft(m, { ...draftOf(m), colour: '' }).patch).toEqual({ colourHex: null });
    const size = checkDraft(m, { ...draftOf(m), axis: 'SIZE' });
    expect(size.patch).toEqual({ axis: 'SIZE', colourHex: null });
    expect(size.dropsColour).toBe(true);
    const sizeNoColour = member({ axis: 'SIZE', colourHex: null });
    expect(checkDraft(sizeNoColour, draftOf(sizeNoColour)).dropsColour).toBe(false);
  });

  it('can switch the default on but never asks to switch it off', () => {
    const m = member();
    expect(checkDraft(m, { ...draftOf(m), isDefault: true }).patch).toEqual({ isDefault: true });
    const d = member({ isDefault: true });
    expect(checkDraft(d, { ...draftOf(d), isDefault: false }).changed).toBe(false);
  });

  it('reports the first problem of each field and sends nothing while invalid', () => {
    const m = member();
    const bad = checkDraft(m, { ...draftOf(m), label: '', colour: 'red', sortOrder: '-1' });
    expect(bad).toMatchObject({ label: 'required', colour: 'format', sortOrder: 'range', valid: false, patch: null });
    expect(checkDraft(m, { ...draftOf(m), sortOrder: '1.5' }).sortOrder).toBe('range');
    expect(checkDraft(m, { ...draftOf(m), sortOrder: '1001' }).sortOrder).toBe('range');
    expect(checkDraft(m, { ...draftOf(m), sortOrder: '' }).sortOrder).toBe('range');
  });

  it('an invalid colour text is ignored when the axis carries no colour', () => {
    const m = member({ axis: 'SIZE', colourHex: null });
    expect(checkDraft(m, { ...draftOf(m), colour: 'red' }).valid).toBe(true);
  });
});
