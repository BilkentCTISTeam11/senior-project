/**
 * OC-30 step 0 (`sc-4f`): the offline gate on recorded DETAILED runs (paid batch 1), no AI call, no database, no storage. A run
 * folder is the batch's collect layout (kept outside git: its transcripts hold the model's text): `ai_calls.csv` (with each
 * call's time `t`), `api-run.log` (the runner's lines: "round calls N", escalations), `run-summary.json` (tier, builds),
 * `version-build_report.json` (the finished version's report: each build's recorded joint results), `s3/a/<round>/` (the
 * agent's and the reviewer's transcript snapshots) and `evidence/builds/b<k>/` (each build's `out-*.glb` and `report-*.json`).
 *
 * Parts:
 *  - `jointReplay`: every recorded build's declared joints read again on its GLB, with the rules before `sc-4f` (they must
 *    give the recorded verdicts) and with `sc-4f`'s (§5.0i J as amended in OC-30 step 0).
 *  - `step0Replay`: the loop's `sc-4f` decisions on the recorded inputs (review cap, escalation, the measure answers) and the
 *    reprice of the recorded calls under them; every step says whether it is a decision of the code, a rate on recorded tokens
 *    or an assumption.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aiCostMicroUsd } from '../../src/ai/ai-pricing';
import {
  emptyGates, parseMeasureInput, reviewCount, sameLoosely, withZooms, zoomLabelOf, type MeasureTable,
} from '../../src/photo-model/agent-gates';
import { AGENT_FINISH_NOW_CALLS, AGENT_REVIEW_MAX_CALLS_SC4C } from '../../src/photo-model/agent-loop';
import { AGENT_LEAN_REVIEWER_MODEL, AGENT_TIERS, isAgentTierName, reviewStructuralSc4f, type AgentTierName } from '../../src/photo-model/agent-tier';
import { jointChecks, jointParts, jointsUnmet, type JointResult } from '../../src/photo-model/agent-joints';
import { pieceGroups } from '../../src/photo-model/agent-pieces';
import { glbPartMeshes } from '../../src/photo-model/agent-thickness';
import { sameModelFamily } from './oc29-replay';
import type { StoredMessage } from '../../src/photo-model/agent-transcript';

const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

type Tool = { id: string; name: string; input: Record<string, unknown> };
const toolsOf = (message: StoredMessage | undefined): Tool[] => (message?.role === 'assistant'
  ? message.content.flatMap((block) => (block.type === 'tool_use' ? [{ id: String(block.id), name: String(block.name), input: (block.input ?? {}) as Record<string, unknown> }] : [])) : []);
const resultText = (message: StoredMessage | undefined, id: string): string => {
  if (message?.role !== 'user') return '';
  const block = message.content.find((entry) => entry.type === 'tool_result' && entry.tool_use_id === id);
  if (!block || block.type !== 'tool_result') return '';
  return block.content.filter((part) => part.type === 'text').map((part) => (part as { text: string }).text).join('\n');
};
/** A build tool result the worker wrote (a model, or the script's or forma's refusal), not a gate's answer. */
const WORKER_RESULT = /^(forma OK|python failed|forma (?:[a-z]+ )?(?:check )?failed|the build failed)/;

/** The agent's last transcript snapshot (the whole conversation: batch 1 never pruned, sc-4c). */
export function lastAgentMessages(dir: string): StoredMessage[] {
  const roundDir = join(dir, 's3', 'a');
  const round = readdirSync(roundDir).find((entry) => !entry.startsWith('.'))!;
  const files = readdirSync(join(roundDir, round)).filter((file) => file.startsWith('t-') && file.endsWith('.json'));
  const last = files.map((file) => ({ seq: Number(file.split('-')[1]), file })).sort((a, b) => a.seq - b.seq).at(-1)!;
  return (json(join(roundDir, round, last.file)) as { messages: StoredMessage[] }).messages;
}

/** The declared size (mm) from the opening text ("Real overall size: W 1000 mm, D 450 mm, H 800 mm"). */
export function declaredSize(messages: readonly StoredMessage[]): { W: number; D: number; H: number } {
  const first = messages[0];
  const text = first && first.role === 'user' ? first.content.map((block) => (block.type === 'text' ? block.text : '')).join(' ') : '';
  const match = /Real overall size: W (\d+(?:\.\d+)?) mm, D (\d+(?:\.\d+)?) mm, H (\d+(?:\.\d+)?) mm/.exec(text);
  if (!match) throw new Error('no declared size in the opening');
  return { W: Number(match[1]), D: Number(match[2]), H: Number(match[3]) };
}

/** The photos' sizes as the zoom answers state them ("(photo is 1080x1920)"), the usual one for a photo never zoomed. */
export function photoSizes(messages: readonly StoredMessage[]): { width: number; height: number }[] {
  const sizes = new Map<number, { width: number; height: number }>();
  for (const message of messages) {
    if (message.role !== 'user') continue;
    for (const block of message.content) if (block.type === 'tool_result') for (const part of block.content) if (part.type === 'text') {
      for (const match of part.text.matchAll(/Photo (\d+), original px[^()]*\(photo is (\d+)x(\d+)\)/g)) sizes.set(Number(match[1]), { width: Number(match[2]), height: Number(match[3]) });
    }
  }
  const usual = [...sizes.values()][0] ?? { width: 1080, height: 1920 };
  const count = Math.max(1, ...messages.flatMap((message) => (message.role === 'user' ? message.content.flatMap((block) => (block.type === 'image' && block.ref.kind === 'photo' ? [block.ref.i + 1] : [])) : [])));
  return Array.from({ length: count }, (_v, i) => sizes.get(i) ?? usual);
}

/** Each worker build of the conversation, in order (build k from 1), with the accepted table when it was asked for. */
export function buildsWithTables(messages: readonly StoredMessage[]): { build: number; table: MeasureTable | null }[] {
  const size = declaredSize(messages);
  const photos = photoSizes(messages);
  const out: { build: number; table: MeasureTable | null }[] = [];
  let zooms = emptyGates().zooms;
  let table: MeasureTable | null = null;
  let draft: MeasureTable | null = null;
  for (let i = 1; i < messages.length; i += 2) {
    const tools = toolsOf(messages[i]);
    const results = messages[i + 1];
    for (const tool of tools) {
      if (tool.name === 'measure') {
        const read = parseMeasureInput(tool.input, { photos, size, zoomed: zooms.parts, shape: true, previous: table, draft, joints: true });
        if (read.table) { table = read.table; draft = null; } else if (read.draft) draft = read.draft;
      } else if (tool.name === 'build' && WORKER_RESULT.test(resultText(results, tool.id))) out.push({ build: out.length + 1, table });
    }
    zooms = withZooms(zooms, tools.filter((tool) => tool.name === 'zoom').map((tool) => ({ photo: Number(tool.input.photo), part: zoomLabelOf(tool.input) })), 0);
  }
  return out;
}

export interface JointBuildReplay {
  build: number;
  /** The recorded results (`build_report.builds[].joints`), null when the report does not hold this build. */
  recorded: JointResult[] | null;
  /** Read again with the rules before sc-4f (must equal `recorded`) and with sc-4f's. */
  before: JointResult[];
  sc4f: JointResult[];
}

/** A result as the comparison reads it: its joint, verdict and worst value. */
export const jointKey = (result: JointResult): string => `${result.joint.a}|${result.joint.relation}|${result.joint.b}|${result.joint.face}|${result.verdict}|${result.worstMm ?? '-'}${result.missing ? `|missing ${result.missing.join(',')}` : ''}`;

/** OC-30 step 0, J: every recorded build's joints read again (see the file's comment). */
export function jointReplay(dir: string): JointBuildReplay[] {
  const messages = lastAgentMessages(dir);
  const report = existsSync(join(dir, 'version-build_report.json')) ? json(join(dir, 'version-build_report.json')) as { builds?: { build: number; joints?: JointResult[] }[] } : {};
  const out: JointBuildReplay[] = [];
  for (const { build, table } of buildsWithTables(messages)) {
    if (!table?.joints || table.joints.length === 0) continue;
    const folder = join(dir, 'evidence', 'builds', `b${build}`);
    if (!existsSync(folder)) continue;
    const glbFile = readdirSync(folder).find((file) => file.startsWith('out-') && file.endsWith('.glb'));
    const reportFile = readdirSync(folder).find((file) => file.startsWith('report-') && file.endsWith('.json'));
    if (!glbFile || !reportFile) continue;
    const built = json(join(folder, reportFile)) as { parts: { name: string; bboxMin: [number, number, number]; bboxMax: [number, number, number] }[]; merged: { keep: string; members: string[] }[] };
    const raw = glbPartMeshes(new Uint8Array(readFileSync(join(folder, glbFile))));
    if (!raw) continue;
    const kept = new Map(built.merged.flatMap((group) => group.members.map((member) => [member, group.keep] as const)));
    const groups = pieceGroups(built.parts, table.parts.map((row) => row.part));
    const find = jointParts(raw, groups, kept, sameLoosely);
    const recorded = report.builds?.find((entry) => entry.build === build)?.joints ?? null;
    out.push({ build, recorded, before: jointChecks(table.joints, find), sc4f: jointChecks(table.joints, find, { sc4f: true, parts: find.all }) });
  }
  return out;
}

export { jointsUnmet };

// ------------------------------------------------------------------------------------------------ step 0 reprice

export interface Step0Call {
  index: number; feature: string; model: string; input: number; output: number; read: number; write: number;
  /** Seconds of the day the call ended (the ledger row's time) and its duration. */
  endS: number; durS: number;
  /** The runner's "round calls N" after this call (agent and reviewer calls), null for the classifier. */
  roundCalls: number | null;
  role: 'agent' | 'reviewer' | 'precheck';
  /** The review this reviewer call belongs to (1, 2, ...). */
  review: number | null;
  /** What the reprice did with it. */
  drop?: string;
  added?: string;
}

export interface Step0Run {
  name: string;
  tier: AgentTierName;
  calls: Step0Call[];
  /** The version report's `roundCalls` (the count at the round's end) and its forced finish. */
  finalRoundCalls: number | null;
  forced: string | null;
  messages: StoredMessage[];
  /** Each review's last snapshot. */
  reviews: StoredMessage[][];
  /** The recorded escalation ("escalates X -> Opus high (TRIGGER) at round call N"). */
  escalation: { trigger: string; roundCall: number } | null;
}

const seconds = (t: string): number => {
  const [h, m, s] = t.split(':');
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
};

/** Reads a batch-1 run folder for the step-0 reprice (see the file's comment). */
export function readStep0Run(dir: string, name = dir.split('/').filter(Boolean).at(-1) ?? dir): Step0Run {
  const lines = readFileSync(join(dir, 'ai_calls.csv'), 'utf8').trim().split('\n');
  const head = lines[0]!.split(',');
  const col = (row: string[], key: string): string => row[head.indexOf(key)]!;
  const log = existsSync(join(dir, 'api-run.log')) ? readFileSync(join(dir, 'api-run.log'), 'utf8') : '';
  const counted = [...log.matchAll(/ (agent|reviewer) seq \d+ .*?round calls (\d+)\./g)].map((match) => ({ role: match[1] as 'agent' | 'reviewer', calls: Number(match[2]) }));
  let k = 0, review = 0, lastRole: string | null = null;
  const calls: Step0Call[] = lines.slice(1).map((line) => line.split(',')).map((row, index) => {
    const feature = col(row, 'feature');
    const role = feature === 'capture-build' ? 'agent' : feature === 'capture-review' ? 'reviewer' : 'precheck';
    if (role === 'reviewer' && lastRole !== 'reviewer') review += 1;
    lastRole = role === 'precheck' ? lastRole : role;
    const logged = role === 'precheck' ? null : counted[k++] ?? null;
    if (logged && logged.role !== role) throw new Error(`${name}: ledger row ${index} is ${role}, its log line ${logged.role}`);
    return {
      index, feature, model: col(row, 'model'), input: Number(col(row, 'input_tokens')), output: Number(col(row, 'output_tokens')), read: Number(col(row, 'cache_read_tokens')),
      write: Number(col(row, 'cache_write_tokens')), endS: seconds(col(row, 't')), durS: Number(col(row, 'duration_ms')) / 1000, roundCalls: logged?.calls ?? null, role,
      review: role === 'reviewer' ? review : null,
    };
  });
  const summary = json(join(dir, 'run-summary.json')) as { tier: string };
  if (!isAgentTierName(summary.tier)) throw new Error(`${name}: tier ${summary.tier}`);
  const report = existsSync(join(dir, 'version-build_report.json')) ? json(join(dir, 'version-build_report.json')) as { roundCalls?: number; forced?: string | null } : {};
  const roundDir = join(dir, 's3', 'a');
  const round = readdirSync(roundDir).find((entry) => !entry.startsWith('.'))!;
  const files = readdirSync(join(roundDir, round)).filter((file) => file.endsWith('.json'));
  const reviews: StoredMessage[][] = [];
  for (let j = 1; ; j++) {
    const own = files.filter((file) => file.startsWith(`c${j}-`)).map((file) => ({ seq: Number(file.split('-')[1]), file })).sort((a, b) => a.seq - b.seq);
    if (own.length === 0) break;
    reviews.push((json(join(roundDir, round, own.at(-1)!.file)) as { messages: StoredMessage[] }).messages);
  }
  const escalated = /escalates \w+ -> Opus high \((\w+)\) at round call (\d+)/.exec(log);
  return {
    name, tier: summary.tier, calls, finalRoundCalls: typeof report.roundCalls === 'number' ? report.roundCalls : null, forced: report.forced ?? null,
    messages: lastAgentMessages(dir), reviews, escalation: escalated ? { trigger: escalated[1]!, roundCall: Number(escalated[2]) } : null,
  };
}

const priced = (call: Pick<Step0Call, 'model' | 'input' | 'output' | 'read' | 'write'>): bigint =>
  aiCostMicroUsd(call.model, { inputTokens: call.input, outputTokens: call.output, cacheReadTokens: call.read, cacheWriteTokens: call.write });
const usdOf = (micro: bigint): number => Math.round(Number(micro) / 1000) / 1000;
const costOf = (calls: readonly Step0Call[]): number => usdOf(calls.filter((call) => !call.drop).reduce((sum, call) => sum + priced(call), 0n));
const promptOf = (call: Pick<Step0Call, 'input' | 'read' | 'write'>): number => call.input + call.read + call.write;
/** A review's answer (its last assistant text holding JSON), or null when it gave none. */
const answerOf = (messages: readonly StoredMessage[]): string | null => {
  for (const message of [...messages].reverse()) {
    if (message.role !== 'assistant') continue;
    const text = message.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
    if (text.includes('{')) return text;
  }
  return null;
};

export interface Step0Result {
  name: string;
  tier: AgentTierName;
  recordedUsd: number;
  /** Each step's cumulative total and what kind of number it is. */
  steps: { rule: string; usd: number; kind: 'decision' | 'rate' | 'addition' | 'assumption' }[];
  /** The total of decisions, rates and additions (the stop/go's number), and with the assumptions too. */
  sc4fUsd: number;
  withAssumptionsUsd: number;
  /** Counts the runner wrote for calls never sent (S0.1): inside the round and after its last call. */
  phantom: { during: number; after: number };
  review: { startAt: number | null; cap: number | null; recordedCalls: number; answered: boolean; recordedCut: boolean; completes: boolean | null; added: number };
  escalation: { recorded: string | null; sc4f: 'REVIEW_DIFFERENCES' | null; structural: (number | null)[]; counts: (number | null)[] };
  notes: string[];
}

/**
 * OC-30 step 0: the recorded calls repriced under sc-4f's rules (see S0.8 of the spec). `lean`: the round runs with
 * `PHOTO_MODEL_COST_MODE=lean` (in sc-4f: the Sonnet review only).
 */
export function step0Replay(run: Step0Run, options: { lean: boolean } = { lean: true }): Step0Result {
  const notes: string[] = [];
  const calls: Step0Call[] = run.calls.map((call) => ({ ...call }));
  const recordedUsd = costOf(calls);
  const steps: Step0Result['steps'] = [];
  const step = (rule: string, kind: Step0Result['steps'][number]['kind']) => steps.push({ rule, usd: costOf(calls), kind });
  const tier = AGENT_TIERS[run.tier];
  const agentCalls = calls.filter((call) => call.role === 'agent');

  // S0.1 / S0.2.1: the counts of calls never sent (AI_BUSY), as the runner's lines show them.
  let during = 0, previous = 1;
  for (const call of calls) {
    if (call.roundCalls === null) continue;
    during += Math.max(0, call.roundCalls - previous - 1);
    previous = call.roundCalls;
  }
  const after = run.finalRoundCalls === null ? 0 : Math.max(0, run.finalRoundCalls - previous);

  // S0.2.1-2 (decision, rate): the idle gap a refused try made. A call whose cache read collapsed after a gap over 5 minutes in
  // which the runner counted refused tries reads its prefix instead of writing it again (the gap is gone with the tries).
  let rewritten = 0;
  const conversation = (call: Step0Call): string => (call.role === 'reviewer' ? `r${call.review}` : call.role);
  for (const [i, call] of calls.entries()) {
    if (call.role === 'precheck' || call.roundCalls === null) continue;
    const before = calls.slice(0, i).reverse().find((other) => conversation(other) === conversation(call));
    if (!before || before.roundCalls === null) continue;
    const gap = call.endS - call.durS - before.endS;
    const refusedTries = calls.slice(0, i).reverse().find((other) => other.roundCalls !== null);
    const tries = refusedTries && refusedTries.roundCalls !== null ? call.roundCalls - refusedTries.roundCalls - 1 : 0;
    if (gap <= 300 || tries < 1 || call.read >= 0.5 * promptOf(before)) continue;
    const prefix = Math.min(promptOf(before), call.read + call.write);
    const moved = prefix - call.read;
    call.read += moved;
    call.write -= moved;
    rewritten += moved;
  }
  notes.push(`S0.2.1-2: ${rewritten} tokens of cold re-writes after gaps over 5 min with refused tries in them read instead (the tries are given back and the round admitted with its vendor's calls served).`);
  step('S0.2.1-2 no idle gap from refused tries', 'rate');

  // S0.3 (decision): the recorded escalation, if sc-4f's structural rule does not make it.
  const reviewedParts = (j: number): string[] => {
    // The build the check reviewed: the last worker build before the j-th check.
    let checks = 0;
    let lastParts: string[] = [];
    for (let i = 1; i < run.messages.length; i += 2) {
      for (const tool of toolsOf(run.messages[i])) {
        const result = resultText(run.messages[i + 1], tool.id);
        if (tool.name === 'build' && result.startsWith('forma OK')) {
          lastParts = [...result.matchAll(/\n- ([^ \[]+) \[/g)].map((match) => match[1]!);
        } else if (tool.name === 'check' && ++checks === j) return lastParts;
      }
    }
    return lastParts;
  };
  const answers = run.reviews.map(answerOf);
  const structural = answers.map((answer, j) => (answer === null ? null : reviewStructuralSc4f(answer, reviewedParts(j + 1))));
  const counts = answers.map((answer) => (answer === null ? null : reviewCount(answer)));
  const sc4fEscalates = run.tier === 'MODERATE' && structural.some((value) => (value ?? 0) >= 1) ? 'REVIEW_DIFFERENCES' as const : null;
  if (run.escalation?.trigger === 'REVIEW_DIFFERENCES' && !sc4fEscalates) {
    let first = true;
    for (const call of calls) {
      if (call.role !== 'agent' || sameModelFamily(call.model, tier.model)) continue;
      if (first && call.read === 0) {
        const fresh = Math.min(call.write, 3000);
        call.read = call.write - fresh;
        call.write = fresh;
      }
      first = false;
      call.model = tier.model;
    }
    notes.push(`S0.3: the recorded REVIEW_DIFFERENCES escalation is not made (structural ${JSON.stringify(structural)}, counts ${JSON.stringify(counts)}): the Opus agent calls priced on ${tier.model} at the same tokens, the cold write read.`);
  }
  step('S0.3 escalation only on a structural difference', 'decision');

  // S0.2.3-4 and S0.8 (addition): a review cut for want of calls completes inside its cap; a finding left unapplied gets its rebuild.
  const firstReviewer = calls.find((call) => call.role === 'reviewer');
  const startAt = firstReviewer ? calls.filter((call) => call.index < firstReviewer.index).length : null;
  const cap = startAt === null ? null : Math.min(AGENT_REVIEW_MAX_CALLS_SC4C, tier.callCap - startAt - AGENT_FINISH_NOW_CALLS - 1);
  const recordedCalls = calls.filter((call) => call.review === 1).length;
  const answered = answers[0] !== null && answers[0] !== undefined;
  const recordedCut = firstReviewer !== undefined && !answered;
  let added = 0;
  const lastAgent = agentCalls.at(-1)!;
  const lastBuild = [...agentCalls].reverse().find((call) => toolsOf(run.messages[2 * agentCalls.indexOf(call) + 1]).some((tool) => tool.name === 'build')) ?? lastAgent;
  const warm = (from: Step0Call, at: number, why: string, output = from.output): Step0Call => ({ ...from, index: at, output, read: promptOf(lastAgent) + lastAgent.output, write: Math.min(from.write, 3000), added: why });
  if (recordedCut && cap !== null && cap > recordedCalls) {
    // The reviewer asked for zooms in its last recorded call; it answers in the next (at the latest at its cap, without tools).
    const last = calls.filter((call) => call.review === 1).at(-1)!;
    calls.push({ ...last, index: last.index + 0.1, read: last.read + last.write, added: 'review answers' });
    added += 1;
    notes.push(`S0.2.3-4: review 1 was cut after ${recordedCalls} calls by counts of refused tries; with its cap of ${cap} it answers: 1 call added at its last call's tokens, cache warm.`);
  }
  // A round ended or told to finish by the counts of refused tries, with calls really left and a review that found something
  // (or one that now answers): one rebuild, and the finish a forced end did not make.
  const toldToFinish = run.messages.some((message) => message.role === 'user' && message.content.some((block) => block.type === 'text' && block.text.startsWith('Calls nearly used')));
  const realCalls = calls.filter((call) => !call.added).length;
  const cutShort = (toldToFinish || run.forced === 'CALL_CAP') && realCalls < tier.callCap - AGENT_FINISH_NOW_CALLS - 1;
  if (cutShort && (added > 0 || (answered && (counts[0] ?? 0) > 0))) {
    calls.push(warm(lastBuild, lastAgent.index + 0.5, 'rebuild for the review'));
    if (run.forced === 'CALL_CAP') calls.push(warm(lastAgent, lastAgent.index + 0.6, 'finish', Math.min(lastAgent.output, 1000)));
    notes.push(`S0.8: the round was ${run.forced === 'CALL_CAP' ? 'ended (CALL_CAP)' : 'told to finish'} by counts of refused tries with ${realCalls} real calls of ${tier.callCap}: one rebuild${run.forced === 'CALL_CAP' ? ' and a finish' : ''} added at the recorded build's tokens, cache warm.`);
  }
  step('S0.2.3-4 review inside its cap, finding applied', 'addition');


  // S0.4 (rate): a SIMPLE or MODERATE round's review on Sonnet (no Opus re-review).
  if (options.lean && (run.tier === 'SIMPLE' || run.tier === 'MODERATE')) {
    // Only reviews before an escalation sc-4f keeps (an escalated round's review stays the tier's: code review).
    const keptAt = run.escalation && sc4fEscalates ? calls.find((call) => call.role === 'agent' && !sameModelFamily(call.model, tier.model))?.index ?? Infinity : Infinity;
    for (const call of calls) if (call.role === 'reviewer' && call.index < keptAt) call.model = AGENT_LEAN_REVIEWER_MODEL;
    notes.push('S0.4: the review on Sonnet at the recorded tokens (no Opus re-review).');
  }
  step('S0.4 Sonnet review (lean)', 'rate');
  const sc4fUsd = costOf(calls);

  const photos = photoSizes(run.messages);
  // S0.5 (assumption): a measure refused again for a row's kind or range after the answer that would have named a kind that holds it.
  let measureDrops = 0;
  const size = declaredSize(run.messages);
  let zooms = emptyGates().zooms;
  let table: MeasureTable | null = null, draft: MeasureTable | null = null;
  let lastRefusedRows: Set<string> | null = null;
  for (let i = 1; i < run.messages.length; i += 2) {
    const tools = toolsOf(run.messages[i]);
    const measure = tools.find((tool) => tool.name === 'measure');
    if (measure) {
      const read = parseMeasureInput(measure.input, { photos, size, zoomed: zooms.parts, shape: true, previous: table, draft, joints: true, sc4f: true });
      const rows = new Set([...read.text.matchAll(/\n- ([^:\n]+): (?:kind \w+ does not fit|a thickness of|\d[\d.]* mm is outside)/g)].map((match) => match[1]!));
      const fits = /which holds? \d/.test(read.text);
      if (lastRefusedRows && rows.size > 0 && [...rows].every((row) => lastRefusedRows!.has(row)) && !read.table) {
        const call = agentCalls[(i - 1) / 2];
        if (call && !call.drop) { call.drop = 'S0.5: refused again after a line naming a kind that holds it'; measureDrops += 1; }
      }
      lastRefusedRows = rows.size > 0 && fits ? rows : null;
      if (read.table) { table = read.table; draft = null; } else if (read.draft) draft = read.draft;
    }
    zooms = withZooms(zooms, tools.filter((tool) => tool.name === 'zoom').map((tool) => ({ photo: Number(tool.input.photo), part: zoomLabelOf(tool.input) })), 0);
  }
  notes.push(`S0.5 (assumption): ${measureDrops} measure call(s) dropped: refused again on the rows whose earlier answer named a kind that holds the value.`);
  step('S0.5 measure refusals in one answer', 'assumption');

  return {
    name: run.name, tier: run.tier, recordedUsd, steps, sc4fUsd, withAssumptionsUsd: costOf(calls), phantom: { during, after },
    review: { startAt, cap, recordedCalls, answered, recordedCut, completes: firstReviewer ? answered || (cap !== null && cap >= 2) : null, added },
    escalation: { recorded: run.escalation?.trigger ?? null, sc4f: sc4fEscalates, structural, counts }, notes,
  };
}
