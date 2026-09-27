import { describe, expect, it, vi } from 'vitest';

const { updateAsset, putObject } = vi.hoisted(() => ({ updateAsset: vi.fn(), putObject: vi.fn() }));
vi.mock('./db.js', () => ({ updateAsset, promoteAsset: vi.fn() }));
vi.mock('./storage.js', () => ({ putObject, getObject: vi.fn() }));

import { tryBuildMobileDerivative } from './pipeline.js';

describe('mobile derivative failure', () => {
  it('logs a warning without changing a validated asset', async () => {
    const warn = vi.fn();
    await tryBuildMobileDerivative('asset', 'product', Buffer.from('invalid GLB'), { warn } as never);
    expect(warn).toHaveBeenCalledOnce();
    expect(updateAsset).not.toHaveBeenCalled();
    expect(putObject).not.toHaveBeenCalled();
  });
});
