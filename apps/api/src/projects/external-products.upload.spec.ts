import { type ExecutionContext, HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ProductPhotoUpload } from './external-products.controller';

/** What the uploads of one picture have in common is tested over real connections in project-renders.upload.spec.ts. */
const PROJECT = '0a8f3f0e-6a0b-4c1d-8e2f-0000000000aa';
const PRODUCT = '0a8f3f0e-6a0b-4c1d-8e2f-0000000000bb';

describe('ProductPhotoUpload', () => {
  const run = (upload: ProductPhotoUpload, params: Record<string, string>) => {
    // A connection that has closed: nothing after the rights and the place is of interest here.
    const context = { switchToHttp: () => ({ getRequest: () => ({ user: { id: 'u' }, params }), getResponse: () => ({ destroyed: true }) }) } as unknown as ExecutionContext;
    return upload.intercept(context, { handle: vi.fn() }).then(
      () => null,
      (e: unknown) => (e instanceof HttpException ? [e.getStatus(), (e.getResponse() as { code?: string }).code] : e),
    );
  };

  it('asks for the rights to this product of this project', async () => {
    const assertMaySetPhoto = vi.fn(async () => undefined);
    expect(await run(new ProductPhotoUpload({ assertMaySetPhoto } as never), { id: PROJECT, productId: PRODUCT })).toEqual([400, 'UPLOAD_ABORTED']);
    expect(assertMaySetPhoto.mock.calls).toEqual([['u', PROJECT, PRODUCT]]);
  });

  it('an id that is no UUID never reaches the database', async () => {
    const assertMaySetPhoto = vi.fn(async () => undefined);
    const upload = new ProductPhotoUpload({ assertMaySetPhoto } as never);
    for (const params of [{ id: PROJECT, productId: 'x' }, { id: 'x', productId: PRODUCT }]) expect(await run(upload, params)).toEqual([400, undefined]);
    expect(assertMaySetPhoto).not.toHaveBeenCalled();
  });
});
