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
import { coverageGap, dropOverallSizeDifferences, emptyGates, parseMeasureInput, reviewCount, seedTableText, withZooms, zoomLabelOf, type MeasureTable } from '../../src/photo-model/agent-gates';
import { buildPhaseSeed, conversationZooms, seedZooms } from '../../src/photo-model/agent-lean';
import {
  AGENT_BUILD_PHASE_MODEL, AGENT_LEAN_REREVIEW_DIFFERENCES, AGENT_LEAN_REVIEWER_MODEL, AGENT_NEARLY_USED, AGENT_TIERS, buildFailureKind, effectiveTier, escalationTrigger, isAgentTierName, reviewStructural,
  type AgentEscalationTrigger, type AgentTierName,
} from '../../src/photo-model/agent-tier';
import { imageCount, type StoredMessage } from '../../src/photo-model/agent-transcript';

export const OC29_REPLAY_ENV = 'OC29_REPLAY_RUNS';

export interface RecordedCall { feature: string; model: string; input: number; output: number; read: number; write: number }
export interface RecordedBuild { status: string; errorClass?: string; passed: boolean }
export interface RecordedRun {
  name: string;
  tier: AgentTierName;
  /** The reviewer calls' recorded efforts, in order (`work.calls`); absent: unknown (taken as high). */
  reviewerEfforts?: string[];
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
  const work = json(join(dir, 'work.json')) as {
    tier: string; size: { width: number; depth: number; height: number }; buildLog: { status: string; errorClass?: string; passed: boolean }[]; calls?: { role?: string; effort?: string }[];
  };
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
  const reviewerEfforts = (work.calls ?? []).filter((call) => call.role === 'reviewer').map((call) => String(call.effort));
  return {
    name, tier: work.tier, ...(reviewerEfforts.length > 0 ? { reviewerEfforts } : {}),
    size: { W: work.size.width * 1000, D: work.size.depth * 1000, H: work.size.height * 1000 }, calls, snapshots: bySeq('t'), reviews,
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
  /**
   * The first escalation each rule set calls for, at which agent call, and why. OC-29 `lean`: the lean rules (four review
   * differences; a COMPLEX round's build phase escalates as MODERATE does).
   */
  escalation: { before: { trigger: AgentEscalationTrigger; atCall: number } | null; sc4c: { trigger: AgentEscalationTrigger; atCall: number } | null; lean: { trigger: AgentEscalationTrigger; atCall: number } | null };
  /**
   * OC-29 E (lean): the agent call (0-based) that would be the build phase's first, a COMPLEX round's: the call after the turn
   * whose table is accepted (sc-4c, with the draft) while the zooms of the turns so far meet the first build's coverage and no
   * build has run. Null for other tiers, or when it never comes.
   */
  handoff: number | null;
  /** OC-29 D: the turn (agent call) of the round's first build result from the worker (a model, or the script's or forma's refusal). */
  firstBuilt: number | null;
  /** OC-29 D: the turns that answered a check whose review lists no difference. */
  cleanReviews: number[];
  /** OC-29 decision 2: each review's differences as the loop counts them (`reviewCount`), by check number from 1. */
  reviewCounts: (number | null)[];
  /**
   * OC-29 E (lean, architect review B): the build phase's first message as the loop's own seed builder makes it from the
   * replayed opening, zooms and accepted table (null without a handoff): its zooms and the text after them.
   */
  seed: { zooms: number; textChars: number } | null;
  /** Reviews: how many the agent asked for and their reviewer calls; how many the rules allow. */
  reviews: { asked: number; calls: number[]; allowedSc4c: number; reviewerCapSc4c: number };
  /** Each measure call: accepted before OC-29 (as recorded) and with the draft (sc-4c). */
  measures: { k: number; update: boolean; before: boolean; sc4c: boolean }[];
}

const isAgent = (call: RecordedCall): boolean => call.feature === 'capture-build';
/** A build tool result the worker wrote (a model, or the script's or forma's refusal), not a gate's or the turn rule's answer. */
const WORKER_RESULT = /^(forma OK|python failed|forma [a-z]+ (check )?failed|the build failed)/;
const promptOf = (call: RecordedCall): number => call.input + call.read + call.write;
/** Whether two model ids are one family (`claude-opus-5-5`, `claude-opus-5-6`): a batch recorded on 5.5 is read against today's 5.6 rows (OC-31). */
export const sameModelFamily = (a: string, b: string): boolean => {
  const family = (model: string): string => /^claude-([a-z]+)-/.exec(model)?.[1] ?? model;
  return family(a) === family(b);
};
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
    // The unpruned conversation's previous prompt (what an append-only loop would have read from `work.promptTokens`).
    const projectedPrevious = k > 0 ? context[k - 1]!.projected : 0;
    // A drop in the prompt is a pruning: the projected prompt keeps the previous one, its answer and this turn's text. A run
    // pruned more than once removes more each time (OC-29 review G: the removals add up).
    if (k > 0 && prompt < previous) removed += previous + agentCalls[k - 1]!.output + 300 - prompt;
    const images = turns[k]?.imagesBefore ?? 0;
    context.push({ k, prompt, projected: prompt + removed, images, before: agentContextAction(false, previous, images), sc4c: agentContextAction(true, projectedPrevious, images) });
  }
  // Escalation: each turn's results in order (a build the worker ran, a check's review), with the builds shown so far; the
  // round's call count from the ledger rows (the agent call that follows the turn).
  const events: { atCall: number; shown: number; check: { j: number; differences: number | null; structural: number | null } | null }[] = [];
  let shown = 0, checks = 0;
  let firstBuilt: number | null = null;
  const cleanReviews: number[] = [];
  const reviewCounts: (number | null)[] = [];
  for (const turn of turns) {
    let check: { j: number; differences: number | null; structural: number | null } | null = null;
    let built = false;
    for (const tool of turn.tools) {
      const result = resultText(turn.results, tool.id);
      if (tool.name === 'build' && WORKER_RESULT.test(result.text)) built = true;
      else if (tool.name === 'check' && result.text.startsWith('Independent review #')) {
        checks += 1;
        const answer = dropOverallSizeDifferences(result.text.slice(result.text.indexOf('\n') + 1)).answer;
        check = { j: checks, differences: reviewCount(answer), structural: reviewStructural(answer) };
        reviewCounts.push(check.differences);
        if (check.differences === 0) cleanReviews.push(turn.k);
      }
    }
    if (built) shown += 1;
    if (built && firstBuilt === null) firstBuilt = turn.k;
    if (built || check) events.push({ atCall: turn.k + 1, shown, check });
  }
  const rowsBefore = (k: number): number => {
    let seen = 0;
    for (const [index, call] of run.calls.entries()) if (isAgent(call) && seen++ === k) return index;
    return run.calls.length;
  };
  const escalationUnder = (sc4c: boolean, lean: { handoff: number | null } | null = null): Decisions['escalation']['before'] => {
    const current = effectiveTier({ tier: run.tier }, sc4c ? { oneReview: true } : {})!;
    for (const event of events) {
      const log = run.builds.slice(0, event.shown);
      const buildPhase = lean !== null && lean.handoff !== null && event.atCall > lean.handoff;
      const trigger = escalationTrigger({
        tier: run.tier, escalated: false, current, builds: log.map((entry) => entry.status), hasPassingBuild: log.some((entry) => entry.passed), check: event.check,
        roundCalls: rowsBefore(event.atCall), spentMicroUsd: null, toldToFinish: false, ...(sc4c ? { sc4c: true, kinds: log.map(buildFailureKind) } : {}),
        ...(lean ? { lean: true } : {}), ...(buildPhase ? { buildPhase: true } : {}),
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
  let handoff: number | null = null;
  let seed: Decisions['seed'] = null;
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
    // OC-29 E: the loop's own condition at the commit of this turn (`handoffDue`): the table, the coverage, no build yet.
    const builtYet = turns.slice(0, turn.k + 1).some((earlier) => earlier.tools.some((tool) => tool.name === 'build' && WORKER_RESULT.test(resultText(earlier.results, tool.id).text)));
    if (handoff === null && run.tier === 'COMPLEX' && table.sc4c && !draft && !builtYet && coverageGap(zooms, AGENT_TIERS.COMPLEX.minZooms, photos.length) === null) {
      handoff = turn.k + 1;
      const first = unpruned[0];
      const made = first?.role === 'user' ? buildPhaseSeed(first.content, seedZooms(conversationZooms(unpruned.slice(0, 2 * handoff + 1))), seedTableText(table.sc4c)) : null;
      const last = made?.at(-1);
      seed = made && last?.type === 'text' ? { zooms: made.filter((block) => block.type === 'image' && block.ref.kind === 'zoom').length, textChars: last.text.length } : null;
    }
  }
  return {
    edits, context, escalation: { before: escalationUnder(false), sc4c: escalationUnder(true), lean: escalationUnder(true, { handoff }) }, handoff, firstBuilt, cleanReviews, reviewCounts, seed,
    reviews: { asked: turns.flatMap((turn) => turn.tools).filter((tool) => tool.name === 'check').length, calls: run.reviews.map((review) => review.filter((m) => m.role === 'assistant').length),
      allowedSc4c: effectiveTier({ tier: run.tier }, { oneReview: true })!.checks, reviewerCapSc4c: AGENT_REVIEW_MAX_CALLS_SC4C },
    measures,
  };
}

export interface Repriced {
  /** The calls as the last step left them (dropped ones flagged): what `repriceLean` starts from. */
  calls: Tagged[];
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
export interface Tagged extends RecordedCall { index: number; agentK: number | null; review: number | null; reviewCall: number | null; drop?: string }

/**
 * The reprice (an estimate, see `Repriced.notes`): A1 (the pruned call reads instead of writing; later calls read what was
 * pruned), A2 (no escalation on same-kind failures: the agent's calls stay on the tier's model; an escalation the new rules
 * still call for is applied with its cold write), B (a refused first build and a reviewer asked again are dropped; a whole
 * table re-sent after a refusal becomes an update), C (reviews after the first and the agent's turns that answered them are
 * dropped; a review is cut to its cap).
 */
export function reprice(run: RecordedRun, decided: Decisions = decisions(run), options: { reviewEscalation?: boolean; escalation?: Decisions['escalation']['sc4c'] } = {}): Repriced {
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

  // A1: no pruning. Every pruned call (OC-29 review G: not only the first) reads instead of re-writing; the later calls read
  // what each pruning removed.
  let removedBefore = 0;
  for (const [i, pruned] of decided.context.entries()) {
    if (i === 0 || pruned.prompt >= decided.context[i - 1]!.prompt) continue;
    const removed = pruned.projected - pruned.prompt - removedBefore;
    removedBefore += removed;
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
  // OC-29 (lean): `escalation` replaces the sc-4c rules' escalation (the lean rules' own, or none).
  const now = options.escalation !== undefined ? options.escalation
    : options.reviewEscalation === false && decided.escalation.sc4c?.trigger === 'REVIEW_DIFFERENCES' ? null : decided.escalation.sc4c;
  if (now === null && decided.escalation.sc4c) notes.push(`Variant: the sc-4c ${decided.escalation.sc4c.trigger} escalation at agent call ${decided.escalation.sc4c.atCall} is left out.`);
  if (now && decided.escalation.sc4c && now.atCall !== decided.escalation.sc4c.atCall) notes.push(`Variant: the escalation is ${now.trigger} at agent call ${now.atCall} instead.`);
  const tierModel = AGENT_TIERS[run.tier].model;
  if (before && (!now || now.atCall !== before.atCall)) {
    for (const call of calls) {
      if (call.agentK === null || call.agentK < before.atCall || sameModelFamily(call.model, tierModel)) continue;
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
    calls, recordedUsd, steps, breakdown,
    budgetLine: { recorded: line(recordedCalls, before?.atCall ?? null), repriced: line(calls, now?.atCall ?? null), budgetUsd: usd(AGENT_TIERS[run.tier].budgetMicroUsd), ...margins },
    notes,
  };
}

// ----------------------------------------------------------------------------------------------- OC-29 lean

/**
 * OC-29 lean (spec §7, after the architect review and the owner's decisions of 2026-12-21): what the lean estimate assumes.
 * Nothing here was measured on these models; the paid plan (spec §9) measures it.
 */
export const LEAN_ASSUMPTIONS = {
  /** D: the share of a reply's thinking that medium saves against the recorded high (0 and 50 % are printed beside it). */
  thinkingCut: 0.3,
  /** Characters a token of visible output (tool inputs, text) or of a seed's text holds. */
  charsPerToken: 3.5,
  /** E: Sonnet writes as many output tokens as Opus did for the same turn (1); the 1.3 sensitivity is printed beside it. */
  sonnetOutputFactor: 1,
  /** Decision 2: a Sonnet review writes as many tokens as the recorded Opus review did; an Opus review after it costs what the recorded one did. */
  sonnetReviewFactor: 1,
} as const;

export interface LeanRepriced {
  /** The sc-4c estimate with its own escalation (spec §6.2's last column). */
  standardUsd: number;
  /** Each lean step's cumulative total, and what kind of number it is: a decision of the code, a rate on recorded tokens, or an assumption. */
  steps: { rule: string; usd: number; kind: 'decision' | 'rate' | 'assumption' }[];
  /** The total with the effort cut at 0 % and at 50 % instead of 30 % (the range of the one unmeasured number that carries decision 1). */
  effortRange: { none: number; half: number };
  /** The total if Sonnet wrote 30 % more output than Opus in the build phase (null: no build phase). */
  sonnetMoreUsd: number | null;
  /** E: the estimated tokens of the build phase's first message (null: no build phase). */
  seedTokens: number | null;
  /** The build phase alone (its agent calls and the review after the handoff), the run the paid plan makes from the recorded table (null: no build phase). */
  buildPhaseUsd: number | null;
  /** The total and the build phase alone if the build phase did not go back to Opus (null: it does not, or no build phase): what fix C's safety net costs here. */
  withoutBackUsd: { total: number; buildPhase: number | null } | null;
  breakdown: Repriced['breakdown'];
  notes: string[];
}

const visibleTokens = (message: StoredMessage | undefined): number => {
  if (!message || message.role !== 'assistant') return 0;
  const chars = message.content.reduce((sum, block) => sum + (block.type === 'tool_use' ? JSON.stringify(block.input ?? {}).length : block.type === 'text' && typeof block.text === 'string' ? block.text.length : 0), 0);
  return Math.round(chars / LEAN_ASSUMPTIONS.charsPerToken);
};

/** D: a cut of a call's output, carried into the same conversation's later prompts (its thinking blocks are kept there). */
function cutOutput(calls: Tagged[], at: Tagged, by: number, sameConversation: (call: Tagged) => boolean): void {
  if (by <= 0) return;
  at.output -= by;
  let next = true;
  for (const later of calls) {
    if (later.index <= at.index || later.drop || !sameConversation(later)) continue;
    if (next) {
      const fromWrite = Math.min(later.write, by);
      later.write -= fromWrite;
      later.read = Math.max(0, later.read - (by - fromWrite));
      next = false;
    } else later.read = Math.max(0, later.read - by);
  }
}

const costOf = (list: readonly Tagged[]): number => usd(list.filter((call) => !call.drop).reduce((sum, call) => sum + microOf(call), 0n));

/**
 * OC-29 lean on a recorded run, from the sc-4c reprice (an estimate; every step says what kind of number it is, and `notes` and
 * `LEAN_ASSUMPTIONS` list what it assumes):
 *  - threshold (decision): one review escalates a MODERATE round at four differences, a COMPLEX build phase at two;
 *  - E (rate): a COMPLEX round's agent calls from the handoff on are Sonnet's, in a new conversation from the seed the loop's
 *    own builder makes (its zooms at the run's own tokens per zoom, its text at `charsPerToken`); an escalation of the build
 *    phase goes back to Opus (high) with a cold write;
 *  - decision 2 (rate): a SIMPLE or MODERATE review's calls on Sonnet; a review with three or more differences also costs an
 *    Opus review at the recorded tokens;
 *  - F (rate): a review's fourth call is sent with `tool_choice: none`, so it writes the reviewer's messages instead of reading;
 *  - D (assumption): every lean conversation at medium (the recorded calls were high; an escalated one stays high): its
 *    thinking (output less the visible tool inputs and text) cut by `thinkingCut`, carried into the same conversation;
 *  - H (assumption): the zoom-only turns before the first measure asked in one turn (the others dropped, their output gone
 *    from the later prompts; the crops stay).
 */
export function repriceLean(run: RecordedRun, decided: Decisions = decisions(run), options: { sonnetOutputFactor?: number; thinkingCut?: number; noBack?: boolean } = {}): LeanRepriced {
  const notes: string[] = [];
  const steps: LeanRepriced['steps'] = [];
  const standardUsd = reprice(run, decided).steps.at(-1)!.usd;
  const complexPhase = run.tier === 'COMPLEX' && decided.handoff !== null;
  // The threshold: the lean rules' escalation (outside a build phase; a build phase's is applied with E).
  const base = reprice(run, decided, { escalation: complexPhase ? null : decided.escalation.lean });
  notes.push(...base.notes.filter((note) => note.startsWith('Variant')));
  const calls: Tagged[] = base.calls.map((call) => ({ ...call }));
  const total = () => costOf(calls);
  steps.push({ rule: 'threshold: MODERATE escalates at 4 review differences, a COMPLEX build phase at 2', usd: total(), kind: 'decision' });
  const { unpruned } = earlierTurnEdits(run.snapshots);
  const turns = agentTurns(unpruned);
  const recordedAgent = run.calls.filter(isAgent);

  // E: the build phase.
  let seedTokens: number | null = null;
  const h = complexPhase ? decided.handoff! : null;
  const back = complexPhase && options.noBack !== true && decided.escalation.lean && decided.escalation.lean.atCall > h! ? decided.escalation.lean.atCall : null;
  if (h !== null) {
    const perZoom: number[] = [];
    for (const turn of turns) {
      const zooms = turn.tools.filter((tool) => tool.name === 'zoom').length;
      const next = recordedAgent[turn.k + 1];
      if (zooms > 0 && zooms === turn.tools.length && next) perZoom.push((next.write - recordedAgent[turn.k]!.output) / zooms);
    }
    perZoom.sort((a, b) => a - b);
    const zoomTokens = perZoom.length > 0 ? perZoom[Math.floor(perZoom.length / 2)]! : 1000;
    const seed = decided.seed ?? { zooms: 0, textChars: 0 };
    seedTokens = Math.round(promptOf(recordedAgent[0]!) + seed.zooms * zoomTokens + seed.textChars / LEAN_ASSUMPTIONS.charsPerToken);
    const factor = options.sonnetOutputFactor ?? LEAN_ASSUMPTIONS.sonnetOutputFactor;
    const start = calls.find((call) => call.agentK !== null && call.agentK >= h && !call.drop);
    const startPrompt = start ? promptOf(start) : 0;
    let firstInPhase = true, firstBack = true;
    for (const call of calls) {
      if (call.agentK === null || call.agentK < h || call.drop) continue;
      const prompt = seedTokens + promptOf(call) - startPrompt;
      const opus = back !== null && call.agentK >= back;
      if (opus ? firstBack : firstInPhase) {
        call.write = Math.max(0, prompt - call.input);
        call.read = 0;
        if (opus) firstBack = false; else firstInPhase = false;
      } else {
        call.write = Math.min(call.write, Math.max(0, prompt - call.input));
        call.read = Math.max(0, prompt - call.write - call.input);
      }
      if (!opus) {
        call.model = AGENT_BUILD_PHASE_MODEL;
        call.output = Math.round(call.output * factor);
      } else call.model = 'claude-opus-5-5';
    }
    notes.push(`E: agent calls from ${h} on are the build phase's, on Sonnet, in a new conversation from the loop's own seed (${seed.zooms} zooms at the run's `
      + `${Math.round(zoomTokens)} tokens each, ${seed.textChars} characters of text with the whole table): about ${seedTokens} tokens; it grows as the recorded one did; output x${factor}.`);
    if (back !== null) notes.push(`E: the build phase escalates (${decided.escalation.lean!.trigger}) at agent call ${back}: back to Opus high, with a cold write of the build conversation.`);
    steps.push({ rule: 'E: Sonnet build phase', usd: total(), kind: 'rate' });
  }

  // Decision 2: a SIMPLE or MODERATE review on Sonnet; an Opus review after one with many differences.
  const sonnetReviews = run.tier === 'SIMPLE' || run.tier === 'MODERATE';
  const added: Tagged[] = [];
  if (sonnetReviews) {
    for (const call of calls) {
      if (call.review === null || call.drop) continue;
      const many = (decided.reviewCounts[call.review - 1] ?? 0) >= AGENT_LEAN_REREVIEW_DIFFERENCES;
      if (many) added.push({ ...call, index: call.index + 0.5, review: call.review + 100 });
      call.model = AGENT_LEAN_REVIEWER_MODEL;
      call.output = Math.round(call.output * LEAN_ASSUMPTIONS.sonnetReviewFactor);
    }
    calls.push(...added);
    calls.sort((a, b) => a.index - b.index);
    const kept = decided.reviewCounts.map((count, j) => `review ${j + 1}: ${count ?? '?'}`).join(', ');
    notes.push(`Decision 2: the review calls on Sonnet at the recorded tokens; ${added.length > 0 ? `the Opus review after it at the recorded tokens (${added.length} calls), as its count reaches ${AGENT_LEAN_REREVIEW_DIFFERENCES}` : 'no Opus review (below three differences)'} (${kept}).`);
    steps.push({ rule: 'decision 2: Sonnet review, Opus again at 3+ differences', usd: total(), kind: 'rate' });
  }

  // F: a review's fourth call without tools re-writes the reviewer's messages.
  let rewritten = 0;
  for (const r of new Set(calls.filter((call) => call.review !== null && !call.drop).map((call) => call.review!))) {
    const own = calls.filter((call) => call.review === r && !call.drop);
    const fourth = own[AGENT_REVIEW_MAX_CALLS_SC4C - 1];
    if (!fourth) continue;
    fourth.write += fourth.read;
    fourth.read = 0;
    rewritten += 1;
  }
  notes.push(`F: ${rewritten} review${rewritten === 1 ? '' : 's'} reach their fourth call, sent with tool_choice none (its messages written again).`);
  steps.push({ rule: 'F: last reviewer call without tools', usd: total(), kind: 'rate' });

  // D: one effort per conversation, medium, except after an escalation.
  const cutShare = options.thinkingCut ?? LEAN_ASSUMPTIONS.thinkingCut;
  const escalatedAt = complexPhase ? back : decided.escalation.lean?.atCall ?? null;
  const conversation = (call: Tagged): string => (call.review !== null ? `r${call.review}` : h !== null && call.agentK !== null && call.agentK >= h ? 'build' : 'agent');
  let cut = 0;
  // The recorded reviewer calls' efforts in ledger order (`work.calls`); an Opus review added by decision 2 counts as high.
  const recordedReviewer = new Map(calls.filter((call) => call.review !== null && call.review < 100).map((call, i) => [call.index, run.reviewerEfforts?.[i] ?? 'high']));
  for (const call of calls) {
    if (call.drop) continue;
    const reviewer = call.review !== null;
    if (!reviewer && (call.agentK === null || (escalatedAt !== null && call.agentK >= escalatedAt))) continue;
    if (reviewer && (recordedReviewer.get(call.index) ?? 'high') !== 'high') continue;
    const message = reviewer ? (run.reviews[(call.review! % 100) - 1] ?? []).filter((m) => m.role === 'assistant')[call.reviewCall ?? 0] : unpruned[2 * call.agentK! + 1];
    const by = Math.round(cutShare * Math.max(0, call.output - visibleTokens(message)));
    cut += by;
    cutOutput(calls, call, by, (other) => conversation(other) === conversation(call));
  }
  notes.push(`D: every lean conversation at medium (the recorded calls were high${escalatedAt !== null ? `; the calls from ${escalatedAt} on stay high, escalated` : ''}): ${cut} thinking tokens less at a ${Math.round(cutShare * 100)} % cut (assumed).`);
  steps.push({ rule: `D: medium throughout (${Math.round(cutShare * 100)} % thinking cut)`, usd: total(), kind: 'assumption' });

  // H: the zoom-only turns before the first measure in one turn. Conservative: batching moves their work into fewer turns, it
  // does not delete it, so their output (thinking) and their cache writes (the crops) stay; only each extra turn's re-read of
  // the prefix (its cache read and uncached input) goes.
  const firstMeasure = turns.find((turn) => turn.tools.some((tool) => tool.name === 'measure'))?.k ?? 0;
  const zoomOnly = turns.filter((turn) => turn.k < firstMeasure && turn.tools.length > 0 && turn.tools.every((tool) => tool.name === 'zoom')).map((turn) => turn.k);
  let reread = 0;
  for (const k of zoomOnly.slice(1)) {
    const call = calls.find((c) => c.agentK === k && !c.drop);
    if (!call) continue;
    reread += call.read + call.input;
    call.read = 0;
    call.input = 0;
  }
  notes.push(`H: the re-reads of ${Math.max(0, zoomOnly.length - 1)} of ${zoomOnly.length} zoom-only turns before the first measure go (${reread} tokens; assumed: their zooms asked in the first; their output and writes kept).`);
  steps.push({ rule: 'H: zooms batched before the measure (re-reads only)', usd: total(), kind: 'assumption' });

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
  // The build phase alone: its agent calls and the reviews after the handoff (the reviewer is the round's).
  const firstPhaseIndex = h === null ? null : calls.find((call) => call.agentK !== null && call.agentK >= h)?.index ?? null;
  const buildPhaseUsd = firstPhaseIndex === null ? null : costOf(calls.filter((call) => call.index >= firstPhaseIndex && call.feature !== 'capture-precheck'));
  // The sensitivities, each from the lean rules with one assumption changed (computed once: a nested estimate computes none).
  const nested = options.sonnetOutputFactor !== undefined || options.thinkingCut !== undefined || options.noBack === true;
  const effortRange = nested ? { none: total(), half: total() }
    : { none: repriceLean(run, decided, { thinkingCut: 0 }).steps.at(-1)!.usd, half: repriceLean(run, decided, { thinkingCut: 0.5 }).steps.at(-1)!.usd };
  const sonnetMoreUsd = h === null ? null : nested ? total() : repriceLean(run, decided, { sonnetOutputFactor: 1.3 }).steps.at(-1)!.usd;
  const without = back === null || nested ? null : repriceLean(run, decided, { noBack: true });
  const withoutBackUsd = without ? { total: without.steps.at(-1)!.usd, buildPhase: without.buildPhaseUsd } : null;
  return { standardUsd, steps, effortRange, sonnetMoreUsd, seedTokens, buildPhaseUsd, withoutBackUsd, breakdown, notes };
}
