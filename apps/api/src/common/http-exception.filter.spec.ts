import { type ArgumentsHost, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { FAMILY_TRIGGER_MESSAGES } from '../catalog/product-families';
import { HttpExceptionFilter } from './http-exception.filter';

function run(exception: unknown) {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const host = { switchToHttp: () => ({ getResponse: () => ({ status }) }) } as unknown as ArgumentsHost;
  new HttpExceptionFilter().catch(exception, host);
  return { status: status.mock.calls[0]?.[0] as number, body: json.mock.calls[0]?.[0] as Record<string, unknown> };
}

const adapterError = (message: string, code = '23514') =>
  Object.assign(new Error(message), { name: 'DriverAdapterError', cause: { originalCode: code, originalMessage: message, kind: 'postgres', code, severity: 'ERROR', message } });

describe('HttpExceptionFilter (CV2-05v-2c family mapping)', () => {
  it('maps the not-bundle trigger to 409 FAMILY_MEMBER_NOT_BUNDLE', () => {
    const { status, body } = run(adapterError(FAMILY_TRIGGER_MESSAGES.product_family_members_not_bundle));
    expect(status).toBe(409);
    expect(body).toEqual({ statusCode: 409, code: 'FAMILY_MEMBER_NOT_BUNDLE', message: expect.any(String) });
  });

  it('maps the other four family triggers to 409 FAMILY_CONSTRAINT without SQL, table or constraint text', () => {
    for (const constraint of ['product_family_members_object_only', 'product_family_members_vendor_match', 'products_vendor_immutable', 'product_families_vendor_immutable'] as const) {
      const { status, body } = run(adapterError(FAMILY_TRIGGER_MESSAGES[constraint]));
      expect(status, constraint).toBe(409);
      expect(body.code).toBe('FAMILY_CONSTRAINT');
      expect(String(body.message)).not.toMatch(/[a-z]+_[a-z]+|23514|SQL|trigger|relation/i);
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'statusCode']);
    }
  });

  it('leaves an unnamed 23514, another SQLSTATE and unknown errors as an opaque 500', () => {
    for (const error of [adapterError('new row for relation "products" violates check constraint "products_price_positive"'), adapterError(FAMILY_TRIGGER_MESSAGES.product_family_members_not_bundle, '23505'), new Error('boom')]) {
      const { status, body } = run(error);
      expect(status).toBe(500);
      expect(body).toEqual({ statusCode: 500, code: 'INTERNAL_ERROR', message: 'Something went wrong on our side. Please try again.' });
    }
  });

  it('keeps HttpException handling unchanged', () => {
    expect(run(new ConflictException({ code: 'FAMILY_MEMBER_NOT_BUNDLE', message: 'm' }))).toEqual({ status: 409, body: { statusCode: 409, code: 'FAMILY_MEMBER_NOT_BUNDLE', message: 'm' } });
    expect(run(new NotFoundException('x')).body).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
  });
});

describe('HttpExceptionFilter (P3-2a body size)', () => {
  it('maps body-parser’s entity.too.large to 413 PAYLOAD_TOO_LARGE; a look-alike without the status stays 500', () => {
    const tooLarge = Object.assign(new Error('request entity too large'), { type: 'entity.too.large', status: 413, statusCode: 413, expose: true });
    expect(run(tooLarge)).toEqual({ status: 413, body: { statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' } });
    expect(run(Object.assign(new Error('x'), { type: 'entity.too.large' })).status).toBe(500);
  });
});
