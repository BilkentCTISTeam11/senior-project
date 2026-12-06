/* eslint-disable @typescript-eslint/no-explicit-any */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { SceneDocument } from '@keyif/scene-schema';
import { expect, test, type Page } from '@playwright/test';

// S4.5 Phase C browser run (offline: no provider, no paid call). Real: login, editor, the dev "Design alternatives" panel, the Phase B routes, the real
// engine pipeline on the solver pool, Postgres. Covers Phase E steps 1-13. Opt-in: skipped unless S45_BROWSER=1 and E2E_BASE_URL (localhost), S45_FIXTURE
// (s45-seed.mjs output), S45_OUT (evidence dir), S45_SUPPORT (the support dir for s45-tamper.mjs) and DATABASE_URL (a local keyif_ai_rules only) are set.
// The run is branched on the SERVER apply gate (`applyGate` of the first response): while 'blocked', approve answers 409 ALT_APPLY_BLOCKED BEFORE the
// status / stale / tamper / unsafe checks, so steps 4-7, 9 (stale, tampered) and 11 are recorded as "masked by the gate" with the observed 409 and no write;
// when 'open' they run in full. Steps 1-3, 8, 10, 12, 13 never depend on the gate.
const enabled = process.env.S45_BROWSER === '1';
const fixturePath = process.env.S45_FIXTURE; const origin = process.env.E2E_BASE_URL; const outDir = process.env.S45_OUT; const supportDir = process.env.S45_SUPPORT; const dbUrl = process.env.DATABASE_URL;

type Fixture = { owner: { id: string; email: string; password: string }; other: { id: string; email: string; password: string };
  designs: Record<'living' | 'dense', { roomId: string; designId: string; scene: SceneDocument }> };
type Adv = { counts: { preexisting: number }; preexisting: unknown[]; introduced: unknown[]; worsened: unknown[] };
type Cand = { candidateId: string; scene: SceneDocument; applicable: boolean; hard: { status: string }; advisory: Adv; routes: unknown[]; contradictions: unknown[]; verification: { verified: boolean; failed: string[]; unmeasurable: string[]; preexistingIssues: number };
  suggestion: { kind: string; missingEvidence: string[] } };
type View = { proposalId: string | null; baseVersion: number; status: string; applyGate: 'open' | 'blocked'; applicable: boolean; pipelineStatus: string;
  reference: { applicable: boolean; hard: { status: string }; advisory: Adv; routes: unknown[]; contradictions: unknown[]; verification: { preexistingIssues: number; checks: { id: string; outcome: string }[] } }; alternatives: Cand[] };

test.use({ channel: 'chrome', launchOptions: { args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }, viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });

const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v;
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

test('S4.5 design alternatives: generate, verify, preview, approve/undo or blocked, reject, stale/tamper/unsafe, isolation, none, disclosure', async ({ page, browser }, info) => {
  test.skip(info.project.name !== 'desktop' || !enabled || !fixturePath || !origin || !outDir || !supportDir || !dbUrl, 'Opt-in desktop run: S45_BROWSER=1 plus the environment named in the header of this file');
  test.setTimeout(600_000); page.setDefaultTimeout(30_000);
  expect(new URL(origin!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  const dbParsed = new URL(dbUrl!); dbParsed.search = '';
  expect(['localhost', '127.0.0.1']).toContain(dbParsed.hostname); expect(dbParsed.pathname, 'isolated database only').toBe('/keyif_ai_rules');
  mkdirSync(outDir!, { recursive: true });
  const fx = JSON.parse(readFileSync(fixturePath!, 'utf8')) as Fixture;
  const living = fx.designs.living; const dense = fx.designs.dense;
  const result: Record<string, any> = { kind: 'S4.5 Phase C browser run (offline)', startedAt: new Date().toISOString(), checks: {}, observations: {}, masked: [] };
  const flush = () => writeFileSync(`${outDir}/result.json`, JSON.stringify(result, null, 1));
  const check = (name: string, pass: boolean, evidence?: unknown) => { result.checks[name] = { pass, evidence }; flush(); expect.soft(pass, `${name}: ${JSON.stringify(evidence)}`).toBe(true); };
  const observe = (name: string, v: unknown) => { result.observations[name] = v; flush(); };
  const masked = (step: string, why: string) => { result.masked.push({ step, why }); flush(); };

  const helper = (...args: string[]) => { const r = spawnSync('node', [`${supportDir}/s45-tamper.mjs`, ...args], { encoding: 'utf8', env: process.env }); if (r.status !== 0) throw new Error(`s45-tamper ${args[0]} failed: ${r.stderr.split('\n')[0]}`); return r.stdout.trim(); };
  const psqlJson = (sql: string) => { const r = spawnSync('psql', [dbParsed.toString(), '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' }); if (r.status !== 0) throw new Error('db read failed'); return r.stdout.trim(); };
  const dbDesign = (id: string) => JSON.parse(helper('design', id)) as { version: number; scene: SceneDocument };
  const dbRow = (id: string) => JSON.parse(helper('row', id)) as { status: string; accepted_version: number | null };

  const login = async (who: 'owner' | 'other') => {
    const r = await page.request.post('/api/v1/auth/login', { data: { email: fx[who].email, password: fx[who].password } });
    expect(r.status(), `${who} login`).toBe(200); return ((await r.json()) as { accessToken: string }).accessToken;
  };
  const token = await login('owner'); const otherToken = await login('other');
  const hdr = (t: string) => ({ Authorization: `Bearer ${t}` });
  const base = (d: string) => `/api/v1/designs/${d}`;
  const getDesign = async (d: string, t = token) => { const r = await page.request.get(base(d), { headers: hdr(t) }); expect(r.status()).toBe(200); return (await r.json()) as { version: number; scene: SceneDocument }; };
  const post = async (path: string, body: unknown, t = token) => { const r = await page.request.post(path, { headers: hdr(t), data: body }); let json: any = null; try { json = await r.json(); } catch { /* empty */ } return { status: r.status(), body: json }; };
  const timings: Array<{ via: string; step: string; ms: number; status: number; alternatives?: number }> = [];
  const flushTimings = () => writeFileSync(`${outDir}/post-timing.json`, JSON.stringify(timings, null, 1));
  let stepLabel = 'setup';
  const create = async (d: string, preset: string, profile?: string, t = token) => { const t0 = Date.now(); const r = await post(`${base(d)}/ai/layout-alternatives`, { preset, ...(profile ? { profile } : {}) }, t); timings.push({ via: 'api', step: stepLabel, ms: Date.now() - t0, status: r.status, alternatives: r.body?.alternatives?.length }); flushTimings(); return r; };
  const createOld = (d: string, preset: string, profile?: string, t = token) => post(`${base(d)}/ai/layout-alternatives`, { preset, ...(profile ? { profile } : {}) }, t);
  const approve = (d: string, p: string, c: string, t = token) => post(`${base(d)}/ai/layout-alternatives/${p}/approve`, { candidateId: c }, t);
  const storeState = (p: Page = page) => p.evaluate(async () => {
    const ed = await import(/* @vite-ignore */ '/src/editor/editor.store.ts' as string) as any; const al = await import(/* @vite-ignore */ '/src/editor/alternatives/alternatives.store.ts' as string) as any;
    const s = ed.useEditorStore.getState(); const a = al.useAlternativesStore.getState();
    return { scene: s.scene, version: s.version, dirty: s.dirty, past: s.past.length, aiPreview: s.aiPreview, alt: { phase: a.phase, selected: a.selected, receipt: a.receipt, appliedVersion: a.appliedVersion, error: a.error } };
  });
  let stepNo = 0;
  const evidence = async (step: string, api: unknown, designId: string) => {
    stepNo += 1; const name = `step${String(stepNo).padStart(2, '0')}-${step}`;
    const data = { step, api, editorStore: await storeState().catch(() => null), getDesign: await getDesign(designId), db: dbDesign(designId) };
    writeFileSync(`${outDir}/${name}.json`, JSON.stringify(data, null, 1)); await page.screenshot({ path: `${outDir}/${name}.png` }); return data;
  };

  const openPanel = async (designId: string) => {
    await page.context().addInitScript((t) => { localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 })); localStorage.setItem('keyif.locale', 'en'); }, token);
    await page.goto(`/editor/${designId}`); await expect(page.getByTestId('editor')).toBeVisible();
    await page.getByTestId('ai-fab').click();
    await page.getByRole('button', { name: /Design my room with AI|Odayı AI ile tasarla/ }).first().click();
    await expect(page.getByTestId('alt-panel')).toBeVisible();
  };
  const uiGenerate = async (preset: string, profile = '') => {
    await page.getByTestId('alt-preset').selectOption(preset); await page.getByTestId('alt-profile').selectOption(profile);
    const done = page.waitForResponse((r) => r.request().method() === 'POST' && /\/ai\/layout-alternatives$/.test(new URL(r.url()).pathname));
    const t0 = Date.now(); await page.getByTestId('alt-generate').click(); const r = await done; const ms = Date.now() - t0;
    let body: any = null; try { body = await r.json(); } catch { /* empty */ }
    timings.push({ via: 'ui', step: stepLabel, ms, status: r.status(), alternatives: body?.alternatives?.length }); flushTimings();
    return { status: r.status(), body: body as View };
  };

  // ---- baseline ----
  await openPanel(living.designId);
  const baseline = await getDesign(living.designId); expect(baseline.version).toBe(1);
  const dbBase = dbDesign(living.designId);
  // The seed stores the schema-defaulted scene (s45-seed.mjs parses it with SceneDocumentSchema), so all four representations are EXACTLY equal.
  check('baseline: seed == GET == DB (exact)', same(living.scene, baseline.scene) && same(dbBase.scene, living.scene));
  const st0 = await storeState();
  check('baseline: editor store scene == DB scene (exact)', same(st0.scene, dbBase.scene));
  const storeEqDb = same(st0.scene, dbBase.scene);

  stepLabel = 'step1-ui-free';
  // ---- step 1: real engine alternatives (UI) ----
  const gen = await uiGenerate('free');
  expect(gen.status).toBe(200);
  const view = gen.body; const gate = view.applyGate;
  if (process.env.S45_REQUIRE_GATE) expect(gate, 'the run requires this server gate').toBe(process.env.S45_REQUIRE_GATE);
  observe('gate', gate); observe('pipelineStatus', view.pipelineStatus);
  check('1 real alternatives generated (the living seed must yield >=1)', view.alternatives.length >= 1, { n: view.alternatives.length, status: view.pipelineStatus, hint: 'if 0: tune the living seed poses in s45-seed.mjs' });
  check('1 at most 3 alternatives, one option per alternative in the UI', view.alternatives.length <= 3 && (await page.locator('[data-testid^="alt-option-"]').count()) === view.alternatives.length);
  await evidence('generate', view, living.designId);

  // ---- step 2: every presented candidate verified ----
  const fetched = (await (await page.request.get(`${base(living.designId)}/ai/layout-alternatives/${view.proposalId}`, { headers: hdr(token) })).json()) as View;
  check('2 every candidate verified by the server report (s4.5 hard pass), no failed check', view.alternatives.every((a) => a.verification.verified && a.hard.status === 'pass' && a.verification.failed.length === 0), view.alternatives.map((a) => a.verification));
  check('2 reference is never applicable', view.reference.applicable === false && fetched.alternatives.length === view.alternatives.length);
  check('2 every option carries a server kind', view.alternatives.every((a) => ['objective_improvement', 'preference_recommendation', 'no_measured_gain'].includes(a.suggestion.kind)));
  await evidence('verified', { fetched }, living.designId);

  // ---- step 3: previews never modify the saved design ----
  for (let i = 0; i < view.alternatives.length; i++) {
    await page.getByTestId(`alt-option-${i}`).check();
    const s = await storeState(); const g = await getDesign(living.designId); const d = dbDesign(living.designId);
    check(`3 preview ${i}: store preview is the candidate's exact scene`, same(s.aiPreview, view.alternatives[i]!.scene));
    check(`3 preview ${i}: saved design untouched (version 1, GET==DB==seed, editor not dirty, no history)`, g.version === 1 && d.version === 1 && same(g.scene, living.scene) && same(d.scene, living.scene) && !s.dirty && s.past === 0);
    await evidence(`preview-${i}`, { index: i }, living.designId);
  }
  await page.waitForTimeout(3000); // a pause longer than any idle autosave: nothing may be saved by a preview
  check('3 no autosave after previews (version still 1)', (await getDesign(living.designId)).version === 1);

  // ---- steps 4-7 ----
  const ai = Math.max(0, view.alternatives.findIndex((a) => a.applicable)); const first = view.alternatives[ai]!;
  await page.getByTestId(`alt-option-${ai}`).check();
  if (gate === 'blocked') {
    check('4 gate blocked: Approve disabled and "Read-only diagnostics" shown', (await page.getByTestId('alt-approve').isDisabled()) && (await page.getByTestId('alt-blocked').innerText()).includes('Read-only diagnostics'));
    check('4 gate blocked: every alternative has applicable=false', view.alternatives.every((a) => !a.applicable) && view.applicable === false);
    const direct = await approve(living.designId, view.proposalId!, first.candidateId);
    check('4 gate blocked: approve answers 409 ALT_APPLY_BLOCKED and writes nothing', direct.status === 409 && direct.body?.code === 'ALT_APPLY_BLOCKED' && (await getDesign(living.designId)).version === 1 && dbRow(view.proposalId!).status === 'open', direct);
    const undoBlocked = await post(`${base(living.designId)}/ai/layout-alternatives/${view.proposalId}/undo`, {});
    check('7 gate blocked: undo of a non-accepted proposal answers 409 ALT_NOT_ACCEPTED', undoBlocked.status === 409 && undoBlocked.body?.code === 'ALT_NOT_ACCEPTED', undoBlocked);
    masked('5', 'equality of approved/editor/GET/DB scenes needs an applied proposal: masked by the blocked gate'); masked('6', 'receipt needs an approve: masked'); masked('7', 'undo restore needs an approve: masked');
    await evidence('approve-blocked', { direct, undoBlocked }, living.designId);
  } else {
    const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(canon(v))).digest('hex');
    const nApplicable = view.alternatives.filter((x) => x.applicable).length;
    check('4 gate open: >=1 applicable alternative, the selected one is applicable and Approve is enabled', nApplicable >= 1 && first.applicable && (await page.getByTestId('alt-approve').isEnabled()), { nApplicable, of: view.alternatives.length });
    const nonApplicable = view.alternatives.map((x, i) => ({ x, i })).filter(({ x }) => !x.applicable);
    for (const { i } of nonApplicable) { await page.getByTestId(`alt-option-${i}`).check(); check(`4 non-applicable option ${i}: Approve disabled`, await page.getByTestId('alt-approve').isDisabled()); }
    await page.getByTestId(`alt-option-${ai}`).check();
    const originalDb = dbDesign(living.designId); const originalDigest = sha(originalDb.scene);
    stepLabel = 'approve';
    const done = page.waitForResponse((r) => /\/approve$/.test(new URL(r.url()).pathname));
    await page.getByTestId('alt-approve').click(); const ar = await done; const ab = await ar.json() as { design: { version: number; scene: SceneDocument }; receipt: { sceneDigest: string; savedVersion: number; candidateId: string; proposalId: string } };
    await expect(page.getByTestId('alt-applied-version')).toContainText('Applied (version');
    const s = await storeState(); const g = await getDesign(living.designId); const d = dbDesign(living.designId);
    check('4 approve 200 and version 2', ar.status() === 200 && ab.design.version === 2 && g.version === 2 && d.version === 2);
    const digests = { candidate: sha(first.scene), editor: sha(s.scene), get: sha(g.scene), db: sha(d.scene), response: sha(ab.design.scene) };
    check('5 candidate == editor store == GET == DB scene (exact, canonical sha256)', new Set(Object.values(digests)).size === 1, digests);
    check('5 editor clean after apply (not dirty, no preview, local history reset, version adopted)', !s.dirty && s.aiPreview === null && s.past === 0 && s.version === 2);
    const ev = JSON.parse(psqlJson(`select metadata::text from interaction_events where type='AI_ACCEPT' and metadata->>'proposalId'='${ab.receipt.proposalId}' order by created_at desc limit 1;`) || 'null');
    check('6 receipt: digest == sha256(saved DB scene), version == 2, and the AI_ACCEPT event records the same digest/version/candidate', ab.receipt.sceneDigest === digests.db && ab.receipt.savedVersion === 2 && ev?.sceneDigest === ab.receipt.sceneDigest && ev?.savedVersion === 2 && ev?.candidateId === first.candidateId && s.alt.receipt?.sceneDigest === ab.receipt.sceneDigest, { receipt: ab.receipt, event: ev });
    await evidence('approved', ab, living.designId);
    // reload in a SECOND page so the first page keeps its panel state for the UI Undo
    const p2 = await page.context().newPage(); await p2.goto(`/editor/${living.designId}`); await expect(p2.getByTestId('editor')).toBeVisible(); await p2.waitForFunction(() => true);
    const sr = await storeState(p2); const dr = dbDesign(living.designId);
    check('5 after reload (fresh page): editor store == DB == candidate (canonical sha256)', sha(sr.scene) === sha(first.scene) && sha(dr.scene) === sha(first.scene), { store: sha(sr.scene), db: sha(dr.scene) });
    await p2.screenshot({ path: `${outDir}/step-reload-page2.png` }); await p2.close();
    stepLabel = 'undo';
    const udone = page.waitForResponse((r) => /\/undo$/.test(new URL(r.url()).pathname));
    await page.getByTestId('alt-undo').click(); const ur = await udone; const ub = await ur.json() as { design: { version: number; scene: SceneDocument }; receipt: { sceneDigest: string } };
    const du = dbDesign(living.designId); const su = await storeState(); const gu = await getDesign(living.designId);
    check('7 one UI undo restores the original exactly (digest) in response, store, GET and DB at version 3', ur.status() === 200 && du.version === 3 && [sha(ub.design.scene), sha(su.scene), sha(gu.scene), sha(du.scene), ub.receipt.sceneDigest].every((x) => x === originalDigest), { originalDigest, du: sha(du.scene), version: du.version });
    check('7 proposal row is undone', dbRow(view.proposalId!).status === 'undone');
    await evidence('undone', ub, living.designId);
  }

  stepLabel = 'step8';
  // ---- step 8: reject saves nothing (UI) ----
  await page.goto(`/editor/${living.designId}`); await expect(page.getByTestId('editor')).toBeVisible(); await openPanelAgain(page);
  const before8 = dbDesign(living.designId);
  const g8 = await uiGenerate('free'); check('8 a fresh proposal exists', g8.status === 200 && Boolean(g8.body.proposalId) && g8.body.alternatives.length >= 1);
  await page.getByTestId('alt-reject').click(); await expect(page.getByTestId('alt-approve')).toHaveCount(0);
  const after8 = dbDesign(living.designId);
  check('8 reject: row rejected, design version and scene unchanged, preview cleared', dbRow(g8.body.proposalId!).status === 'rejected' && after8.version === before8.version && same(after8.scene, before8.scene) && (await storeState()).aiPreview === null);
  await evidence('reject', g8.body, living.designId);

  stepLabel = 'step9';
  // ---- step 9: stale and tampered ----
  const stale = await create(living.designId, 'free'); const sp = stale.body as View;
  const cur = await getDesign(living.designId);
  const bumped = JSON.parse(JSON.stringify(cur.scene)) as SceneDocument; bumped.items[0]!.position.x += 0.01;
  const put = await page.evaluate(async ({ id, scene, baseVersion, t }) => {
    const m = await import(/* @vite-ignore */ '/src/editor/editor.api.ts' as string) as any;
    const r = await fetch(`/api/v1/designs/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${t}`, ...m.sceneCapabilityHeaders() }, body: JSON.stringify({ scene, baseVersion }) });
    return { status: r.status };
  }, { id: living.designId, scene: bumped, baseVersion: cur.version, t: token });
  check('9 a normal PUT bumped the version', put.status === 200 && (await getDesign(living.designId)).version === cur.version + 1, put);
  const staleApprove = await approve(living.designId, sp.proposalId!, sp.alternatives.find((x) => x.applicable)?.candidateId ?? sp.alternatives[0]!.candidateId);
  const afterStale = await getDesign(living.designId);
  if (gate === 'blocked') { masked('9-stale', 'ALT_STALE is checked after the gate'); check('9 stale (gate blocked): 409 ALT_APPLY_BLOCKED and no write', staleApprove.status === 409 && staleApprove.body?.code === 'ALT_APPLY_BLOCKED' && afterStale.version === cur.version + 1, staleApprove); }
  else check('9 stale approve: 409 ALT_STALE and no write', staleApprove.status === 409 && staleApprove.body?.code === 'ALT_STALE' && afterStale.version === cur.version + 1, staleApprove);
  await evidence('stale', staleApprove, living.designId);
  const t9 = (await create(living.designId, 'free')).body as View;
  helper('digest-break', t9.proposalId!);
  const tamper = await approve(living.designId, t9.proposalId!, (t9.alternatives.find((x) => x.applicable) ?? t9.alternatives[0]!).candidateId); const v9 = (await getDesign(living.designId)).version;
  if (gate === 'blocked') { masked('9-tampered', 'ALT_TAMPERED is checked after the gate'); check('9 tampered (gate blocked): 409 ALT_APPLY_BLOCKED and no write', tamper.status === 409 && tamper.body?.code === 'ALT_APPLY_BLOCKED' && v9 === cur.version + 1, tamper); }
  else check('9 tampered row: 422 ALT_TAMPERED and no write', tamper.status === 422 && tamper.body?.code === 'ALT_TAMPERED' && v9 === cur.version + 1, tamper);
  await evidence('tampered', tamper, living.designId);

  // ---- step 10: cross-user and wrong-design ----
  const t10 = (await create(living.designId, 'free')).body as View; const cid = t10.alternatives[0]!.candidateId; const vBefore = (await getDesign(living.designId)).version;
  const xUser = await approve(living.designId, t10.proposalId!, cid, otherToken);
  const xCreate = await create(living.designId, 'free', undefined, otherToken);
  const xGet = await page.request.get(`${base(living.designId)}/ai/layout-alternatives/${t10.proposalId}`, { headers: hdr(otherToken) });
  const wrongDesign = await approve(dense.designId, t10.proposalId!, cid);
  check('10 other user approve/create/read -> 404', xUser.status === 404 && xCreate.status === 404 && xGet.status() === 404, { xUser: xUser.status, xCreate: xCreate.status, xGet: xGet.status() });
  check('10 wrong design (owner, other design id) approve -> 404', wrongDesign.status === 404, wrongDesign);
  check('10 nothing written', (await getDesign(living.designId)).version === vBefore);
  await evidence('isolation', { xUser, xCreate: xCreate.status, wrongDesign }, living.designId);

  // ---- step 11: unsafe, two distinct cases ----
  stepLabel = 'step11';
  const pick = (v: View) => (v.alternatives.find((x) => x.applicable) ?? v.alternatives[0]!).candidateId;
  const t11a = (await create(living.designId, 'free')).body as View; const v11 = (await getDesign(living.designId)).version;
  helper('digest-break', t11a.proposalId!);
  const unsafeA = await approve(living.designId, t11a.proposalId!, pick(t11a));
  if (gate === 'blocked') masked('11a', 'gate blocked');
  else check('11a broken digest: 422 ALT_TAMPERED and no write', unsafeA.status === 422 && unsafeA.body?.code === 'ALT_TAMPERED' && (await getDesign(living.designId)).version === v11 && dbRow(t11a.proposalId!).status === 'open', unsafeA);
  await evidence('unsafe-a-broken-digest', unsafeA, living.designId);
  for (const where of ['door', 'wall'] as const) {
    const t = (await create(living.designId, 'free')).body as View; const cidB = pick(t);
    helper('unsafe-hard', t.proposalId!, cidB, where);
    const r = await approve(living.designId, t.proposalId!, cidB);
    if (gate === 'blocked') masked(`11b-${where}`, 'gate blocked');
    else check(`11b ${where}: stored candidate replaced by a hard-failing scene with ALL digests recomputed -> 422 ALT_UNSAFE from the s4.5 re-verification (hardStatus fail, not a digest mismatch), no write`, r.status === 422 && r.body?.code === 'ALT_UNSAFE' && r.body?.details?.hardStatus === 'fail' && !r.body?.details?.mismatch && (await getDesign(living.designId)).version === v11 && dbRow(t.proposalId!).status === 'open', r);
    await evidence(`unsafe-b-${where}`, r, living.designId);
  }

  // ---- step 12: a room/preset that yields none (UI, dense design) ----
  await page.goto(`/editor/${dense.designId}`); await expect(page.getByTestId('editor')).toBeVisible(); await openPanelAgain(page);
  const g12 = await uiGenerate('protect-seating');
  check('12 all-seating room + protect-seating: 422 ALT_NOTHING_TO_ARRANGE shown, nothing applicable', g12.status === 422 && (await page.getByTestId('alt-status').innerText()).includes('Nothing can be rearranged') && (await page.getByTestId('alt-approve').count()) === 0, { status: g12.status });
  check('12 nothing persisted for the dense design after the 422 (0 proposal rows, version 1)', helper('count', dense.designId) === '0' && (await getDesign(dense.designId)).version === 1);
  await evidence('none-nothing-to-arrange', g12, dense.designId);
  const g12b = await uiGenerate('free');
  observe('12 dense room, free preset', { status: g12b.status, pipelineStatus: g12b.body?.pipelineStatus, alternatives: g12b.body?.alternatives?.length, proposalId: g12b.body?.proposalId });
  if (g12b.status === 200 && g12b.body.alternatives.length === 0) check('12 free preset: no-satisfactory-alternative state, reference only, no Approve', (await page.getByTestId('alt-status').innerText()).includes('No satisfactory alternative') && (await page.getByTestId('alt-approve').count()) === 0 && (await page.getByTestId('alt-reference').count()) === 1);
  else check('12 free preset on the dense room answered (alternatives or none; recorded)', g12b.status === 200 || g12b.status === 422, { status: g12b.status });
  if (g12b.status === 200 && g12b.body.alternatives.length === 0) check('12 free none-result: nothing persisted (proposalId null, 0 rows)', g12b.body.proposalId === null && helper('count', dense.designId) === '0');
  await evidence('none-free', g12b, dense.designId);

  // ---- step 13: pre-existing shortcomings disclosed, never "satisfied" ----
  await page.goto(`/editor/${living.designId}`); await expect(page.getByTestId('editor')).toBeVisible(); await openPanelAgain(page);
  const g13 = await uiGenerate('free');
  const refText = (await page.getByTestId('alt-reference').innerText()); const n = g13.body.reference.advisory.counts.preexisting;
  check('13 reference discloses the server count of pre-existing shortcomings and never says verified/recommended/satisfied', refText.includes(`Current layout: ${n} pre-existing shortcomings`) && !/verified|recommended|satisfied|better/i.test(refText), { n, refText });
  check('13 reference shows its s4.5 hard status and every pre-existing advisory entry as a bullet', refText.includes('Hard safety checks:') && (await page.getByTestId('alt-reference-preexisting').locator('li').count()) === g13.body.reference.advisory.preexisting.length, g13.body.reference.hard);
  for (let i = 0; i < g13.body.alternatives.length; i++) {
    const t = await page.getByTestId(`alt-shortcomings-${i}`).innerText();
    check(`13 option ${i}: hard pass, unchanged shortcomings disclosed, no "satisfied", no approve for a non-pass hard status`, (g13.body.alternatives[i]!.hard.status === 'pass') === g13.body.alternatives[i]!.applicable && t.includes(`Unchanged pre-existing shortcomings: ${g13.body.alternatives[i]!.advisory.counts.preexisting}`) && !/satisfied/i.test(t));
    if (g13.body.alternatives[i]!.suggestion.missingEvidence.includes('appearance:catalogue_tags_unavailable')) check(`13 option ${i}: appearance evidence gap disclosed`, (await page.getByTestId(`alt-missing-${i}`).innerText()).includes('catalogue tags unavailable'));
  }
  await evidence('shortcomings', g13.body, living.designId);
  if (process.env.S45_REQUIRE_GATE === 'open') check('open mode: nothing masked by the gate', result.masked.length === 0, result.masked);
  result.finishedAt = new Date().toISOString(); flush();
  void browser;
});

/** Re-opens the AI panel on the proposal view after a reload (the dev panel state is intentionally not persisted). */
async function openPanelAgain(page: Page) {
  const panel = page.getByTestId('alt-panel');
  if (await panel.isVisible().catch(() => false)) return;
  const design = page.getByRole('button', { name: /Design my room with AI|Odayı AI ile tasarla/ }).first();
  if (!(await design.isVisible().catch(() => false))) await page.getByTestId('ai-fab').click(); // the dialog may already be open (then the FAB is covered)
  if (!(await panel.isVisible().catch(() => false))) await design.click();
  await expect(panel).toBeVisible();
}
