// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deliverImage } from '../share/image';
import { defaultServices } from './RenderView';

vi.mock('../share/image', () => ({
  deliverImage: vi.fn(async () => {}),
  captureImage: vi.fn(async () => new Blob(['png'], { type: 'image/png' })),
}));

/** LV-8i-1d: the real services' save / share map onto the editor's existing share-image path (download for Kaydet, the share sheet for Paylaş). */
describe('default render services: save and share', () => {
  const blob = new Blob(['png'], { type: 'image/png' });
  beforeEach(() => vi.mocked(deliverImage).mockClear());

  it('Kaydet downloads (no share sheet)', async () => {
    await defaultServices.deliver(blob, 'Salon render', 'save');
    expect(deliverImage).toHaveBeenCalledWith(blob, 'Salon render', { download: true });
  });

  it('Paylaş uses the share path as it is', async () => {
    await defaultServices.deliver(blob, 'Salon render', 'share');
    expect(deliverImage).toHaveBeenCalledWith(blob, 'Salon render', {});
  });
});
