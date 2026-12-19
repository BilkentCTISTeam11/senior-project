import { LIVE_ENABLED, liveAi, liveConfig, liveMaxUsd, printTable } from './guard';
import type Anthropic from '@anthropic-ai/sdk';
import { existsSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiClient } from '../../src/ai/ai.client';
import { AiLeaseService } from '../../src/ai/ai-lease.service';
import { aiCostMicroUsd } from '../../src/ai/ai-pricing';
import type { AiUsageService } from '../../src/ai/ai-usage.service';
import type { AiCallRecord, AiRequest } from '../../src/ai/ai.types';
import { estimatePromptTokens } from '../../src/photo-model/image-budget';
import { appendLedger, invocationMicroUsd, ledgerMicroUsd, readLedger, spendRefusal, SpendStop, type LedgerEntry } from './capture/spend';
import { MemoryLeaseStore, RecordingUsage, memoryBudgets } from './live-support';

/**
 * OC-04 04b live check (opt-in, paid, never in CI). Two calls through the real `AiClient` (streaming, images, the capture budget
 * checks, the ledger stand-in):
 *
 *   1. `capture-precheck` on its model (Haiku 5.5), one small PNG, a schema, effort `medium`, maxTokens 2 048 (its cap): records
 *      how many output tokens it used, to settle that cap.
 *   2. `capture-build` on its model (Opus 5.5), one small PNG, NO schema (plain JSON, `output_config` with only the effort), effort
 *      `high`, maxTokens 1 500. A `max_tokens` stop or an answer without a usable object is accepted: this proves transport, not
 *      answer quality.
 *
 * What only this proves: the server accepts `countTokens` with an image and with an effort-only `output_config`, and the counted
 * prompt tokens match the billed ones (input + cache write + cache read).
 *
 *   env -u CI RUN_AI_LIVE=1 RUN_CAPTURE_TRANSPORT=1 CAPTURE_SPIKE_DIR=<the spike's data dir, outside the repo> \
 *     pnpm --filter @keyif/api exec vitest run --config vitest.ai-live.config.ts test/live/ai-capture-transport.live.ts
 *
 * Give the file path to vitest itself as above (`test:ai-live -- <path>` runs every live suite). Money, as in the OC-01 spike:
 * every call appends a row to `<CAPTURE_SPIKE_DIR>/_spike/calls.jsonl` (run `oc04b-transport`), and before each call its worst
 * case is checked against that ledger's cap (CAPTURE_SPIKE_CAP_USD, default 30) and this invocation's AI_LIVE_MAX_USD (default
 * 0.10). Worst cases: about 0.0014 USD (precheck) + 0.045 USD (build) = 0.047 USD; expected about 0.03 USD or less.
 *
 * The ledger must already exist (a mistyped CAPTURE_SPIKE_DIR would otherwise start an empty ledger and check the cap against
 * nothing), and before the first paid call one zero-cost probe row proves it writable (see `probeRow`). If appending a row fails
 * after a paid call, the run stops before the next call.
 * Prints numbers and fixed labels only: never the key, a prompt or a model answer.
 */
const env = process.env;
const ENABLED = LIVE_ENABLED && env.RUN_CAPTURE_TRANSPORT === '1' && Boolean(env.CAPTURE_SPIKE_DIR);
const LEDGER = join(resolve(env.CAPTURE_SPIKE_DIR ?? '.'), '_spike', 'calls.jsonl');
const capUsd = Number(env.CAPTURE_SPIKE_CAP_USD);
const CAP_MICRO_USD = (env.CAPTURE_SPIKE_CAP_USD && Number.isFinite(capUsd) && capUsd >= 0 ? capUsd : 30) * 1_000_000;
const RUN = 'oc04b-transport';
/** Any canonical UUID v7: the live ledger is in memory, no VendorProfile is needed. */
const VENDOR = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';

/** A 64 x 64 RGB PNG: white with a red square in the middle (a few hundred bytes, made here so the repo needs no fixture). */
function redSquarePng(): Buffer {
  const size = 64;
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y += 1) {
    const row = Buffer.alloc(1 + size * 3, 255);
    row[0] = 0; // filter: none
    for (let x = 16; x < 48; x += 1) if (y >= 16 && y < 48) { row[1 + x * 3 + 1] = 0; row[1 + x * 3 + 2] = 0; }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

const PRODUCT = 'transport-check';

/**
 * The writability probe: a row in the spike's own format with every number 0. Its readers are unaffected: `ledgerMicroUsd` adds
 * 0 to the cap total, and `cellTotals` filters by run, product and cell, so the probe counts only in the cell
 * (`oc04b-transport`, `transport-check`, `ledger-probe`), which no spike cell can be (a spike cell is a product folder and a
 * model name). It has no `failed` field: that field means "may have been billed".
 */
const probeRow = (): LedgerEntry => ({
  at: new Date().toISOString(), run: RUN, product: PRODUCT, cell: 'ledger-probe', model: 'none', servedBy: null, role: 'ledger-probe',
  round: 0, stop: null, refusal: null, inputTokens: 0, outputTokens: 0, thinkingTokens: null, cacheWriteTokens: 0, cacheReadTokens: 0,
  costMicroUsd: 0, ms: 0,
});

/**
 * The live ledger stand-in, plus one spike-ledger row per recorded call (success or failure), written before the spend stop. A
 * failed append is remembered (`ledgerFailure`) and rethrown: the client swallows a failing `record` on its error path, so the
 * test loop checks the flag after every call and stops before the next one.
 */
class LedgeredUsage extends RecordingUsage {
  role = '';
  ledgerFailure: string | null = null;
  override async record(call: AiCallRecord): Promise<string> {
    const cost = call.usage ? aiCostMicroUsd(call.model, call.usage) : (call.estimatedCostMicroUsd ?? 0n);
    try {
      appendLedger(LEDGER, {
        at: new Date().toISOString(), run: RUN, product: PRODUCT, cell: call.model, model: call.model, servedBy: null,
        role: this.role, round: 0, stop: call.stopReason, refusal: call.outcome === 'refusal' ? 'refusal' : null,
        inputTokens: call.usage?.inputTokens ?? 0, outputTokens: call.usage?.outputTokens ?? 0, thinkingTokens: null,
        cacheWriteTokens: call.usage?.cacheWriteTokens ?? 0, cacheReadTokens: call.usage?.cacheReadTokens ?? 0,
        costMicroUsd: Number(cost), ms: call.durationMs, ...(call.usage ? {} : { failed: call.outcome }),
      });
    } catch (error) {
      this.ledgerFailure = `${this.role}: ${error instanceof Error ? error.message : String(error)}`;
    }
    // The in-memory row and the guard's invocation total are still booked, so the per-run stop sees this call.
    const id = await super.record(call);
    if (this.ledgerFailure) throw new SpendStop(`spike ledger append failed after a paid call (${this.ledgerFailure}); no further call is sent`);
    return id;
  }
}

describe.skipIf(!ENABLED)('live OC-04 04b: capture transport through the real AiClient', () => {
  it('precheck (Haiku, image, schema) and a schema-less build (Opus, image, effort high) stream, count and bill consistently', async () => {
    // Before anything that could spend: the ledger exists (no fresh ledger behind a mistyped dir) and takes a row.
    if (!existsSync(LEDGER)) {
      throw new Error(`live OC-04 04b: no spike ledger at ${LEDGER}. Set CAPTURE_SPIKE_DIR to the OC-01 spike's data directory (the one holding _spike/calls.jsonl); this check never starts a new ledger.`);
    }
    appendLedger(LEDGER, probeRow());
    const ai = liveAi();
    const config = liveConfig();
    expect(config.aiCapture.precheckModel).toBe('claude-haiku-5-5');
    expect(config.aiCapture.buildModel).toBe('claude-opus-5-5');
    const usage = new LedgeredUsage();
    const client = new AiClient(config, usage as unknown as AiUsageService, new AiLeaseService(config, new MemoryLeaseStore()), memoryBudgets());
    // Observe the count the client makes (it does not return it): wrap countTokens on the client's one cached SDK instance.
    const sdk = (client as unknown as { client(key: string, baseUrl: string): Anthropic }).client(ai.key, ai.baseUrl);
    const counted: number[] = [];
    const count = sdk.messages.countTokens.bind(sdk.messages);
    sdk.messages.countTokens = ((params, options) => count(params, options).then((result) => { counted.push(result.input_tokens); return result; })) as typeof sdk.messages.countTokens;

    const image = redSquarePng().toString('base64');
    const system = 'You look at product photos for a furniture catalogue. Answer only with one JSON object.';
    const task = 'Photo 0 shows a test card. Give the colour of the square and its shape as {"colour": string, "shape": string}.';
    const parse = (value: unknown) => z.object({ colour: z.string(), shape: z.string() }).passthrough().parse(value);
    const calls: { role: string; request: AiRequest<{ colour: string; shape: string }> }[] = [
      { role: 'precheck', request: {
        feature: 'capture-precheck', vendorId: VENDOR, operationId: `${RUN}-precheck`, systemPrefix: system,
        schema: { type: 'object', properties: { colour: { type: 'string' }, shape: { type: 'string' } }, required: ['colour', 'shape'], additionalProperties: false },
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Photo 0' }, { type: 'image', mediaType: 'image/png', data: image, cache: true }, { type: 'text', text: task }] }],
        effort: 'medium', maxTokens: 2048, timeoutMs: Math.min(60_000, config.ai.leaseTtlSeconds * 1000 - 5_000), parse,
      } },
      { role: 'build', request: {
        feature: 'capture-build', vendorId: VENDOR, operationId: `${RUN}-build`, systemPrefix: system,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Photo 0' }, { type: 'image', mediaType: 'image/png', data: image, cache: true }, { type: 'text', text: task }] }],
        // OC-10a part 5: a build call runs under the `build` lease scope (400 s); the deadline stays what this check was measured
        // with, the global lease TTL minus 5 s (115 s at the default of 120 s).
        effort: 'high', leaseScope: 'build', maxTokens: 1500, timeoutMs: config.ai.leaseTtlSeconds * 1000 - 5_000, parse,
      } },
    ];

    const results: Record<string, string | number | null>[] = [];
    for (const { role, request } of calls) {
      const model = request.feature === 'capture-build' ? config.aiCapture.buildModel : config.aiCapture.precheckModel;
      const prompt = estimatePromptTokens({ textChars: system.length + task.length + 10, photos: 1, renders: 0 });
      const reserve = Number(aiCostMicroUsd(model, { inputTokens: 0, outputTokens: request.maxTokens, cacheReadTokens: 0, cacheWriteTokens: prompt }));
      const refusal = spendRefusal({
        ledgerMicroUsd: ledgerMicroUsd(readLedger(LEDGER)), capMicroUsd: CAP_MICRO_USD,
        invocationMicroUsd: invocationMicroUsd(env.AI_LIVE_SPEND_FILE), invocationCapMicroUsd: liveMaxUsd() * 1_000_000, reserveMicroUsd: reserve,
      });
      if (refusal) throw new SpendStop(refusal);
      if (usage.ledgerFailure) throw new SpendStop(`spike ledger append failed (${usage.ledgerFailure}); no further call is sent`);
      usage.role = role;
      const before = counted.length;
      const outcome = await client.generate(request).then(() => 'ok', (error: unknown) => (error as { code?: string }).code ?? 'error');
      // A failed append surfaces here even when the client swallowed it (its error path only logs a failing `record`).
      if (usage.ledgerFailure) throw new SpendStop(`spike ledger append failed after the ${role} call (${usage.ledgerFailure}); no further call is sent`);
      const row = usage.rows.at(-1);
      const billedPrompt = row?.usage ? row.usage.inputTokens + row.usage.cacheWriteTokens + row.usage.cacheReadTokens : null;
      results.push({ role, model, outcome, counted: counted[before] ?? null, billedPrompt, output: row?.usage?.outputTokens ?? null,
        stop: row?.stopReason ?? null, costMicroUsd: row?.costMicroUsd === null || row?.costMicroUsd === undefined ? null : Number(row.costMicroUsd), reserve });
    }
    printTable('OC-04 04b live transport check', results);

    for (const result of results) {
      // The count call with an image (and, for the build, an effort-only output_config) was accepted, and the message was billed.
      expect(result.counted).toBeGreaterThan(0);
      // Transport, not answer quality: a cut-off answer, and for the schema-less build an answer without a usable object, still
      // prove the stream, the count and the billing.
      expect(result.role === 'build' ? ['ok', 'AI_MAX_TOKENS', 'AI_INVALID_OUTPUT'] : ['ok', 'AI_MAX_TOKENS']).toContain(result.outcome);
      expect(result.billedPrompt).toBeGreaterThan(0);
      // Counted image + text tokens against the billed prompt: equal up to a few tokens the server may add.
      expect(Math.abs((result.billedPrompt as number) - (result.counted as number))).toBeLessThanOrEqual(Math.max(16, 0.05 * (result.counted as number)));
    }
  // Both deadlines (up to 60 s + 895 s at the largest TTL) plus margin: the config's 120 s test timeout must never tear down the
  // worker while a paid stream is open (its ledger row would be lost).
  }, 1_000_000);
});
