/**
 * OC-27 step 2 part 1 (`sc-4b`, spec §5.0, architect review): a part built from pieces. forma 0.4.6's `add()` of swept
 * pieces fails the strict check (spike §2 item 3), so an sc-4b build names the pieces of one part `<part>_1`, `<part>_2`, …
 * and the worker's `plan` mode leaves them apart. Wherever the loop matches parts by name (the table's rows, the evidence,
 * the mirrored parts, the tapers, the reviewer's part list), it reads the union of a part's pieces as that part.
 *
 * `unitePieces` gives the checks a view of the build in which each such part is one: in the report, one part named
 * `<part>` (its pieces' boxes, counts and volume together) and a joined group `{ keep: <part>, members: [<part>, pieces…] }`,
 * so a row or an evidence entry that names one piece finds the part, as a joined part's members do (`report.merged`); in
 * the GLB, the pieces' nodes renamed `<part>` (`glbPartMeshes` reads nodes of one name as one mesh). Only the checks read
 * this view: the agent's own build result, the stored files and the version keep the pieces as built.
 *
 * Pieces are parts named `<part>_<k>` (k a number of 1 to 3 digits) when no part is named `<part>` itself, there are at
 * least two of them, and their boxes touch in one chain (overlapping within 1 mm). Four legs `leg_1`…`leg_4` stand apart,
 * so they stay four parts and every leg keeps its own checks. Review of step 2: touching is not enough on its own, because
 * the prompt's own 0.5 mm setback lets separate parts (three drawers stacked 0.5 mm apart) touch within 1 mm; so names the
 * accepted measure table lists as separate rows (two or more rows of the `<part>_<k>` family, none for `<part>`) are never
 * pieces. Overlap is not required: a roll's pieces may meet on one shared ring. Pure: no I/O.
 */
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';

type Part = PhotoModelSculptReport['parts'][number];
type Vec3 = [number, number, number];

/** A piece's name: the part's name, an underscore and its number. */
export const PIECE_NAME = /^(.+)_(\d{1,3})$/;
/** How far apart two pieces' boxes may be and still touch (mm). */
const TOUCH_MM = 1;

export interface PieceGroup {
  /** The part the pieces make up. */
  part: string;
  /** Its pieces, in their numbers' order. */
  pieces: string[];
}

const touches = (a: Pick<Part, 'bboxMin' | 'bboxMax'>, b: Pick<Part, 'bboxMin' | 'bboxMax'>): boolean =>
  [0, 1, 2].every((axis) => a.bboxMin[axis]! <= b.bboxMax[axis]! + TOUCH_MM && b.bboxMin[axis]! <= a.bboxMax[axis]! + TOUCH_MM);

/** A name as a table row and a part are compared here: lower case, each run of other characters one underscore ("Drawer 1" is drawer_1). */
const rowKey = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/**
 * The names the accepted measure table lists as separate parts of a `<part>_<k>` family: the family's base name (`rowKey`)
 * when two or more rows name its members and none names the base itself. Empty without a table.
 */
export function separateFamilies(rows: readonly string[]): Set<string> {
  const named = new Set(rows.map(rowKey));
  const members = new Map<string, number>();
  for (const row of named) {
    const match = PIECE_NAME.exec(row);
    if (match) members.set(match[1]!, (members.get(match[1]!) ?? 0) + 1);
  }
  return new Set([...members].filter(([base, count]) => count >= 2 && !named.has(base)).map(([base]) => base));
}

/**
 * The build's parts made of pieces (see the module's note), by the part's name. `rows`: the accepted measure table's row
 * names (none in a revision round, which has no table): a family it lists as separate rows is left as separate parts.
 */
export function pieceGroups(parts: readonly Pick<Part, 'name' | 'bboxMin' | 'bboxMax'>[], rows: readonly string[] = []): PieceGroup[] {
  const names = new Set(parts.map((part) => part.name));
  const separate = separateFamilies(rows);
  const byPart = new Map<string, { part: Pick<Part, 'name' | 'bboxMin' | 'bboxMax'>; k: number }[]>();
  for (const part of parts) {
    const match = PIECE_NAME.exec(part.name);
    if (!match || names.has(match[1]!)) continue;
    byPart.set(match[1]!, [...(byPart.get(match[1]!) ?? []), { part, k: Number(match[2]) }]);
  }
  const groups: PieceGroup[] = [];
  for (const [name, entries] of byPart) {
    if (entries.length < 2 || separate.has(rowKey(name))) continue;
    // One chain: every piece reached from the first through boxes that touch.
    const reached = new Set([0]);
    for (let grew = true; grew;) {
      grew = false;
      for (let i = 0; i < entries.length; i++) {
        if (reached.has(i)) continue;
        if ([...reached].some((j) => touches(entries[i]!.part, entries[j]!.part))) {
          reached.add(i);
          grew = true;
        }
      }
    }
    if (reached.size !== entries.length) continue;
    groups.push({ part: name, pieces: [...entries].sort((a, b) => a.k - b.k || (a.part.name < b.part.name ? -1 : 1)).map((entry) => entry.part.name) });
  }
  return groups.sort((a, b) => (a.part < b.part ? -1 : 1));
}

/** The pieces of one part as one report part: its pieces' boxes, counts and volume together; one solid when each piece is one. */
function unitedPart(name: string, pieces: readonly Part[]): Part {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const piece of pieces) {
    for (const axis of [0, 1, 2] as const) {
      min[axis] = Math.min(min[axis], piece.bboxMin[axis]);
      max[axis] = Math.max(max[axis], piece.bboxMax[axis]);
    }
  }
  const sum = (key: 'tris' | 'nonManifoldEdges' | 'boundaryEdges' | 'components' | 'volume') => pieces.reduce((total, piece) => total + piece[key], 0);
  return {
    name, material: pieces.find((piece) => piece.material !== null)?.material ?? null, tris: sum('tris'), watertight: pieces.every((piece) => piece.watertight),
    nonManifoldEdges: sum('nonManifoldEdges'), boundaryEdges: sum('boundaryEdges'),
    // The pieces overlap where they meet (the chain of touching boxes): one solid when each piece is one.
    components: pieces.every((piece) => piece.components === 1) ? 1 : sum('components'),
    volume: sum('volume'), bboxMin: min, bboxMax: max,
  };
}

/** The GLB with the named nodes renamed (`rename`: old name to new); the BIN chunk as it was. Null for a file this cannot read. */
export function renameGlbNodes(glb: Uint8Array, rename: ReadonlyMap<string, string>): Buffer | null {
  const bytes = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength);
  if (bytes.length < 20 || bytes.toString('latin1', 0, 4) !== 'glTF' || bytes.readUInt32LE(16) !== 0x4e4f534a) return null;
  const jsonLength = bytes.readUInt32LE(12);
  if (jsonLength > bytes.length - 20) return null;
  let json: unknown;
  try { json = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength)); } catch { return null; }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const nodes = (json as { nodes?: unknown }).nodes;
  if (!Array.isArray(nodes)) return null;
  for (const node of nodes) {
    if (typeof node === 'object' && node !== null && typeof (node as { name?: unknown }).name === 'string' && rename.has((node as { name: string }).name)) {
      (node as { name: string }).name = rename.get((node as { name: string }).name)!;
    }
  }
  const text = Buffer.from(JSON.stringify(json), 'utf8');
  const padded = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const rest = bytes.subarray(20 + jsonLength);
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(bytes.readUInt32LE(4), 4);
  header.writeUInt32LE(20 + padded.length + rest.length, 8);
  header.writeUInt32LE(padded.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, padded, rest]);
}

/**
 * The build as the name-matching checks read it under `sc-4b` (see the module's note). Without pieces, the same report and
 * GLB objects. A GLB this cannot rewrite stays as it is (its checks then read the pieces as before). `rows`: the accepted
 * measure table's row names (`pieceGroups`).
 */
export function unitePieces<R extends Pick<PhotoModelSculptReport, 'parts' | 'merged'>>(report: R, glb: Uint8Array | null, rows: readonly string[] = []): { report: R; glb: Uint8Array | null; groups: PieceGroup[] } {
  const groups = pieceGroups(report.parts, rows);
  if (groups.length === 0) return { report, glb, groups };
  const pieceOf = new Map(groups.flatMap((group) => group.pieces.map((piece) => [piece, group] as const)));
  const parts: Part[] = [];
  for (const part of report.parts) {
    const group = pieceOf.get(part.name);
    if (!group) parts.push(part);
    else if (group.pieces[0] === part.name) parts.push(unitedPart(group.part, group.pieces.map((piece) => report.parts.find((entry) => entry.name === piece)!)));
  }
  const merged = [...report.merged, ...groups.map((group) => ({ keep: group.part, members: [group.part, ...group.pieces] }))];
  const renamed = glb ? renameGlbNodes(glb, new Map([...pieceOf].map(([piece, group]) => [piece, group.part]))) : null;
  return { report: { ...report, parts, merged }, glb: renamed ?? glb, groups };
}
