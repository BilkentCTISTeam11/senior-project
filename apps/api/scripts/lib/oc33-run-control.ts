/**
 * OC-33: the offline replay of recorded DETAILED runs under `sc-5g`'s run control. No AI call, no database, no storage. A run folder is the
 * batch's collect layout, kept outside git (`ai_calls.csv`, `s3/a/<round>/t-*.json` and `c1-*.json`, `version-*.json`, `work.json`).
 *
 * Every figure says what it is. *Counted*: calls the rules do not make (the loop's own `zoomRoom` on the recorded turns), the smaller
 * cache reads after them, and the calls the rules add, all at recorded tokens. *Assumed*: what the model writes at another effort,
 * where the thinking of a removed turn goes, that a refused calculator is not written again, and the rest of a run that was cancelled.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aiCostMicroUsd } from '../../src/ai/ai-pricing';
import { emptyGates, parseMeasureInput, sameLoosely, withZooms, zoomLabelOf } from '../../src/photo-model/agent-gates';
import { isCalculation, newRunControl, zoomRoom, type RunControl } from '../../src/photo-model/agent-run-control';
import { AGENT_TIERS, isAgentTierName, type AgentTierName } from '../../src/photo-model/agent-tier';
import { imageCount, type StoredMessage } from '../../src/photo-model/agent-transcript';
import { PICK_ASK_AREA } from '../../src/photo-model/material-pick';
import { declaredSize, photoSizes } from './oc30-step0';

interface Call { model: string; input: number; output: number; read: number; write: number; role: 'agent' | 'reviewer' | 'classifier'; k: number }
interface Tool { id: string; name: string; input: Record<string, unknown> }
export interface Oc33Run { name: string; tier: AgentTierName; calls: Call[]; messages: StoredMessage[]; reviewVerdict: boolean | null; bareArea: number | null; finished: boolean }

const json = (file: string): Record<string, unknown> | null => { try { return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { return null; } };
const latest = (dir: string, prefix: string): StoredMessage[] | null => {
  const files = readdirSync(dir).filter((file) => file.startsWith(`${prefix}-`) && file.endsWith('.json')).sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1]));
  return files.length > 0 ? (json(join(dir, files.at(-1)!))!.messages as StoredMessage[]) : null;
};
const toolsOf = (message: StoredMessage | undefined): Tool[] => (message?.role === 'assistant'
  ? message.content.flatMap((block) => (block.type === 'tool_use' ? [{ id: String(block.id), name: String(block.name), input: (block.input ?? {}) as Record<string, unknown> }] : [])) : []);

export function readOc33Run(dir: string, name: string): Oc33Run {
  const [head, ...rows] = readFileSync(join(dir, 'ai_calls.csv'), 'utf8').trim().split('\n').map((line) => line.split(','));
  const at = (row: string[], column: string): string => row[head!.indexOf(column)] ?? '';
  const counts = { agent: 0, reviewer: 0, classifier: 0 };
  const calls = rows.filter((row) => at(row, 'outcome') === 'success').map((row): Call => {
    const role = at(row, 'feature') === 'capture-build' ? 'agent' as const : at(row, 'feature') === 'capture-review' ? 'reviewer' as const : 'classifier' as const;
    return { model: at(row, 'model'), input: Number(at(row, 'input_tokens')), output: Number(at(row, 'output_tokens')), read: Number(at(row, 'cache_read_tokens')), write: Number(at(row, 'cache_write_tokens')), role, k: counts[role]++ };
  });
  const root = join(dir, 's3', 'a');
  const round = join(root, readdirSync(root)[0]!);
  const messages = latest(round, 't')!;
  const review = latest(round, 'c1');
  const report = json(join(dir, 'version-build_report.json')), work = json(join(dir, 'work.json')), draft = json(join(dir, 'version-draft.json')), summary = json(join(dir, 'run-summary.json'));
  const tier = [report?.tier, work?.tier, summary?.tier].find(isAgentTierName) ?? 'COMPLEX';
  const picks = (draft?.library as { picks?: { class: string | null; area: number; reference: { origin: string } }[] } | undefined)?.picks;
  const last = review?.at(-1);
  return {
    name, tier, calls, messages, finished: report !== null && report.tier !== undefined,
    reviewVerdict: review ? last!.role === 'assistant' && toolsOf(last).length === 0 : null,
    bareArea: picks ? picks.filter((pick) => !['metal', 'glass', 'mirror'].includes(pick.class ?? '') && pick.reference.origin.startsWith('NO_REGION') && pick.area >= 0.03).reduce((sum, pick) => sum + pick.area, 0) : null,
  };
}

const priced = (calls: readonly Call[]): number => calls.reduce((sum, call) => sum + Number(aiCostMicroUsd(call.model, { inputTokens: call.input, outputTokens: Math.round(call.output), cacheReadTokens: Math.round(call.read), cacheWriteTokens: Math.round(call.write) })), 0) / 1e6;

/** `calls` of one conversation without those `drop` names: the first kept call after a gap writes what the gap's first would have; the later ones read less. */
function without(calls: readonly Call[], drop: ReadonlySet<number>): Call[] {
  const kept: Call[] = [];
  let less = 0;
  for (let i = 0; i < calls.length; i++) {
    if (drop.has(i)) {
      let end = i;
      while (drop.has(end + 1)) end += 1;
      const first = calls[i]!, next = calls[end + 1];
      if (next) {
        const gap = calls.slice(i + 1, end + 2).reduce((sum, call) => sum + call.write, 0);
        kept.push({ ...next, read: Math.max(0, first.read - less), write: first.write });
        less += gap;
        i = end + 1;
      } else i = end;
      continue;
    }
    kept.push(less === 0 ? calls[i]! : { ...calls[i]!, read: Math.max(0, calls[i]!.read - less) });
  }
  return kept;
}

/** The same calls at another effort: `factor` on what was written; what is not written is not read again either. */
function atEffort(calls: readonly Call[], factor: number): Call[] {
  let less = 0, before = 0;
  return calls.map((call) => {
    const write = Math.max(0, call.write - before);
    const read = Math.max(0, call.read - less);
    less += call.write - write;
    before = call.output * (1 - factor);
    return { ...call, output: call.output * factor, read, write };
  });
}

export interface Oc33Result {
  name: string; tier: AgentTierName; recorded: number;
  /** Regions and zoom turns before the first `measure`: recorded, and under the budget. */
  before: { regions: number; turns: number }; after: { regions: number; turns: number };
  removed: { zoomTurns: number; regionsCut: number; reviewCalls: number }; added: string[];
  counted: number;
  outputs: { recorded: number; kept: number; removed: number };
  calculators: number;
  /** The first `measure` read again with only the regions the budget admits: refusals for "not zoomed for this part" and parts no region names. */
  firstMeasure: { notZoomed: [number, number]; unseen: [number, number]; parts: number } | null;
  /** The assumed total at an effort factor on the agent's output. */
  assumed(factor: number): number;
}

export function replayOc33(run: Oc33Run, rest: Oc33Run | null = null): Oc33Result {
  const agent = run.calls.filter((call) => call.role === 'agent'), reviewer = run.calls.filter((call) => call.role === 'reviewer'), classifier = run.calls.filter((call) => call.role === 'classifier');
  const photos = photoSizes(run.messages), size = declaredSize(run.messages), needPhotos = Math.min(3, photos.length);
  let control: RunControl = newRunControl(), images = imageCount(run.messages.slice(0, 1)), passing = false;
  let zooms = emptyGates().zooms, all = emptyGates().zooms;
  const drop = new Set<number>(), calculators = new Set<number>();
  const before = { regions: 0, turns: 0 }, after = { regions: 0, turns: 0 };
  let regionsCut = 0, firstMeasure: Oc33Result['firstMeasure'] = null, measuredRaw = false, carried = 0, measureAt: number | null = null;
  for (let i = 1; i < run.messages.length; i += 2) {
    const k = (i - 1) / 2;
    const tools = toolsOf(run.messages[i]), answer = run.messages[i + 1];
    const asked = tools.filter((tool) => tool.name === 'zoom').map((tool) => ({ photo: Number(tool.input.photo), part: zoomLabelOf(tool.input) }));
    const others = tools.filter((tool) => tool.name !== 'zoom');
    if (asked.length > 0 && !measuredRaw) { before.regions += asked.length; before.turns += 1; }
    const measure = others.find((tool) => tool.name === 'measure');
    if (measure && !measuredRaw) {
      measuredRaw = true;
      measureAt = k;
      const read = (labels: typeof zooms) => {
        const { text } = parseMeasureInput(measure.input, { photos, size, zoomed: labels.parts, shape: true, previous: null, draft: null, joints: true, sc4f: true });
        const names = (Array.isArray(measure.input.parts) ? measure.input.parts : []).map((part) => String((part as { part?: unknown }).part));
        return { not: (text.match(/which you have not zoomed for this part/g) ?? []).length, unseen: names.filter((name) => !labels.parts.some((entry) => sameLoosely(entry.part, name))).length, parts: names.length };
      };
      const raw = read(all), capped = read(zooms);
      firstMeasure = { notZoomed: [raw.not, capped.not], unseen: [raw.unseen, capped.unseen], parts: raw.parts };
    }
    all = withZooms(all, asked, 0);
    if (asked.length > 0) {
      const room = zoomRoom({ control, zooms: zooms.n, minZooms: AGENT_TIERS[run.tier].minZooms, photos: zooms.photos.length, needPhotos, images, hasPassing: passing });
      const shown = asked.slice(0, room.left);
      regionsCut += asked.length - shown.length;
      if (shown.length === 0 && others.length === 0) { drop.add(k); carried += agent[k]?.output ?? 0; } else {
        zooms = withZooms(zooms, shown, 0);
        images += shown.length;
        if (!control.measured && shown.length > 0) { control = { ...control, zoomTurns: control.zoomTurns + 1 }; after.regions += shown.length; after.turns += 1; }
      }
    }
    if (measure) control = { ...control, measured: true, ...(control.measured ? {} : { mark: zooms.n }) };
    for (const tool of others) {
      if (tool.name === 'build' && isCalculation(String(tool.input.language), String(tool.input.code))) { calculators.add(k); continue; }
      if (tool.name === 'build' || tool.name === 'check' || tool.name === 'finish') control = { ...control, mark: zooms.n };
      const result = answer?.role === 'user' ? answer.content.find((block) => block.type === 'tool_result' && block.tool_use_id === tool.id) : undefined;
      const text = result?.type === 'tool_result' ? result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n') : '';
      if (tool.name === 'build' && text.startsWith('forma OK')) { images += 3; passing ||= !text.includes('Must be fixed before finish'); }
    }
  }
  const agentKept = without(agent, drop);
  const added: string[] = [];
  // A review has two turns at most: its first and its last call; the last is sent without tools, which writes its messages anew.
  const reviewDrop = new Set(reviewer.map((_call, i) => i).filter((i) => i > 0 && i < reviewer.length - 1));
  const reviewKept = without(reviewer, reviewDrop).map((call, i) => (i === 0 ? call : { ...call, read: 0, write: call.write + call.read }));
  const extra: Call[] = [];
  const lastAgent = agent.at(-1)!, prompt = lastAgent.read + lastAgent.write;
  const callsWith = (name: string) => agent.filter((_call, k) => toolsOf(run.messages[2 * k + 1]).some((tool) => tool.name === name));
  if (run.reviewVerdict === false) {
    const build = callsWith('build').at(-1)!, verify = Math.min(1500, build.output);
    extra.push({ ...build, input: 2, output: verify, read: prompt, write: 1500, k: -1 }, { ...build, input: 2, read: prompt + 1500, write: 3500, k: -1 });
    added.push('the verdict it now gets: one zoom turn and one build');
  }
  if ((run.bareArea ?? 0) >= PICK_ASK_AREA) {
    const finish = callsWith('finish').at(-1)!;
    extra.push({ ...finish, input: 2, read: prompt, write: 1000, k: -1 });
    added.push(`materials without a region cover ${Math.round(run.bareArea! * 100)} %: one more finish`);
  }
  const counted = priced([...classifier, ...agentKept, ...extra, ...reviewKept]);
  const output = (calls: readonly Call[]): number => calls.reduce((sum, call) => sum + call.output, 0);
  return {
    name: run.name, tier: run.tier, recorded: priced(run.calls), before, after, removed: { zoomTurns: drop.size, regionsCut, reviewCalls: reviewDrop.size }, added, counted,
    outputs: { recorded: output(agent), kept: output(agentKept), removed: carried }, calculators: calculators.size, firstMeasure,
    assumed: (factor) => {
      // Not written again after the first: the later calculators go too. Half of what the removed turns wrote moves into the measure.
      const keep = [...calculators].slice(1);
      // What moves there is written to the cache by the next call and read by every later one.
      let behind = -1;
      const lean = without(agent, new Set([...drop, ...keep])).map((call) => {
        if (call.k === measureAt) { behind = 0; return { ...call, output: call.output + carried / 2 }; }
        if (behind < 0) return call;
        behind += 1;
        return behind === 1 ? { ...call, write: call.write + carried / 2 } : { ...call, read: call.read + carried / 2 };
      });
      const tail = rest ? restOf(rest) : [];
      const calls = [...atEffort(lean, factor), ...atEffort(tail.filter((call) => call.role === 'agent'), factor), ...tail.filter((call) => call.role === 'reviewer'), ...extra.map((call) => ({ ...call, output: call.output * factor }))];
      return priced([...classifier, ...calls, ...reviewKept]);
    },
  };
}
/** A cancelled run's rest, taken from the same product's recorded one: from its first build on. */
function restOf(run: Oc33Run): Call[] {
  const agent = run.calls.filter((call) => call.role === 'agent');
  const from = agent.findIndex((_call, k) => toolsOf(run.messages[2 * k + 1]).some((tool) => tool.name === 'build'));
  return [...agent.slice(from), ...run.calls.filter((call) => call.role === 'reviewer')].map((call) => ({ ...call, model: call.model.replace('-5-5', '-5-6') }));
}

export const runDirs = (root: string): string[] => readdirSync(root).filter((name) => /^M\d/.test(name) && existsSync(join(root, name, 'ai_calls.csv'))).sort();
/** Every recorded build program under a folder, by file name. */
export function programs(root: string): { file: string; code: string }[] {
  const out: { file: string; code: string }[] = [];
  const walk = (dir: string): void => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const path = join(dir, entry.name); if (entry.isDirectory()) walk(path); else if (entry.name === 'source.py') out.push({ file: path, code: readFileSync(path, 'utf8') }); } };
  walk(root);
  return out;
}
