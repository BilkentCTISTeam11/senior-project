// @vitest-environment jsdom
/** Task 72: the QR code of a just-created share link, its PNG download, and that a dead link never keeps one. */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { click, flush, mount } from '../../buildings/testkit';
import { qrPath } from '../../components/ui/QrCode';
import { ShareDialog } from './ShareDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const URL_1 = 'https://renoda.app/share/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const server = vi.hoisted(() => ({ shares: [] as { id: string; active: boolean; createdAt: string; expiresAt: string | null; revokedAt: string | null }[] }));
vi.mock('../../api/client', () => ({
  isApiError: () => false,
  api: vi.fn(async (path: string, options?: { method?: string }) => {
    const row = { id: 's1', active: true, createdAt: '2026-12-01T00:00:00.000Z', expiresAt: null, revokedAt: null };
    if (options?.method === 'POST' && path.endsWith('/shares')) {
      server.shares = [row];
      return { id: 's1', token: 'x', url: URL_1, createdAt: row.createdAt, expiresAt: null };
    }
    if (options?.method === 'DELETE') {
      server.shares = server.shares.map((s) => ({ ...s, active: false }));
      return undefined;
    }
    return path.endsWith('/shares') ? server.shares : [];
  }),
}));

const q = (selector: string) => document.body.querySelector<HTMLElement>(selector);
const button = (text: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent === text) ?? null;
let done: () => void;
const open = async () => {
  const view = await mount([{ path: '/', element: <ShareDialog designId="d" name="Salon İşi" onClose={() => {}} /> }], '/', 'tr');
  done = view.done;
  await flush();
};

beforeEach(() => {
  server.shares = [];
});
afterEach(() => {
  done();
  vi.restoreAllMocks();
});

describe('share link QR (task 72)', () => {
  it('draws exactly the created URL, only on the link tab', async () => {
    await open();
    expect(q('[data-testid="share-qr"]')).toBeNull();
    await click(button('Bağlantı oluştur'));
    const qr = q('[data-testid="share-qr"]')!;
    expect(qr.getAttribute('data-link')).toBe(URL_1);
    expect(qr.querySelector('path')!.getAttribute('d')).toBe(qrPath(URL_1).path);
    expect((q('input[readonly]') as HTMLInputElement).value).toBe(URL_1);
    await click(q('[role="tab"][aria-controls$="invite-panel"]'));
    expect(q('[data-testid="share-qr"]')).toBeNull();
  });

  it('removes the URL and the QR when the created link is revoked', async () => {
    await open();
    await click(button('Bağlantı oluştur'));
    await click(button('Kaldır'));
    expect(q('[data-testid="share-qr"]')).toBeNull();
    expect(q('input[readonly]')).toBeNull();
  });

  it('downloads a PNG of at least 1000 px, black on white, named after the design', async () => {
    const fills: [string, number, number, number, number][] = [];
    let style = '';
    let side = 0;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
      set fillStyle(value: string) {
        style = value;
      },
      fillRect: (x: number, y: number, w: number, h: number) => fills.push([style, x, y, w, h]),
    })) as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback) {
      side = this.width;
      callback(new Blob(['png'], { type: 'image/png' }));
    });
    URL.createObjectURL = vi.fn(() => 'blob:qr');
    URL.revokeObjectURL = vi.fn();
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    await open();
    await click(button('Bağlantı oluştur'));
    await click(button('QR kodunu indir (PNG)'));
    await act(async () => {});
    const { size, path } = qrPath(URL_1);
    const scale = side / size;
    expect(side).toBeGreaterThanOrEqual(1000);
    expect(Number.isInteger(scale)).toBe(true);
    expect(fills[0]).toEqual(['#fff', 0, 0, side, side]);
    expect(fills.length - 1).toBe(path.split('M').length - 1);
    // The 4-module quiet zone stays white.
    expect(fills.slice(1).every(([color, x, y, w]) => color === '#000' && x >= 4 * scale && y >= 4 * scale && x + w <= side - 4 * scale)).toBe(true);
    expect(names).toEqual(['salon-isi-qr.png']);
  });
});
