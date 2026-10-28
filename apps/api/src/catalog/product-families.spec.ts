import { describe, expect, it } from 'vitest';
import {
  FAMILY_AXES,
  FAMILY_CONSTRAINTS,
  FAMILY_LABEL_PROBLEMS,
  FAMILY_LABEL_MAX_LENGTH,
  familyLabelProblem,
  hasFamilyLabelForbiddenCharacters,
  normalizeFamilyLabel,
  isAcceptableFamilyLabel,
  familyAxisAllowsColour,
  familyMemberProblem,
  isValidFamilyColourHex,
  isValidFamilyLabel,
} from './product-families';

describe('product family value rules (mirror the database CHECKs)', () => {
  it('accepts labels of 1..40 code points and refuses blank, padded and oversized ones', () => {
    expect(isValidFamilyLabel('Lacivert')).toBe(true);
    expect(isValidFamilyLabel('40 × 60 cm')).toBe(true);
    expect(isValidFamilyLabel('x'.repeat(FAMILY_LABEL_MAX_LENGTH))).toBe(true);
    expect(isValidFamilyLabel('ş'.repeat(FAMILY_LABEL_MAX_LENGTH))).toBe(true);
    expect(isValidFamilyLabel('x'.repeat(FAMILY_LABEL_MAX_LENGTH + 1))).toBe(false);
    expect(isValidFamilyLabel('')).toBe(false);
    expect(isValidFamilyLabel('   ')).toBe(false);
    expect(isValidFamilyLabel(' Gri')).toBe(false);
    expect(isValidFamilyLabel('Gri ')).toBe(false);
  });

  it('accepts only lowercase #rrggbb', () => {
    expect(isValidFamilyColourHex('#1a2b3c')).toBe(true);
    for (const bad of ['#1A2B3C', '1a2b3c', '#abc', '#1a2b3cff', '#gggggg', '']) expect(isValidFamilyColourHex(bad)).toBe(false);
  });

  it('allows a swatch colour only on colour-bearing axes', () => {
    expect(FAMILY_AXES.filter(familyAxisAllowsColour)).toEqual(['COLOUR', 'COLOUR_SIZE']);
  });

  it('reports the constraint a member row would violate', () => {
    const ok = { label: 'Gri', axis: 'COLOUR', colourHex: '#808080', isDefault: false } as const;
    expect(familyMemberProblem(ok)).toBeNull();
    expect(familyMemberProblem({ ...ok, colourHex: null, axis: 'SIZE' })).toBeNull();
    expect(familyMemberProblem({ ...ok, label: '' })).toBe(FAMILY_CONSTRAINTS.labelValid);
    expect(familyMemberProblem({ ...ok, colourHex: '#FFF' })).toBe(FAMILY_CONSTRAINTS.colourHexValid);
    expect(familyMemberProblem({ ...ok, axis: 'SIZE' })).toBe(FAMILY_CONSTRAINTS.colourAxis);
    expect(familyMemberProblem({ ...ok, axis: 'OTHER' })).toBe(FAMILY_CONSTRAINTS.colourAxis);
  });

  it('rejects control, format, separator and non-ASCII space characters and non-NFC text at the application layer', () => {
    const bad = ['\n', 'Gri\n', 'a\tb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 'a\u2028b', 'a\u2029b', 'a\rb', '\u200b', 'Gri\u200b', 'a\u200db', 'a\u202eb',
      'a\u2066b', '\ufeffGri', 'a\u00adb', 'a\u00a0b', '\u00a0', 'Gri\u3000', 'a\u2003b', 'a\u202fb'];
    for (const value of bad) {
      expect(hasFamilyLabelForbiddenCharacters(value), JSON.stringify(value)).toBe(true);
      expect(isAcceptableFamilyLabel(value), JSON.stringify(value)).toBe(false);
      expect(familyLabelProblem(value)).toBe(FAMILY_LABEL_PROBLEMS.forbiddenCharacters);
    }
    for (const good of ['Lacivert', '40 × 60 cm', 'Şeftali', '87 inç', 'a b', 'Açık gri']) {
      expect(hasFamilyLabelForbiddenCharacters(good)).toBe(false);
      expect(isAcceptableFamilyLabel(good)).toBe(true);
    }
    // '\n' passes the length/trim rule, which is why the stricter rule exists.
    expect(isValidFamilyLabel('\n')).toBe(true);
    expect(familyMemberProblem({ label: 'a\nb', axis: 'OTHER', colourHex: null, isDefault: false })).toBe(FAMILY_CONSTRAINTS.labelValid);
  });

  it('requires NFC and offers a normaliser', () => {
    const decomposed = 'Şeftali'.normalize('NFD');
    expect(decomposed).not.toBe('Şeftali');
    expect(familyLabelProblem(decomposed)).toBe(FAMILY_LABEL_PROBLEMS.notNfc);
    expect(isAcceptableFamilyLabel(decomposed)).toBe(false);
    expect(normalizeFamilyLabel(decomposed)).toBe('Şeftali');
    expect(isAcceptableFamilyLabel(normalizeFamilyLabel(decomposed))).toBe(true);
  });
});
