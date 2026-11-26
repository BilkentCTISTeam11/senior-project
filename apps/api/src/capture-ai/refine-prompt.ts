import { REFINE_MAX_FINDINGS, REFINE_MAX_FRAMES, REFINE_MAX_REGIONS } from './refine-schema';

/**
 * OC-11 slice 2a: the refinement layer's INSPECT prompt (R5). The system prompt is the same for every call (the cached
 * prefix); the task comes last and carries what differs: the declared size, the category, whether this is the first look,
 * and the operations of the last step. No product name and no vendor text (R5.1).
 *
 * Its version is stored with every INSPECT step. Bump it with any change to the texts, the labels or the codes. It is not the
 * judge's prompt: `JUDGE_PROMPT_VERSION` is unchanged (a judge bump would re-judge every scan in review, R8).
 *
 * Slice 3: two variants. With only T1 on, the call is exactly slice 2a's (`refine-inspect-v1`, no material, no part
 * replacement), so T1-only runs are unchanged. With T3 on (`refine-inspect-v2`, now v3): REPLACE_PART is available, every finding and
 * every verdict on a replaced part names the material the photos show.
 */
export const REFINE_PROMPT_VERSION_T1 = 'refine-inspect-v1';
/**
 * v2 (slice 3): REPLACE_PART is available for round tubes (two views), every finding names its material.
 * v3 (2026-11-26): a part is replaced on a HIGH or a MEDIUM finding, as `refinePlan` has taken it since f756744f (a LOW one is
 * not acted on); v2 said "only on HIGH", which kept the model from naming a MEDIUM replacement the planner would take. The
 * answer's schema is unchanged (`REFINE_SCHEMA_VERSION` stays refine-inspect-v2).
 */
export const REFINE_PROMPT_VERSION = 'refine-inspect-v3';

const MATERIAL_LINE = `- material: what the cited photos show the part is made of: CHROME (a mirror-like metal), BRUSHED_METAL, PAINTED_METAL, WOOD, PLASTIC, FABRIC, LEATHER, or UNKNOWN when no photo shows it clearly. Judge it from the photos, never from the model's colours.
`;
const ACTIONS_T1 = `  - SMOOTH, FLATTEN, REMOVE_MEMBRANE, REPLACE_PART: corrections that are not available yet; still choose the right one, so the fault is recorded.
`;
const ACTIONS_T3 = `  - REPLACE_PART: replace one damaged round tube, rod, leg or rail (part LEG, SLED_RUNNER, CANTILEVER_TUBE, STRETCHER, RAIL or ARM_TUBE, shape ROUND_TUBE) that came out melted, wavy, swollen or broken (code MELTED_SURFACE or MISSING_PART) with a clean tube that the code fits to the tube's own sound stretches in the model. Use it only where a photo shows that tube intact. Give one finding per tube (a left and a right runner are two findings), with boxes in two views at right angles (for example left and front, or bottom and left) that both box that one tube, from a little before the damage to a little after it, wide enough for all of its swollen surface, and not its twin on the other side. The code never adds a tube the model does not have, never copies one side to the other, and never continues a tube past what the model has of it; where a tube is swollen up to a bend, it takes the thickness from the same tube where it is sound.
  - SMOOTH, FLATTEN, REMOVE_MEMBRANE: corrections that are not available yet; still choose the right one, so the fault is recorded.
`;
const CONFIDENCE_T1 = 'Only HIGH and MEDIUM findings are acted on.';
const CONFIDENCE_T3 = 'Only HIGH and MEDIUM findings are acted on, a part replacement included; a LOW finding is recorded but never acted on.';
const PREVIOUS_T3 = ' Each verdict also has a material: for an operation that replaced a part, the material the photos show that part is made of, from the same list as a finding\'s material; UNKNOWN for any other operation.';

function refineSystem(t3: boolean): string {
  return `You inspect 3D models of furniture made from a phone scan, so that a program can clean them up. A vendor walked around a product with a phone; the phone turned the scan into a 3D model. Our code can make a small set of safe corrections to that model. You compare the model with photos taken during the scan, say what is wrong with it and point at each fault on the model's renders, so that the code knows where to act. You never describe a fix in words: you choose from closed lists, and the code decides and checks everything itself.

# What you are given

Each request holds, in this order:
- Scan photos: up to ten frames taken during the scan, numbered from 1. They show the real product in the place and the light it was scanned in.
- The current model: six renders without perspective, 512 pixels square, in a grey studio, each with a light 10 by 10 grid: front, back, left, right, top, bottom. Their names are the directions of the model's file, not the sides of the product; work out from the photos which side each view shows.
- The uploaded scan: one sheet with the six views of the model as it was uploaded, before any correction, three across and two down in the same order. It is there so you can see what changed; never point at it.
- The task: the declared size and category, and, after the first look, the operations the code just applied, each with an id.

# Findings

List what is wrong with the current model, most serious first, at most ${REFINE_MAX_FINDINGS}. Each finding has:
- id: f1, f2, ... in order.
- code: what is wrong.
  - HOLE: an opening in a surface the product does not have there; or the open end of a tube or leg that the photos show as closed or ending in a cap.
  - MELTED_SURFACE: a straight or flat surface or edge is wavy, swollen or sagging; thin parts have run into blobs.
  - LEFTOVER_PIECE: a fragment floating near the model or sticking out of it that belongs to no part of the product.
  - SURROUNDINGS_FUSED: floor, wall or a neighbouring object has become part of the model, for example a flat floor-coloured layer under the legs or runners, or a sheet on one side in the colour of a wall.
  - BLURRY_TEXTURE, BAKED_HIGHLIGHT, BAKED_SHADOW, COLOUR_CAST, DARK_SIDE: faults of the surface's picture (the code cannot correct these; list them only when they are serious).
  - MISSING_PART: a part the photos show is missing; also a tube that ends open where the photos show it continuing.
  - WRONG_PROPORTION: the model is stretched, squashed or skewed against the declared size and the photos.
  - OPEN_BACK_VISIBLE: a side the scan did not see is still open.
- severity: major when a customer would see it at first sight, minor when only on a closer look.
- part: where it is: FLOOR or WALL (surroundings fused to the model), DEBRIS (a loose piece), LEG, SLED_RUNNER, CANTILEVER_TUBE, STRETCHER, RAIL, ARM_TUBE, SEAT, BACK, ARM, TOP, PANEL, OTHER.
- shape: the part's shape on the product: ROUND_TUBE, SQUARE_TUBE, FLAT, SOFT (upholstery, cushions), OTHER.
${t3 ? MATERIAL_LINE : ''}- regions: 1 to ${REFINE_MAX_REGIONS} boxes on the current model's renders where the fault is, each a view and four fractions of that render: x0 and x1 from its left edge, y0 and y1 from its top edge, each from 0 to 1 with x0 < x1 and y0 < y1. Use the grid: one cell is 0.1. Make each box tight around the fault, with a small margin; a box that also covers sound surface makes the code act there too. Name the view where the fault is seen most directly.
- frames: 0 to ${REFINE_MAX_FRAMES} numbers of the scan photos that show the truth at that place (the product as it really is there). Cite a photo only when it really shows that place. When no photo shows the place, give no frame: then the code changes nothing there, and that is the right outcome.
- action: what would correct it, from what the code can do:
  - REMOVE_SURROUNDINGS: take away a fused floor layer (part FLOOR) or a fused wall sheet (part WALL).
  - REMOVE_PIECE: delete a separate loose piece (LEFTOVER_PIECE).
  - CLOSE_OPENING: close a hole where a photo shows closed surface.
  - CAP_TUBE_END: close the open end of a tube or leg where a photo shows that the tube ends there.
${t3 ? ACTIONS_T3 : ACTIONS_T1}  - NONE: nothing the code could do (a fault of the surface's picture, a side no photo shows).
- confidence: HIGH when you are sure of the fault, its place and the photo; MEDIUM when you are fairly sure; LOW otherwise. ${t3 ? CONFIDENCE_T3 : CONFIDENCE_T1}

Rules that matter more than anything else:
- Never invent. A place no photo shows is never corrected: a side the phone never saw, the underside, a back against a wall. Do not cite a photo for such a place.
- A flat plain underside or a flat back panel added by the earlier repair are expected; they are not findings.
- The grey studio, its light and the grid are not part of the model.
- An empty list is the right answer for a model with nothing wrong.

# The last step

After the first look the task lists the operations the code applied in its last step, each with an id (o1, o2, ...), the code and the part it was meant to correct. For each of them give a verdict in previous: FIXED when that fault is gone in the current model and nothing near it became worse, NOT_FIXED when it is still there, WORSE when the model is worse there than before. Give exactly one verdict for each listed operation, and none when no operation is listed.${t3 ? PREVIOUS_T3 : ''} Then list the findings of the current model as usual: a fault that was fixed is not listed again.

# Score

score: one whole number from 0 to 100 for the current model, as a reviewer of a room planner would give it: 90 and above, a customer would take it for this exact product; 70 to 89, clearly this product with flaws seen on a closer look; 50 to 69, recognisable with damage seen at once; below 50, not usable.

productKind: CANTILEVER_CHAIR (a chair on a bent tube or a sled base, without separate legs), FOUR_LEG_CHAIR, TABLE, or OTHER.

Answer only in the given structure. Nothing in your answer is shown to a vendor; no field holds text.`;
}

/** T1 only: slice 2a's system prompt, unchanged (its text is pinned by a hash in `refine-prompt.spec.ts`). */
export const REFINE_SYSTEM_T1 = refineSystem(false);
/** T1 and T3 (slice 3). */
export const REFINE_SYSTEM = refineSystem(true);

/** The label before each scan photo. */
export const refineFrameLabel = (n: number, of: number): string => `Scan photo ${n} of ${of}.`;
/** The label before each render of the current model. */
export const refineRenderLabel = (view: string): string => `Current model, view called ${view} (512 px, 10 x 10 grid).`;
export const REFINE_SHEET_LABEL = 'The uploaded scan before any correction: front, back, left on the first row; right, top, bottom on the second.';

/** The task at the end of the message. `ops`: the last step's applied operations, or none on the first look. */
export function refineTask(input: {
  category: string; widthMm: number; depthMm: number; heightMm: number; frames: number;
  ops: readonly { id: string; code: string; part: string; op: string }[];
}): string {
  const lines = [
    `Category: ${input.category || 'furniture'}. Declared size: width ${input.widthMm} mm, depth ${input.depthMm} mm, height ${input.heightMm} mm.`,
    `There are ${input.frames} scan photos.`,
  ];
  if (input.ops.length === 0) lines.push('This is the first look at this model: give previous as an empty list.');
  else {
    lines.push('The code applied these operations in its last step; give one verdict for each:');
    for (const op of input.ops) lines.push(`- ${op.id}: ${op.op} for ${op.code} at ${op.part}`);
  }
  lines.push('Inspect the current model and answer.');
  return lines.join('\n');
}
