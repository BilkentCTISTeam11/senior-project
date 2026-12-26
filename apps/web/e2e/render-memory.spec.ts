import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** PRO-V1-7b section 7: does memory grow from one render session to the next? See playwright.render-memory.config.ts. */
const RUNS = Number(process.env.RENDER_MEMORY_RUNS ?? 12);
const SIZE = process.env.RENDER_MEMORY_SIZE ?? 'shot';
const out = process.env.RENDER_MEMORY_OUT;
/** The driver keeps about 16 MB of every session at 2400x1500: accepted (spec section 7), so it has a limit of its own. The largest frame may need twice this. */
const DRIVER_MB_PER_SESSION = 25;

interface Result {
  outcome: { status: string; reason?: string; denoised?: boolean; samples?: number; denoiseError?: string };
  width: number; height: number; wallSeconds: number; jpegBytes: number; mean: number;
}
interface Harness {
  renderOnce(index: number, size: string): Promise<Result>;
  samples(): number;
  frames(): number;
  loopPaused(): boolean;
  picture(index: number): Promise<number[]>;
}
type HarnessWindow = { __renderHarness: Harness };

const mb = (kb: number) => Math.round(kb / 1024);
/** Resident memory of a process in MB, from the kernel (Linux). */
const rss = (pid: number) => mb(Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0));
/** Memory the NVIDIA driver reports for the whole card, in MB; null without the tool. */
function driver(): number | null {
  try {
    return Number(execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).trim());
  } catch {
    return null;
  }
}

test('memory after many render sessions, and a clean session after a lost device', async ({ page, browser }) => {
  if (out) mkdirSync(out, { recursive: true });
  await page.goto('/dev/render-harness?triangles=1000000');
  await expect.poll(() => page.evaluate(() => (window as unknown as HarnessWindow).__renderHarness?.frames() ?? 0), { timeout: 60_000 }).toBeGreaterThan(5);
  const adapter = await page.evaluate(async () => {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<{ info?: { vendor?: string; architecture?: string } } | null> } }).gpu;
    const found = await gpu?.requestAdapter().catch(() => null);
    return found ? `${found.info?.vendor ?? ''} ${found.info?.architecture ?? ''}`.trim() || 'unnamed' : null;
  });
  test.skip(!adapter, 'no WebGPU adapter on this machine');

  const root = await browser.newBrowserCDPSession();
  const cdp = await page.context().newCDPSession(page);
  const rows: Record<string, unknown>[] = [];
  const measure = async (label: string, result?: Result) => {
    await cdp.send('HeapProfiler.collectGarbage');
    await page.waitForTimeout(3000);
    const { processInfo } = await root.send('SystemInfo.getProcessInfo');
    const of = (type: string) => processInfo.filter((p) => p.type === type).map((p) => rss(p.id));
    const { usedSize } = await cdp.send('Runtime.getHeapUsage');
    const row = {
      label, status: result?.outcome.status, reason: result?.outcome.reason, denoised: result?.outcome.denoised, samples: result?.outcome.samples && Math.round(result.outcome.samples),
      wallSeconds: result && Math.round(result.wallSeconds), jpegKB: result && Math.round(result.jpegBytes / 1024), mean: result && Math.round(result.mean),
      heapMB: Math.round(usedSize / 1048576), rendererMB: Math.max(...of('renderer')), gpuProcessMB: Math.max(...of('GPU')), driverMB: driver(),
    };
    rows.push(row);
    console.log(`[render-memory] ${JSON.stringify(row)}`);
    if (out) writeFileSync(join(out, 'rows.json'), JSON.stringify({ adapter, size: SIZE, rows }, null, 2));
    return row;
  };
  const once = (index: number) => page.evaluate(([i, size]) => (window as unknown as HarnessWindow).__renderHarness.renderOnce(i, size), [index, SIZE] as const);

  await measure('before');
  const after: Awaited<ReturnType<typeof measure>>[] = [];
  for (let i = 0; i < RUNS; i++) {
    const result = await once(i);
    after.push(await measure(`session ${i + 1}`, result));
    expect(result.outcome).toMatchObject({ status: 'done', denoised: true });
    expect(result.mean).toBeGreaterThan(5);
    if (out && i < 4) writeFileSync(join(out, `pose-${i + 1}.jpg`), Buffer.from(await page.evaluate((n) => (window as unknown as HarnessWindow).__renderHarness.picture(n), i)));
  }

  // A real device loss: the browser's GPU process dies while samples are being taken.
  const lost = once(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as HarnessWindow).__renderHarness.samples()), { timeout: 60_000, intervals: [250] }).toBeGreaterThan(2);
  await page.waitForTimeout(2000);
  await root.send('Browser.crashGpuProcess').catch(() => undefined);
  const failed = await lost;
  await measure('device lost', failed);
  expect(failed.outcome.status).toBe('failed');
  expect(await page.evaluate(() => (window as unknown as HarnessWindow).__renderHarness.loopPaused())).toBe(false);
  const clean = await once(1);
  await measure('after the loss', clean);
  expect(clean.outcome).toMatchObject({ status: 'done', denoised: true });

  // Steady: the last session leaves no more than the second did, plus 10 %.
  const [second, last] = [after[1]!, after.at(-1)!];
  for (const key of ['heapMB', 'rendererMB', 'gpuProcessMB'] as const) expect.soft(last[key], key).toBeLessThanOrEqual(second[key] * 1.1);
  // The driver's memory has a limit of its own: it grows by 16 MB per session at 2400x1500 (6 MB at 1280x800), an accepted known limit of
  // unknown cause (spec section 7). 20 MB leaves some room for other programs on the card and still catches the 32 MB of the time before the fix.
  if (second.driverMB !== null) expect.soft(last.driverMB!, 'driverMB').toBeLessThanOrEqual(second.driverMB + DRIVER_MB_PER_SESSION * (after.length - 2));
});
