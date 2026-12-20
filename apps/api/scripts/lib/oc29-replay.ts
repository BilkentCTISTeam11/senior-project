/**
 * OC-29 §5.2: replay of recorded DETAILED runs under the cost rules, with no AI call. A recorded run folder (kept outside git:
 * its transcripts hold the model's text) has `ai_calls.csv` (one row per paid call, in order), `work.json` (the round's last
 * `work`) and `s3/a/<round>/` with the agent's transcript snapshots `t-<seq>-*.json` and each review's `c<j>-<seq>-*.json`.
 *
 * Two parts:
 *  - Decisions: the loop's own pure functions (`agentContextAction`, `escalationTrigger`, `effectiveTier`, `parseMeasureInput`)
 *    are driven with the recorded inputs, under the rules before OC-29 and under `sc-4c`'s. These are facts about the code.
 *  - Reprice: what the recorded calls would have cost with the rules applied (calls dropped or repriced, cache reads shifted).
 *    An estimate: a replay cannot know what the model would have written differently. Every assumption is listed in `notes`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aiCostMicroUsd } from '../../src/ai/ai-pricing';
import { agentContextAction, AGENT_REVIEW_MAX_CALLS_SC4C } from '../../src/photo-model/agent-loop';
import { dropOverallSizeDifferences, emptyGates, parseMeasureInput, reviewCount, withZooms, zoomLabelOf, type MeasureTable } from '../../src/photo-model/agent-gates';
import { AGENT_NEARLY_USED, AGENT_TIERS, buildFailureKind, effectiveTier, escalationTrigger, isAgentTierName, type AgentEscalationTrigger, type AgentTierName } from '../../src/photo-model/agent-tier';
import { imageCount, type StoredMessage } from '../../src/photo-model/agent-transcript';

export const OC29_REPLAY_ENV = 'OC29_REPLAY_RUNS';

export interface RecordedCall { feature: string; model: string; input: number; output: number; read: number; write: number }
export interface RecordedBuild { status: string; errorClass?: string; passed: boolean }
export interface RecordedRun {
  name: string;
  tier: AgentTierName;
  /** Declared size in mm. */
  size: { W: number; D: number; H: number };
  calls: RecordedCall[];
  /** The agent's transcript snapshots by seq, as stored (a pruned one included). */
  snapshots: { seq: number; messages: StoredMessage[] }[];
  /** Each review's last snapshot, by check number. */
  reviews: StoredMessage[][];
  builds: RecordedBuild[];
}

const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

/** Reads a recorded run folder (see the file's comment). */
export function readRecordedRun(dir: string, name = dir.split('/').filter(Boolean).at(-1) ?? dir): RecordedRun {
  const lines = readFileSync(join(dir, 'ai_calls.csv'), 'utf8').trim().split('\n');
  const head = lines[0]!.split(',');
  const col = (row: string[], key: string): string => row[head.indexOf(key)]!;
  const calls = lines.slice(1).map((line) => line.split(',')).map((row) => ({
    feature: col(row, 'feature'), model: col(row, 'model'), input: Number(col(row, 'input_tokens')), output: Number(col(row, 'output_tokens')),
    read: Number(col(row, 'cache_read_tokens')), write: Number(col(row, 'cache_write_tokens')),
  }));
  const work = json(join(dir, 'work.json')) as { tier: string; size: { width: number; depth: number; height: number }; buildLog: { status: string; errorClass?: string; passed: boolean }[] };
  if (!isAgentTierName(work.tier)) throw new Error(`${name}: work.tier ${work.tier}`);
  const roundDir = join(dir, 's3', 'a');
  const round = readdirSync(roundDir).find((entry) => !entry.startsWith('.'))!;
  const files = readdirSync(join(roundDir, round)).filter((file) => file.endsWith('.json'));
  const bySeq = (prefix: string) => files.filter((file) => file.startsWith(`${prefix}-`)).map((file) => ({ seq: Number(file.split('-')[1]), file }))
    .sort((a, b) => a.seq - b.seq).map(({ seq, file }) => ({ seq, messages: (json(join(roundDir, round, file)) as { messages: StoredMessage[] }).messages }));
  const reviews: StoredMessage[][] = [];
  for (let j = 1; ; j++) {
    const snaps = bySeq(`c${j}`);
    if (snaps.length === 0) break;
    reviews.push(snaps.at(-1)!.messages);
  }
  return {
    name, tier: work.tier, size: { W: work.size.width * 1000, D: work.size.depth * 1000, H: work.size.height * 1000 }, calls, snapshots: bySeq('t'), reviews,
    builds: work.buildLog.map((entry) => ({ status: entry.status, ...(entry.errorClass ? { errorClass: entry.errorClass } : {}), passed: entry.passed })),
  };
}

const unmarked = (messages: readonly StoredMessage[]): string => JSON.stringify(messages, (key, value: unknown) => (key === 'cache' ? undefined : value));

/**
 * The seqs whose snapshot is not the snapshot before it plus appended messages (an earlier turn edited), and the history
 * without those edits (each edited snapshot's new messages appended to the unedited history).
 */
export function earlierTurnEdits(snapshots: RecordedRun['snapshots']): { edits: number[]; unpruned: StoredMessage[] } {
  const edits: number[] = [];
  let full: StoredMessage[] = [];
  let last: StoredMessage[] = [];
  for (const snapshot of snapshots) {
    const extends_ = (base: StoredMessage[]) => snapshot.messages.length >= base.length && unmarked(snapshot.messages.slice(0, base.length)) === unmarked(base);
    if (!extends_(last)) edits.push(snapshot.seq);
    full = extends_(full) ? snapshot.messages : [...full, ...snapshot.messages.slice(full.length)];
    last = snapshot.messages;
  }
  return { edits, unpruned: full };
}

type Tool = { id: string; name: string; input: Record<string, unknown> };
const toolsOf = (message: StoredMessage | undefined): Tool[] => (message?.role === 'assistant'
  ? message.content.flatMap((block) => (block.type === 'tool_use' ? [{ id: String(block.id), name: String(block.name), input: (block.input ?? {}) as Record<string, unknown> }] : [])) : []);
const resultText = (message: StoredMessage | undefined, id: string): { text: string; error: boolean } => {
  if (message?.role !== 'user') return { text: '', error: false };
  const block = message.content.find((entry) => entry.type === 'tool_result' && entry.tool_use_id === id);
  if (!block || block.type !== 'tool_result') return { text: '', error: false };
  return { text: block.content.filter((part) => part.type === 'text').map((part) => (part as { text: string }).text).join('\n'), error: block.is_error === true };
};

/** One agent turn of the unpruned history: the assistant message (agent call `k`, 0-based) and the user message that answers it. */
export interface AgentTurn { k: number; tools: Tool[]; results: StoredMessage | undefined; imagesBefore: number }
export function agentTurns(unpruned: readonly StoredMessage[]): AgentTurn[] {
  const turns: AgentTurn[] = [];
  for (let i = 1; i < unpruned.length; i += 2) {
    turns.push({ k: turns.length, tools: toolsOf(unpruned[i]), results: unpruned[i + 1], imagesBefore: imageCount(unpruned.slice(0, i)) });
  }
  return turns;
}

export interface Decisions {
  edits: number[];
  /** Per agent call: the recorded prompt (tokens), the prompt without pruning (projected), the images before it, and the decision under each rule set. */
  context: { k: number; prompt: number; projected: number; images: number; before: string; sc4c: string }[];
  /** The first escalation each rule set calls for, at which agent call, and why. */
  escalation: { before: { trigger: AgentEscalationTrigger; atCall: number } | null; sc4c: { trigger: AgentEscalationTrigger; atCall: number } | null };
  /** Reviews: how many the agent asked for and their reviewer calls; how many the rules allow. */
  reviews: { asked: number; calls: number[]; allowedSc4c: number; reviewerCapSc4c: number };
  /** Each measure call: accepted before OC-29 (as recorded) and with the draft (sc-4c). */
  measures: { k: number; update: boolean; before: boolean; sc4c: boolean }[];
}

const isAgent = (call: RecordedCall): boolean => call.feature === 'capture-build';
/** A build tool result the worker wrote (a model, or the script's or forma's refusal), not a gate's or the turn rule's answer. */
const WORKER_RESULT = /^(forma OK|python failed|forma [a-z]+ (check )?failed|the build failed)/;
const promptOf = (call: RecordedCall): number => call.input + call.read + call.write;
const microOf = (call: RecordedCall): bigint => aiCostMicroUsd(call.model, { inputTokens: call.input, outputTokens: call.output, cacheReadTokens: call.read, cacheWriteTokens: call.write });
export const usd = (micro: bigint): number => Math.round(Number(micro) / 1000) / 1000;

/** The loop's decisions on the recorded inputs (see `Decisions`). */
export function decisions(run: RecordedRun): Decisions {
  const { edits, unpruned } = earlierTurnEdits(run.snapshots);
  const turns = agentTurns(unpruned);
  const agentCalls = run.calls.filter(isAgent);
  // Context: the recorded prompt of each call; without pruning, every call after the pruned one carries what was pruned.
  const context: Decisions['context'] = [];
  let removed = 0;
  for (const [k, call] of agentCalls.entries()) {
    const prompt = promptOf(call);
    const previous = k > 0 ? promptOf(agentCalls[k - 1]!) : 0;
    // A drop in the prompt is the pruning: the projected prompt keeps the previous one, its answer and this turn's text.
    if (k > 0 && prompt < previous) removed = previous + agentCalls[k - 1]!.output + 300 - prompt;
    const images = turns[k]?.imagesBefore ?? 0;
    context.push({ k, prompt, projected: prompt + removed, images, before: agentContextAction(false, previous, images), sc4c: agentContextAction(true, previous + (k > 0 ? removed : 0), images) });
  }
  // Escalation: each turn's results in order (a build the worker ran, a check's review), with the builds shown so far; the
  // round's call count from the ledger rows (the agent call that follows the turn).
  const events: { atCall: number; shown: number; check: { j: number; differences: number | null } | null }[] = [];
  let shown = 0, checks = 0;
  for (const turn of turns) {
    let check: { j: number; differences: number | null } | null = null;
    let built = false;
    for (const tool of turn.tools) {
      const result = resultText(turn.results, tool.id);
      if (tool.name === 'build' && WORKER_RESULT.test(result.text)) built = true;
      else if (tool.name === 'check' && result.text.startsWith('Independent review #')) {
        checks += 1;
        check = { j: checks, differences: reviewCount(dropOverallSizeDifferences(result.text.slice(result.text.indexOf('\n') + 1)).answer) };
      }
    }
    if (built) shown += 1;
    if (built || check) events.push({ atCall: turn.k + 1, shown, check });
  }
  const rowsBefore = (k: number): number => {
    let seen = 0;
    for (const [index, call] of run.calls.entries()) if (isAgent(call) && seen++ === k) return index;
    return run.calls.length;
  };
  const escalationUnder = (sc4c: boolean): Decisions['escalation']['before'] => {
    const current = effectiveTier({ tier: run.tier }, sc4c ? { oneReview: true } : {})!;
    for (const event of events) {
      const log = run.builds.slice(0, event.shown);
      const trigger = escalationTrigger({
        tier: run.tier, escalated: false, current, builds: log.map((entry) => entry.status), hasPassingBuild: log.some((entry) => entry.passed), check: event.check,
        roundCalls: rowsBefore(event.atCall), spentMicroUsd: null, toldToFinish: false, ...(sc4c ? { sc4c: true, kinds: log.map(buildFailureKind) } : {}),
      });
      if (trigger) return { trigger, atCall: event.atCall };
    }
    return null;
  };
  // Measures: replayed in order with the zooms of earlier turns (labels), the photos' sizes read off the zoom texts.
  const sizes = new Map<number, { width: number; height: number }>();
  for (const message of unpruned) {
    if (message.role !== 'user') continue;
    for (const block of message.content) if (block.type === 'tool_result') for (const part of block.content) if (part.type === 'text') {
      for (const match of part.text.matchAll(/Photo (\d+), original px[^()]*\(photo is (\d+)x(\d+)\)/g)) sizes.set(Number(match[1]), { width: Number(match[2]), height: Number(match[3]) });
    }
  }
  const usual = [...sizes.values()][0] ?? { width: 1536, height: 2048 };
  const photoCount = Math.max(1, ...unpruned.flatMap((message) => (message.role === 'user' ? message.content.flatMap((block) => (block.type === 'image' && block.ref.kind === 'photo' ? [block.ref.i + 1] : [])) : [])));
  const photos = Array.from({ length: photoCount }, (_v, i) => sizes.get(i) ?? usual);
  const measures: Decisions['measures'] = [];
  let zooms = emptyGates().zooms;
  let table: { before: MeasureTable | null; sc4c: MeasureTable | null } = { before: null, sc4c: null };
  let draft: MeasureTable | null = null;
  for (const turn of turns) {
    const measure = turn.tools.find((tool) => tool.name === 'measure');
    if (measure) {
      const ctx = { photos, size: run.size, zoomed: zooms.parts, shape: true as const };
      const before = parseMeasureInput(measure.input, { ...ctx, previous: table.before });
      const now = parseMeasureInput(measure.input, { ...ctx, previous: table.sc4c, draft });
      if (before.table) table = { ...table, before: before.table };
      if (now.table) { table = { ...table, sc4c: now.table }; draft = null; } else if (now.draft) draft = now.draft;
      measures.push({ k: turn.k, update: measure.input.update === true, before: before.table !== null, sc4c: now.table !== null });
    }
    const made = turn.tools.filter((tool) => tool.name === 'zoom').map((tool) => ({ photo: Number(tool.input.photo), part: zoomLabelOf(tool.input) }));
    zooms = withZooms(zooms, made, 0);
  }
  return {
    edits, context, escalation: { before: escalationUnder(false), sc4c: escalationUnder(true) },
    reviews: { asked: turns.flatMap((turn) => turn.tools).filter((tool) => tool.name === 'check').length, calls: run.reviews.map((review) => review.filter((m) => m.role === 'assistant').length),
      allowedSc4c: effectiveTier({ tier: run.tier }, { oneReview: true })!.checks, reviewerCapSc4c: AGENT_REVIEW_MAX_CALLS_SC4C },
    measures,
  };
}

export interface Repriced {
  recordedUsd: number;
  steps: { rule: string; usd: number; dropped: number }[];
  /** The repriced calls' cost by role and part (USD): output (thinking included), cache writes, cache reads, uncached input. */
  breakdown: Record<'agent' | 'review' | 'precheck', { calls: number; output: number; write: number; read: number; input: number }>;
  /** Where the 75 % budget line fires (agent call, 0-based), recorded and repriced, against the round's budget then. */
  budgetLine: {
    recorded: number | null; repriced: number | null; budgetUsd: number;
    /** Repriced: the spend before the last agent call against the line then (its margin), and before the first reviewer call against what `reserveHolds` allows. */
    lastSpendUsd: number; lineUsd: number; reviewSpendUsd: number | null; reviewLimitUsd: number;
  };
  notes: string[];
}

/** Calls tagged with what they were, for the reprice. */
interface Tagged extends RecordedCall { index: number; agentK: number | null; review: number | null; reviewCall: number | null; drop?: string }

/**
 * The reprice (an estimate, see `Repriced.notes`): A1 (the pruned call reads instead of writing; later calls read what was
 * pruned), A2 (no escalation on same-kind failures: the agent's calls stay on the tier's model; an escalation the new rules
 * still call for is applied with its cold write), B (a refused first build and a reviewer asked again are dropped; a whole
 * table re-sent after a refusal becomes an update), C (reviews after the first and the agent's turns that answered them are
 * dropped; a review is cut to its cap).
 */
export function reprice(run: RecordedRun, decided: Decisions = decisions(run), options: { reviewEscalation?: boolean } = {}): Repriced {
  const notes: string[] = [];
  const { unpruned } = earlierTurnEdits(run.snapshots);
  const turns = agentTurns(unpruned);
  let agentK = 0, reviewCall = 0;
  const reviewOf: number[] = [];
  // Each review's calls follow its check's tool result; the ledger rows are in time order.
  const calls: Tagged[] = run.calls.map((call, index) => ({ ...call, index, agentK: null, review: null, reviewCall: null }));
  let review = 0;
  for (const call of calls) {
    if (isAgent(call)) { call.agentK = agentK++; reviewCall = 0; continue; }
    if (call.feature === 'capture-review') {
      if (reviewCall === 0) review += 1;
      call.review = review;
      call.reviewCall = reviewCall++;
      reviewOf.push(review);
    }
  }
  const total = (list: Tagged[]): bigint => list.filter((call) => !call.drop).reduce((sum, call) => sum + microOf(call), 0n);
  const steps: Repriced['steps'] = [];
  const step = (rule: string) => steps.push({ rule, usd: usd(total(calls)), dropped: calls.filter((call) => call.drop).length });
  const recordedUsd = usd(total(calls));

  // A1: no pruning.
  const pruned = decided.context.find((entry, i) => i > 0 && entry.prompt < decided.context[i - 1]!.prompt);
  if (pruned) {
    const removed = pruned.projected - pruned.prompt;
    for (const call of calls) {
      if (call.agentK === null || call.agentK < pruned.k) continue;
      if (call.agentK === pruned.k) {
        const fresh = Math.min(call.write, (calls.find((c) => c.agentK === pruned.k - 1)?.output ?? 0) + 300);
        call.read += call.write - fresh + removed;
        call.write = fresh;
      } else call.read += removed;
    }
    notes.push(`A1: agent call ${pruned.k} read the ${removed} pruned tokens and its own prefix instead of re-writing them; every later call reads ${removed} more.`);
  }
  step('A1 no pruning');

  // A2: the escalation the recorded run made and the one the sc-4c rules call for.
  const before = decided.escalation.before;
  // The owner's open decision (spec §3 A2): without an escalation after the round's one review.
  const now = options.reviewEscalation === false && decided.escalation.sc4c?.trigger === 'REVIEW_DIFFERENCES' ? null : decided.escalation.sc4c;
  if (now === null && decided.escalation.sc4c) notes.push(`Variant: the sc-4c ${decided.escalation.sc4c.trigger} escalation at agent call ${decided.escalation.sc4c.atCall} is left out.`);
  const tierModel = AGENT_TIERS[run.tier].model;
  if (before && (!now || now.atCall !== before.atCall)) {
    for (const call of calls) {
      if (call.agentK === null || call.agentK < before.atCall || call.model === tierModel) continue;
      const cold = call.read === 0;
      call.model = tierModel;
      if (cold) {
        const fresh = Math.min(call.write, 3000);
        call.read = call.write - fresh;
        call.write = fresh;
      }
    }
    notes.push(`A2: the recorded ${before.trigger} escalation at agent call ${before.atCall} is not made; those agent calls are priced on ${tierModel} with the same tokens (the cold write read instead).`);
  }
  if (now && (!before || now.atCall !== before.atCall)) {
    let first = true;
    for (const call of calls) {
      if (call.agentK === null || call.agentK < now.atCall) continue;
      call.model = 'claude-opus-5-5';
      if (first) { call.write += call.read; call.read = 0; first = false; }
    }
    notes.push(`A2: the sc-4c rules still escalate (${now.trigger}) at agent call ${now.atCall}: that call and the later ones are priced on Opus, the first with a cold write of its whole prompt.`);
  }
  step('A2 escalation');

  // B: rework.
  const dropAgent = (k: number, why: string) => {
    const call = calls.find((c) => c.agentK === k);
    if (!call || call.drop) return;
    call.drop = why;
    // Its tool use and result are no longer in the later prompts.
    for (const later of calls) if (later.agentK !== null && later.agentK > k && !later.drop) later.read = Math.max(0, later.read - call.output - 300);
  };
  for (const turn of turns) {
    for (const tool of turn.tools) {
      const result = resultText(turn.results, tool.id);
      if (tool.name === 'build' && result.text.startsWith('Measure before the first build: zoom at least')) {
        dropAgent(turn.k, 'B2: first build refused for zooms');
        notes.push(`B2: agent call ${turn.k} (a first build refused for too few zooms) is dropped: the measure's answer named the zooms still needed.`);
      }
    }
  }
  const measures = decided.measures;
  for (let i = 0; i < measures.length; i++) {
    const m = measures[i]!;
    if (m.before) continue;
    const next = measures[i + 1];
    // An update refused for "none yet" that the draft accepts: the full table re-sent after it is not needed.
    if (next && next.update && !next.before && next.sc4c && measures[i + 2] && !measures[i + 2]!.update) {
      dropAgent(measures[i + 2]!.k, 'B1: whole table re-sent');
      notes.push(`B1: agent call ${measures[i + 2]!.k} (the whole table re-sent) is dropped: the update at call ${next.k} merges into the refused table.`);
      i += 2;
    } else if (next && !next.update) {
      const call = calls.find((c) => c.agentK === next.k)!;
      const capped = Math.min(call.output, 600);
      notes.push(`B1: agent call ${next.k} re-sent the whole table (${call.output} output tokens); as an update its output is taken as ${capped}.`);
      call.output = capped;
    }
  }
  for (const r of new Set(reviewOf)) {
    const messages = run.reviews[r - 1] ?? [];
    const askedAt = messages.findIndex((message) => message.role === 'user' && message.content.some((block) => block.type === 'text' && block.text.startsWith('Not complete:')));
    if (askedAt < 0) continue;
    // The assistant messages after the "asked again" text are the calls it cost.
    const after = messages.slice(askedAt).filter((message) => message.role === 'assistant').length;
    const own = calls.filter((call) => call.review === r);
    for (const call of own.slice(own.length - after)) call.drop = 'B3: reviewer asked again';
    notes.push(`B3: review ${r}'s ${after} calls after it was asked again (too few zooms) are dropped: the zoom number is in its task.`);
  }
  step('B rework');

  // C: one review a round; a review cut to its cap.
  for (const r of new Set(reviewOf)) {
    const own = calls.filter((call) => call.review === r && !call.drop);
    if (r > 1) {
      for (const call of own) call.drop = 'C: review after the first';
      // The check that opened it and the agent's turns that answered it (up to and with the next build, never a finish).
      const checkTurn = turns.filter((turn) => turn.tools.some((tool) => tool.name === 'check'))[r - 1];
      if (checkTurn) {
        dropAgent(checkTurn.k, 'C: second check');
        for (const turn of turns.slice(checkTurn.k + 1)) {
          if (turn.tools.some((tool) => tool.name === 'finish')) break;
          dropAgent(turn.k, 'C: answered a later review');
          if (turn.tools.some((tool) => tool.name === 'build')) break;
        }
      }
      notes.push(`C: review ${r} (${own.length} calls), its check and the agent turns that answered it are dropped.`);
    } else if (own.length > AGENT_REVIEW_MAX_CALLS_SC4C) {
      for (const call of own.slice(AGENT_REVIEW_MAX_CALLS_SC4C - 1, -1)) call.drop = 'C: reviewer cap';
      notes.push(`C: review ${r} is cut to ${AGENT_REVIEW_MAX_CALLS_SC4C} calls.`);
    }
  }
  step('C one review');

  // The budget line: the spend before each agent call against 75 % of the round's budget (the escalated row's after one).
  const line = (list: Tagged[], escalatedAt: number | null): number | null => {
    let spent = 0n;
    for (const call of list) {
      if (call.drop) continue;
      if (call.agentK !== null) {
        const row = escalatedAt !== null && call.agentK >= escalatedAt ? effectiveTier({ tier: run.tier, escalation: { from: run.tier, to: 'OPUS_HIGH', trigger: 'BUILD_FAILURES', roundCalls: 0 } })! : AGENT_TIERS[run.tier];
        if (spent * 100n >= row.budgetMicroUsd * BigInt(Math.round(AGENT_NEARLY_USED * 100))) return call.agentK;
      }
      spent += microOf(call);
    }
    return null;
  };
  const rowAt = (k: number, escalatedAt: number | null) => (escalatedAt !== null && k >= escalatedAt
    ? effectiveTier({ tier: run.tier, escalation: { from: run.tier, to: 'OPUS_HIGH', trigger: 'BUILD_FAILURES', roundCalls: 0 } })! : AGENT_TIERS[run.tier]);
  let spent = 0n, lastSpend = 0n, lastK = 0, reviewSpend: bigint | null = null;
  for (const call of calls) {
    if (call.drop) continue;
    if (call.agentK !== null) { lastSpend = spent; lastK = call.agentK; }
    if (call.review !== null && reviewSpend === null) reviewSpend = spent;
    spent += microOf(call);
  }
  const lastRow = rowAt(lastK, now?.atCall ?? null);
  const reviewRow = rowAt(0, null);
  const margins = {
    lastSpendUsd: usd(lastSpend), lineUsd: usd((lastRow.budgetMicroUsd * BigInt(Math.round(AGENT_NEARLY_USED * 100))) / 100n),
    reviewSpendUsd: reviewSpend === null ? null : usd(reviewSpend), reviewLimitUsd: usd(reviewRow.budgetMicroUsd - reviewRow.finishReserveMicroUsd - reviewRow.reviewStartMicroUsd),
  };
  const recordedCalls: Tagged[] = run.calls.map((call, index) => ({ ...call, index, agentK: null, review: null, reviewCall: null }));
  let k = 0;
  for (const call of recordedCalls) if (isAgent(call)) call.agentK = k++;
  const part = (call: RecordedCall, usage: Partial<{ inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }>): number =>
    usd(aiCostMicroUsd(call.model, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...usage }));
  const breakdown: Repriced['breakdown'] = { agent: { calls: 0, output: 0, write: 0, read: 0, input: 0 }, review: { calls: 0, output: 0, write: 0, read: 0, input: 0 }, precheck: { calls: 0, output: 0, write: 0, read: 0, input: 0 } };
  for (const call of calls) {
    if (call.drop) continue;
    const row = breakdown[isAgent(call) ? 'agent' : call.feature === 'capture-review' ? 'review' : 'precheck'];
    row.calls += 1;
    row.output += part(call, { outputTokens: call.output });
    row.write += part(call, { cacheWriteTokens: call.write });
    row.read += part(call, { cacheReadTokens: call.read });
    row.input += part(call, { inputTokens: call.input });
  }
  for (const row of Object.values(breakdown)) for (const key of ['output', 'write', 'read', 'input'] as const) row[key] = Math.round(row[key] * 1000) / 1000;
  return {
    recordedUsd, steps, breakdown,
    budgetLine: { recorded: line(recordedCalls, before?.atCall ?? null), repriced: line(calls, now?.atCall ?? null), budgetUsd: usd(AGENT_TIERS[run.tier].budgetMicroUsd), ...margins },
    notes,
  };
}
