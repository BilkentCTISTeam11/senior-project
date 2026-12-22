import { FakeAi, FakeUsage, toCandidate, uuid, type Responder } from '../../src/ai/propose/__fixtures__/world';
import { ProposalPipeline, inlineLayoutRunner, type LayoutCapture, type LayoutRunner, type PipelineInput } from '../../src/ai/propose/pipeline';
import { DEFAULT_OPTIONS } from '../../src/ai/propose/stage-runner';
import { AiProposalFailedException } from '../../src/ai/propose/propose.errors';
import { captureSafe, type StageTrace, type ProposalTrace } from '../../src/ai/propose/proposal-trace';
import { serialiseLayoutInput } from '../../src/ai/propose/layout-capture-serialise';
import { measure } from './metrics';
import { briefAnswer, catalogue, relationsAnswer, selectionAnswer, worldFor, type BenchScene } from './scenes';

export async function runScene(scene: BenchScene, traceEnabled = true, relationResponder?: Responder, seatingIntent?: 'auto' | 'tv' | 'conversation', layoutRunner: LayoutRunner = inlineLayoutRunner) {
  const { world, working } = worldFor(scene), usage = new FakeUsage();
  const recorded = (feature: string, fallback: Responder): Responder => (request, index) => scene.scriptedReplies?.[feature]?.[index] ?? fallback(request, index);
  const ai = new FakeAi(usage, { brief: () => briefAnswer(scene), selection: selectionAnswer, relations: recorded('relations', relationResponder ?? relationsAnswer),
    'layout-repair': recorded('layout-repair', () => ({ relations: [] })) });
  const stages: StageTrace[] = [], events: ProposalTrace[] = [];
  let layout: LayoutCapture | undefined;
  const pipeline = new ProposalPipeline({ ai, usage, model: usage.model, products: world.productsPort as never, candidates: world.candidates,
    catalog: world.catalog, layout: layoutRunner, observe: traceEnabled ? {
      stage: (event) => stages.push(captureSafe(event) as StageTrace), proposal: (event) => events.push(captureSafe(event) as ProposalTrace),
      layout: (event) => { layout = event; },
    } : undefined }, { ...DEFAULT_OPTIONS, existingSuggestions: false });
  const input: PipelineInput = {
    roomId: uuid(1), designId: uuid(2), userId: 'bench-user', baseVersion: 1, operationId: `prop-${scene.id.padEnd(10, '0')}`,
    mode: scene.flow === 'A' || scene.placeOnly ? 'PLACE_ONLY' : 'FULL_ROOM', allowMoveManual: scene.flow === 'A',
    room: scene.room, working, stored: working, priceBand: null, brief: `A benchmark ${scene.roomType.toLowerCase()} room.`, startedAt: Date.now(),
    pinned: scene.pins.map((key) => ({ id: key, categorySlug: catalogue[key]!.category, candidate: toCandidate(world.byId.get(key)!) })),
    lease: { subject: 'bench', renew: async () => undefined, release: async () => undefined }, maxNewItems: null, styles: ['modern'], existingSuggestions: false,
    ...(seatingIntent ? { seatingIntent } : {}),
    ...(scene.context ? { roomContext: scene.context } : {}),
  };
  const started = performance.now();
  let core: Awaited<ReturnType<ProposalPipeline['run']>> | undefined, failure: string | null = null;
  try { core = await pipeline.run(input); } catch (error) {
    if (!(error instanceof AiProposalFailedException)) throw error; // Harness errors must never look like placement failures.
    failure = error.reason;
  }
  const after = core?.scene ?? layout?.result.scene ?? working;
  const catalog = await world.catalog.catalogForProductIds([...working.items, ...after.items].map((i) => i.productId));
  const unplaced = core?.unplaced ?? layout?.result.unplaced ?? scene.items.map((i) => ({ itemId: i.id, reason: `PIPELINE_${failure}` }));
  const measurements = measure(scene, working, after, catalog.dims, layout?.input.relations ?? { items: [] }, unplaced, !!core, new Set(core?.aiItemIds ?? layout?.result.placed.map((i) => i.id) ?? []));
  let reference = null;
  if (scene.expectedReference && scene.flow === 'A') {
    const referenceScene = { ...working, items: working.items.map((item) => {
      const p = scene.expectedReference!.poses[item.id];
      return p ? { ...item, position: { ...item.position, x: p[0], z: p[1] }, rotationY: p[2] } : item;
    }) };
    reference = { source: scene.expectedReference.source, scene: referenceScene,
      measurements: measure(scene, working, referenceScene, catalog.dims, layout?.input.relations ?? { items: [] }, [], true) };
  }
  // AI-29: present only with env AI_SEATING_GROUPS, so a flag-off result is byte-identical to before.
  const seating = events.find((e) => e.phase === 'seating')?.seating;
  // AI-31: design rules of the final layout (observer event of the hard-check); [] when AI_DESIGN_RULES is off or no rule is registered.
  const rules = events.find((e) => e.phase === 'hard-check')?.rules ?? [];
  return { ...(seating ? { seating } : {}), ...(scene.heldout ? { heldout: true as const } : {}), id: scene.id, flow: scene.flow, roomType: scene.roomType, script: scene.script, expectedFailure: scene.expectedFailure,
    room: scene.room, products: [...catalog.dims], inputScene: working, finalScene: after, reference,
    failure, unplaced, completed: !!core, measurements, rules, elapsedMs: Math.round(performance.now() - started),
    trace: { stages, events, solverInput: layout ? serialiseLayoutInput(layout.input) : null,
      solverResult: layout?.result ?? null },
  };
}
export type BenchResult = Awaited<ReturnType<typeof runScene>>;
