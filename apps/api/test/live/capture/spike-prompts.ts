/**
 * OC-01 spike only — the tasks that stay with the spike after OC-10a part 1a: the review and the detail step, both
 * referees, the owner's feedback file and review, and the frame check. The system prompt and the tasks the job uses
 * (blueprint, repair, owner's revision, frame, frame fix) live in `src/photo-model/prompts.ts`; the texts here are
 * built from the same lines, unchanged, because stored runs are keyed by a hash of them.
 */
import {
  FRAME_BAR_SCHEMA as bar, FRAME_JOINT_SCHEMA as joint, frameRules, landmarkLines, ownerFrameText, ownerPointsText, photoNumbering,
  productBoxLine as box, productFactsText as facts,
  type FrameLandmarkText, type FrameScanFacts, type OwnerPoint, type ProductFacts,
} from '../../../src/photo-model/prompts';

export const reviewTask = (product: ProductFacts, draft: unknown, build: unknown, revise: boolean): string =>
  [
    'Task: review the model in the renders above against the photos. Answer with the review object.',
    facts(product),
    `The blueprint it was built from:\n${JSON.stringify(draft)}`,
    `What the program reported while building it (parts it cut back, dropped or found doubtful, and how much of the box the model fills):\n${JSON.stringify(build)}`,
    revise ? 'Give the corrected blueprint in revised unless your verdict is accept.' : 'This is the final model: revised is null.',
  ].join('\n\n');

/** The referee sees only photos and renders: not the blueprint, not who made the model, not which round it is. */
export const refereeTask = (product: ProductFacts): string =>
  ['Task: score the model in the renders above against the photos. There is nothing to revise: revised is null.', `Product: ${product.name} (${product.category}).`, box(product)].join(
    '\n',
  );

const issue = {
  type: 'object',
  additionalProperties: false,
  required: ['severity', 'part', 'problem', 'fix'],
  properties: {
    severity: { type: 'string', enum: ['major', 'minor'] },
    part: { type: 'string', description: 'The blueprint part id, or "overall".' },
    problem: { type: 'string' },
    fix: { type: 'string' },
  },
};

const review = (revised: Record<string, unknown>) => ({
  type: 'object',
  additionalProperties: false,
  required: ['score', 'verdict', 'issues', 'noteTr', 'revised'],
  properties: {
    score: { type: 'integer', description: '0 to 100.' },
    verdict: { type: 'string', enum: ['accept', 'revise'] },
    issues: { type: 'array', items: issue },
    noteTr: { type: 'string' },
    revised,
  },
});

/**
 * The referee's answer as a structured output: a review with nothing to revise. The blueprint itself cannot be a
 * structured output: the API refuses its schema, alone or inside a review ("the compiled grammar is too large"; any
 * three of materials, boxes, cylinders and fronts together are already too much). So the author and the reviewer
 * answer in plain JSON against the schema in the system prompt, and `blueprintFromDraft` checks what they wrote.
 */
export const SCORE_SCHEMA = review({ type: 'null' });

export interface Review {
  score: number;
  verdict: 'accept' | 'revise';
  issues: { severity: string; part: string; problem: string; fix: string }[];
  noteTr: string;
  revised: unknown;
}

/** Reads a model's review; null when it is not one. */
export function reviewOf(json: unknown): Review | null {
  if (typeof json !== 'object' || json === null) return null;
  const r = json as Record<string, unknown>;
  if (typeof r.score !== 'number' || !Number.isFinite(r.score) || (r.verdict !== 'accept' && r.verdict !== 'revise')) return null;
  return {
    score: Math.max(0, Math.min(100, Math.round(r.score))),
    verdict: r.verdict,
    issues: Array.isArray(r.issues) ? (r.issues as Review['issues']) : [],
    noteTr: typeof r.noteTr === 'string' ? r.noteTr : '',
    revised: r.revised ?? null,
  };
}

/**
 * OC-01c step A: the referee's second task. It comes after the images that follow the photos, and it is the only
 * place that says what those images are and how the three sub-scores are judged: the shared system prompt, the first
 * referee's task and its schema above are unchanged, because stored runs and the builder's cache depend on them.
 */
export const REFEREE_V2_VIEWS = ['front', 'front-left', 'front-right', 'left side', 'from above the front', 'back-left'] as const;

export const refereeV2Task = (product: ProductFacts): string =>
  [
    'Task: score the model against the photos. There is nothing to revise and no blueprint to write. This task replaces the review format described above: answer with the object described at the end.',
    `Product: ${product.name} (${product.category}).\n${box(product)}`,
    [
      'What you were given after the photos, in this order:',
      '- One image per look. A look is one part of the product seen from near. The left half of the image is cut from one of the photos; the right half is the model\'s render of the same part, drawn straight on without perspective: from the front, unless the line before the image says it is seen from the left side or from behind. The line before each image names the look and says what it shows. The two halves were framed by hand and the photo may be taken at an angle, so a part can sit a little differently in them: compare what is there, its kind and its size, not where it sits in the frame.',
      `- One sheet of six overall renders of the model in a grey studio, three by two. Top row: ${REFEREE_V2_VIEWS.slice(0, 3).join(', ')}. Bottom row: ${REFEREE_V2_VIEWS.slice(3).join(', ')}.`,
    ].join('\n'),
    'What does not count, for any score: the studio lighting and backdrop of the renders, and what a mirror or glass reflects, in a photo or in a render. A close-up render has no perspective, so a mirror, glass or a glossy surface shows one flat tone in it: judge whether a surface is a mirror, glass or gloss, and its tint, from the overall renders. Everything else the system prompt lists as not counting against the model still does not count.',
    'Give four scores, each a whole number from 0 to 100. Judge each sub-score on its own, from what the looks and the renders show: a model can have the right layout and the wrong materials, or the right materials on plain fronts. Do not derive one score from another.',
    'score: the overall score, exactly as the rubric under "Reviewing a model" above defines it, with its four bands unchanged.',
    [
      'layout: the proportions and the silhouette, the parts the product is made of (doors, drawers, shelves, legs or plinth, top), how many there are and where they are.',
      '- 90 and above: every part is there, in the right number and place, and the proportions are the product\'s.',
      '- 70 to 89: the right parts in the right arrangement, with differences in size or place a customer would see.',
      '- 50 to 69: the right kind of product, but parts are missing, extra or wrongly arranged, or the proportions are wrong.',
      '- below 50: the arrangement is not recognisable as this product\'s.',
    ].join('\n'),
    [
      'detail: what is on the parts and at their edges: frames, grooves and routed bands, recessed grips, handles, legs, edges. For each detail the photos show, ask whether the model has it, and whether it is of the right kind, the right size and in the right place. A detail on the model that the product does not have counts against it as well.',
      '- 90 and above: every detail the photos show is on the model, of the right kind, size and place.',
      '- 70 to 89: the details are there and of the right kind, with differences in size or place a customer would see.',
      '- 50 to 69: some details the photos show are missing or of the wrong kind.',
      '- below 50: most details are missing or wrong: the model is plain where the product is not.',
    ].join('\n'),
    [
      'materials: for each visible surface, the kind of surface (wood, lacquer, laminate, mirror, glass, metal, fabric), its colour, its gloss and its pattern.',
      '- 90 and above: every surface is of the right kind, colour and gloss, with the right pattern where the product has one.',
      '- 70 to 89: the right kinds of surface, with differences in colour, gloss or pattern a customer would see.',
      '- 50 to 69: a surface a customer looks at is of the wrong kind, or the colours are clearly off.',
      '- below 50: most surfaces are of the wrong kind or colour.',
    ].join('\n'),
    'notes: at most 6 short sentences, the most important first. Each starts with "layout:", "detail:" or "materials:" and says what differs and where you see it.',
    'Answer with one JSON object and nothing else: {"score": integer, "layout": integer, "detail": integer, "materials": integer, "notes": [string]}.',
  ].join('\n\n');

const points = { type: 'integer', description: '0 to 100.' };

/**
 * The second referee's answer as a structured output. A structured output takes no numeric or length limits, so the
 * range of a score and the number of notes are said in the task and enforced by `refereeV2Of`.
 */
export const REFEREE_V2_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'layout', 'detail', 'materials', 'notes'],
  properties: {
    score: points,
    layout: points,
    detail: points,
    materials: points,
    notes: { type: 'array', items: { type: 'string' }, description: 'At most 6 short sentences.' },
  },
};

export const REFEREE_V2_SCORES = ['score', 'layout', 'detail', 'materials'] as const;
export type RefereeV2Score = (typeof REFEREE_V2_SCORES)[number];
export const REFEREE_V2_NOTES = 6;

export interface RefereeV2 extends Record<RefereeV2Score, number> {
  notes: string[];
}

/** Reads the second referee's answer; null when any of its four scores is missing or not a number. */
export function refereeV2Of(json: unknown): RefereeV2 | null {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const r = json as Record<string, unknown>;
  const scores = {} as Record<RefereeV2Score, number>;
  for (const name of REFEREE_V2_SCORES) {
    const value = r[name];
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    scores[name] = Math.max(0, Math.min(100, Math.round(value)));
  }
  const notes = Array.isArray(r.notes) ? r.notes.filter((note): note is string => typeof note === 'string' && note.trim() !== '').slice(0, REFEREE_V2_NOTES) : [];
  return { ...scores, notes };
}

/**
 * OC-01c step B: two sentences that go before a builder's task when the images after the photos are the composed
 * looks and one sheet of renders instead of the six separate renders the system prompt describes.
 */
export const LOOKS_EVIDENCE_NOTE = [
  'After the photos you were given, instead of six separate renders, one image per look, a part of the product seen from near: the left half is a close-up cut from one of the photos and the right half is the current model\'s render of the same part, drawn straight on without perspective (from the front, unless the look\'s line says it is seen from the left side or from behind), so compare what is there, its kind and its size, not where it sits in the frame or what a mirror or a gloss shows.',
  `After the looks comes one sheet of the six overall renders of the current model, three by two: top row ${REFEREE_V2_VIEWS.slice(0, 3).join(', ')}; bottom row ${REFEREE_V2_VIEWS.slice(3).join(', ')}.`,
].join(' ');

/**
 * OC-01c step B: the detail-only step. It is given the same evidence as a review (photos, looks, sheet) and answers
 * with a complete blueprint in which only the detail layer may differ from the given one: the experiment measures
 * whether keeping a step to its layer helps beyond looking closely. The fields named here are the detail layer of
 * `DRAFT_FIELD_LAYERS` in `src/photo-model/draft-diff.ts`; nothing is merged or refused in code, the answer is taken whole and the
 * diff shows whether the step kept to its layer.
 */
export const detailTask = (product: ProductFacts, draft: unknown, build: unknown): string =>
  [
    'Task: correct the detail of the model, and only its detail. This is not a review: answer with the complete blueprint object, as when you write a blueprint.',
    facts(product),
    [
      'The current model was built from the blueprint below. Its layout (the parts, their sizes and places, the grid of the fronts) and its materials are settled for this step. They are not yours to change, even where you would have chosen differently.',
      'The looks are the evidence. In each look compare the photo close-up with the model\'s render of the same part and ask what the product has there that the model lacks, has in the wrong kind, size or place, or has and should not have. Use the photos and the sheet of renders to place what a look shows. Look for:',
      '- frames around glass or mirror, and panelled doors: whether a door is a frame around a panel, and how wide the frame\'s profile is;',
      '- routed bands and grooves: where they run, how wide they are and how deep they are sunk, each as a recess;',
      '- recessed grips: their place and size, each as a recess, with handle kind "none" on fronts that open by one;',
      '- handles: their kind (bar, knob, edge or none), their length, the height of their centre above the floor and the edge of the door they are on;',
      '- softened edges: the bevel of a top, a panel or a cushion, and the section and thickness of legs and rails.',
      'Change a detail only when a look or a photo shows it. A detail that is already right stays exactly as it is.',
    ].join('\n'),
    [
      'You may change only these fields:',
      '- of a box: bevel;',
      '- of a cylinder: section, radiusFrom and radiusTo;',
      '- of a fronts entry: frame, recesses and handle, and the handleSide of a cell (when a door needs a handle side of its own and has no cell yet, add one with the entry\'s kind and material null);',
      '- of a ring: tube; of a panel: fill;',
      '- you may add or remove small parts with role "handle" (boxes or cylinders), for a handle that the handle setting of the fronts cannot make.',
      'What you add or change refers to a material that is already in the materials list.',
      'Everything else is copied exactly as given, value for value: summary, shapeClass, the materials list, frontPhoto and uncertain; of every box and cylinder its id, role, position (min, max, from, to), material, mirror, repeat and photo; of every fronts entry its id, x, y, zFront, thickness, columns, rows, gap, kind, material and photo, and the column, row, kind and material of its cells; of every ring its id, role, centre, normal, radius, ellipse, arcStart, arcEnd, material, mirror and repeat; of every panel its id, role, ring, centre, normal, halfWidth, halfHeight, thickness, restsOn, material, mirror and repeat. If you see something wrong outside the detail, leave it: it is not part of this step.',
    ].join('\n'),
    `The blueprint the model was built from:\n${JSON.stringify(draft)}`,
    `What the program reported while building it (parts it cut back, dropped or found doubtful, and how much of the box the model fills):\n${JSON.stringify(build)}`,
    'Answer with the blueprint object: the blueprint above with your detail changes, complete, and nothing else.',
  ].join('\n\n');

/**
 * Reads a feedback file: `{ "points": [{ "tr": string, "en"?: string }, ...] }` with 1 to 12 points. Throws otherwise.
 * `tr` is the person's own sentence; `en` an English line the spike's owner files carry (the product sends none, spec D6).
 */
export function ownerFeedbackOf(json: unknown): OwnerPoint[] {
  const points = typeof json === 'object' && json !== null ? (json as { points?: unknown }).points : undefined;
  if (!Array.isArray(points) || points.length === 0 || points.length > 12) throw new Error('the feedback file must be {"points": [{"tr": ..., "en"?: ...}]} with 1 to 12 points');
  return points.map((point: unknown, i) => {
    const p = (typeof point === 'object' && point !== null ? point : {}) as { tr?: unknown; en?: unknown };
    if (typeof p.tr !== 'string' || !p.tr.trim() || (p.en !== undefined && (typeof p.en !== 'string' || !p.en.trim()))) throw new Error(`feedback point ${i + 1} needs a sentence in "tr"; an English "en" is optional and may not be empty`);
    return typeof p.en === 'string' ? { tr: p.tr.trim(), en: p.en.trim() } : { tr: p.tr.trim() };
  });
}

/** The review that follows the owner's revision: today's review with a revision, told what the owner asked for. */
export const ownerReviewTask = (product: ProductFacts, photoCount: number, draft: unknown, build: unknown, points: readonly OwnerPoint[]): string =>
  [
    reviewTask(product, draft, build, true),
    photoNumbering(photoCount),
    `This model was revised after the owner's corrections below. Check each one against the photos and the looks, and keep what the owner said is good. Keep restsOn and hubOpen where they are set. Give a revision only for what is still wrong.\n${ownerPointsText(points)}`,
  ].join('\n\n');

export const FRAME_CHECK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['photoBars', 'verdict', 'joints', 'bars', 'notes'],
  properties: {
    photoBars: {
      type: 'array',
      description: 'Every bar of the frame you can see in the photos, one entry each.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['bar', 'present', 'differs'],
        properties: {
          bar: { type: 'string', description: 'The bar as the photos show it, from end to end.' },
          present: { type: 'string', enum: ['yes', 'partly', 'no'], description: 'Whether the model has it.' },
          differs: { type: 'string', description: 'Where the model\'s bar differs (its ends, its bend, its height), or "" when it matches.' },
        },
      },
    },
    verdict: { type: 'string', enum: ['accept', 'correct'] },
    joints: { type: 'array', items: joint, description: 'With "correct": the joints of the corrected frame. With "accept": empty.' },
    bars: { type: 'array', items: bar, description: 'With "correct": every bar of the corrected frame, the unchanged ones too. With "accept": empty.' },
    notes: { type: 'string' },
  },
};

/**
 * The frame check: after the photos, the looks of the new build's frame (owner's photos beside renders from the left
 * side and from behind) and the map with the bars drawn on it. Asked only about the frame; a correction is the whole
 * frame again in the same language.
 */
export const frameCheckTask = (product: ProductFacts, photoCount: number, landmarks: readonly FrameLandmarkText[], scan: FrameScanFacts, answer: unknown, points: readonly OwnerPoint[] = []): string =>
  [
    'Task: check the steel frame of the model, and only the frame, against the photos. The rope, the cords, the hub and the cushion are not part of this check.',
    facts(product),
    photoNumbering(photoCount),
    ...ownerFrameText(points),
    'The looks above set the owner\'s photos beside the model seen straight from the left side and from behind; the map draws the model\'s bars in black over the landmarks.',
    'In "photoBars" list every bar of the frame you can see in the photos, from end to end, and say whether the model has it and where it differs. Then the verdict: "accept" when every bar is there and its ends and bends are where the photos show them, within a few centimetres; otherwise "correct", with the complete corrected frame in joints and bars, in the same language as before (unchanged bars too).',
    frameRules(scan),
    `The landmarks (x from the left face, y from the floor, z from the back face, mm):\n${landmarkLines(landmarks)}`,
    `The frame the model was built from:\n${JSON.stringify(answer)}`,
    'Answer with one JSON object: photoBars, verdict, joints, bars, notes.',
  ].join('\n\n');
