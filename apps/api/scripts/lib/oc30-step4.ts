/**
 * OC-30 step 4 (`sc-5a`): the code-only checks V1 on the stored builds of a recorded DETAILED run (paid batch 1), no AI call,
 * no database, no storage. A run folder is the batch's collect layout (kept outside git: its transcripts hold the model's
 * text): `evidence/builds/b<k>/` (each build's `out-*.glb` and `report-*.json`) and `s3/a/<round>/` (the agent's last
 * transcript snapshot: the reviews and the declared joints).
 *
 * Per build, in the round's order, as the loop reads them (`v1Check`, the loop's own path): the hidden parts (with the parts an
 * earlier build showed), the mirror twins, what changed since the last review before it, and the declared joints with the
 * `sc-4f` and the `sc-5a` rules.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sameLoosely } from '../../src/photo-model/agent-gates';
import { jointChecks, jointParts, type JointResult } from '../../src/photo-model/agent-joints';
import { pieceGroups } from '../../src/photo-model/agent-pieces';
import { glbPartMeshes, type PartMesh } from '../../src/photo-model/agent-thickness';
import { twinPairs, twinRead, type TwinPair } from '../../src/photo-model/agent-twins';
import { SC5A_TEXT } from '../../src/photo-model/agent-prompts';
import { hiddenParts, reviewDrift, reviewNamedParts, v1Check, type HiddenPart, type ReviewDrift, type SightPart, type V1Entry } from '../../src/photo-model/agent-v1';
import { glbTransparentParts, partVisibility } from '../../src/photo-model/agent-visibility';
import type { StoredMessage } from '../../src/photo-model/agent-transcript';
import { buildsWithTables, lastAgentMessages } from './oc30-step0';

const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
type Tool = { id: string; name: string };
const toolsOf = (message: StoredMessage | undefined): Tool[] => (message?.role === 'assistant'
  ? message.content.flatMap((block) => (block.type === 'tool_use' ? [{ id: String(block.id), name: String(block.name) }] : [])) : []);
/** A tool result's text, in whichever later user message holds it. */
function resultText(messages: readonly StoredMessage[], from: number, id: string): string {
  for (let i = from; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role !== 'user') continue;
    const block = message.content.find((entry) => entry.type === 'tool_result' && entry.tool_use_id === id);
    if (block && block.type === 'tool_result') return block.content.filter((part) => part.type === 'text').map((part) => (part as { text: string }).text).join('\n');
  }
  return '';
}
const WORKER_RESULT = /^(forma OK|python failed|forma (?:[a-z]+ )?(?:check )?failed|the build failed)/;

/** The reviews of a conversation: the build each reviewed (the last worker build before it) and the parts its answer names. */
export function reviewsOf(messages: readonly StoredMessage[]): { build: number; named: string[] }[] {
  const out: { build: number; named: string[] }[] = [];
  let builds = 0;
  for (let i = 1; i < messages.length; i += 2) {
    for (const tool of toolsOf(messages[i])) {
      if (tool.name === 'build' && WORKER_RESULT.test(resultText(messages, i + 1, tool.id))) builds += 1;
      else if (tool.name === 'check' && builds > 0) {
        // The loop reads the raw answer; the agent's copy holds the same JSON (`agentReviewCopy` keeps differences, missing,
        // invented and the parts not ok). An answer that does not read: no drift (as the loop).
        const named = reviewNamedParts(resultText(messages, i + 1, tool.id));
        if (named) out.push({ build: builds, named });
      }
    }
  }
  return out;
}

export interface V1Build {
  build: number;
  parts: number;
  /** The V1 reading's time (visibility, twins, drift), ms. */
  ms: number;
  /** The lines the agent would read, and the build log's entry (`v1Check`, the loop's path). */
  lines: string[];
  entry: V1Entry;
  /** Null: the reading could not be made (past its bound). */
  hidden: HiddenPart[] | null;
  hiddenOthers: string[];
  twins: TwinPair[];
  drift: ReviewDrift | null;
  joints: { sc4f: JointResult[]; sc5a: JointResult[] } | null;
}

/** A build's meshes and report from its folder; null when it has no model. */
export function readStoredBuild(dir: string, build: number): { meshes: PartMesh[]; glb: Uint8Array; report: { parts: { name: string; bboxMin: [number, number, number]; bboxMax: [number, number, number] }[]; merged: { keep: string; members: string[] }[] } } | null {
  const folder = join(dir, 'evidence', 'builds', `b${build}`);
  if (!existsSync(folder)) return null;
  const glbFile = readdirSync(folder).find((file) => file.startsWith('out-') && file.endsWith('.glb'));
  const reportFile = readdirSync(folder).find((file) => file.startsWith('report-') && file.endsWith('.json'));
  if (!glbFile || !reportFile) return null;
  const glb = new Uint8Array(readFileSync(join(folder, glbFile)));
  const meshes = glbPartMeshes(glb);
  return meshes ? { meshes, glb, report: json(join(folder, reportFile)) as never } : null;
}

/**
 * V1 on every stored build of a run, in order. `edit` changes a build's meshes before they are read (the seeded asymmetry).
 */
export function v1Replay(dir: string, edit?: (build: number, meshes: PartMesh[]) => PartMesh[]): V1Build[] {
  const messages = lastAgentMessages(dir);
  const reviews = reviewsOf(messages);
  const tables = new Map(buildsWithTables(messages).map((entry) => [entry.build, entry.table]));
  const builds = readdirSync(join(dir, 'evidence', 'builds')).map((name) => Number(name.slice(1))).filter(Number.isInteger).sort((a, b) => a - b);
  let seen = new Map<string, number>();
  const sights = new Map<number, SightPart[]>();
  const lined = new Set<number>();
  const out: V1Build[] = [];
  for (const build of builds) {
    const stored = readStoredBuild(dir, build);
    if (!stored) continue;
    const meshes = edit ? edit(build, stored.meshes) : stored.meshes;
    const table = tables.get(build) ?? null;
    const groups = table ? pieceGroups(stored.report.parts, table.parts.map((row) => row.part)) : [];
    // The last review before this build, of an earlier build whose sight was read (the loop keeps it once the review ended).
    const review = [...reviews].reverse().find((entry) => entry.build < build && sights.has(entry.build));
    const started = Date.now();
    // The loop's own path (`AgentLoop.v1Of`): the same input, the same texts.
    const result = v1Check(build, {
      meshes, transparent: glbTransparentParts(stored.glb), seenBefore: seen,
      reviewed: review ? { build: review.build, parts: sights.get(review.build)!, named: review.named, lined: lined.has(review.build) } : null,
      partOf: new Map(groups.flatMap((group) => group.pieces.map((piece) => [piece, group.part] as const))), same: sameLoosely, text: SC5A_TEXT,
    }, partVisibility, twinRead);
    if (result.driftLined && review) lined.add(review.build);
    const ms = Date.now() - started;
    // The details the lines are made of, for the printout (the reading again: the replay only).
    const reading = partVisibility(meshes, glbTransparentParts(stored.glb));
    const hidden = reading ? hiddenParts(reading, meshes, seen) : null;
    const twins = twinPairs(meshes);
    const drift = review && result.sight ? reviewDrift({ build: review.build, parts: sights.get(review.build)! }, result.sight, review.named, sameLoosely) : null;
    seen = result.seen;
    if (result.sight) sights.set(build, result.sight);
    let joints: V1Build['joints'] = null;
    if (table?.joints && table.joints.length > 0) {
      const kept = new Map(stored.report.merged.flatMap((group) => group.members.map((member) => [member, group.keep] as const)));
      const find = jointParts(meshes, groups, kept, sameLoosely);
      joints = { sc4f: jointChecks(table.joints, find, { sc4f: true, parts: find.all }), sc5a: jointChecks(table.joints, find, { sc4f: true, sc5a: true, parts: find.all }) };
    }
    out.push({ build, parts: meshes.length, ms, lines: result.lines, entry: result.entry, hidden: hidden?.lines ?? null, hiddenOthers: hidden?.others ?? [], twins, drift, joints });
  }
  return out;
}

/**
 * The seeded asymmetry: `b` of a twin pair moved outward by `mm` along x (an offset), or its outer half widened by `mm` (its
 * vertices beyond its centre moved outward).
 */
export function seeded(meshes: readonly PartMesh[], part: string, mm: number, how: 'offset' | 'widen'): PartMesh[] {
  return meshes.map((mesh) => {
    if (mesh.name !== part) return mesh;
    const tri = Float64Array.from(mesh.tri);
    const centre = (mesh.min[0] + mesh.max[0]) / 2;
    const out = Math.sign(centre) || 1;
    for (let i = 0; i < tri.length; i += 3) {
      if (how === 'offset' || Math.sign(tri[i]! - centre) === out) tri[i] = tri[i]! + out * mm;
    }
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < tri.length; i++) { min[i % 3] = Math.min(min[i % 3]!, tri[i]!); max[i % 3] = Math.max(max[i % 3]!, tri[i]!); }
    return { name: mesh.name, tri, min, max };
  });
}
