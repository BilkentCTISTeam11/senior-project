import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AiErrorCode } from '../ai/ai.errors';
import { AGENT_ESCALATED_TIER, AGENT_REVISE_CAPS, AGENT_REVISE_ESCALATED_CAPS, AGENT_TIERS } from './agent-tier';
import { PHOTO_MODEL_CALL_LIMITS, type PhotoModelTask } from './call-limits';
import { CHECK_QUESTION_CODES, QUESTION_KINDS, QUESTION_SOURCES, QUESTION_STATUSES } from './correction';
import { vendorReasonOf } from './vendor-projection';
import {
  aiFailureEffect, budgetWaitOf, callStartCounts, canTransition, configurationSettingOf, hasScoreKey, isEndedStatus, isIdleStatus, isLiveStatus, isWorkingStatus, mayCall, mayChangeVersionStatus, mayRetryUnderCap, mayStartRound,
  mayStep, mayWaitForVendor, PHOTO_MODEL_AI_FAILURES, PHOTO_MODEL_BLENDER_PAUSE_MS, PHOTO_MODEL_BUDGET_CODES, PHOTO_MODEL_BUDGET_RECHECK_MS, PHOTO_MODEL_CALL_WORST_MICRO_USD, PHOTO_MODEL_CLAIMABLE_STATUSES, PHOTO_MODEL_CONFIG_PAUSE_MS,
  PHOTO_MODEL_LAYERS, PHOTO_MODEL_LIVE_STATUSES, PHOTO_MODEL_ROUND_MAX_STARTS, PHOTO_MODEL_ROUND_ORIGINS, PHOTO_MODEL_ROUND_RESERVE_MICRO_USD,
  PHOTO_MODEL_ROUND_TASKS, PHOTO_MODEL_RUN_STATUSES, PHOTO_MODEL_STEP_NEXT, PHOTO_MODEL_STEPS, PHOTO_MODEL_TRANSITIONS, PHOTO_MODEL_VERSION_FIELDS,
  PHOTO_MODEL_VERSION_STATUSES, PHOTO_MODEL_WORKER_FAILURE_CODES, PHOTO_MODEL_WORKER_STEPS, PHOTO_MODEL_WORKING_STATUSES, questionHoldsRun, roundFailureTarget,
  roundKindOf, roundsLeft, underDailyRunCaps, waitingStatusOf, workerDeadlineEffect, workerFailureEffect, workerFailureEndsVersion,
  isPhotoModelEngine, mayAgentCall, PHOTO_MODEL_AGENT_CALL_STEPS, PHOTO_MODEL_DETAILED_ROUND_RESERVE_MICRO_USD, PHOTO_MODEL_DETAILED_STEP_NEXT, PHOTO_MODEL_DETAILED_STEPS,
  PHOTO_MODEL_DETAILED_REVISION_RESERVE_MICRO_USD, PHOTO_MODEL_DETAILED_START_RESERVE_MICRO_USD, PHOTO_MODEL_ENGINES, PHOTO_MODEL_ROUND_CALLS_MAX, PHOTO_MODEL_SCULPT_PAUSE_MS, roundReserveMicroUsd,
  type PhotoModelRound, type PhotoModelRoundKind, type PhotoModelRunStatus, type PhotoModelStep,
} from './run-state';

const MIGRATION = readFileSync(join(__dirname, '../../prisma/migrations/20261214160300_photo_model_runs/migration.sql'), 'utf8');
/** OC-17 part A1: the migration that adds the engine, the DETAILED steps and `round_calls`; it re-creates the step and worker-step CHECKs. */
const ENGINE_MIGRATION = readFileSync(join(__dirname, '../../prisma/migrations/20261214161000_photo_model_engine/migration.sql'), 'utf8');
const SCHEMA = readFileSync(join(__dirname, '../../prisma/schema.prisma'), 'utf8');
const sqlList = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

const FIRST: PhotoModelRound = { origin: 'FIRST', layer: null };
const ROUNDS: PhotoModelRound[] = [
  FIRST,
  { origin: 'CORRECTION', layer: 'FRAME' }, { origin: 'CORRECTION', layer: 'PARTS' }, { origin: 'CORRECTION', layer: 'SURFACE' },
  { origin: 'ANSWER', layer: null }, { origin: 'PHOTOS_ADDED', layer: null },
];

describe('photo model run statuses', () => {
  it('the ten statuses fall into live (seven) and ended (three); working and idle split the live ones', () => {
    expect(PHOTO_MODEL_RUN_STATUSES).toHaveLength(10);
    for (const status of PHOTO_MODEL_RUN_STATUSES) {
      expect(isLiveStatus(status)).toBe(!isEndedStatus(status));
      expect(isLiveStatus(status)).toBe(isWorkingStatus(status) || isIdleStatus(status));
      expect(isWorkingStatus(status) && isIdleStatus(status)).toBe(false);
    }
    expect(PHOTO_MODEL_RUN_STATUSES.filter(isLiveStatus)).toEqual([...PHOTO_MODEL_LIVE_STATUSES]);
    expect(PHOTO_MODEL_RUN_STATUSES.filter(isEndedStatus)).toEqual(['FAILED', 'CANCELLED', 'EXPIRED']);
    expect(PHOTO_MODEL_RUN_STATUSES.filter(isIdleStatus)).toEqual(['READY', 'ACCEPTED']);
  });

  it('the whole transition matrix, cell by cell', () => {
    const allowed: Record<PhotoModelRunStatus, PhotoModelRunStatus[]> = {
      // Review of part 9 (M5): a failed round of an accepted run in review goes back to ACCEPTED.
      PENDING: ['RUNNING', 'READY', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED'],
      RUNNING: ['PENDING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED'],
      WAITING_WORKER: ['RUNNING', 'CANCELLED', 'EXPIRED'],
      WAITING_VENDOR: ['PENDING', 'CANCELLED', 'EXPIRED'],
      WAITING_BUDGET: ['RUNNING', 'CANCELLED', 'EXPIRED'],
      READY: ['PENDING', 'ACCEPTED', 'CANCELLED', 'EXPIRED'],
      ACCEPTED: ['PENDING', 'READY', 'CANCELLED', 'EXPIRED'],
      FAILED: [],
      CANCELLED: [],
      EXPIRED: [],
    };
    for (const from of PHOTO_MODEL_RUN_STATUSES) {
      for (const to of PHOTO_MODEL_RUN_STATUSES) expect([from, to, canTransition(from, to)]).toEqual([from, to, allowed[from].includes(to)]);
    }
  });

  it('an ended run never changes status; no status changes into itself; every live status can be cancelled and can expire', () => {
    for (const status of PHOTO_MODEL_RUN_STATUSES) {
      expect(canTransition(status, status)).toBe(false);
      if (isEndedStatus(status)) expect(PHOTO_MODEL_TRANSITIONS[status]).toEqual([]);
      else expect([canTransition(status, 'CANCELLED'), canTransition(status, 'EXPIRED')]).toEqual([true, true]);
    }
  });

  it('a round fails from RUNNING, or from PENDING once its claims are used up (failInterrupted); only RUNNING starts a wait', () => {
    for (const status of PHOTO_MODEL_RUN_STATUSES) {
      // Review minor 4: the table and `failInterrupted` agree: it fails a RUNNING run under a lapsed lease and a PENDING run alike.
      expect(canTransition(status, 'FAILED')).toBe(status === 'RUNNING' || status === 'PENDING');
      expect(canTransition(status, roundFailureTarget(true))).toBe(status === 'RUNNING' || status === 'PENDING' || status === 'ACCEPTED');
      for (const wait of ['WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET'] as const) expect(canTransition(status, wait)).toBe(status === 'RUNNING');
    }
    // The claim takes exactly the statuses that can become RUNNING, plus a RUNNING row under a lapsed lease.
    const becomesRunning = PHOTO_MODEL_RUN_STATUSES.filter((status) => canTransition(status, 'RUNNING'));
    expect([...PHOTO_MODEL_CLAIMABLE_STATUSES].sort()).toEqual([...becomesRunning, 'RUNNING'].sort());
  });

  it('a round is queued (PENDING) only from the idle statuses, from the vendor\'s size answer, or by a release of the runner', () => {
    expect(PHOTO_MODEL_RUN_STATUSES.filter((status) => canTransition(status, 'PENDING'))).toEqual(['RUNNING', 'WAITING_VENDOR', 'READY', 'ACCEPTED']);
  });

  it('every status can be reached from PENDING', () => {
    const seen = new Set<PhotoModelRunStatus>(['PENDING']);
    for (let pass = 0; pass < PHOTO_MODEL_RUN_STATUSES.length; pass++) for (const from of [...seen]) for (const to of PHOTO_MODEL_TRANSITIONS[from]) seen.add(to);
    expect(seen.size).toBe(PHOTO_MODEL_RUN_STATUSES.length);
  });
});

describe('photo model steps', () => {
  const path = (round: PhotoModelRound, steps: PhotoModelStep[]) => steps.slice(1).every((to, index) => mayStep(round, steps[index]!, to));

  it('the first round: prepare, measure, (ask), draft, build, (fix, build), (frame), render, ready', () => {
    expect(path(FIRST, ['PREPARE', 'SCAN_MEASURE', 'SIZE_QUESTION', 'DRAFT', 'BUILD', 'FIX', 'BUILD', 'FRAME', 'RENDER', 'READY'])).toBe(true);
    expect(path(FIRST, ['PREPARE', 'DRAFT', 'BUILD', 'RENDER', 'READY'])).toBe(true);
    expect(path(FIRST, ['PREPARE', 'SCAN_MEASURE', 'DRAFT', 'BUILD', 'FRAME', 'RENDER', 'READY'])).toBe(true);
    // No revise in a first round, and no frame before a draft.
    expect(mayStep(FIRST, 'PREPARE', 'REVISE')).toBe(false);
    expect(mayStep(FIRST, 'PREPARE', 'FRAME')).toBe(false);
  });

  it('a later round revises and never measures, asks or drafts again', () => {
    for (const round of ROUNDS.slice(1)) {
      expect(path(round, ['PREPARE', 'REVISE', 'BUILD', 'FIX', 'BUILD', 'RENDER', 'READY'])).toBe(true);
      for (const from of PHOTO_MODEL_STEPS) for (const to of ['SCAN_MEASURE', 'SIZE_QUESTION', 'DRAFT'] as const) expect(mayStep(round, from, to)).toBe(false);
    }
  });

  it('only a FRAME correction goes from PREPARE straight to FRAME', () => {
    for (const round of ROUNDS) expect(mayStep(round, 'PREPARE', 'FRAME')).toBe(round.origin === 'CORRECTION' && round.layer === 'FRAME');
    expect(path({ origin: 'CORRECTION', layer: 'FRAME' }, ['PREPARE', 'FRAME', 'RENDER', 'READY'])).toBe(true);
  });

  it('the whole step matrix for every round: allowed only along D1\'s table, code checks before any render, one loop (BUILD-FIX-BUILD)', () => {
    for (const round of ROUNDS) {
      for (const from of PHOTO_MODEL_STEPS) {
        for (const to of PHOTO_MODEL_STEPS) {
          if (mayStep(round, from, to)) expect(PHOTO_MODEL_STEP_NEXT[from]).toContain(to);
          if (!PHOTO_MODEL_STEP_NEXT[from].includes(to)) expect(mayStep(round, from, to)).toBe(false);
        }
      }
      // RENDER is entered only from BUILD (checks done) or FRAME; READY only from RENDER; nothing leaves READY.
      expect(PHOTO_MODEL_STEPS.filter((from) => mayStep(round, from, 'RENDER'))).toEqual(['BUILD', 'FRAME']);
      expect(PHOTO_MODEL_STEPS.filter((from) => mayStep(round, from, 'READY'))).toEqual(['RENDER']);
      expect(PHOTO_MODEL_STEPS.filter((to) => mayStep(round, 'READY', to))).toEqual([]);
      expect(PHOTO_MODEL_STEPS.filter((to) => mayStep(round, 'FIX', to))).toEqual(['BUILD']);
    }
  });

  it('a run never waits on an answer except a size mismatch', () => {
    // The only step that waits for the vendor is the size question, reachable only in the first round, only after the scan.
    expect(PHOTO_MODEL_STEPS.filter((step) => waitingStatusOf(step) === 'WAITING_VENDOR')).toEqual(['SIZE_QUESTION']);
    expect(PHOTO_MODEL_STEPS.filter(mayWaitForVendor)).toEqual(['SIZE_QUESTION']);
    for (const round of ROUNDS) expect(PHOTO_MODEL_STEPS.filter((from) => mayStep(round, from, 'SIZE_QUESTION'))).toEqual(round.origin === 'FIRST' ? ['SCAN_MEASURE'] : []);
    expect(PHOTO_MODEL_STEPS.filter((to) => mayStep(FIRST, 'SIZE_QUESTION', to))).toEqual(['DRAFT']);
    // Of every question a check or the model can ask, only the check's SIZE_MISMATCH holds a run.
    for (const source of QUESTION_SOURCES) {
      for (const code of [...CHECK_QUESTION_CODES, 'UNCERTAIN', 'HANDLE_KIND']) expect(questionHoldsRun({ source, code })).toBe(source === 'CHECK' && code === 'SIZE_MISMATCH');
    }
  });

  it('the worker steps are the scan and the render', () => {
    expect(PHOTO_MODEL_STEPS.filter((step) => waitingStatusOf(step) === 'WAITING_WORKER')).toEqual([...PHOTO_MODEL_WORKER_STEPS]);
    expect(PHOTO_MODEL_STEPS.filter((step) => waitingStatusOf(step) === null)).toEqual(['PREPARE', 'DRAFT', 'REVISE', 'BUILD', 'FIX', 'FRAME', 'READY', 'CLASSIFY', 'AGENT', 'AGENT_CHECK', 'FINISH']);
    // OC-17: the sculpt job's step is the third worker step.
    expect([...PHOTO_MODEL_WORKER_STEPS]).toEqual(['SCAN_MEASURE', 'RENDER', 'AGENT_BUILD']);
  });
});

describe('OC-17: the two engines', () => {
  const detailed = (round: PhotoModelRound): PhotoModelRound => ({ ...round, engine: 'DETAILED' });
  const FAST_ONLY_STEPS: PhotoModelStep[] = ['SCAN_MEASURE', 'SIZE_QUESTION', 'DRAFT', 'REVISE', 'BUILD', 'FIX', 'FRAME'];

  it('the engines are FAST and DETAILED; a round without an engine is FAST', () => {
    expect([...PHOTO_MODEL_ENGINES]).toEqual(['FAST', 'DETAILED']);
    expect(['FAST', 'DETAILED', 'fast', '', null, undefined, 1].map(isPhotoModelEngine)).toEqual([true, true, false, false, false, false, false]);
    for (const round of ROUNDS) {
      for (const from of PHOTO_MODEL_STEPS) for (const to of PHOTO_MODEL_STEPS) expect(mayStep({ ...round, engine: 'FAST' }, from, to)).toBe(mayStep(round, from, to));
    }
  });

  it('the DETAILED table, cell by cell: PREPARE, CLASSIFY, the AGENT loop with its build and check, FINISH, then the shared RENDER and READY', () => {
    const next: Record<PhotoModelStep, PhotoModelStep[]> = {
      PREPARE: ['CLASSIFY', 'AGENT'], CLASSIFY: ['AGENT'], AGENT: ['AGENT', 'AGENT_BUILD', 'AGENT_CHECK', 'FINISH'], AGENT_BUILD: ['AGENT'], AGENT_CHECK: ['AGENT'],
      FINISH: ['RENDER'], RENDER: ['READY'], READY: [], SCAN_MEASURE: [], SIZE_QUESTION: [], DRAFT: [], REVISE: [], BUILD: [], FIX: [], FRAME: [],
    };
    expect(PHOTO_MODEL_DETAILED_STEP_NEXT).toEqual(next);
    for (const from of PHOTO_MODEL_STEPS) {
      for (const to of PHOTO_MODEL_STEPS) expect([from, to, mayStep(detailed(FIRST), from, to)]).toEqual([from, to, next[from].includes(to)]);
    }
    expect([...PHOTO_MODEL_DETAILED_STEPS]).toEqual(['CLASSIFY', 'AGENT', 'AGENT_BUILD', 'AGENT_CHECK', 'FINISH']);
  });

  it('neither engine takes a step of the other, from any step, in any round', () => {
    for (const round of ROUNDS) {
      for (const from of PHOTO_MODEL_STEPS) {
        for (const to of PHOTO_MODEL_DETAILED_STEPS) expect([round, from, to, mayStep(round, from, to)]).toEqual([round, from, to, false]);
        for (const to of FAST_ONLY_STEPS) expect([round, from, to, mayStep(detailed(round), from, to)]).toEqual([round, from, to, false]);
      }
      // A FAST run found at a DETAILED step (which no store writes) goes nowhere.
      for (const from of PHOTO_MODEL_DETAILED_STEPS) for (const to of PHOTO_MODEL_STEPS) expect(mayStep(round, from, to)).toBe(false);
    }
  });

  it('only a first DETAILED round is classified: a revision goes PREPARE -> AGENT (spec §5.6)', () => {
    for (const round of ROUNDS) {
      expect([round, mayStep(detailed(round), 'PREPARE', 'CLASSIFY')]).toEqual([round, round.origin === 'FIRST']);
      expect(mayStep(detailed(round), 'PREPARE', 'AGENT')).toBe(true);
      // A turn of zooms only stays at AGENT.
      expect(mayStep(detailed(round), 'AGENT', 'AGENT')).toBe(true);
    }
  });

  it('a DETAILED round counts calls, not tasks: under the tier\'s cap and never above the backstop of 64', () => {
    expect(PHOTO_MODEL_ROUND_CALLS_MAX).toBe(64);
    expect([...PHOTO_MODEL_AGENT_CALL_STEPS]).toEqual(['CLASSIFY', 'AGENT', 'AGENT_CHECK']);
    expect([[0, 24], [23, 24], [24, 24], [25, 24], [63, 64], [64, 64], [63, 100], [64, 100]].map(([calls, cap]) => mayAgentCall(calls!, cap!)))
      .toEqual([true, true, false, false, true, false, true, false]);
    expect([[0, 0], [-1, 24], [0.5, 24], [0, 2.5], [Number.NaN, 24]].map(([calls, cap]) => mayAgentCall(calls!, cap!))).toEqual([false, false, false, false, false]);
    expect(ENGINE_MIGRATION).toContain(`CHECK ("round_calls" BETWEEN 0 AND ${PHOTO_MODEL_ROUND_CALLS_MAX} AND ("engine" = 'DETAILED' OR "round_calls" = 0))`);
    // `round_tasks` keeps its bound of ten (the rev-2 raise to twelve was withdrawn): the new migration does not touch it.
    expect(ENGINE_MIGRATION.replace(/^--.*$/gm, '')).not.toContain('round_tasks');
    expect(MIGRATION).toContain(`jsonb_array_length("round_tasks") <= ${PHOTO_MODEL_ROUND_MAX_STARTS} END`);
  });

  it('the sculpt job: an unavailable sandbox fails the round and pauses DETAILED starts only; a second deadline is the agent\'s to hear about', () => {
    expect(PHOTO_MODEL_WORKER_FAILURE_CODES).toContain('SCULPT_UNAVAILABLE');
    expect(workerFailureEndsVersion('SCULPT_UNAVAILABLE')).toBe(false);
    expect(PHOTO_MODEL_SCULPT_PAUSE_MS).toBe(30 * 60_000);
    expect(workerFailureEffect('AGENT_BUILD', 'SCULPT_UNAVAILABLE')).toEqual({ kind: 'FAIL_ROUND', code: 'SCULPT_UNAVAILABLE', pauseDetailedMs: 30 * 60_000 });
    expect(workerFailureEffect('AGENT_BUILD', 'SOMETHING_NEW')).toEqual({ kind: 'FAIL_ROUND', code: 'SOMETHING_NEW' });
    // Never a pause of all enrolment, and the other steps are as they were.
    expect(workerFailureEffect('AGENT_BUILD', 'SCULPT_UNAVAILABLE')).not.toHaveProperty('pauseEnrolmentMs');
    expect(workerFailureEffect('RENDER', 'SCULPT_UNAVAILABLE')).toEqual({ kind: 'FAIL_ROUND', code: 'SCULPT_UNAVAILABLE' });
    expect(workerFailureEffect('SCAN_MEASURE', 'SCULPT_UNAVAILABLE')).toEqual({ kind: 'CONTINUE_UNMEASURED' });
    expect(workerDeadlineEffect('AGENT_BUILD', 1)).toEqual({ kind: 'REENQUEUE' });
    expect(workerDeadlineEffect('AGENT_BUILD', 2)).toEqual({ kind: 'BUILD_TIMED_OUT' });
    expect(workerDeadlineEffect('RENDER', 2)).toEqual({ kind: 'FAIL_ROUND', code: 'WORKER_TIMEOUT' });
  });

  it('the reserve under the product cap is the engine\'s: 0.66 USD for FAST as before; for DETAILED the largest tier budget (part A3)', () => {
    const caps = { maxRounds: 6, productBudgetMicroUsd: 6_000_000n };
    // One converse call's worst case is 0.90 USD (the client's tie; OC-27 D1, 0.82 before); a DETAILED start holds back the
    // escalated MODERATE's 3.20 USD and a revision 1.60 (below), so raising that floor moved neither.
    expect(PHOTO_MODEL_DETAILED_ROUND_RESERVE_MICRO_USD).toBe(900_000n);
    expect(PHOTO_MODEL_DETAILED_ROUND_RESERVE_MICRO_USD).toBeLessThan(PHOTO_MODEL_DETAILED_REVISION_RESERVE_MICRO_USD);
    expect([roundReserveMicroUsd('DETAILED', false), roundReserveMicroUsd('DETAILED', true)]).toEqual([3_200_000n, 1_600_000n]);
    expect(PHOTO_MODEL_DETAILED_START_RESERVE_MICRO_USD).toBe(AGENT_ESCALATED_TIER.budgetMicroUsd);
    expect(PHOTO_MODEL_DETAILED_START_RESERVE_MICRO_USD).toBe(3_200_000n);
    for (const tier of Object.values(AGENT_TIERS)) expect(tier.budgetMicroUsd).toBeLessThanOrEqual(PHOTO_MODEL_DETAILED_START_RESERVE_MICRO_USD);
    expect([roundReserveMicroUsd(), roundReserveMicroUsd('FAST'), roundReserveMicroUsd('DETAILED')]).toEqual([PHOTO_MODEL_ROUND_RESERVE_MICRO_USD, PHOTO_MODEL_ROUND_RESERVE_MICRO_USD, 3_200_000n]);
    const at = (spentMicroUsd: bigint) => ({ roundsUsed: 0, spentMicroUsd });
    // 2.80 is the last spend a DETAILED first round starts at; between 2.80 and 5.34 only a FAST round (or a revision, part A5) does.
    for (const origin of PHOTO_MODEL_ROUND_ORIGINS) {
      expect(mayStartRound(origin, at(2_800_000n), caps, 'DETAILED', false)).toEqual({ ok: true });
      expect(mayStartRound(origin, at(2_800_001n), caps, 'DETAILED', false)).toEqual({ ok: false, reason: 'SPEND' });
      expect(mayStartRound(origin, at(2_800_001n), caps, 'FAST')).toEqual({ ok: true });
      expect(mayStartRound(origin, at(5_340_000n), caps)).toEqual({ ok: true });
      expect(mayStartRound(origin, at(5_340_001n), caps)).toEqual({ ok: false, reason: 'SPEND' });
    }
    expect(mayStartRound('FIRST', at(2_800_001n), caps, 'DETAILED')).toEqual({ ok: false, reason: 'SPEND' });
    expect([roundsLeft(at(2_800_000n), caps, 'DETAILED'), roundsLeft(at(2_800_001n), caps, 'DETAILED'), roundsLeft(at(2_800_001n), caps)]).toEqual([6, 0, 6]);
  });

  it('part A5: a DETAILED revision holds back the larger REVISE budget (1.60 USD), not the first round\'s 3.20; FAST is unchanged', () => {
    const caps = { maxRounds: 6, productBudgetMicroUsd: 6_000_000n };
    const at = (spentMicroUsd: bigint) => ({ roundsUsed: 0, spentMicroUsd });
    expect(AGENT_REVISE_CAPS).toEqual({ callCap: 16, checks: 1, budgetMicroUsd: 1_000_000n });
    expect(PHOTO_MODEL_DETAILED_REVISION_RESERVE_MICRO_USD).toBe(AGENT_REVISE_ESCALATED_CAPS.budgetMicroUsd);
    expect(PHOTO_MODEL_DETAILED_REVISION_RESERVE_MICRO_USD).toBe(1_600_000n);
    expect([roundReserveMicroUsd('DETAILED', true), roundReserveMicroUsd('FAST', true)]).toEqual([1_600_000n, PHOTO_MODEL_ROUND_RESERVE_MICRO_USD]);
    // After a COMPLEX first round that spent 2.90 USD, a revision still starts (up to 4.40 USD spent); a new first round does not.
    for (const origin of ['CORRECTION', 'ANSWER', 'PHOTOS_ADDED'] as const) {
      expect(mayStartRound(origin, at(4_400_000n), caps, 'DETAILED')).toEqual({ ok: true });
      expect(mayStartRound(origin, at(4_400_001n), caps, 'DETAILED')).toEqual({ ok: false, reason: 'SPEND' });
    }
    expect(mayStartRound('FIRST', at(2_900_000n), caps, 'DETAILED')).toEqual({ ok: false, reason: 'SPEND' });
    expect([roundsLeft(at(4_400_000n), caps, 'DETAILED', true), roundsLeft(at(4_400_001n), caps, 'DETAILED', true), roundsLeft(at(4_400_000n), caps, 'DETAILED')]).toEqual([6, 0, 0]);
  });

  it('the migration: old rows read FAST, the engine and script CHECKs, and the write-once trigger names both new columns', () => {
    expect(ENGINE_MIGRATION).toContain(`ADD COLUMN "engine" TEXT NOT NULL DEFAULT 'FAST'\n    CONSTRAINT "photo_model_runs_engine_check" CHECK ("engine" IN (${sqlList(PHOTO_MODEL_ENGINES)}))`);
    expect(ENGINE_MIGRATION).toContain(`CONSTRAINT "photo_model_versions_engine_check" CHECK ("engine" IN (${sqlList(PHOTO_MODEL_ENGINES)}))`);
    expect(ENGINE_MIGRATION).toContain(`CHECK (("script" IS NULL) = ("engine" = 'FAST') AND octet_length("script") <= 262144)`);
    expect(ENGINE_MIGRATION).toContain('ADD COLUMN "round_calls" INTEGER NOT NULL DEFAULT 0');
    expect(ENGINE_MIGRATION).toContain('CREATE OR REPLACE FUNCTION "photo_model_versions_write_once"()');
    // Additive only: nothing is dropped but the two CHECKs it re-creates, and no row is rewritten.
    expect(ENGINE_MIGRATION.match(/DROP CONSTRAINT "([a-z_]+)"/g)).toEqual(['DROP CONSTRAINT "photo_model_runs_step_check"', 'DROP CONSTRAINT "photo_model_runs_waiting_worker_check"']);
    expect(ENGINE_MIGRATION.replace(/^--.*$/gm, '')).not.toMatch(/\b(DROP (TABLE|COLUMN|INDEX|TRIGGER|FUNCTION)|DELETE FROM|TRUNCATE|UPDATE "?photo_model)/);
  });
});

describe('paid calls per round (D1, review B5.3)', () => {
  const tasks = Object.keys(PHOTO_MODEL_CALL_LIMITS) as PhotoModelTask[];
  const kinds: PhotoModelRoundKind[] = ['FIRST', 'REVISE', 'FRAME'];

  it('the round kind: the first model, a frame round only where D4\'s condition holds, else a revise round', () => {
    for (const round of ROUNDS) {
      for (const holds of [true, false]) {
        const expected = round.origin === 'FIRST' ? 'FIRST' : round.origin === 'CORRECTION' && round.layer === 'FRAME' && holds ? 'FRAME' : 'REVISE';
        expect(roundKindOf(round, holds)).toBe(expected);
      }
    }
  });

  it('at most 5, 3 and 2 different calls, each once', () => {
    const most = (kind: PhotoModelRoundKind) => {
      const started: string[] = [];
      for (let pass = 0; pass < 3; pass++) for (const task of tasks) if (mayCall(kind, started, task)) started.push(task);
      return started;
    };
    expect(most('FIRST').sort()).toEqual(['draft', 'fix', 'frame', 'frameFix', 'repair']);
    expect(most('REVISE').sort()).toEqual(['fix', 'repair', 'revise']);
    expect(most('FRAME').sort()).toEqual(['frame', 'frameFix']);
    expect([PHOTO_MODEL_ROUND_TASKS.FIRST.length, PHOTO_MODEL_ROUND_TASKS.REVISE.length, PHOTO_MODEL_ROUND_TASKS.FRAME.length]).toEqual([5, 3, 2]);
  });

  it('every task of every kind: allowed only inside the kind\'s list, a second start only as the one retry, never a third', () => {
    for (const kind of kinds) {
      for (const task of tasks) {
        const inList = (PHOTO_MODEL_ROUND_TASKS[kind] as readonly string[]).includes(task);
        expect(mayCall(kind, [], task)).toBe(inList);
        expect(mayCall(kind, [], task, { retry: true })).toBe(false);
        expect(mayCall(kind, [task], task)).toBe(false);
        expect(mayCall(kind, [task], task, { retry: true })).toBe(inList);
        expect(mayCall(kind, [task, task], task)).toBe(false);
        expect(mayCall(kind, [task, task], task, { retry: true })).toBe(false);
      }
    }
    // With every task retried once a first round has started ten calls: what the database column holds at most.
    expect(PHOTO_MODEL_ROUND_MAX_STARTS).toBe(10);
    expect(MIGRATION).toContain('jsonb_array_length("round_tasks") <= 10');
  });
});

describe('what a failure does', () => {
  it('a worker failure: a scan goes on unmeasured whatever the code; a render fails the round, and an unavailable Blender pauses enrolment', () => {
    for (const code of [...PHOTO_MODEL_WORKER_FAILURE_CODES, 'SOMETHING_NEW']) {
      expect(workerFailureEffect('SCAN_MEASURE', code)).toEqual({ kind: 'CONTINUE_UNMEASURED' });
      expect(workerFailureEffect('RENDER', code)).toEqual(
        code === 'BLENDER_UNAVAILABLE' ? { kind: 'FAIL_ROUND', code, pauseEnrolmentMs: PHOTO_MODEL_BLENDER_PAUSE_MS } : { kind: 'FAIL_ROUND', code });
    }
    expect(PHOTO_MODEL_BLENDER_PAUSE_MS).toBe(30 * 60_000);
  });

  it('only the model\'s own render failures end the version in the worker\'s write', () => {
    expect(PHOTO_MODEL_WORKER_FAILURE_CODES.filter(workerFailureEndsVersion)).toEqual(['RENDER_FAILED', 'VALIDATION']);
  });

  it('review B4: a passed deadline sends the job once more; then a render fails the round with WORKER_TIMEOUT', () => {
    expect(workerDeadlineEffect('RENDER', 1)).toEqual({ kind: 'REENQUEUE' });
    expect(workerDeadlineEffect('RENDER', 2)).toEqual({ kind: 'FAIL_ROUND', code: 'WORKER_TIMEOUT' });
    expect(workerDeadlineEffect('RENDER', 3)).toEqual({ kind: 'FAIL_ROUND', code: 'WORKER_TIMEOUT' });
  });

  it('part 3c: a scan whose second deadline passes lets the run go on unmeasured instead of failing it', () => {
    expect(workerDeadlineEffect('SCAN_MEASURE', 1)).toEqual({ kind: 'REENQUEUE' });
    expect(workerDeadlineEffect('SCAN_MEASURE', 2)).toEqual({ kind: 'CONTINUE_UNMEASURED' });
    expect(workerDeadlineEffect('SCAN_MEASURE', 3)).toEqual({ kind: 'CONTINUE_UNMEASURED' });
  });

  it('every AiErrorCode for every task: budget waits, busy is released uncounted, a transient fault is retried once, an unusable draft is repaired once', () => {
    const codes = Object.keys(PHOTO_MODEL_AI_FAILURES) as AiErrorCode[];
    expect(codes).toHaveLength(18);
    const tasksOf: Record<PhotoModelRoundKind, readonly PhotoModelTask[]> = PHOTO_MODEL_ROUND_TASKS;
    for (const kind of ['FIRST', 'REVISE', 'FRAME'] as const) {
      for (const task of tasksOf[kind]) {
        for (const code of codes) {
          const first = aiFailureEffect(code, { kind, task, started: [task] });
          const second = aiFailureEffect(code, { kind, task, started: [task, task] });
          switch (PHOTO_MODEL_AI_FAILURES[code]) {
            case 'BUDGET':
              expect([first, second]).toEqual([{ kind: 'WAIT_BUDGET' }, { kind: 'WAIT_BUDGET' }]);
              break;
            case 'BUSY':
              expect(first).toEqual({ kind: 'RELEASE', afterMs: 60_000, countAttempt: false });
              expect(second).toEqual(first);
              break;
            case 'TRANSIENT':
              expect(first).toEqual({ kind: 'RELEASE', afterMs: 15 * 60_000, countAttempt: true });
              expect(second).toEqual({ kind: 'FAIL_ROUND', code });
              break;
            case 'UNUSABLE':
              if (task === 'draft' || task === 'revise') {
                expect(first).toEqual({ kind: 'REPAIR' });
                expect(aiFailureEffect(code, { kind, task, started: [task, 'repair'] })).toEqual({ kind: 'FAIL_ROUND', code: 'DRAFT_UNUSABLE' });
              } else if (task === 'repair') {
                expect(first).toEqual({ kind: 'FAIL_ROUND', code: 'DRAFT_UNUSABLE' });
              } else {
                expect(first).toEqual({ kind: 'KEEP_PREVIOUS' });
              }
              break;
            case 'FAIL':
              expect([first, second]).toEqual([{ kind: 'FAIL_ROUND', code }, { kind: 'FAIL_ROUND', code }]);
              break;
            case 'CONFIGURATION':
              expect(first).toEqual({ kind: 'FAIL_ROUND', code, pauseEnrolmentMs: PHOTO_MODEL_CONFIG_PAUSE_MS });
              break;
          }
          // No failure ever asks for a call the round may not make, and none ranks or picks a version.
          expect(['REENQUEUE', 'CONTINUE_UNMEASURED']).not.toContain(first.kind);
        }
      }
    }
  });

  it('the rows of the table, by name', () => {
    expect(PHOTO_MODEL_AI_FAILURES).toEqual({
      AI_BUDGET_EXCEEDED: 'BUDGET', AI_BUSY: 'BUSY', AI_RATE_LIMITED: 'BUSY',
      AI_TIMEOUT: 'TRANSIENT', AI_UNAVAILABLE: 'TRANSIENT', AI_ABORTED: 'TRANSIENT', AI_PROVIDER_ERROR: 'TRANSIENT', AI_ACCOUNTING_FAILED: 'TRANSIENT',
      AI_INVALID_OUTPUT: 'UNUSABLE', AI_REFUSAL: 'FAIL', AI_MAX_TOKENS: 'FAIL', AI_INPUT_TOO_LARGE: 'FAIL',
      AI_PROVIDER_AUTH: 'CONFIGURATION', AI_MODEL_UNPRICED: 'CONFIGURATION', AI_REQUEST_INVALID: 'CONFIGURATION', AI_PROVIDER_REQUEST: 'CONFIGURATION',
      AI_NOT_CONFIGURED: 'CONFIGURATION', AI_SLOT_INVALID: 'CONFIGURATION',
    });
  });

  it('OC-27 0.5: the deployment\'s configuration faults name the setting an operator checks; no other code does (a refused request is the round\'s); the vendor still reads SERVICE_UNAVAILABLE', () => {
    const codes = Object.keys(PHOTO_MODEL_AI_FAILURES) as AiErrorCode[];
    expect(codes.filter((code) => configurationSettingOf(code) !== null).sort()).toEqual(['AI_MODEL_UNPRICED', 'AI_NOT_CONFIGURED', 'AI_PROVIDER_AUTH', 'AI_SLOT_INVALID']);
    expect(configurationSettingOf('AI_REQUEST_INVALID')).toBeNull();
    expect(configurationSettingOf('AI_PROVIDER_REQUEST')).toBeNull();
    for (const code of codes) {
      // The vendor's text is unchanged for every AI code (owner decision 5).
      if (PHOTO_MODEL_AI_FAILURES[code] === 'CONFIGURATION') expect([code, vendorReasonOf(code)]).toEqual([code, 'SERVICE_UNAVAILABLE']);
    }
    expect(configurationSettingOf('AI_PROVIDER_AUTH')).toContain('ANTHROPIC_API_KEY');
    expect(configurationSettingOf('AI_NOT_CONFIGURED')).toContain('ANTHROPIC_API_KEY');
    expect(configurationSettingOf('AI_MODEL_UNPRICED')).toContain('price table');
    for (const other of ['BLENDER_UNAVAILABLE', 'DRAFT_UNUSABLE', 'INTERNAL', 'toString', '__proto__', '']) expect(configurationSettingOf(other)).toBeNull();
  });

  it('review M3: a call that was never billed gives its start back, so waiting never uses up a task', () => {
    const codes = Object.keys(PHOTO_MODEL_AI_FAILURES) as AiErrorCode[];
    for (const code of codes) expect([code, callStartCounts(code)]).toEqual([code, !['BUDGET', 'BUSY', 'CONFIGURATION'].includes(PHOTO_MODEL_AI_FAILURES[code])]);
    expect(codes.filter((code) => !callStartCounts(code)).sort()).toEqual([
      'AI_BUDGET_EXCEEDED', 'AI_BUSY', 'AI_MODEL_UNPRICED', 'AI_NOT_CONFIGURED', 'AI_PROVIDER_AUTH', 'AI_PROVIDER_REQUEST', 'AI_RATE_LIMITED', 'AI_REQUEST_INVALID', 'AI_SLOT_INVALID',
    ]);
    // Two BUSY answers, then a draft that works: each BUSY start is noted, refused by the client, and un-noted.
    let started: string[] = [];
    for (const code of ['AI_BUSY', 'AI_BUSY'] as const) {
      expect(mayCall('FIRST', started, 'draft')).toBe(true);
      started = [...started, 'draft'];
      expect(aiFailureEffect(code, { kind: 'FIRST', task: 'draft', started })).toEqual({ kind: 'RELEASE', afterMs: 60_000, countAttempt: false });
      if (!callStartCounts(code)) started = started.slice(0, -1);
    }
    expect(started).toEqual([]);
    expect(mayCall('FIRST', started, 'draft')).toBe(true);
    // Without the un-note the third start would have been refused, and the run could never draft.
    expect(mayCall('FIRST', ['draft', 'draft'], 'draft') || mayCall('FIRST', ['draft', 'draft'], 'draft', { retry: true })).toBe(false);
    // A timeout was booked: its start stays.
    expect(callStartCounts('AI_TIMEOUT') && callStartCounts('AI_INVALID_OUTPUT') && callStartCounts('AI_REFUSAL')).toBe(true);
  });

  it('a budget wait: the vendor\'s own ceiling until the next UTC month, every other ceiling for six hours at a time', () => {
    expect(budgetWaitOf('VENDOR_BUDGET')).toEqual({ until: 'NEXT_UTC_MONTH' });
    for (const code of PHOTO_MODEL_BUDGET_CODES.filter((name) => name !== 'VENDOR_BUDGET')) expect(budgetWaitOf(code)).toEqual({ until: 'RECHECK', afterMs: 6 * 60 * 60_000 });
    expect(budgetWaitOf('SOMETHING_ELSE')).toEqual({ until: 'RECHECK', afterMs: PHOTO_MODEL_BUDGET_RECHECK_MS });
  });

  it('a rate limit waits at least as long as the provider says, never under a minute', () => {
    const call = { kind: 'FIRST', task: 'draft', started: ['draft'] } as const;
    expect(aiFailureEffect('AI_RATE_LIMITED', { ...call, retryAfterSeconds: 300 })).toEqual({ kind: 'RELEASE', afterMs: 300_000, countAttempt: false });
    expect(aiFailureEffect('AI_RATE_LIMITED', { ...call, retryAfterSeconds: 5 })).toEqual({ kind: 'RELEASE', afterMs: 60_000, countAttempt: false });
  });

  it('a failed round leaves a run with a rendered version READY, and fails a run without one', () => {
    expect(roundFailureTarget(true)).toBe('READY');
    expect(roundFailureTarget(false)).toBe('FAILED');
    expect(canTransition('RUNNING', roundFailureTarget(true)) && canTransition('RUNNING', roundFailureTarget(false))).toBe(true);
  });
});

describe('money (D11, review B5)', () => {
  const caps = { maxRounds: 6, productBudgetMicroUsd: 6_000_000n };

  it('a round starts only while the booked spend leaves room for one revise call; the first model counts in USD only', () => {
    const limit = caps.productBudgetMicroUsd - PHOTO_MODEL_ROUND_RESERVE_MICRO_USD;
    expect(limit).toBe(5_340_000n);
    for (const origin of PHOTO_MODEL_ROUND_ORIGINS) {
      expect(mayStartRound(origin, { roundsUsed: 0, spentMicroUsd: limit }, caps)).toEqual({ ok: true });
      expect(mayStartRound(origin, { roundsUsed: 0, spentMicroUsd: limit + 1n }, caps)).toEqual({ ok: false, reason: 'SPEND' });
      expect(mayStartRound(origin, { roundsUsed: 5, spentMicroUsd: 0n }, caps)).toEqual({ ok: true });
      expect(mayStartRound(origin, { roundsUsed: 6, spentMicroUsd: 0n }, caps)).toEqual(origin === 'FIRST' ? { ok: true } : { ok: false, reason: 'ROUNDS' });
      // Spend is told first when both caps are reached.
      expect(mayStartRound(origin, { roundsUsed: 9, spentMicroUsd: 7_000_000n }, caps)).toEqual({ ok: false, reason: 'SPEND' });
    }
  });

  it('a zero budget or zero rounds starts nothing', () => {
    expect(mayStartRound('FIRST', { roundsUsed: 0, spentMicroUsd: 0n }, { maxRounds: 6, productBudgetMicroUsd: 0n }).ok).toBe(false);
    expect(mayStartRound('CORRECTION', { roundsUsed: 0, spentMicroUsd: 0n }, { maxRounds: 0, productBudgetMicroUsd: 6_000_000n })).toEqual({ ok: false, reason: 'ROUNDS' });
  });

  it('review M4: a retry starts only while the booked spend is under the cap, so a round books at most its own tasks over it', () => {
    expect(mayRetryUnderCap({ roundsUsed: 0, spentMicroUsd: 5_999_999n }, caps)).toBe(true);
    expect(mayRetryUnderCap({ roundsUsed: 0, spentMicroUsd: 6_000_000n }, caps)).toBe(false);
    expect(mayRetryUnderCap({ roundsUsed: 9, spentMicroUsd: 0n }, caps)).toBe(true);
    // The worst a first round can book when it starts at the threshold and every call hits its worst case: the first
    // timeout already puts the product over its cap, so no retry starts; five different tasks remain the bound.
    const worst = PHOTO_MODEL_CALL_WORST_MICRO_USD;
    expect(worst).toBe(1_040_000n);
    let spent = caps.productBudgetMicroUsd - PHOTO_MODEL_ROUND_RESERVE_MICRO_USD;
    let calls = 0;
    for (const task of PHOTO_MODEL_ROUND_TASKS.FIRST) {
      expect(task).toBeTruthy();
      spent += worst;
      calls++;
      if (mayRetryUnderCap({ roundsUsed: 0, spentMicroUsd: spent }, caps)) { spent += worst; calls++; }
    }
    expect(calls).toBe(5);
    expect(spent).toBe(5_340_000n + 5n * worst);
  });

  it('rounds left: what remains of the count, nothing once the spend cap stops a round, never negative', () => {
    expect(roundsLeft({ roundsUsed: 0, spentMicroUsd: 0n }, caps)).toBe(6);
    expect(roundsLeft({ roundsUsed: 4, spentMicroUsd: 3_000_000n }, caps)).toBe(2);
    expect(roundsLeft({ roundsUsed: 8, spentMicroUsd: 0n }, caps)).toBe(0);
    expect(roundsLeft({ roundsUsed: 1, spentMicroUsd: 5_340_001n }, caps)).toBe(0);
  });

  it('enrolment caps per UTC day: 3 per product, 10 per vendor', () => {
    expect(underDailyRunCaps({ vendor: 9, product: 2 })).toBe(true);
    expect(underDailyRunCaps({ vendor: 10, product: 0 })).toBe(false);
    expect(underDailyRunCaps({ vendor: 3, product: 3 })).toBe(false);
  });
});

describe('versions (review M8, plan rule 21)', () => {
  it('a version\'s status leaves RENDERING once and never changes again', () => {
    for (const from of PHOTO_MODEL_VERSION_STATUSES) for (const to of PHOTO_MODEL_VERSION_STATUSES) expect(mayChangeVersionStatus(from, to)).toBe(from === 'RENDERING' && to !== 'RENDERING');
  });

  it('every column of a version is written by exactly one writer, and the trigger names the write-once ones', () => {
    const model = SCHEMA.slice(SCHEMA.indexOf('model PhotoModelVersion {'), SCHEMA.indexOf('model PhotoModelCorrection {'));
    const columns = [...model.matchAll(/^ {2}([a-z][A-Za-z]*) +(String|Int|Json|DateTime)/gm)].map((match) => match[1]!);
    const split = [...PHOTO_MODEL_VERSION_FIELDS.atCreation, ...PHOTO_MODEL_VERSION_FIELDS.byWorkerOnce, ...PHOTO_MODEL_VERSION_FIELDS.byAccept];
    expect([...split].sort()).toEqual([...columns].sort());
    expect(new Set(split).size).toBe(split.length);
    // OC-17: the trigger's function as the engine migration re-creates it (the first one's, plus `engine` and `script`).
    const first = MIGRATION.slice(MIGRATION.indexOf('CREATE FUNCTION "photo_model_versions_write_once"'), MIGRATION.indexOf('CREATE TRIGGER "photo_model_versions_write_once_trg"'));
    const trigger = ENGINE_MIGRATION.slice(ENGINE_MIGRATION.indexOf('CREATE OR REPLACE FUNCTION "photo_model_versions_write_once"'));
    const body = (sql: string) => sql.slice(sql.indexOf('RETURNS trigger')).trim();
    expect(body(trigger).replace("\n     OR NEW.engine IS DISTINCT FROM OLD.engine OR NEW.script IS DISTINCT FROM OLD.script THEN", ' THEN')).toBe(body(first));
    const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    const [atCreation, byWorker] = trigger.split("IF OLD.status <> 'RENDERING'");
    for (const field of PHOTO_MODEL_VERSION_FIELDS.atCreation) expect(atCreation).toContain(`NEW.${snake(field)} IS DISTINCT FROM OLD.${snake(field)}`);
    for (const field of PHOTO_MODEL_VERSION_FIELDS.byWorkerOnce) expect(byWorker).toContain(`NEW.${snake(field)} IS DISTINCT FROM OLD.${snake(field)}`);
    // The accept fields are not in either write-once block; their own rule (once per accept) follows.
    const [resultOnce, acceptOnce] = byWorker!.split('IF OLD.accepted_at IS NOT NULL');
    for (const field of PHOTO_MODEL_VERSION_FIELDS.byAccept) {
      expect(atCreation).not.toContain(`NEW.${snake(field)} `);
      expect(resultOnce).not.toContain(`NEW.${snake(field)} `);
      expect(acceptOnce).toContain(`NEW.${snake(field)} IS NULL`);
    }
    expect(acceptOnce).toContain("CONSTRAINT = 'photo_model_versions_accept_once'");
  });

  it('hasScoreKey finds a score key at any depth and in any case, and nothing else', () => {
    expect(hasScoreKey({ a: [{ b: { Score: 1 } }] })).toBe(true);
    expect(hasScoreKey({ score: null })).toBe(true);
    expect(hasScoreKey([{ checks: [{ code: 'X', SCORE: 'high' }] }])).toBe(true);
    expect(hasScoreKey({ underscore: 1, scores: [1], text: 'score', list: ['score'] })).toBe(false);
    expect(hasScoreKey(null) || hasScoreKey('score') || hasScoreKey(7)).toBe(false);
  });

  it('no table of the job has a score column and nothing orders or marks a version as best', () => {
    const tables = MIGRATION.slice(MIGRATION.indexOf('-- CreateTable'), MIGRATION.indexOf('-- CreateIndex'));
    const columns = [...tables.matchAll(/^ {4}"([a-z_0-9]+)" /gm)].map((match) => match[1]!);
    expect(columns.length).toBeGreaterThan(80);
    for (const column of columns) expect(column).not.toMatch(/score|rank|best|rating|quality/);
    const models = SCHEMA.slice(SCHEMA.indexOf('model PhotoModelRun {'));
    expect(models).not.toMatch(/^\s+\w*(score|rank|best|rating)\w*\s/im);
  });
});

describe('the lists are the ones the migration checks', () => {
  it.each([
    ['run statuses', '"status" IN (', PHOTO_MODEL_RUN_STATUSES],
    ['round origins', '"round_origin" IN (', PHOTO_MODEL_ROUND_ORIGINS],
    ['version origins', '"origin" IN (', PHOTO_MODEL_ROUND_ORIGINS],
    ['round layers', '"round_layer" IN (', PHOTO_MODEL_LAYERS],
    ['version statuses', '"status" IN (', PHOTO_MODEL_VERSION_STATUSES],
    ['correction layers', 'CHECK ("layer" IN (', PHOTO_MODEL_LAYERS],
    ['question sources', '"source" IN (', QUESTION_SOURCES],
    ['question kinds', '"kind" IN (', QUESTION_KINDS],
    ['question statuses', '"status" IN (', QUESTION_STATUSES],
  ] as const)('%s', (_name, prefix, list) => {
    expect(MIGRATION).toContain(`${prefix}${sqlList(list)})`);
  });

  it('steps: the first migration lists the FAST steps, the engine migration re-creates the CHECK with every step', () => {
    expect(MIGRATION).toContain(`"step" IN (${sqlList(PHOTO_MODEL_STEPS.filter((step) => !(PHOTO_MODEL_DETAILED_STEPS as readonly string[]).includes(step)))})`);
    expect(ENGINE_MIGRATION).toContain(`ADD CONSTRAINT "photo_model_runs_step_check" CHECK ("step" IN (${sqlList(PHOTO_MODEL_STEPS)}));`);
  });

  it('the live and working statuses of the indexes and CHECKs', () => {
    expect(MIGRATION).toContain(`WHERE "status" IN (${sqlList(PHOTO_MODEL_LIVE_STATUSES)});`);
    expect(MIGRATION).toContain(`("status" IN (${sqlList(PHOTO_MODEL_WORKING_STATUSES)})) = ("round_id" IS NOT NULL)`);
    expect(MIGRATION).toContain(`WHERE "status" IN (${sqlList(PHOTO_MODEL_CLAIMABLE_STATUSES)});`);
    // OC-17: the worker steps' CHECK as the engine migration re-creates it (the first one had the scan and the render).
    expect(MIGRATION).toContain(`"step" IN (${sqlList(PHOTO_MODEL_WORKER_STEPS.filter((step) => step !== 'AGENT_BUILD'))})`);
    expect(ENGINE_MIGRATION).toContain(`("step" IN (${sqlList(PHOTO_MODEL_WORKER_STEPS)}) AND "worker_deadline_at" IS NOT NULL AND "worker_tries" >= 1)`);
    expect(MIGRATION).toContain(`CHECK ("status" <> 'WAITING_VENDOR' OR "step" = 'SIZE_QUESTION')`);
  });
});
