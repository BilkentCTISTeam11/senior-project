// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliverImage } from './image';

/**
 * LV-8i: `deliverImage` gained `{ download: true }` (the render view's "Kaydet"). Without it nothing changes: a browser that can share files
 * shares; with it the share sheet is skipped and a file is downloaded. (The host message path is not touched.)
 */
const blob = new Blob(['png'], { type: 'image/png' });
const share = vi.fn(async () => {});
const canShare = vi.fn(() => true);
let clicked: HTMLAnchorElement[] = [];

beforeEach(() => {
  clicked = [];
  Object.assign(navigator, { share, canShare });
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this);
  });
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  share.mockClear();
  canShare.mockClear();
});

describe('deliverImage', () => {
  it('shares the file when the browser can (unchanged default)', async () => {
    await deliverImage(blob, 'Salon');
    expect(share).toHaveBeenCalledTimes(1);
    expect(clicked).toHaveLength(0);
  });

  it('with download: true it skips the share sheet and saves a named PNG', async () => {
    await deliverImage(blob, 'Salon render', { download: true });
    expect(share).not.toHaveBeenCalled();
    expect(clicked).toHaveLength(1);
    expect(clicked[0]!.download).toMatch(/^salon-render-\d{4}-\d{2}-\d{2}\.png$/);
    expect(URL.createObjectURL).toHaveBeenCalledWith(blob);
  });

  it('falls back to the download when the browser cannot share files, with or without the option', async () => {
    canShare.mockReturnValue(false);
    await deliverImage(blob, 'Salon');
    expect(clicked).toHaveLength(1);
  });

  it('a JPEG (a picture of a batch render) gets a .jpg name, and its own type when it is shared', async () => {
    const jpeg = new Blob(['jpeg'], { type: 'image/jpeg' });
    await deliverImage(jpeg, 'Salon Pencere', { download: true });
    expect(clicked[0]!.download).toMatch(/^salon-pencere-\d{4}-\d{2}-\d{2}\.jpg$/);
    canShare.mockReturnValue(true);
    await deliverImage(jpeg, 'Salon');
    expect((share.mock.calls as unknown as [{ files: File[] }][])[0]![0].files[0]!.type).toBe('image/jpeg');
  });
});
