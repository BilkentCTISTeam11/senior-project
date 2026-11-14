/**
 * OC-01 spike — the prompt. One system prompt serves the author, the reviewer and the referee, so a product's photos
 * are cached once and read by every later call on the same model; the task comes after the photos. The worked example
 * is the very object the engine's tests build.
 */
import { BLUEPRINT_DRAFT_SCHEMA, BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE } from '@keyif/scene-engine/blueprint';

const mm = (metres: number) => Math.round(metres * 1000);

export const SYSTEM = `You work on 3D models of furniture for a room planner. A program builds each model from a construction plan, a "blueprint", and you either write that blueprint from photos of the product or review a model built from one. Each request starts with the product's photos and ends with the task.

The photos may come from a store under spotlights, a room display or a workshop. Other objects, people and reflections in them are not part of the product.

# The blueprint

## Space
- Every length is a whole number of millimetres. The product stands on the floor inside its measured box, W wide, D deep and H high.
- You face the product's front. x is measured from the box's left face (0) to its right face (W). y is measured from the floor (0) up to H. z is measured from the back face (0) to the front face (D). No coordinate is negative or larger than W, H or D.
- W, D and H were measured by the vendor and are exact. The finished model must touch all six faces of the box: its widest part spans 0 to W, its tallest part reaches H, its deepest part spans 0 to D. The program cuts off anything that leaves the box.

## Parts
- boxes: every panel, slab, block and cushion, given by its left-bottom-back corner (min) and its right-top-front corner (max). bevel rounds the edges: 0 for furniture panels, 5 to 10 for softened edges, 30 to 60 for cushions and upholstery.
- cylinders: legs, rails and poles, given by the two ends of the axis and a radius at each end. Different radii make a tapered leg, a slanted axis a splayed one, and section "square" a four-sided leg whose radius is half its side. A leg's axis is inset from the box faces by its radius.
- fronts: a grid of doors and drawer fronts on the front of a body. You give the area the grid covers and the relative column widths and row heights; the program sizes the fronts, leaves the gaps and adds the handles. Use one entry per group that shares its rows: a row of drawers under two doors is two entries.
- What makes a front recognisable belongs in the blueprint, in the fronts entry:
  - frame: doors that are a frame around a panel, such as glass or mirror in a slim aluminium frame, or a panelled wooden door. The fronts' material is the panel, frame.material the frame.
  - recesses: what is routed or sunk into the fronts: a groove or a band that runs across a door, a recessed grip, a sunk panel. Give each as the rectangle it covers, in the same millimetres as the fronts, and how deep it is sunk below the surface it is cut into. One rectangle may run across several fronts of the entry; it is cut into each front it covers, not into the gaps.
  - handle: the kind that is on the product (a round bar on posts, a knob, or "edge", the slim flat profile on the opening edge of a door), its real length, and for doors the height of its centre above the floor. Doors that open by a recessed grip have handle kind "none" and the grip as a recess. When doors of one row differ (plain outer doors, framed glass doors between them), write them as separate fronts entries: the program leaves no gap between two entries, so leave the gap yourself between their x ranges, and give the handle side of each door there, because "auto" pairs doors up only inside one entry.
- rings: round parts bent from a tube or bar: the hoop of a hoop, string or papasan chair, the frame of a round mirror, the rim of a round table, a foot ring. Give the centre of the circle, the direction the ring faces (normal: {"x":0,"y":0,"z":1} stands upright facing the front, {"x":0,"y":1,"z":0} lies flat, {"x":0,"y":829,"z":559} faces up and forward like the tilted seat-and-back hoop of a string chair), the radius of the circle through the middle of the tube and the tube's own radius, so radius plus tube is half the outer diameter. An oval ring gives ellipse, its half extent along its top divided by radius (0.8 for a hoop a fifth shallower than it is wide); 1 for a round ring. arcStart and arcEnd make a part ring in degrees, 0 on the ring's right and 90 at its top: 0 and 180 is the upper half, as on a curved backrest; 0 and 360 is a whole ring.
- panels: flat round or oval panels. Name a ring in ring to fill the inside of that ring (the panel then takes the ring's place, direction and size); otherwise give a centre, a normal and halfWidth and halfHeight. The fill says what it is made of: "solid" for a slab of the given thickness (a round top, a mirror disc, a seat board); "cords" for strings you can see through, "parallel" side by side or "radial" from the centre out like spokes, with hub moving the point where they meet down into the seat, as the fan of a string chair meets under its cushion, and hubRadius, when the photos show the spokes ending on a small round hub or knot rather than meeting in a point, the radius of that hub (the program builds it in the cords' material at the bottom of the cone: a closed ring round a thin disc, or with hubOpen the ring alone, open in its centre, when the photos show the floor through the hub); "woven" for a see-through lattice of cords crossing at right angles (cane, rattan, a string mesh). count is how many cords (in each direction for woven), cordRadius their radius. sag is how deep the cords hang below the panel's plane at its centre, in mm against the direction the panel faces: radial cords then run down to a hub that deep (a cone) and parallel or woven cords hang in a bowl. Cords strung tight are 0; a hoop chair whose seat dips into a deep bowl, a V from the side, sags 200 to 300, and its cushion then sits low in that bowl, not on the hoop's plane. Use cords or woven whenever you can see through the seat or back in the photos; never a solid panel or a box there.
- A round cushion is a short ring and a solid panel inside it: the ring's tube radius is half the cushion's thickness at its edge and radius plus tube is the cushion's radius, and the panel names that ring and is as thick as that edge. This gives the soft rounded edge; a cylinder would give a hard-edged disc. A plump cushion that is thicker in the middle than at its edge gets dome on the panel's fill: how far each face bulges out at the centre, so the cushion is its edge thickness plus twice the dome thick in the middle. A cushion that lies on a seat of cords names that panel in restsOn: the program then lowers or raises it, with its ring, along the seat's normal until it rests on the cords as they hang, so give its place across the seat and its direction and leave its height to the program.
- A base of bars and legs follows the photos, not a standard layout: which bars cross between which legs and at what height (a cross rail low near the floor is not one just under the seat), how far each foot splays out forwards, backwards and sideways from where its leg meets the seat or the frame, and where and how the frame meets the hoop or seat (a bar bent up behind it, a bracket under it). Look at every photo that shows the base before you place a bar.
- mirror: write one leg and mirror it "xz" instead of writing four; write one arm and mirror it "x". A mirrored part must not also be written out by hand.
- repeat: slats, shelves, rungs.
- Parts that touch share a face exactly: the top of a plinth is the bottom of the body. Parts must not overlap in one plane. Fronts are skins about 18 mm thick, so put a solid body box behind every group of fronts, from the back (z = 0) to zFront minus the thickness.
- A few well-placed parts are better than many guessed ones.

## What cannot be seen
The model is closed. The back is a flat panel in the body material and the underside is flat. Leave out the contents, the room, the floor, neighbouring products, decorations standing on the product, price tags, and bedding or cushions that are not part of the product.

## Materials
Declare each distinct surface once and refer to it by id.
- wood_matte, wood_satin: wood and veneer. lacquer_matte, lacquer_gloss: painted fronts; gloss is the mirror-like high-gloss finish. melamine: plain laminated board. fabric, leather: upholstery. plastic, stone.
- metal_chrome: polished chrome. metal_brushed: brushed or satin steel and aluminium. metal_brass: brass and gold tones. metal_painted: powder-coated or painted metal such as black legs.
- mirror: a mirror surface. glass_clear, glass_smoked: glass.
- color is what the surface looks like in even daylight. Store lighting is often warm and yellowish: correct for it. Never read a colour from a highlight, a shadow or a reflection.
- sample is a point well inside a flat, evenly lit area of that material in one photo. Give null for mirror, glass, chrome and any surface you cannot see flat.
- swatch gives a material its pattern: a region of one photo that shows only this material, flat, in focus and evenly lit, and how wide that region is on the real product. Use it for wood grain, veneer, weave, leather, stone and braided rope or cord. Take the largest such region you can find, clear of edges, handles, shadows and highlights; a close-up photo of the material is ideal. The program evens out the light in it, gives it the material's color and repeats it at its real scale, so the color still comes from color. Give null for plain single-colour surfaces.
- On rings and on the cords of a panel the pattern runs along the tube: the region's left-to-right is laid along the tube and its top-to-bottom round it; set quarterTurn when the rope or the grain runs up and down in the region. For braided or knitted rope take a small region inside one strand, a few stitches across, sharp and clear of the gaps between wraps, and give widthMm as what it measures (often 10 to 20 mm): a region across several wraps of a hoop repeats as large stripes. The hoop and the cords of one rope can share one material and its swatch.
- Mirror, chrome, glass and high-gloss lacquer show the room, not themselves. They are always materials: never a swatch, never the front photo.

## The front photo (optional)
Only when one photo shows the complete front almost straight on, unobstructed and without strong glare: give that photo's index and where the four corners of the front face of the measured box are in it. The bottom corners are on the floor under the product's outer edges, also when the product stands on legs. Then set photo to true on the fronts or boxes whose front should show it. It is worth it for wood grain, patterns and panelled fronts. For plain single-colour fronts a material is better: give null.

## Worked example
Measured box: W ${mm(BLUEPRINT_EXAMPLE_SIZE.width)}, D ${mm(BLUEPRINT_EXAMPLE_SIZE.depth)}, H ${mm(BLUEPRINT_EXAMPLE_SIZE.height)}. A three-door wardrobe with a mirror middle door:
${JSON.stringify(BLUEPRINT_EXAMPLE_DRAFT)}

# Writing a blueprint
Decide what the product is and which few large volumes make it up. Place those so that together they fill the measured box. Then add fronts, legs and handles. Use every extra measurement you are given exactly. Before you answer, check that your numbers add up to W, D and H.

In uncertain, ask the vendor about things that change the model and that you could not see: how a side you did not see is divided, whether a part is glass or mirror, a height you had to guess.

# Reviewing a model
After the photos you get six renders of the current model in a grey studio: front, front-left, front-right, left side, from above the front, and back-left.

Judge what a customer would notice when this model stands in a room planner next to the real product's photo: overall proportions and silhouette, the number and layout of doors and drawers, legs or plinth, handles, the top, the visible materials and colours, and parts that are missing or should not be there.

A pattern that is stretched, far too large or too small, or that shows something other than the material is an issue: correct the swatch region or its widthMm, or set the swatch to null.

What makes the fronts recognisable counts: a frame around glass or mirror, a routed band, a recessed grip, the kind, length and height of the handles. When the photos show such a detail and the model lacks it or has it in the wrong place, that is an issue, with the fix as a frame, a recess or a handle setting.

Do not count against the model: studio lighting and backdrop, what a mirror or glass reflects, details the blueprint has no part for (hinges, screws, logos, edge banding), objects around the product in the photos, and the back and underside, which are closed flat on purpose.

score, 0 to 100:
- 90 and above: a customer would take it for this exact product.
- 70 to 89: the right product and layout, with differences a customer would see.
- 50 to 69: the right kind of product, but the layout or proportions are wrong.
- below 50: not recognisable as this product.

issues: the most important first. Name the blueprint part when you know it ("overall" otherwise), say what differs and in which photo you see it, and give the fix in blueprint terms with numbers.

verdict: accept when no issue is worth another build, revise otherwise.

noteTr: one or two plain Turkish sentences for the vendor, saying what matches and what differs.

revised: when the task asks for a revision, the complete corrected blueprint; keep everything that is right and change only what your issues name. Otherwise null.

# Answer format
Answer with one JSON object and nothing else: no prose before or after it, no code fence.

A blueprint is an object of this JSON Schema. Every property is present; "no value" is null, 0, "none" or an empty array, as the schema says:
${JSON.stringify(BLUEPRINT_DRAFT_SCHEMA)}

A review is {"score": integer, "verdict": "accept" | "revise", "issues": [{"severity": "major" | "minor", "part": string, "problem": string, "fix": string}], "noteTr": string, "revised": a blueprint or null}.`;

export interface ProductFacts {
  name: string;
  category: string;
  width: number;
  depth: number;
  height: number;
  notes?: string | undefined;
  measures?: Record<string, number> | undefined;
}

const box = (p: ProductFacts) => `Measured box: W ${mm(p.width)} mm, D ${mm(p.depth)} mm, H ${mm(p.height)} mm.`;
const facts = (p: ProductFacts) =>
  [
    `Product: ${p.name} (${p.category}).`,
    box(p),
    ...(p.measures && Object.keys(p.measures).length
      ? [`Extra measurements: ${Object.entries(p.measures).map(([label, metres]) => `${label} ${mm(metres)} mm`).join('; ')}.`]
      : []),
    ...(p.notes ? [`Vendor's note: ${p.notes}`] : []),
  ].join('\n');

export const blueprintTask = (product: ProductFacts): string => `Task: write the blueprint of this product. Answer with the blueprint object.\n${facts(product)}`;

export const reviewTask = (product: ProductFacts, draft: unknown, build: unknown, revise: boolean): string =>
  [
    'Task: review the model in the renders above against the photos. Answer with the review object.',
    facts(product),
    `The blueprint it was built from:\n${JSON.stringify(draft)}`,
    `What the program reported while building it (parts it cut back, dropped or found doubtful, and how much of the box the model fills):\n${JSON.stringify(build)}`,
    revise ? 'Give the corrected blueprint in revised unless your verdict is accept.' : 'This is the final model: revised is null.',
  ].join('\n\n');

/** A blueprint that could not be built at all: there are no renders, only what the program said. */
export const repairTask = (product: ProductFacts, draft: unknown, build: unknown): string =>
  [
    'Task: the blueprint below could not be built, so there are no renders. Answer with a review object: score 0, what is wrong, and the corrected blueprint in revised.',
    facts(product),
    `The blueprint:\n${JSON.stringify(draft)}`,
    `What the program reported:\n${JSON.stringify(build)}`,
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
 * `DRAFT_FIELD_LAYERS` in `experiment.ts`; nothing is merged or refused in code, the answer is taken whole and the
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

/** One numbered correction of the owner's: as the owner gave it (Turkish) and one English line. */
export interface OwnerPoint {
  tr: string;
  en: string;
}

/** Reads a feedback file: `{ "points": [{ "tr": string, "en": string }, ...] }` with 1 to 12 points. Throws otherwise. */
export function ownerFeedbackOf(json: unknown): OwnerPoint[] {
  const points = typeof json === 'object' && json !== null ? (json as { points?: unknown }).points : undefined;
  if (!Array.isArray(points) || points.length === 0 || points.length > 12) throw new Error('the feedback file must be {"points": [{"tr": ..., "en": ...}]} with 1 to 12 points');
  return points.map((point: unknown, i) => {
    const p = (typeof point === 'object' && point !== null ? point : {}) as { tr?: unknown; en?: unknown };
    if (typeof p.tr !== 'string' || !p.tr.trim() || typeof p.en !== 'string' || !p.en.trim()) throw new Error(`feedback point ${i + 1} needs a Turkish "tr" and an English "en"`);
    return { tr: p.tr.trim(), en: p.en.trim() };
  });
}

/** The owner's points as a numbered list, each in Turkish as given with its English line under it. */
export const ownerPointsText = (points: readonly OwnerPoint[]): string => points.map((p, i) => `${i + 1}. ${p.tr}\n   (English: ${p.en})`).join('\n');

/** The owner numbers the photos from 1, as their files are named; the request numbers them from 0. */
const photoNumbering = (count: number): string =>
  `Photo numbers: the owner counts the photos from 1, as their files are named; above they are numbered from 0. The owner's photo n is Photo n−1 above (${Array.from({ length: count }, (_, i) => `owner ${i + 1} = Photo ${i}`).join(', ')}).`;

/**
 * The owner's revision: one builder call that gets the photos, the composed looks of the current model and its sheet
 * of renders (after LOOKS_EVIDENCE_NOTE), then this task. It answers with the frame described bar by bar, the heights
 * read from the side photo, and the complete corrected blueprint in `revised`.
 */
export const ownerReviseTask = (product: ProductFacts, photoCount: number, draft: unknown, build: unknown, points: readonly OwnerPoint[]): string =>
  [
    'Task: revise the model after its owner\'s feedback. The owner compared the current model (the looks and the sheet above) with the real product and wrote the numbered corrections below. This is not a review: answer with the object described at the end.',
    facts(product),
    photoNumbering(photoCount),
    `The owner's corrections, in Turkish as given, each with an English line:\n${ownerPointsText(points)}`,
    [
      'What to do:',
      '- Keep what the owner says is good exactly as it is, value for value. Fix each numbered point, and change nothing the owner did not ask about unless fixing a point needs it.',
      '- A cushion that lies on the seat\'s cords: give it restsOn, the id of the panel of cords it lies on. The program then moves it, with the ring of its rounded edge, along that panel\'s normal until it rests on the cords as they hang, never cutting into them. Keep its size and give its place across the seat as the photos show it; its height is the program\'s.',
      '- A hub the photos show open in its centre (you see the floor through it from above): set hubOpen to true on the cords panel; the hub is then a ring alone.',
      '- The frame: follow its path in the photos bar by bar; do not use a standard layout. Before you write any coordinate, describe it in "frame": one entry per straight bar (a mirrored pair is one entry), naming where it starts and where it ends by what it meets there (the floor at the back, the hoop\'s rim at its top, the bowl\'s bottom, another bar\'s end or middle), with both end points in mm, and the photos (numbered as above) where you see it. A bent bar is two or more straight bars that share the bend point. Then write the cylinders from that list, one per bar, their ends exactly where the list says, so bars that meet share a point.',
      '- Heights: before placing the hoop and the cords, read from the side photos and the side look how high above the floor the bottom of the bowl (the hub), the front of the hoop\'s rim and the top of the hoop at the back are, in mm of the measured height, and write them in "heights" with the photo you read them from. Then place the hoop and choose the sag so that the model has those heights.',
      '- Colours: read a colour from an evenly lit area of the surface, neither a highlight nor a shadow.',
    ].join('\n'),
    `The blueprint the current model was built from:\n${JSON.stringify(draft)}`,
    `What the program reported while building it:\n${JSON.stringify(build)}`,
    'Answer with one JSON object and nothing else: {"frame": [{"bar": string, "from": string, "to": string, "photos": [integer]}], "heights": {"hubMm": integer, "frontRimMm": integer, "backTopMm": integer, "readFrom": string}, "revised": the complete corrected blueprint}.',
  ].join('\n\n');

/** The review that follows the owner's revision: today's review with a revision, told what the owner asked for. */
export const ownerReviewTask = (product: ProductFacts, photoCount: number, draft: unknown, build: unknown, points: readonly OwnerPoint[]): string =>
  [
    reviewTask(product, draft, build, true),
    photoNumbering(photoCount),
    `This model was revised after the owner's corrections below. Check each one against the photos and the looks, and keep what the owner said is good. Keep restsOn and hubOpen where they are set. Give a revision only for what is still wrong.\n${ownerPointsText(points)}`,
  ].join('\n\n');

/**
 * OC-11: the frame layer. The model writes no coordinates: it joins named points (landmarks on the hoop, computed from
 * the current draft's ring, and on the frame as the owner's phone scan measured it) with bars. `frame.ts` turns the bars
 * into cylinders and puts them in the draft in place of its frame; the rope, the bowl, the cushion and the hub stay.
 */
const POINT_TEXT = 'a landmark\'s or a joint\'s name, or a name plus an offset in mm: "F2", "hoop.back-top + (0, -15, -30)", "L1.120 - (0, 0, 10)". The offset is (dx, dy, dz) in the box\'s axes: x to the right face, y up, z to the front. A point on another bar, for a T-joint, is "<bar>.seg<k>@<t>": t (0 to 1) along that bar\'s k-th straight piece, piece 1 running from its "from" to its first bend ("side_arm.seg2@0.33").';
const bar = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'from', 'via', 'to', 'mirror', 'radius', 'equalLegs', 'straight', 'meets', 'photos', 'why'],
  properties: {
    id: { type: 'string', description: 'A short name: back_leg, floor_rail, cradle...' },
    from: { type: 'string', description: `Where the bar starts: ${POINT_TEXT}` },
    via: {
      type: 'array',
      description: 'The bends between from and to, in order; empty for a straight bar.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['at', 'bend'],
        properties: {
          at: { type: 'string', description: `The corner the bar turns at: ${POINT_TEXT}` },
          bend: { anyOf: [{ type: 'integer' }, { type: 'null' }], description: 'The radius of the curve the bent steel makes there, in mm: null for the usual bend (40 mm), a larger number for a wide sweep, 0 only where a photo shows a sharp welded corner. The program builds the curve; the bar does not pass through the corner itself but round it.' },
        },
      },
    },
    to: { type: 'string', description: `Where the bar ends: ${POINT_TEXT}` },
    mirror: { type: 'string', enum: ['none', 'x'], description: '"x" when the same bar is on the other side too, mirrored about the centre plane x = W/2; "none" for a bar on the centre plane or one that has no twin.' },
    radius: { anyOf: [{ type: 'integer' }, { type: 'null' }], description: 'The bar\'s radius in mm, or null for the frame\'s usual radius.' },
    straight: { type: 'boolean', description: 'true for a bar that is one straight piece of steel with no bend (the program drops any via and checks it); false otherwise.' },
    meets: {
      anyOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['from', 'through'],
          properties: {
            from: { type: 'string', description: `A point of the line: ${POINT_TEXT}` },
            through: { type: 'string', description: `A second point of the line: ${POINT_TEXT}` },
          },
        },
        { type: 'null' },
      ],
      description: 'For an equalLegs U bar that starts on the hoop and ends on the hub ring: the straight line (for example a straight leg: from its foot through a point of the scan\'s trace) that its middle run must cross. The program slides the bar\'s hoop contact along the hoop and sets its drop so that the run crosses that line, and names the crossing "<bar>.meet" for the leg to end on. null otherwise.',
    },
    equalLegs: { type: 'boolean', description: 'true for a U bar (from, exactly two bends, to) whose two end pieces are the same length: the program moves its two bends so that it is a true rectangle (end pieces equal and square, the middle run parallel to the line between its ends). false otherwise.' },
    photos: { type: 'array', items: { type: 'integer' }, description: 'The photos (numbered as above, from 0) where you see this bar.' },
    why: { type: 'string', description: 'One line: what the bar is and what it meets at each end.' },
  },
};
const joint = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'at'],
  properties: {
    id: { type: 'string', description: 'A name for a point several bars share (a knee, a crossing): knee, cradle_corner...' },
    at: { type: 'string', description: `The point: ${POINT_TEXT} It may use the joints listed before it.` },
  },
};
export const FRAME_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['topology', 'joints', 'bars', 'uncertain'],
  properties: {
    topology: { type: 'string', description: 'The frame in your own words, before any bar: how many feet and where, each bar from end to end and what it meets, bends, what is one bent bar.' },
    joints: { type: 'array', items: joint },
    bars: { type: 'array', items: bar },
    uncertain: { type: 'array', items: { type: 'string' } },
  },
};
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

export interface FrameLandmarkText { name: string; x: number; y: number; z: number; what: string }

const landmarkLines = (landmarks: readonly FrameLandmarkText[]) => landmarks.map((l) => `- ${l.name}: (${l.x}, ${l.y}, ${l.z}) ${l.what}`).join('\n');

/** What the scan measured, in words the task gives the model. */
export interface FrameScanFacts {
  feet: number;
  scanSize: { x: number; y: number; z: number };
  notes: readonly string[];
  dropped: number;
}

const frameRules = (scan: FrameScanFacts) =>
  [
    'The language:',
    `- Every point is ${POINT_TEXT} The program resolves it; you write no bare coordinates.`,
    '- A bar runs from "from" through the "via" bends to "to"; one bent bar is one entry with its bends in via. Bent steel is curved where it bends: each via gives the radius of its curve (null for the usual 40 mm, 0 only for a sharp welded corner).',
    '- A bar may pass a hub ring point or a hoop point on its way (as a via): it touches the ring there without ending.',
    '- A bar that ends on another bar part-way along it (a T-joint) names the point on that bar as "<bar>.seg<k>@<t>", or "<bar>.y<height>" (where that bar passes that height), or "<bar>.meet" (where a U bar\'s run crosses the line it meets), so it stays on the bar wherever the program puts it. Add ".m" to any point for its mirror image across the centre plane ("front_leg.y120.m"). A U bar with equal end pieces sets equalLegs: true; a bar with no bend sets straight: true.',
    '- Every end of every bar touches what holds it: the floor, the hub, the hoop\'s tube or another bar. The program measures every end and sends back any end left in the air. A bar that ends on another bar ends at a joint both use (define it once in joints) or at a landmark the other bar passes through; a bar that holds the hoop ends on a hoop point (the centre line of its tube) or within the tube\'s radius of it; a bar that meets the hub ends on a hubring point (or within its tube\'s radius of one), each bar at its own side.',
    '- mirror "x" builds the bar and its twin on the other side of the centre plane x = W/2. A bar on the centre plane is not mirrored.',
    '- A piece that reaches the floor is a leg; the rest are rails and struts. Everything is the frame\'s black steel at its usual radius unless you give a radius.',
    'The landmarks:',
    '- hoop.*: points on the centre line of the hoop\'s tube in the model as built, every 30°. The model\'s hoop stays where it is.',
    '- hub, hubring@<deg>: the round hub at the bottom of the bowl, where all the cords meet, in the model as built: the centre of its open hole (nothing ends there) and points on the centre line of its small ring every 30°. A bar that holds the hub ends on its ring, at its own side of it: bars do not meet at the hub\'s centre and do not touch each other there. The bowl stays where it is.',
    `- F*: the feet, where the owner's phone scan of this very chair touches the floor; the scan shows ${scan.feet} floor contact${scan.feet === 1 ? '' : 's'}. L*.<height>: each leg as the scan traces it upward from its foot, where it passes that height. S<height>.<n>: other thin pieces the scan cuts at that height. The scan was too poor to keep as the model, but where it has a leg there is a leg: its feet and legs are measurements, not guesses. Its own size is ${scan.scanSize.x} × ${scan.scanSize.z} mm across and ${scan.scanSize.y} mm high; it is centred in the box.`,
    `- The scan is read in horizontal slices, so it sees legs and struts that rise, and it cannot see a rail that runs level: the floor rails and the bars under the bowl must come from the photos. A level without a point is no evidence that there is nothing there. ${scan.dropped} wide cuts (the melted bowl and the web of cords) were left out.`,
    ...(scan.notes.length ? [`- What the program did to the scan's feet: ${scan.notes.join('; ')}.`] : []),
    '- When the vendor\'s note and the scan or the photos disagree on how many legs there are, the scan and the photos decide.',
  ].join('\n');

/**
 * The frame task: after the photos, the looks of the current model's frame (photo crop beside render) and a map of the
 * landmarks. It answers with the frame in its own words, then joints and bars in the landmark language.
 */
const ownerFrameText = (points: readonly OwnerPoint[]) =>
  points.length === 0 ? [] : [`The owner looked at the current model's frame and wrote these corrections about it. They are the ground truth: follow each of them.\n${ownerPointsText(points)}`];

export const frameTask = (product: ProductFacts, photoCount: number, landmarks: readonly FrameLandmarkText[], scan: FrameScanFacts, currentFrame: unknown, points: readonly OwnerPoint[] = []): string =>
  [
    'Task: write the steel frame of this chair, and only the frame. Everything else of the model (the hoop wrapped in rope, the cords, the hub, the cushion) is settled and stays as it is.',
    facts(product),
    photoNumbering(photoCount),
    ...ownerFrameText(points),
    'Earlier models of this chair had a generic frame (four legs at the corners and level rails between them) that does not follow the photos. Do not start from a standard layout. Look at the frame in every photo first, above all the side and back views and the close-up of the bend, and the map: the scan\'s legs are drawn there in blue, its feet in red, the hoop in grey.',
    frameRules(scan),
    `The landmarks (x from the left face, y from the floor, z from the back face, mm):\n${landmarkLines(landmarks)}`,
    `The current model's frame, which your bars replace (for reference only; its coordinates are not evidence):\n${JSON.stringify(currentFrame)}`,
    'Answer with one JSON object: "topology" first (the frame in your own words: how many feet and where, each bar from end to end and what it meets, where it bends), then "joints", "bars" (every bar of the frame) and "uncertain".',
  ].join('\n\n');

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

/** An end of a bar that the program found touching nothing: where it is and the nearest thing with the gap to it. */
export interface DanglingEnd { bar: string; end: 'from' | 'to'; point: { x: number; y: number; z: number }; nearest: string; gap: number; problem?: string | null }

/**
 * The frame sent back once because ends of its bars touch nothing. Same evidence as the frame task; the answer is the
 * whole frame again in the same object.
 */
export const frameFixTask = (frame: string, answer: unknown, dangling: readonly DanglingEnd[], counts: readonly string[] = []): string =>
  [
    frame,
    ...(dangling.length ? [`Your frame was measured by the program and these ends of bars are not joined as they must be (the gap is between the surfaces, in mm; anything over 10 mm is in the air):\n${dangling.map((d) => `- ${d.bar}.${d.end} at (${d.point.x}, ${d.point.y}, ${d.point.z}): ${d.problem ?? `nearest ${d.nearest}, ${d.gap} mm away`}`).join('\n')}`] : []),
    ...(counts.length ? [`The program counted what your frame joins and it differs from what the owner states:\n${counts.map((c) => `- ${c}`).join('\n')}`] : []),
    `Your frame:\n${JSON.stringify(answer)}`,
    'Answer with the same JSON object, the whole frame again, with every end joined to what holds it and the counts as the owner states them. Change only what that needs unless the photos show something else is wrong too.',
  ].join('\n\n');
