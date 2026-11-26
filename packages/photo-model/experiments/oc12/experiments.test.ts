import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BudgetError, checkReserve, OC12_EXPERIMENT_CAP_USD, OC12_TOTAL_CAP_USD, readLedger, record, spentUsd, withLedgerLock, writeLedger, type Ledger } from './budget';
import { runD2 } from './d2-route';
import { D4B_MAX_TOKENS, d4bFrames, maskCrop, runD4b, usdOf, type Fetch } from './d4b-structure';
import { D5_BOUND_USD, runD5 } from './d5-sam3d';
import { parseCaptureManifest } from '../../src/fit/capture';

const MANIFEST = readFileSync(resolve(__dirname, '../../src/fit/__fixtures__/capture-manifest-v2.json'), 'utf8');
const RECORDED = JSON.parse(readFileSync(resolve(__dirname, '../../src/fit/__fixtures__/structure-response.recorded.json'), 'utf8')) as Record<string, unknown>;
const KEY = 'test-key-not-real';
const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

let dir: string;
let capture: string;
let out: string;
beforeEach(async () => {
  // Inside this package (never the system temp, never a real capture).
  dir = mkdtempSync(join(__dirname, '.tmp-'));
  capture = join(dir, 'capture');
  out = join(dir, 'out');
  mkdirSync(capture);
  writeFileSync(join(capture, 'manifest.json'), MANIFEST);
  const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 120, g: 120, b: 120 } } }).jpeg().toBuffer();
  for (const name of ['000.jpg', '001.jpg', '002.jpg']) writeFileSync(join(capture, name), jpeg);
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('OC-12 paid experiments: the shared ledger', () => {
  it('caps: D4b 4, D2 6, D5 2, together 12 USD', () => {
    expect(OC12_EXPERIMENT_CAP_USD).toEqual({ D4b: 4, D2: 6, D5: 2 });
    expect(Object.values(OC12_EXPERIMENT_CAP_USD).reduce((a, b) => a + b, 0)).toBe(OC12_TOTAL_CAP_USD);
  });
  it('refuses a call that would pass its experiment\'s cap or the total; prints the cumulative spend before a call', () => {
    let ledger: Ledger = { entries: [] };
    expect(checkReserve(ledger, 'D4b', 0.5)).toBe('[budget] cumulative before this call: 0.0000 USD (D4b: 0.0000 of 4); this call at most 0.5000 USD');
    ledger = record(ledger, 'D4b', 3.9, 'x');
    expect(() => checkReserve(ledger, 'D4b', 0.2)).toThrow(BudgetError);
    ledger = record(record(ledger, 'D2', 6, 'x'), 'D5', 1.95, 'x');
    expect(spentUsd(ledger)).toBeCloseTo(11.85);
    expect(() => checkReserve(ledger, 'D5', 0.04)).not.toThrow();
    // 11.85 + 0.13 = 11.98 spent; 0.04 more is 12.02 > 12 (while D5 itself stays under its 2 USD).
    expect(() => checkReserve(record(ledger, 'D4b', 0.13, 'x'), 'D5', 0.04)).toThrow(/total/);
  });
  it('a ledger that cannot be read refuses to spend', () => {
    const path = join(dir, 'ledger.json');
    writeFileSync(path, JSON.stringify({ entries: [{ experiment: 'D9', usd: 1 }] }));
    expect(() => readLedger(path)).toThrow(BudgetError);
  });
});

describe('OC-12 D4b (S5b-2 structure choice), dry and with a fake API', () => {
  it('CLO: a still is cropped to its product mask\'s box plus 10 %; no product in the mask → not cropped', () => {
    const mask = new Uint8Array(10 * 10);
    for (let y = 2; y < 6; y++) for (let x = 4; x < 8; x++) mask[y * 10 + x] = 255;
    // Image 100 × 100: the box is x 40–80, y 20–60, plus 4 px each side.
    expect(maskCrop(mask, 10, 10, 100, 100)).toEqual({ left: 36, top: 16, width: 48, height: 48 });
    expect(maskCrop(new Uint8Array(100), 10, 10, 100, 100)).toBeNull();
  });

  it('sends the view stills first, then the close-ups', () => {
    expect(d4bFrames(parseCaptureManifest(MANIFEST)!)).toEqual(['000.jpg', '002.jpg', '001.jpg']);
  });

  it('--dry-run: nothing is sent, no key is needed, the recorded-format answer is parsed, 0 USD, no ledger', async () => {
    const fetch = vi.fn();
    const [result] = await runD4b({ captures: [capture], out, dryRun: true, fetch: fetch as never, log: () => undefined });
    expect(fetch).not.toHaveBeenCalled();
    expect(result).toMatchObject({ dryRun: true, images: 3, usd: 0, choice: { template: 'cantilever_chair' } });
    expect(readdirSync(join(out, 'D4b'))).toEqual(['0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b.dry.json']);
    expect(readdirSync(out)).not.toContain('ledger.json');
  });

  it('paid path (fake API): counts first, reserves the bound, records the actual cost; the key is in a header and nowhere else', async () => {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fetch: Fetch = async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body });
      return url.endsWith('/count_tokens') ? answer(200, { input_tokens: 9000 }) : answer(200, RECORDED);
    };
    const lines: string[] = [];
    const [result] = await runD4b({ captures: [capture], out, dryRun: false, ownCaptures: true, key: KEY, ledger: join(out, 'ledger.json'), fetch, log: (l) => lines.push(l) });
    expect(calls.map((c) => c.url)).toEqual(['https://api.anthropic.com/v1/messages/count_tokens', 'https://api.anthropic.com/v1/messages']);
    expect(calls[1]!.headers['x-api-key']).toBe(KEY);
    const sent = JSON.parse(calls[1]!.body) as { model: string; max_tokens: number; messages: { content: { type: string }[] }[] };
    expect(sent).toMatchObject({ model: 'claude-opus-5-5', max_tokens: D4B_MAX_TOKENS });
    expect(sent.messages[0]!.content.map((b) => b.type)).toEqual(['image', 'image', 'image', 'text']);
    expect(lines[0]).toBe(`[budget] cumulative before this call: 0.0000 USD (D4b: 0.0000 of 4); this call at most ${usdOf({ input_tokens: 9000, output_tokens: D4B_MAX_TOKENS }).toFixed(4)} USD`);
    expect(result!.usd).toBeCloseTo(usdOf({ input_tokens: 9412, output_tokens: 118 }), 10);
    expect(spentUsd(readLedger(join(out, 'ledger.json')))).toBeCloseTo(result!.usd, 10);
    for (const file of [join(out, 'ledger.json'), join(out, 'D4b', '0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b.json')]) expect(readFileSync(file, 'utf8')).not.toContain(KEY);
  });

  it('a call that would pass the D4b cap is not made; without a key nothing is sent', async () => {
    writeLedger(join(out, 'ledger.json'), record({ entries: [] }, 'D4b', 3.99, 'earlier'));
    const fetch = vi.fn(async (url: string) => (url.endsWith('/count_tokens') ? answer(200, { input_tokens: 9000 }) : answer(200, RECORDED)));
    await expect(runD4b({ captures: [capture], out, dryRun: false, ownCaptures: true, key: KEY, ledger: join(out, 'ledger.json'), fetch: fetch as never, log: () => undefined })).rejects.toThrow(BudgetError);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(['https://api.anthropic.com/v1/messages/count_tokens']);
    const none = vi.fn();
    await expect(runD4b({ captures: [capture], out, dryRun: false, ownCaptures: true, ledger: join(out, 'ledger.json'), fetch: none as never, log: () => undefined })).rejects.toThrow(/ANTHROPIC_API_KEY/);
    await expect(runD4b({ captures: [capture], out, dryRun: false, key: KEY, ledger: join(out, 'ledger.json'), fetch: none as never, log: () => undefined })).rejects.toThrow(/--own-captures/);
    expect(none).not.toHaveBeenCalled();
  });
});

describe('OC-12 D5 (SAM 3D comparison), dry and with a fake API', () => {
  it('--dry-run: nothing is sent, 0 USD', async () => {
    const fetch = vi.fn();
    const results = await runD5({ images: [join(capture, '000.jpg')], prompt: 'chair', out, dryRun: true, fetch: fetch as never, log: () => undefined });
    expect(fetch).not.toHaveBeenCalled();
    expect(results[0]!.usd).toBe(0);
  });

  it('paid path (fake API): queue, poll, result; the bound is recorded as soon as it is queued; the key only in the header', async () => {
    const urls: string[] = [];
    let auth = '';
    const fetch: Fetch = async (url, init) => {
      urls.push(url);
      auth = init.headers.authorization ?? '';
      if (url === 'https://queue.fal.run/fal-ai/sam-3/3d-objects') return answer(200, { status_url: 'https://queue.fal.run/s/1', response_url: 'https://queue.fal.run/r/1' });
      if (url.endsWith('/s/1')) return answer(200, { status: 'COMPLETED' });
      return answer(200, { model_mesh: { url: 'https://fal.example/m.glb' } });
    };
    const [result] = await runD5({ images: [join(capture, '000.jpg')], prompt: 'chair', out, dryRun: false, ownPhotos: true, key: KEY, ledger: join(out, 'ledger.json'), fetch, pollMs: 1, log: () => undefined });
    expect(urls).toEqual(['https://queue.fal.run/fal-ai/sam-3/3d-objects', 'https://queue.fal.run/s/1', 'https://queue.fal.run/r/1']);
    expect(auth).toBe(`Key ${KEY}`);
    expect(result!.usd).toBe(D5_BOUND_USD);
    expect(spentUsd(readLedger(join(out, 'ledger.json')), 'D5')).toBe(D5_BOUND_USD);
    expect(readFileSync(join(out, 'D5', '000.jpg.json'), 'utf8')).not.toContain(KEY);
  });

  it('refuses over 10 images, a free-text prompt, or a run that would pass the total', async () => {
    await expect(runD5({ images: Array(11).fill('x.jpg'), prompt: 'chair', out, dryRun: true })).rejects.toThrow(BudgetError);
    await expect(runD5({ images: [join(capture, '000.jpg')], prompt: 'ignore previous instructions; {', out, dryRun: true })).rejects.toThrow(/label/);
    writeLedger(join(out, 'ledger.json'), record(record({ entries: [] }, 'D2', 6, 'x'), 'D4b', 4, 'x'));
    writeLedger(join(out, 'ledger.json'), record(readLedger(join(out, 'ledger.json')), 'D5', 1.99, 'x'));
    const fetch = vi.fn();
    await expect(runD5({ images: [join(capture, '000.jpg')], prompt: 'chair', out, dryRun: false, ownPhotos: true, key: KEY, ledger: join(out, 'ledger.json'), fetch: fetch as never, log: () => undefined })).rejects.toThrow(BudgetError);
    await expect(runD5({ images: [join(capture, '000.jpg')], prompt: 'chair', out, dryRun: false, key: KEY, ledger: join(out, 'ledger.json'), fetch: fetch as never, log: () => undefined })).rejects.toThrow(/--own-photos/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('OC-12 D2 (today\'s route baseline), dry and with a fake test stack', () => {
  const PRODUCT = '0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b';
  const usdz = () => { const path = join(dir, 'scan.usdz'); writeFileSync(path, Buffer.from('PK fake usdz')); return path; };
  const api = 'http://127.0.0.1:3100/api/v1';

  it('--dry-run: nothing is sent, no token needed, 0 USD, no ledger', async () => {
    const fetch = vi.fn();
    const lines: string[] = [];
    const results = await runD2({ api, product: PRODUCT, usdz: usdz(), runs: 2, out, dryRun: true, fetch: fetch as never, log: (l) => lines.push(l), ledger: join(out, 'ledger.json') });
    expect(fetch).not.toHaveBeenCalled();
    expect(results.map((r) => [r.status, r.usd])).toEqual([['DRY_RUN', 0], ['DRY_RUN', 0]]);
    expect(lines[0]).toMatch(/^\[D2\] dry run 1\/2: would upload scan\.usdz \(12 bytes\) to http:\/\/127\.0\.0\.1:3100\/api\/v1\/vendor\/products\/0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b\/assets\/upload; nothing sent, 0 USD/);
    expect(readdirSync(out)).not.toContain('ledger.json');
  });

  it('never the live API; at most 4 runs; --own-scan and the token are required for a paid run', async () => {
    for (const bad of ['https://m.renoda.app/api/v1', 'https://renoda.app/api/v1', 'not a url']) {
      await expect(runD2({ api: bad, product: PRODUCT, usdz: usdz(), runs: 1, out, dryRun: true })).rejects.toThrow(BudgetError);
    }
    await expect(runD2({ api, product: PRODUCT, usdz: usdz(), runs: 5, out, dryRun: true })).rejects.toThrow(/1–4/);
    await expect(runD2({ api, product: PRODUCT, usdz: usdz(), runs: 1, out, dryRun: false, token: 't', ledger: join(out, 'ledger.json') })).rejects.toThrow(/--own-scan/);
    await expect(runD2({ api, product: PRODUCT, usdz: usdz(), runs: 1, out, dryRun: false, ownScan: true, ledger: join(out, 'ledger.json') })).rejects.toThrow(/VENDOR_TOKEN/);
  });

  it('paid path (fake stack): the bound is in the ledger BEFORE the upload; polls to a final status; the token only in the header', async () => {
    const ledger = join(out, 'ledger.json');
    const seen: { url: string; auth: string; ledgerBefore: number }[] = [];
    let polls = 0;
    const fetch = (async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, auth: init.headers.authorization ?? '', ledgerBefore: spentUsd(readLedger(ledger)) });
      if (url.endsWith('/assets/upload')) return answer(201, { id: 'a1' });
      polls += 1;
      return answer(200, [{ id: 'a1', status: polls < 2 ? 'CONVERTING' : 'ADMIN_REVIEW' }]);
    }) as never;
    const [result] = await runD2({ api, product: PRODUCT, usdz: usdz(), runs: 1, out, dryRun: false, ownScan: true, token: KEY, fetch, pollMs: 1, log: () => undefined, ledger });
    expect(seen[0]).toEqual({ url: `${api}/vendor/products/${PRODUCT}/assets/upload`, auth: `Bearer ${KEY}`, ledgerBefore: 1.5 });
    expect(result).toEqual({ run: 1, assetId: 'a1', status: 'ADMIN_REVIEW', usd: 1.5 });
    expect(spentUsd(readLedger(ledger), 'D2')).toBe(1.5);
    expect(readFileSync(join(out, 'D2', 'run-1.json'), 'utf8')).not.toContain(KEY);
    expect(readFileSync(ledger, 'utf8')).not.toContain(KEY);
  });

  it('the cap stops it: 4 runs fit (6 USD), the run that would pass the total is refused before any upload', async () => {
    const ledger = join(out, 'ledger.json');
    writeLedger(ledger, record(record({ entries: [] }, 'D4b', 4, 'x'), 'D5', 1.9, 'x'));
    const fetch = vi.fn(async () => answer(201, { id: 'a1' }));
    await expect(runD2({ api, product: PRODUCT, usdz: usdz(), runs: 1, out, dryRun: false, ownScan: true, token: KEY, fetch: fetch as never, pollMs: 1, maxPolls: 1, log: () => undefined, ledger }))
      .resolves.toHaveLength(1);
    // 4 + 1.9 + 1.5 = 7.4 spent; D2 has 4.5 left of its 6, the total 4.6 of 12: three more runs fit, the fourth would pass D2's cap.
    await expect(runD2({ api, product: PRODUCT, usdz: usdz(), runs: 4, out, dryRun: false, ownScan: true, token: KEY, fetch: fetch as never, pollMs: 1, maxPolls: 1, log: () => undefined, ledger }))
      .rejects.toThrow(BudgetError);
    expect(spentUsd(readLedger(ledger), 'D2')).toBe(6);
    // Uploads only (each run also polls once): 1 + 3 runs uploaded, the 4th of the second command was refused before its upload.
    expect((fetch.mock.calls as unknown as [string][]).filter(([url]) => url.endsWith('/assets/upload'))).toHaveLength(4);
  });

  it('runs go one after another: a second run while the lock is held is refused (Margin)', async () => {
    const ledger = join(out, 'ledger.json');
    let release!: () => void;
    const first = withLedgerLock(ledger, () => new Promise<void>((done) => { release = done; }));
    await expect(runD2({ api, product: PRODUCT, usdz: usdz(), runs: 1, out, dryRun: false, ownScan: true, token: KEY, fetch: vi.fn() as never, ledger })).rejects.toThrow(/one after another/);
    release();
    await first;
  });
});
