import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import { assetReasonText } from './assetReason';
import { toErrorText } from './errorText';

const dict: Record<string, string> = {
  'common.error': 'Bir şeyler ters gitti.',
  'vendorPlan.errors.PLAN_UNKNOWN': 'Plan yok (ekran).',
  'apiErrors.SKU_TAKEN': 'Bu SKU kullanılıyor.',
  'apiErrors.NOT_FOUND': 'Bulunamadı.',
  'apiErrors.FORBIDDEN': 'Yetkin yok.',
  'apiErrors.CONFLICT': 'Değişti.',
  'editor.alternatives.errors.NETWORK': 'Sunucuya bağlanılamadı.',
  'assetIssues.TRIANGLES_OVER_BUDGET': '{{count}} üçgen; sınır {{limit}}.',
  'assetIssues.SCALE_MISMATCH': 'Model {{model}} m, ilan {{listing}} m.',
  'assetIssues.SCALE_UNITS_HINT': 'Birim hatası olabilir.',
  'assetIssues.UNKNOWN': 'Model doğrulamadan geçemedi.',
};
const t = (key: string, options?: Record<string, unknown>) => {
  const text = dict[key] ?? (options?.defaultValue as string | undefined) ?? key;
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ''));
};
const apiError = (statusCode: number, code: string) =>
  new ApiError({ statusCode, code, message: 'English server message' });

describe('toErrorText', () => {
  it('says that the server cannot be reached when the session could not be renewed (GENEL-22)', () => {
    expect(toErrorText(t, apiError(503, 'SERVER_UNREACHABLE'), 'mfa')).toBe('Sunucuya bağlanılamadı.');
  });

  it('prefers the screen text, then the shared text, and never shows the server message', () => {
    expect(toErrorText(t, apiError(404, 'PLAN_UNKNOWN'), 'vendorPlan')).toBe('Plan yok (ekran).');
    expect(toErrorText(t, apiError(409, 'SKU_TAKEN'), 'vendorProducts')).toBe('Bu SKU kullanılıyor.');
    expect(toErrorText(t, apiError(404, 'SOMETHING_NEW'))).toBe('Bulunamadı.');
    expect(toErrorText(t, apiError(403, 'SOMETHING_NEW'))).toBe('Yetkin yok.');
    expect(toErrorText(t, apiError(500, 'SOMETHING_NEW'))).toBe('Bir şeyler ters gitti.');
    expect(toErrorText(t, new Error('network'))).toBe('Bir şeyler ters gitti.');
  });

  it('reads the first detail rule before the code (CV3-04c review 2: POLYGON_TOO_LARGE)', () => {
    const local = (key: string, options?: Record<string, unknown>) =>
      ({ 'apiErrors.POLYGON_INVALID': 'Oda şekli geçersiz.', 'apiErrors.POLYGON_TOO_LARGE': 'Oda en fazla 1000 m olabilir.' })[key] ?? t(key, options);
    const error = (details: unknown) => new ApiError({ statusCode: 400, code: 'POLYGON_INVALID', message: 'x', details });
    expect(toErrorText(local, error([{ code: 'POLYGON_TOO_LARGE', message: 'x' }]))).toBe('Oda en fazla 1000 m olabilir.');
    expect(toErrorText(local, error([{ code: 'SELF_INTERSECTING', message: 'x' }]))).toBe('Oda şekli geçersiz.');
    expect(toErrorText(local, error(undefined))).toBe('Oda şekli geçersiz.');
  });

  it('extracts field-specific validation messages from VALIDATION_FAILED details (B8)', () => {
    // scope with field translations
    const dictWithFields: Record<string, string> = {
      ...dict,
      'projects.fields.clientId': 'Müşteri',
      'projects.fields.endDate': 'Bitiş Tarihi',
    };
    const tLocal = (key: string, options?: Record<string, unknown>) => {
      const text = dictWithFields[key] ?? (options?.defaultValue as string | undefined) ?? key;
      return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ''));
    };
    const validationError = (details: string[]) =>
      new ApiError({ statusCode: 400, code: 'VALIDATION_FAILED', message: 'validation failed', details });

    // "field: message" format → field label + ": " + message
    expect(toErrorText(tLocal, validationError(['clientId: cannot be empty']), 'projects')).toBe('Müşteri: cannot be empty');

    // "field must be..." format → field label + " " + rest
    expect(toErrorText(tLocal, validationError(['endDate must be in the future']), 'projects')).toBe('Bitiş Tarihi must be in the future');

    // multiple errors → joined with "; "
    expect(toErrorText(tLocal, validationError(['clientId: cannot be empty', 'endDate must be a valid date']), 'projects'))
      .toBe('Müşteri: cannot be empty; Bitiş Tarihi must be a valid date');

    // unknown field falls back to raw field name
    expect(toErrorText(tLocal, validationError(['unknownField: some error']), 'projects')).toBe('unknownField: some error');

    // no scope → raw field name
    expect(toErrorText(tLocal, validationError(['email: invalid format']))).toBe('email: invalid format');
  });
});

describe('assetReasonText', () => {
  it('turns the worker checks into sentences and keeps an admin note as written', () => {
    const reason = JSON.stringify({
      issues: [
        { code: 'TRIANGLES_OVER_BUDGET', params: { count: 100000, limit: 50000 } },
        { code: 'SCALE_MISMATCH', params: { model: '0.82 × 0.88 × 0.88', listing: '2.20 × 0.95 × 0.85', units: 1 } },
        { code: 'NEW_CHECK', params: {} },
      ],
      text: 'English',
    });
    const text = assetReasonText(t, reason);
    expect(text).toContain('üçgen; sınır');
    expect(text).toContain('Model 0.82 × 0.88 × 0.88 m, ilan 2.20 × 0.95 × 0.85 m. Birim hatası olabilir.');
    expect(text).toContain('Model doğrulamadan geçemedi.');
    expect(text).not.toContain('English');
    expect(assetReasonText(t, 'Dokular eksik, yeniden yükleyin.')).toBe('Dokular eksik, yeniden yükleyin.');
    expect(assetReasonText(t, null)).toBe('');
  });
});
