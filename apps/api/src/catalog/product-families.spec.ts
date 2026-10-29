import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FAMILY_AXES,
  FAMILY_CONSTRAINTS,
  FAMILY_LABEL_PROBLEMS,
  FAMILY_TRIGGER_MESSAGES,
  familyConstraintViolation,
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

describe('family trigger refusals (CV2-05v-2c)', () => {
  const messages = Object.entries(FAMILY_TRIGGER_MESSAGES);

  it('lists exactly the five trigger-raised constraints, each with its migration message', () => {
    expect(Object.keys(FAMILY_TRIGGER_MESSAGES).sort()).toEqual(
      [FAMILY_CONSTRAINTS.objectOnly, FAMILY_CONSTRAINTS.notBundle, FAMILY_CONSTRAINTS.vendorMatch, FAMILY_CONSTRAINTS.productVendorImmutable, FAMILY_CONSTRAINTS.familyVendorImmutable].sort(),
    );
    const sql = readFileSync(resolve(__dirname, '../../prisma/migrations/20261029110000_product_families/migration.sql'), 'utf8');
    for (const [constraint, message] of messages) {
      expect(sql, constraint).toContain(`RAISE EXCEPTION '${message}'`);
      expect(sql, constraint).toContain(`CONSTRAINT = '${constraint}'`);
    }
  });

  it('identifies a native pg error by its constraint name and by its message', () => {
    for (const [constraint, message] of messages) {
      expect(familyConstraintViolation({ code: '23514', constraint, message: 'whatever' })).toBe(constraint);
      expect(familyConstraintViolation(Object.assign(new Error(message), { code: '23514' }))).toBe(constraint);
    }
  });

  it('identifies the Prisma-wrapped shapes: a raw failed COMMIT and a known-request error with the adapter cause', () => {
    for (const [constraint, message] of messages) {
      const cause = { originalCode: '23514', originalMessage: message, kind: 'postgres', code: '23514', severity: 'ERROR', message };
      const commit = Object.assign(new Error(message), { name: 'DriverAdapterError', cause });
      expect(familyConstraintViolation(commit), constraint).toBe(constraint);
      const known = Object.assign(new Error('Invalid `prisma.product.update()` invocation'), {
        code: 'P2039',
        meta: { modelName: 'Product', driverAdapterError: { name: 'DriverAdapterError', cause } },
      });
      expect(familyConstraintViolation(known), constraint).toBe(constraint);
    }
  });

  it('leaves everything else alone: unnamed 23514, other SQLSTATE with a family message, other constraints, non-errors', () => {
    const message = FAMILY_TRIGGER_MESSAGES[FAMILY_CONSTRAINTS.notBundle];
    expect(familyConstraintViolation({ code: '23514', message: 'new row violates check constraint "products_price_positive"', constraint: 'products_price_positive' })).toBeNull();
    expect(familyConstraintViolation({ code: '23514', message: 'Product vendor cannot be changed!' })).toBeNull();
    expect(familyConstraintViolation({ code: '23505', constraint: FAMILY_CONSTRAINTS.notBundle, message })).toBeNull();
    expect(familyConstraintViolation({ code: '40001', message })).toBeNull();
    expect(familyConstraintViolation({ code: '23514', constraint: FAMILY_CONSTRAINTS.labelValid, message: 'label' })).toBeNull();
    expect(familyConstraintViolation({ code: '23514', constraint: 'toString', message: 'x' })).toBeNull();
    for (const value of [null, undefined, 'x', 42, new Error(message), {}]) expect(familyConstraintViolation(value)).toBeNull();
  });

  it('survives a cyclic cause chain', () => {
    const a: Record<string, unknown> = { code: 'P2039' };
    a.cause = { cause: a };
    expect(familyConstraintViolation(a)).toBeNull();
  });
});
