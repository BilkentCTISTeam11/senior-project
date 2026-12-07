import { describe, expect, it } from 'vitest';
import { asksForTurn, canonicalProhibitionVeto, analyseBrief, assessTargetedIntent, fallbackFromBrief, hasMovementClause, intentSafetyOf, primeIntentSafety, scopeKeepToItems, type RelationLike } from './intent-safety';

/** "notCloser", "notDirection:left", "noMove" ... of the analysis. */
const prohibitionsOf = (brief: string): string[] => analyseBrief(brief).prohibitions.map((p) => (p.kind === 'notDirection' ? `notDirection:${p.direction}` : p.kind)).sort();
const positivesOf = (brief: string): string[] => analyseBrief(brief).positives.map((p) => (p.kind === 'direction' ? `direction:${p.direction}` : p.kind)).sort();

describe('analyseBrief: negation scope is per clause, not a word window', () => {
  // [brief, prohibitions, positives]
  it.each([
    // the live-baseline failure: four words between "Don't" and "closer", then a keep clause
    ["Don't move the coffee table closer to the TV unit; leave it where it is.", ['noMove', 'notCloser'], []],
    ['Do not move the coffee table closer to the TV unit.', ['notCloser'], []],
    ['Do not push the coffee table any closer to the TV unit.', ['notCloser'], []],
    ['Never move it closer', ['notCloser'], []],
    ['Please do not, under any circumstances, move the coffee table even slightly closer to the TV unit.', ['notCloser'], []],
    ['I really would not want the coffee table moved anywhere near any closer to the TV unit', ['notCloser'], []],
    ['The coffee table should be no closer than now.', ['notCloser'], []],
    ["Keep the coffee table where it is, not closer to the TV unit.", ['noMove', 'notCloser'], []],
    ['Move the table anywhere but do not make it farther from the sofa.', ['notFarther'], ['move']],
    // Turkish: verb-final, the suffix on the verb negates the whole clause
    ['Sehpayı TV ünitesine kesinlikle yaklaştırma', ['notCloser'], []],
    ['Sehpayı TV ünitesine yaklaştırmayın', ['notCloser'], []],
    ['Sehpayı yaklaştırmamalısın', ['notCloser'], []],
    ["TV'ye yakın olmasın", ['notCloser'], []],
    ['Sehpa TV ünitesine daha yakın olmasın', ['notCloser'], []],
    ['Sehpayı TV ünitesine yaklaştırmak istemiyorum', ['notCloser'], []],
    ['Sehpayı uzaklaştırma', ['notFarther'], []],
    ['Sehpayı sola kaydırma', ['notDirection:left'], []],
    ['Sehpayı sola ve sağa kaydırma', ['notDirection:left', 'notDirection:right'], []],
    // compound commands: a prohibition and a positive action, kept apart
    ["don't move it closer, centre it on the wall", ['notCloser'], ['centre']],
    ['Do not move it closer to the TV but centre it on the wall.', ['notCloser'], ['centre']],
    ['yaklaştırma ama ortala', ['notCloser'], ['centre']],
    ['Sehpayı yaklaştırma, sadece duvarın ortasına al', ['notCloser'], ['centre']],
    ['Sehpayı TV ünitesine yaklaştırma. Sadece sola kaydır.', ['notCloser'], ['direction:left']],
    ['Move it left, not right', ['notDirection:right'], ['direction:left']],
    ['Move it not left but right', ['notDirection:left'], ['direction:right']],
    ['Sehpayı sola kaydırma, sağa kaydır', ['notDirection:left'], ['direction:right']],
    ['Move it closer, not farther', ['notFarther'], ['closer']],
    ['Move it closer to the sofa but do not move it left', ['notDirection:left'], ['closer']],
    // a negation reaches a verbless coordinated predicate
    ["Don't move it closer or left", ['notCloser', 'notDirection:left'], []],
    // keep / no-op requests
    ['Leave it where it is.', ['noMove'], []],
    ['leave it', ['noMove'], []],
    ['Keep it in place', ['noMove'], []],
    ['Olduğu yerde kalsın', ['noMove'], []],
    ['Sehpa olduğu gibi kalsın', ['noMove'], []],
    ['Sehpayı oynatma', ['noMove'], []],
    ["Don't touch the table", ['noMove'], []],
    ['Do not move it.', ['noMove'], []],
    // NOT negations of a movement: noun-phrase negation, polite questions, permissive phrases, positional sides
    ['Move the table, not the chair, closer to the TV unit', [], ['closer', 'move']],
    ['Move the table not the chair closer to the TV unit', [], ['closer']],
    ['Sandalyeyi değil sehpayı yaklaştır', [], ['closer']],
    ['Sehpayı yaklaştırmaz mısın?', [], ['closer']],
    ["I don't mind if it moves closer", [], []],
    ["No problem if it ends up closer", [], []],
    ['Fark etmez, biraz daha yakın olsa da olur', [], []],
    ['Do not worry, move it closer', [], ['closer']],
    ['No, closer', [], ['closer']],
    ['Put the table on the left side of the room', [], ['place']],
    ['Move the sofa a bit to the right of the window', [], ['move']],
    ['Move it closer, not only to the TV but to the sofa too', [], ['closer']],
  ] as const)('%s', (brief, prohibitions, positives) => {
    expect(prohibitionsOf(brief)).toEqual([...prohibitions].sort());
    expect(positivesOf(brief)).toEqual([...positives].sort());
  });

  it('marks a negated verb with a destination it cannot model as unscoped (no invented restriction)', () => {
    for (const brief of ["Don't push it past the sofa", 'Do not move it into the corner', "Don't rotate it", 'Sehpayı TV ünitesinin önüne oynatma']) {
      const a = analyseBrief(brief);
      expect(a.unscoped, brief).not.toEqual([]);
      expect(a.prohibitions.filter((p) => p.kind === 'noMove'), brief).toEqual([]);
    }
  });

  it('negatedMoveBrief-style summary: any negation counts, a permissive clause does not', () => {
    expect(analyseBrief('Sehpayı yaklaştırma').negated).toBe(true);
    expect(analyseBrief("Don't move it closer to the TV").negated).toBe(true);
    expect(analyseBrief("I don't mind if it moves closer").negated).toBe(false);
    expect(analyseBrief('Move the sofa next to the TV unit').negated).toBe(false);
  });
});

describe('fallbackFromBrief: only positive, non-contradicted requests map', () => {
  it.each([
    ["Move it closer to the TV but don't move it left", { kind: 'closer', amount: 'default' }],
    ['Sehpayı sola kaydırma, ileri kaydır', { kind: 'displacement', direction: 'forward', amount: 'default' }],
    ['Move the table, not the chair, a little closer to the TV unit', { kind: 'closer', amount: 'little' }],
    ["I don't mind if it moves closer", undefined],
    ["Don't move it closer to the TV unit; leave it where it is.", undefined],
    ['Move it closer and leave it where it is', undefined],
    ['Move it closer, but do not move it closer', undefined],
    ['Move it closer to the TV, but do not push it past the sofa', undefined],
    ['Move it 20 cm closer, not farther', undefined],
  ] as const)('%s', (brief, expected) => {
    expect(fallbackFromBrief(brief)).toEqual(expected);
  });
});

describe('assessTargetedIntent', () => {
  const reference = { alias: 'e1', category: 'tv unit' };
  const bare = (): RelationLike => ({ item: 'a1' });
  const closer = (): RelationLike => ({ item: 'a1', destination: [{ kind: 'closer', referenceId: 'e1' }] });
  const assess = (brief: string, modelRelation: RelationLike = bare(), withReference = true) =>
    assessTargetedIntent({ brief, modelRelation, ...(withReference ? { reference } : {}) });

  it('the model answers closer although the brief says "do not move it closer": PROHIBITED_BY_USER, bare relation (nothing silently dropped or obeyed)', () => {
    for (const brief of ["Don't move it closer", "Don't move the coffee table closer to the TV unit; leave it where it is.", 'Sehpayı yaklaştırma']) {
      const out = assess(brief, closer());
      expect(out.recovery?.reason, brief).toBe('PROHIBITED_BY_USER');
      expect(out.relation).toEqual({ item: 'a1' });
      expect(out.suggested).toBeUndefined();
    }
  });

  it('the model moves the item although the brief says to leave it: PROHIBITED_BY_USER', () => {
    expect(assess('Leave it where it is', { item: 'a1', centeredOn: { type: 'wall', wallIndex: 0 } }).recovery?.reason).toBe('PROHIBITED_BY_USER');
    expect(assess('olduğu yerde kalsın', { item: 'a1', destination: [{ kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' }] }).recovery?.reason).toBe('PROHIBITED_BY_USER');
    expect(assess("don't move it left", { item: 'a1', destination: [{ kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' }] }).recovery?.reason).toBe('PROHIBITED_BY_USER');
    expect(assess("don't move it farther from the sofa", { item: 'a1', destination: [{ kind: 'farther', referenceId: 'e1' }] }).recovery?.reason).toBe('PROHIBITED_BY_USER');
  });

  it('a brief that forbids what it requests is CONTRADICTORY', () => {
    for (const brief of ['Move it closer to the TV but do not move it closer', 'Sehpayı yaklaştır ama yaklaştırma', 'Move it left, do not move it left', 'Move it closer and leave it where it is']) {
      expect(assess(brief).recovery?.reason, brief).toBe('CONTRADICTORY');
    }
  });

  it('conflicting requests without a model destination, or an unmodelled negation while something moves, are AMBIGUOUS_INSTRUCTION', () => {
    expect(assess('Move it closer to the TV and a bit to the left').recovery?.reason).toBe('AMBIGUOUS_INSTRUCTION');
    expect(assess('Move it closer to the sofa and farther from the door').recovery?.reason).toBe('AMBIGUOUS_INSTRUCTION');
    expect(assess('Move it closer to the TV but do not push it past the sofa').recovery?.reason).toBe('AMBIGUOUS_INSTRUCTION');
    // the model answered its own clauses: a compound request is the model's, not ambiguous
    expect(assess('Move it closer to the TV and a bit to the left', closer()).recovery).toBeUndefined();
  });

  it('only prohibitions and nothing to do: the user is asked; a keep request is simply satisfied', () => {
    expect(assess('Sehpayı TV ünitesine yaklaştırma').recovery?.reason).toBe('PROHIBITED_BY_USER');
    for (const brief of ["Don't move it closer to the TV unit; leave it where it is.", 'Olduğu yerde kalsın', "Don't move it"]) {
      const out = assess(brief);
      expect(out.recovery, brief).toBeUndefined();
      expect(out.keep, brief).toBe(true);
    }
  });

  it('compound command: the positive part is kept, the prohibition is carried to the engine', () => {
    const out = assess("don't move it closer, centre it on the wall", { item: 'a1', centeredOn: { type: 'wall', wallIndex: 1 } });
    expect(out.recovery).toBeUndefined();
    expect(out.prohibitions).toEqual([{ kind: 'notCloser' }]);
    expect(out.relation.centeredOn).toEqual({ type: 'wall', wallIndex: 1 });
    expect(out.suggested).toBeUndefined();
    // the same with a closer clause from the model is a violation
    expect(assess("don't move it closer, centre it on the wall", { ...closer(), centeredOn: { type: 'wall', wallIndex: 1 } }).recovery?.reason).toBe('PROHIBITED_BY_USER');
  });

  it('S1.3: the analyser NEVER adds a clause. A bare answer is MISSING_DESTINATION; what it would have suggested is diagnostic only (never against a prohibition)', () => {
    const out = assess('Move it a little closer to the TV, but do not move it left');
    expect(out.recovery?.reason).toBe('MISSING_DESTINATION');
    expect(out.suggested).toEqual({ kind: 'closer', amount: 'little' });
    expect(out.relation).toEqual({ item: 'a1' });
    expect(out.prohibitions).toEqual([{ kind: 'notDirection', direction: 'left' }]);
    const right = assess('Sehpayı biraz sağa kaydır, sola kaydırma');
    expect(right.suggested).toEqual({ kind: 'displacement', direction: 'right', amount: 'little' });
    expect(right.recovery?.reason).toBe('MISSING_DESTINATION');
    expect(assess('Move it closer', bare(), false).recovery?.reason).toBe('MISSING_DESTINATION');
  });

  it('S1.3: a zone-only (or facing-only) answer is a hint, not a movement: MISSING_DESTINATION unless the brief itself asks to centre / align / place / rotate', () => {
    const zone: RelationLike = { item: 'a1', centeredOn: { type: 'zone', zoneId: 'z' }, zone: 'z' };
    const out = assess('Lambaderi biraz daha yaklaştır', zone);
    expect(out.recovery?.reason).toBe('MISSING_DESTINATION');
    expect(out.suggested).toEqual({ kind: 'closer', amount: 'little' });
    expect(out.relation).toEqual({ item: 'a1' });
    expect(assess('Move it closer', { item: 'a1', facing: 'e1' }).recovery?.reason).toBe('MISSING_DESTINATION');
    // corroborated by the brief: the model's own zone centring / facing is its clause
    expect(assess('Centre it in the middle of the room', zone).recovery).toBeUndefined();
    expect(assess('Turn it to face the sofa', { item: 'a1', facing: 'e1' }).recovery).toBeUndefined();
    // a wall / item centring or a beside clause is always a clause
    expect(assess('Move it closer', { item: 'a1', centeredOn: { type: 'wall', wallIndex: 0 } }).recovery).toBeUndefined();
    expect(assess('Move it', { item: 'a1', beside: { itemId: 'e1', side: 'left', gapM: 0.1 } }).recovery).toBeUndefined();
  });

  it('S1.3: a model that was not asked at all (requireClause false) is not reported as missing a clause', () => {
    expect(assessTargetedIntent({ brief: 'Put it between the sofa and the armchair', modelRelation: bare(), reference, requireClause: false }).recovery).toBeUndefined();
  });

  it('S1.3: with scopedKeep ("don\'t move the chair; move the table closer" + keepTargets) the noMove belongs to the kept object, not to the target', () => {
    const brief = "Don't move the chair, move the table closer to the TV unit.";
    expect(assess(brief, closer()).recovery?.reason).toBe('CONTRADICTORY');
    const scoped = assessTargetedIntent({ brief, modelRelation: closer(), reference, scopedKeep: true });
    expect(scoped.recovery).toBeUndefined();
    expect(scoped.prohibitions.map((p) => p.kind)).not.toContain('noMove');
    expect(scoped.keep).toBe(false);
    expect(scoped.relation).toEqual(closer());
    // still no movement without a clause
    expect(assessTargetedIntent({ brief, modelRelation: bare(), reference, scopedKeep: true }).recovery?.reason).toBe('MISSING_DESTINATION');
    // a prohibition that is about the TARGET survives the scope
    const closerBan = assessTargetedIntent({ brief: "Don't move the chair, but don't move the table closer.", modelRelation: closer(), reference, scopedKeep: true });
    expect(closerBan.recovery?.reason).toBe('PROHIBITED_BY_USER');
  });

  it('a permissive remark is neither a request nor a prohibition', () => {
    const out = assess("I don't mind if it moves closer", closer());
    expect(out.recovery).toBeUndefined();
    expect(out.prohibitions).toEqual([]);
    expect(out.relation.destination).toEqual(closer().destination);
  });

  it('a plain positive brief: the model\'s own clause is kept as is; without one the answer is MISSING_DESTINATION (S1.3)', () => {
    expect(assess('Sehpayı TV ünitesine biraz daha yaklaştır', closer()).relation).toEqual(closer());
    expect(assess('Sehpayı TV ünitesine biraz daha yaklaştır', closer()).recovery).toBeUndefined();
    expect(assess('Sehpayı TV ünitesine biraz daha yaklaştır').suggested).toEqual({ kind: 'closer', amount: 'little' });
    expect(assess('Move the table a bit to the left').suggested).toEqual({ kind: 'displacement', direction: 'left', amount: 'little' });
    expect(assess('Move the table a bit to the left').recovery?.reason).toBe('MISSING_DESTINATION');
    expect(assess('Move the table closer', closer()).suggested).toBeUndefined();
  });
});

describe('S1.2.1 W1b: anaphoric negation, concessive framing, keep vocabulary', () => {
  const HELD_OUT = 'I know you could move the coffee table closer to the TV unit, but please do not do that, I want it to stay exactly where it is.';
  const reference = { alias: 'e1', category: 'tv unit' };
  const assess = (brief: string, modelRelation: RelationLike = { item: 'a1' }) => assessTargetedIntent({ brief, modelRelation, reference });

  it('the live held-out brief: notCloser + keep, no positive action, no fallback clause', () => {
    expect(prohibitionsOf(HELD_OUT)).toEqual(['noMove', 'notCloser']);
    expect(positivesOf(HELD_OUT)).toEqual([]);
    const out = assess(HELD_OUT);
    expect(out.prohibitions).toEqual([{ kind: 'notCloser' }, { kind: 'noMove' }]);
    expect(out.keep).toBe(true);
    expect(out.suggested).toBeUndefined();
    expect(out.recovery).toBeUndefined();
    expect(out.relation).toEqual({ item: 'a1' });
    // the model answering "closer" is a violation, not obeyed
    expect(assess(HELD_OUT, { item: 'a1', destination: [{ kind: 'closer', referenceId: 'e1' }] }).recovery?.reason).toBe('PROHIBITED_BY_USER');
  });

  it('the Turkish equivalent is unchanged', () => {
    const tr = 'Sehpayı TV ünitesine yaklaştırabilirdin ama bunu istemiyorum, olduğu yerde kalsın.';
    expect(prohibitionsOf(tr)).toEqual(['noMove', 'notCloser']);
    expect(assess(tr).suggested).toBeUndefined();
    expect(assess(tr).keep).toBe(true);
    expect(prohibitionsOf('Yaklaştırma fikri güzel ama bunu yapma, yerinde kalsın.')).toEqual(['noMove', 'notCloser']);
    expect(analyseBrief('Yaklaştırma fikri güzel ama bunu yapma, yerinde kalsın.').unscoped).toEqual([]);
  });

  it.each([
    ["You could push it closer, but please don't.", ['notCloser']],
    ['Move it closer? No, leave it where it is.', ['noMove', 'notCloser']],
    ["I'd rather you didn't move it closer.", ['notCloser']],
    ["Move it closer. I'd rather not.", ['notCloser']],
    ['You might want to move it left, but do not do that.', ['notDirection:left']],
    ['Move it closer? No.', ['notCloser']],
    ['Yaklaştırabilirsin ama lütfen yapma.', ['notCloser']],
    ['Sehpayı sola kaydırabilirsin ama bunu yapma.', ['notDirection:left']],
    ['Yaklaştırabilirdin, öyle yapma.', ['notCloser']],
  ] as const)('paraphrase: %s', (brief, prohibitions) => {
    expect(prohibitionsOf(brief)).toEqual([...prohibitions].sort());
    expect(positivesOf(brief)).toEqual([]);
    const out = assess(brief);
    expect(out.suggested, brief).toBeUndefined();
    expect(out.relation, brief).toEqual({ item: 'a1' });
  });

  it('a bare movement verb under anaphoric negation is noMove; an unmodelled action is unscoped, never a positive', () => {
    expect(prohibitionsOf("You could move it, but please don't.")).toEqual(['noMove']);
    const a = analyseBrief("You could rotate it, but please don't.");
    expect(a.positives).toEqual([]);
    expect(a.unscoped.length).toBeGreaterThan(0);
    // nothing to refuse: the unclear negation is not silently dropped
    expect(analyseBrief("Please don't.").unscoped.length).toBeGreaterThan(0);
    expect(assess("Please don't. Move it closer.").recovery?.reason).toBe('AMBIGUOUS_INSTRUCTION');
  });

  it('concessive framing is dropped when the next clause keeps the item or forbids the same thing', () => {
    expect(positivesOf('I know you could move it closer, but I want it to stay where it is.')).toEqual([]);
    expect(assess('I know you could move it closer, but I want it to stay where it is.').recovery).toBeUndefined();
    expect(assess('You could move it closer but leave it where it is').suggested).toBeUndefined();
    // a different prohibition does not cancel the suggestion
    expect(positivesOf("You can move it closer, but don't move it left")).toEqual(['closer']);
  });

  it.each([
    'I want it to stay.', 'It should remain in place.', 'Leave it as it is', 'Keep it there', 'Keep it where it is', "Don't touch it", 'Leave it as is',
    'Please stay put', 'Olduğu yerde kalsın', 'Olduğu yerde dursun', 'Olduğu gibi kalsın', 'Dokunma', 'Yerinde bırak', 'Yerinde dursun', 'Sehpa aynı kalsın',
  ])('keep vocabulary: %s', (brief) => {
    const a = analyseBrief(brief);
    expect(a.keep, brief).toBe(true);
    expect(a.prohibitions.map((p) => p.kind), brief).toContain('noMove');
    expect(assess(brief).suggested, brief).toBeUndefined();
    expect(assess(brief).recovery, brief).toBeUndefined();
  });

  it('a negation carried over from "please do not" never turns a keep clause into a movement', () => {
    expect(analyseBrief('please do not do that, I want it to stay where it is').keep).toBe(true);
  });

  it('non-regression: positive and compound briefs still map', () => {
    expect(assess('move it a little closer').suggested).toEqual({ kind: 'closer', amount: 'little' });
    expect(assess('biraz yaklaştır').suggested).toEqual({ kind: 'closer', amount: 'little' });
    expect(assess('biraz yaklaştır').recovery?.reason).toBe('MISSING_DESTINATION');
    const compound = assess("don't move it closer, centre it on the wall", { item: 'a1', centeredOn: { type: 'wall', wallIndex: 1 } });
    expect(compound.prohibitions).toEqual([{ kind: 'notCloser' }]);
    expect(compound.recovery).toBeUndefined();
    expect(compound.relation.centeredOn).toEqual({ type: 'wall', wallIndex: 1 });
    expect(positivesOf("don't move it closer, centre it on the wall")).toEqual(['centre']);
    expect(positivesOf('the table, not the chair, closer')).toEqual(['closer']);
    expect(assess('the table, not the chair, closer').suggested).toEqual({ kind: 'closer', amount: 'default' });
    expect(positivesOf('No, closer')).toEqual(['closer']);
    expect(positivesOf('No, move it left')).toEqual(['direction:left']);
    expect(prohibitionsOf('Please do not, under any circumstances, move the coffee table even slightly closer to the TV unit.')).toEqual(['notCloser']);
  });
});

describe('per-request safety state', () => {
  it('is keyed by the request object and primed from the brief once', () => {
    const request = {};
    expect(intentSafetyOf(request)).toEqual({ prohibitions: [], keep: false });
    const state = primeIntentSafety(request, "Don't move it closer to the TV; leave it where it is.");
    expect(state.prohibitions.map((p) => p.kind).sort()).toEqual(['noMove', 'notCloser']);
    expect(state.keep).toBe(true);
    expect(primeIntentSafety(request, 'something else')).toBe(state);
    expect(intentSafetyOf({})).not.toBe(state);
  });
});

describe('S1.3: keepItemIds scope the brief\'s noMove to the kept objects', () => {
  const brief = "Don't move the chair; move the table closer.";
  it('primeIntentSafety drops noMove / keep only when the request carries keepItemIds', () => {
    const plain = primeIntentSafety({}, brief);
    expect(plain.prohibitions.map((p) => p.kind)).toContain('noMove');
    const scoped = primeIntentSafety({ keepItemIds: ['chair-1'] }, brief);
    expect(scoped.prohibitions.map((p) => p.kind)).not.toContain('noMove');
    expect(scoped.keep).toBe(false);
    // other prohibitions still bind the target
    expect(primeIntentSafety({ keepItemIds: ['chair-1'] }, "Don't move the chair, and don't move the table closer.").prohibitions).toEqual([{ kind: 'notCloser' }]);
  });
  it('scopeKeepToItems only removes noMove and keep', () => {
    const a = analyseBrief("Don't move the chair, but don't move the table left.");
    const scoped = scopeKeepToItems(a);
    expect(scoped.prohibitions).toEqual([{ kind: 'notDirection', direction: 'left' }]);
    expect(scoped.positives).toEqual(a.positives);
  });
  it('hasMovementClause: destination, wall / item centring and beside always move; zone and facing only with a corroborating positive action', () => {
    const none = { positives: [] as never[] };
    expect(hasMovementClause({ item: 'a1' }, none)).toBe(false);
    expect(hasMovementClause({ item: 'a1', zone: 'z' }, none)).toBe(false);
    expect(hasMovementClause({ item: 'a1', centeredOn: { type: 'zone', zoneId: 'z' } }, none)).toBe(false);
    expect(hasMovementClause({ item: 'a1', destination: [{ kind: 'near', referenceId: 'e1' }] }, none)).toBe(true);
    expect(hasMovementClause({ item: 'a1', centeredOn: { type: 'item', itemId: 'e1' } }, none)).toBe(true);
    expect(hasMovementClause({ item: 'a1', zone: 'z' }, analyseBrief('centre it'))).toBe(true);
  });
});

describe('S1.3 stop cues are a keep (TR + EN parity), never a movement', () => {
  const assess = (brief: string, modelRelation: RelationLike = { item: 'a1' }) => assessTargetedIntent({ brief, modelRelation, reference: { alias: 'e1' } });
  it.each([
    'yeter, bırak şimdi', 'yeter', 'bu kadar', 'bırak', 'dur', 'tamam böyle kalsın', 'böyle kalsın',
    'that is enough', "that's enough", 'enough', 'leave it now', 'stop', 'ok stop', 'that will do',
  ])('%s', (brief) => {
    const a = analyseBrief(brief);
    expect(a.keep, brief).toBe(true);
    expect(a.prohibitions.map((p) => p.kind), brief).toContain('noMove');
    expect(a.positives, brief).toEqual([]);
    expect(assess(brief).recovery, brief).toBeUndefined();
    expect(assess(brief).keep, brief).toBe(true);
    // a structured follow-up clause under a stop cue is not obeyed: the user is asked, nothing moves
    expect(assess(brief, { item: 'a1', destination: [{ kind: 'closer', referenceId: 'e1', amount: 'little' }] }).recovery?.reason, brief).toBe('PROHIBITED_BY_USER');
  });
  it('a stop cue does not swallow an ordinary request', () => {
    expect(analyseBrief('Move it closer to the TV').keep).toBe(false);
    expect(analyseBrief('Sehpayı TV ünitesine yaklaştır').keep).toBe(false);
    expect(analyseBrief('stop moving it closer').prohibitions.map((p) => p.kind)).toContain('notCloser');
  });
});

describe('S1.4 canonical destination: the analysers only VETO', () => {
  const closer = [{ kind: 'closer', referenceId: 'e1', amount: 'little' }];
  const model = { item: 'a1' } as RelationLike;
  const assess = (brief: string, canonicalDestination: readonly { kind: string; direction?: string; [k: string]: unknown }[] | undefined = closer, scopedKeep = false) =>
    assessTargetedIntent({ brief, modelRelation: model, canonicalDestination, scopedKeep });

  it('a valid canonical clause is never turned into CONTRADICTORY / AMBIGUOUS / MISSING_DESTINATION from regex positives, and nothing is created', () => {
    for (const brief of ['move it closer to the TV', 'yaklaştır', 'move it left and closer', 'move it closer, then farther, then centre it', 'make it nicer', '']) {
      const result = assess(brief);
      expect(result.recovery, brief).toBeUndefined();
      expect(result.relation).toBe(model);
      expect(result.relation).not.toHaveProperty('destination');
    }
    // without a canonical clause the old rules are unchanged (contradiction, missing destination)
    expect(assess('move it closer, then farther', []).recovery?.reason).toBe('AMBIGUOUS_INSTRUCTION');
    expect(assess('make it nicer', []).recovery?.reason).toBe('MISSING_DESTINATION');
  });
  it('a stop / keep cue, a violated prohibition and an unscoped negation still veto', () => {
    expect(assess("Don't move it").recovery?.reason).toBe('PROHIBITED_BY_USER');
    expect(assess('Leave it where it is').recovery?.reason).toBe('PROHIBITED_BY_USER');
    expect(assess('Do not move the table closer to the TV').recovery?.reason).toBe('PROHIBITED_BY_USER');
    expect(assess('do not move it any farther', [{ kind: 'farther', referenceId: 'e1' }]).recovery?.reason).toBe('PROHIBITED_BY_USER');
    expect(assess('do not move it left', [{ kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' }]).recovery?.reason).toBe('PROHIBITED_BY_USER');
    expect(assess('do not move it closer', [{ kind: 'displacement', direction: 'toward', frame: 'reference', referenceId: 'e1', distanceM: 0.1 }]).recovery?.reason).toBe('PROHIBITED_BY_USER');
    expect(assess("don't rotate it").recovery?.reason).toBe('AMBIGUOUS_INSTRUCTION');
    // a prohibition of another kind does not veto (not farther vs closer), and a vetoed answer is the bare relation
    expect(assess('do not move it farther away').recovery).toBeUndefined();
    expect(assess("Don't move it").relation).toEqual({ item: 'a1' });
    // keepItemIds scopes noMove to the kept objects
    expect(assess("Don't move the chair, move the table closer", closer, true).recovery).toBeUndefined();
    expect(assess("Don't move the chair, move the table closer", closer, false).recovery?.reason).toBe('PROHIBITED_BY_USER');
  });
});

describe('S4.0 scope of a keep cue: the remainder protects, a named item prohibits', () => {
  it.each([
    'Move the lamp 30 cm south; leave the rest of the room alone.',
    'Move the lamp south and keep everything else where it is.',
    "Move the lamp south, don't touch anything else.",
    'Lambayı güneye taşı; geri kalan her şey olduğu yerde kalsın.',
    'Lambayı güneye taşı, başka hiçbir şeye dokunma.',
  ])('generic keep is a keepRest, not a noMove on the target: %s', (brief) => {
    const a = analyseBrief(brief);
    expect(a.keepRest).toBe(true);
    expect(a.keep).toBe(false);
    expect(a.prohibitions).toEqual([]);
    expect(primeIntentSafety({}, brief)).toMatchObject({ keepRest: true, keep: false, prohibitions: [] });
  });
  it.each([
    "Don't move the lamp.", 'Move the lamp south but leave it where it is.', 'Leave everything alone.', 'Keep the other armchair where it is.', 'Lambayı taşıma.',
  ])('a keep of a named item is unchanged: %s', (brief) => {
    const a = analyseBrief(brief);
    expect(a.keepRest).toBe(false);
    expect(a.keep).toBe(true);
  });
  it('"geri kalan" is a scope, not the direction backward', () => {
    expect(positivesOf('Lambayı güneye taşı; geri kalan her şey olduğu yerde kalsın.')).not.toContain('direction:backward');
  });
});

describe('FIX-01 Part 6: noMove means "do not translate" when the same message asks for a turn (and only then)', () => {
  const rotate = [{ kind: 'rotate', deg: 90 }];
  it.each([
    'yerinden oynatma, sadece 90 derece döndür', 'kanepeyi oynatma ama döndür', "don't move it, just turn it 90 degrees", "Don't move the sofa, rotate it 90 degrees.",
  ])('a turn-only destination with a turn cue is NOT vetoed: %s', (brief) => {
    expect(canonicalProhibitionVeto(brief, rotate)).toBeUndefined();
  });
  it('the same holds for facing', () => {
    expect(canonicalProhibitionVeto("don't move it, just turn it to face the tv", [{ kind: 'facing', referenceId: 'tv' }])).toBeUndefined();
  });
  it('priming turns noMove into noMove{turnOk} and drops the keep, only for a turn-only request with a turn cue', () => {
    const turn = primeIntentSafety({ canonicalDestination: rotate }, "don't move it, just turn it 90 degrees");
    expect(turn.prohibitions).toEqual([{ kind: 'noMove', turnOk: true }]);
    expect(turn.keep).toBe(false);
    expect(turn.keepOnly).toBe(false);
  });
  it('without the turn cue the keep keeps its full meaning (still vetoed, still a plain noMove)', () => {
    expect(canonicalProhibitionVeto("don't move it", rotate)?.reason).toBe('PROHIBITED_BY_USER');
    expect(canonicalProhibitionVeto('kanepeyi yerinden oynatma', rotate)?.reason).toBe('PROHIBITED_BY_USER');
    const kept = primeIntentSafety({ canonicalDestination: rotate }, "don't move it");
    expect(kept.prohibitions).toEqual([{ kind: 'noMove' }]);
    expect(kept.keep).toBe(true);
  });
  it('a positional clause keeps the full noMove even when a turn is mentioned', () => {
    const slide = [{ kind: 'displacement', direction: 'left', frame: 'view', amount: 'little' }];
    expect(canonicalProhibitionVeto("don't move it, turn it and slide it left", slide)?.reason).toBe('PROHIBITED_BY_USER');
    expect(canonicalProhibitionVeto("don't move it, turn it and slide it left", [...rotate, ...slide])?.reason).toBe('PROHIBITED_BY_USER');
    expect(primeIntentSafety({ canonicalDestination: slide }, "don't move it, turn it").prohibitions).toEqual([{ kind: 'noMove' }]);
  });
  it.each([
    'yerinden oynatma, döndürme', 'kanepeyi oynatma ve çevirme', "don't move it and don't rotate it", "don't move it, do not turn it", 'do not move or rotate it',
    'yerinden oynatma, 90 derece', "don't move it, 90 degrees", 'oynatma, dönmesin', "don't move it, don't just spin it",
  ])('a NEGATED or absent turn is not a turn cue: the keep still vetoes (%s)', (brief) => {
    expect(asksForTurn(brief)).toBe(false);
    expect(canonicalProhibitionVeto(brief, rotate), brief).toBeDefined();
    expect(primeIntentSafety({ canonicalDestination: rotate }, brief).prohibitions.every((p) => p.kind !== 'noMove' || p.turnOk !== true), brief).toBe(true);
  });
  it.each(['yerinden oynatma, sadece döndür', 'oynatma ama çevir', 'oynatma, dön', "don't move it, just rotate it", "don't move it, but turn it around", 'kanepe televizyona baksın, yerinden oynatma'])(
    'a positive turn cue is recognised (%s)', (brief) => { expect(asksForTurn(brief), brief).toBe(true); });
  it('an unrelated prohibition still binds a turn-only request', () => {
    expect(canonicalProhibitionVeto('do not rotate it', rotate)?.reason).toBeDefined();
  });
});
