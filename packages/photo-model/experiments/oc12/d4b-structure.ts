/**
 * OC-12 D4b (paid, approved by the owner 2026-11-26): Claude chooses the template and the materials (S5b-2) for each
 * guided capture of D3. One command for all captures:
 *
 *   ANTHROPIC_API_KEY=… pnpm --filter @keyif/photo-model exec tsx experiments/oc12/d4b-structure.ts \
 *     --captures <dir>[,<dir>…] [--out <repo>/oc12-experiments-out] [--dry-run]
 *
 * A capture folder is the phone's: `manifest.json` and the `NNN.jpg` stills. Sent: up to 6 view stills and 4 close-ups,
 * each resized to 1568 px on the long side; nothing else (no depth, no poses, no world map). The key is read from the
 * environment only and never printed or written. Before each call the input is counted (free) and an upper bound is
 * reserved in the shared ledger (`budget.ts`: D4b ≤ 4 USD, all experiments ≤ 12 USD); a call that would pass it is not
 * made. Output: `<out>/D4b/<captureId>.json` (the choice, the raw text, usage, cost) and `<out>/ledger.json`.
 * `--dry-run` sends nothing and needs no key: it answers with the recorded-format fixture and costs 0.
 *
 * CLO conditions (docs/tasks/capture/OC-12-clo-opinion.md, 2026-11-26): only the owner's or the team's own captures, no
 * people in them, cropped to the product. A paid run therefore needs `--own-captures` (the operator confirms it), and a
 * still with a product mask (`NNN.mask`) is cropped to the mask's box plus 10 % before it is sent.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { parseCaptureManifest, type CaptureManifest } from '../../src/fit/capture.js';
import { parseStructureChoice, STRUCTURE_SYSTEM, structureJsonOf, structureUserText, type StructureChoice } from '../../src/fit/structure.js';
import { BudgetError, ledgerPath as defaultLedger, reserve, settle, withLedgerLock } from './budget.js';

export const D4B_MODEL = 'claude-opus-5-5';
/** USD per million tokens (the repo's price table `apps/api/src/ai/ai-pricing.ts`, 2026-11-03). */
export const D4B_PRICE = { input: 4, output: 20 } as const;
export const D4B_MAX_TOKENS = 1024;
export const D4B_MAX_VIEWS = 6;
export const D4B_MAX_CLOSEUPS = 4;
const API = 'https://api.anthropic.com/v1';

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface D4bResult {
  captureId: string; dryRun: boolean; model: string; images: number;
  choice: StructureChoice | null; text: string; usage: { input_tokens: number; output_tokens: number } | null; usd: number;
}

/** The stills sent, in order: view frames first (planned, then manual), then close-ups. */
export function d4bFrames(manifest: CaptureManifest): string[] {
  const views = manifest.frames.filter((f) => f.role === 'view').slice(0, D4B_MAX_VIEWS);
  const closeups = manifest.frames.filter((f) => f.role === 'closeup').slice(0, D4B_MAX_CLOSEUPS);
  return [...views, ...closeups].map((f) => f.image.file);
}

export const usdOf = (usage: { input_tokens: number; output_tokens: number }) =>
  (usage.input_tokens * D4B_PRICE.input + usage.output_tokens * D4B_PRICE.output) / 1_000_000;

/** The product's box in the still from its mask (UInt8, 0 / 255, `width × height`, aligned with the whole image), plus 10 %. */
export function maskCrop(mask: Uint8Array, maskWidth: number, maskHeight: number, imageWidth: number, imageHeight: number): { left: number; top: number; width: number; height: number } | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let y = 0; y < maskHeight; y++) for (let x = 0; x < maskWidth; x++) {
    if (mask[y * maskWidth + x]! >= 128) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  }
  if (!Number.isFinite(minX)) return null;
  const sx = imageWidth / maskWidth, sy = imageHeight / maskHeight;
  const mx = 0.1 * (maxX - minX + 1) * sx, my = 0.1 * (maxY - minY + 1) * sy;
  const left = Math.max(0, Math.floor(minX * sx - mx)), top = Math.max(0, Math.floor(minY * sy - my));
  const right = Math.min(imageWidth, Math.ceil((maxX + 1) * sx + mx)), bottom = Math.min(imageHeight, Math.ceil((maxY + 1) * sy + my));
  return { left, top, width: right - left, height: bottom - top };
}

async function imageBlock(path: string, mask: { path: string; width: number; height: number } | null) {
  let image = sharp(readFileSync(path));
  if (mask && existsSync(mask.path)) {
    const meta = await sharp(readFileSync(path)).metadata();
    const box = meta.width && meta.height ? maskCrop(new Uint8Array(readFileSync(mask.path)), mask.width, mask.height, meta.width, meta.height) : null;
    if (box) image = sharp(await image.extract(box).toBuffer());
  }
  const data = await image.rotate().resize({ width: 1568, height: 1568, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: data.toString('base64') } };
}

export async function runD4b(options: { captures: string[]; out: string; dryRun: boolean; ownCaptures?: boolean; key?: string; fetch?: Fetch; log?: (line: string) => void; ledger?: string }): Promise<D4bResult[]> {
  if (options.dryRun) return runD4bInner(options);
  return withLedgerLock(options.ledger ?? defaultLedger(), () => runD4bInner(options));
}

async function runD4bInner(options: { captures: string[]; out: string; dryRun: boolean; ownCaptures?: boolean; key?: string; fetch?: Fetch; log?: (line: string) => void; ledger?: string }): Promise<D4bResult[]> {
  const log = options.log ?? ((line: string) => console.info(line));
  const doFetch: Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  if (!options.dryRun && !options.ownCaptures) throw new BudgetError('--own-captures is required: only the owner\'s or the team\'s own captures, with no people (CLO); nothing was sent');
  if (!options.dryRun && !options.key) throw new BudgetError('ANTHROPIC_API_KEY is not set; nothing was sent');
  const ledgerPath = options.ledger ?? defaultLedger();
  const results: D4bResult[] = [];
  for (const dir of options.captures) {
    const manifest = parseCaptureManifest(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    if (!manifest) throw new Error(`${dir}/manifest.json is not a valid manifest v2`);
    const files = d4bFrames(manifest).filter((file) => existsSync(join(dir, file)));
    const maskOf = (file: string) => { const frame = manifest.frames.find((f) => f.image.file === file); return frame?.mask ? { path: join(dir, frame.mask.file), width: frame.mask.width, height: frame.mask.height } : null; };
    const content = [...await Promise.all(files.map((file) => imageBlock(join(dir, file), maskOf(file)))), { type: 'text', text: structureUserText(manifest, files.length) }];
    const body = { model: D4B_MODEL, max_tokens: D4B_MAX_TOKENS, system: STRUCTURE_SYSTEM, messages: [{ role: 'user', content }] };
    let text: string;
    let usage: D4bResult['usage'] = null;
    let usd = 0;
    if (options.dryRun) {
      const recorded = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../src/fit/__fixtures__/structure-response.recorded.json'), 'utf8')) as { content: { text: string }[] };
      text = recorded.content[0]!.text;
      log(`[D4b] dry run ${manifest.captureId}: ${files.length} images, nothing sent, 0 USD`);
    } else {
      const headers = { 'content-type': 'application/json', 'x-api-key': options.key!, 'anthropic-version': '2023-06-01' };
      const counted = await doFetch(`${API}/messages/count_tokens`, { method: 'POST', headers, body: JSON.stringify({ model: body.model, system: body.system, messages: body.messages }) });
      if (!counted.ok) throw new Error(`count_tokens answered ${counted.status}; nothing was billed`);
      const inputTokens = (await counted.json() as { input_tokens: number }).input_tokens;
      const bound = usdOf({ input_tokens: inputTokens, output_tokens: D4B_MAX_TOKENS });
      // The bound is written as spent BEFORE the call (Margin: a crash cannot hide a cost) and settled after it.
      const reserved = reserve(ledgerPath, 'D4b', bound, `${manifest.captureId}: ${files.length} images`);
      log(reserved.line);
      const answer = await doFetch(`${API}/messages`, { method: 'POST', headers, body: JSON.stringify(body) });
      const json = await answer.json() as { content?: { type: string; text?: string }[]; usage?: { input_tokens: number; output_tokens: number } };
      if (!answer.ok || !json.usage) throw new Error(`messages answered ${answer.status} (the bound stays in the ledger)`);
      usage = { input_tokens: json.usage.input_tokens, output_tokens: json.usage.output_tokens };
      usd = usdOf(usage);
      text = (json.content ?? []).filter((block) => block.type === 'text').map((block) => block.text ?? '').join('');
      settle(ledgerPath, reserved.index, usd, `${manifest.captureId}: ${files.length} images, settled`);
      log(`[D4b] ${manifest.captureId}: ${usage.input_tokens} in / ${usage.output_tokens} out = ${usd.toFixed(4)} USD`);
    }
    const result: D4bResult = { captureId: manifest.captureId, dryRun: options.dryRun, model: D4B_MODEL, images: files.length, choice: parseStructureChoice(structureJsonOf(text)), text, usage, usd };
    mkdirSync(join(options.out, 'D4b'), { recursive: true });
    writeFileSync(join(options.out, 'D4b', `${manifest.captureId}${options.dryRun ? '.dry' : ''}.json`), `${JSON.stringify(result, null, 2)}\n`);
    results.push(result);
  }
  return results;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const captures = (arg('captures') ?? '').split(',').filter(Boolean);
  const out = resolve(arg('out') ?? resolve(import.meta.dirname, '../../../../oc12-experiments-out'));
  if (captures.length === 0) { console.error('--captures <dir>[,<dir>…] is required'); process.exit(2); }
  runD4b({ captures, out, dryRun: process.argv.includes('--dry-run'), ownCaptures: process.argv.includes('--own-captures'), key: process.env.ANTHROPIC_API_KEY }).then(
    (results) => console.info(`[D4b] ${results.length} capture(s); output in ${out}`),
    (error: unknown) => { console.error(`[D4b] stopped: ${error instanceof Error ? error.message : String(error)}`); process.exit(1); },
  );
}
