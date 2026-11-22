import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AiInvalidOutputError } from '../../../src/ai/ai.errors';
import type { AiRequest, AiResult } from '../../../src/ai/ai.types';
import { OFF_TOPIC, type Brief } from '../../../src/ai/propose/stages/brief';
import { AI_TOKEN_CAPS } from '../../../src/ai/ai.types';
import { hashOf, sha256 } from './hash';

/**
 * Stops a `MODE=candidates` cell at the selection call (AI-07 "Drivers" 1). It is not an `AiError`, so `StageRunner` rethrows
 * it untouched and the cell maps it to the outcome `STOPPED_AT_SELECTION`. It is never a failure.
 */
export class EvalStop extends Error {
  constructor() {
    super('EVAL_STOP');
    this.name = 'EvalStop';
  }
}

export interface AiPort { generate<T>(request: AiRequest<T>): Promise<AiResult<T>> }

export interface BriefCache {
  get(key: string): unknown | undefined;
  set(key: string, value: unknown): void;
}

export class MemoryBriefCache implements BriefCache {
  readonly entries = new Map<string, unknown>();
  get(key: string): unknown | undefined { return this.entries.get(key); }
  set(key: string, value: unknown): void { this.entries.set(key, value); }
}

/** `out/brief-cache/<briefKey>.json`; a corrupt or missing file is a miss. */
export class FileBriefCache implements BriefCache {
  constructor(private readonly dir: string) {}
  get(key: string): unknown | undefined {
    try { return JSON.parse(readFileSync(join(this.dir, `${key}.json`), 'utf8')) as unknown; } catch { return undefined; }
  }
  set(key: string, value: unknown): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, `${key}.json`), JSON.stringify(value));
  }
}

/** What the brief stage depends on besides the request itself. A code-only lever (window, ranking, limit, budget split) changes none of it. */
export interface BriefKeyParts {
  briefId: string;
  templateKey: string;
  repeat: number;
  styles: readonly string[];
  model: string;
  priceBand: { min: number; max: number };
  maxNewItems: number | null;
}

/**
 * Brief cache key, keyed on brief inputs only (never `config.hash`): the brief, template and repeat, the prompt prefix, the
 * provider schema, the style list, the model, effort and token caps, the band, `maxNewItems` and the rendered messages.
 */
export function briefCacheKey(parts: BriefKeyParts, request: Pick<AiRequest<unknown>, 'systemPrefix' | 'schema' | 'messages' | 'effort' | 'maxTokens'>): string {
  if (request.messages.some((message) => message.content.some((block) => block.type === 'image')))
    throw new Error('Photo briefs cannot be cached');
  return hashOf({
    briefId: parts.briefId, templateKey: parts.templateKey, repeat: parts.repeat,
    prefix: sha256(request.systemPrefix), schema: hashOf(request.schema), styles: sha256(parts.styles.join('\u0000')),
    model: parts.model, effort: request.effort, firstMaxTokens: request.maxTokens, retryMaxTokens: AI_TOKEN_CAPS.brief,
    priceBand: parts.priceBand, maxNewItems: parts.maxNewItems, messages: hashOf(request.messages),
  });
}

export interface ReplayAiOptions {
  /** The live client; null in tests (a cache miss then throws instead of spending). */
  real: AiPort | null;
  cache: BriefCache;
  keyParts: BriefKeyParts;
  /** Answer the brief stage from the cache when present (always in candidates mode, `AI_EVAL_REUSE_BRIEF=1` in propose mode). */
  replayBrief: boolean;
  /** Candidates mode: the selection call throws `EvalStop` instead of being made. */
  stopAtSelection: boolean;
}

/**
 * The `ports.ai` of every eval cell. The brief stage is answered from the brief cache through `request.parse(cachedJson)` (so the
 * zod check still runs) and a miss makes the real call and stores the validated JSON; the selection call stops the cell in
 * candidates mode; every other call goes straight to the live client. It also keeps the brief the pipeline used, which is how
 * the scorer rebuilds the slot plan (`planSlots` is deterministic).
 */
export class ReplayAi implements AiPort {
  brief: Brief | null = null;
  briefSource: 'cache' | 'live' | null = null;
  /** The effort and token cap of the first request seen per feature (what the pipeline actually sends), for `results.json`. */
  readonly seen: Record<string, { effort: string; maxTokens: number }> = {};
  /** Every live call that failed our parse, with its value-free issue codes (`ai-parse-diagnostics.ts`), for counting. */
  readonly invalidOutputs: { feature: string; issues: readonly string[] }[] = [];
  private key: string | null = null;

  constructor(private readonly options: ReplayAiOptions) {}

  async generate<T>(request: AiRequest<T>): Promise<AiResult<T>> {
    this.seen[request.feature] ??= { effort: request.effort, maxTokens: request.maxTokens };
    if (request.feature === 'selection' && this.options.stopAtSelection) throw new EvalStop();
    if (request.feature !== 'brief') return this.live(request);

    // AI-24: never hash image-bearing messages, create a cache key or write an image brief to disk.
    if (request.messages.some((message) => message.content.some((block) => block.type === 'image'))) {
      const result = await this.live(request);
      if ((result.data as unknown) !== OFF_TOPIC) {
        this.brief = result.data as unknown as Brief;
        this.briefSource = 'live';
      }
      return result;
    }

    // A truncation retry is a different request; the key stays the one of the first attempt.
    this.key ??= briefCacheKey(this.options.keyParts, request);
    if (this.options.replayBrief) {
      const hit = this.options.cache.get(this.key);
      if (hit !== undefined) {
        try {
          const data = request.parse(hit);
          this.brief = data as unknown as Brief;
          this.briefSource = 'cache';
          return { data, callId: 'replay', model: this.options.keyParts.model, durationMs: 0 };
        } catch { /* a stale entry is a miss */ }
      }
    }
    const result = await this.live(request);
    // AI-12 F4: an off-topic answer parses to the OFF_TOPIC sentinel (the pipeline then stops); it is neither a brief nor cacheable.
    if ((result.data as unknown) === OFF_TOPIC) return result;
    this.options.cache.set(this.key, result.data);
    this.brief = result.data as unknown as Brief;
    this.briefSource = 'live';
    return result;
  }

  private async live<T>(request: AiRequest<T>): Promise<AiResult<T>> {
    if (!this.options.real) throw new Error('replay ai: no live client in this run');
    try {
      return await this.options.real.generate(request);
    } catch (error) {
      if (error instanceof AiInvalidOutputError) this.invalidOutputs.push({ feature: request.feature, issues: error.issues });
      throw error;
    }
  }
}
