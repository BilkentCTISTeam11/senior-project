/* eslint-disable @typescript-eslint/no-explicit-any -- HTTP bodies and psql rows are untyped JSON, and the editor stores are reached through a dynamic import inside the page */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type { SceneDocument } from '@keyif/scene-schema';
import { expect, test } from '@playwright/test';
import type * as EditorStoreModule from '../src/editor/editor.store';

// S2.4 LIVE browser evaluation: genuine provider chat turns (NO chat or propose mocking). Opt-in, paid, hard-capped by a local proxy.
// Requires: E2E_BASE_URL (localhost), S2_LIVE_FIXTURE (fresh disposable seed), S2_LIVE_OUT (evidence dir), DATABASE_URL (read-only SELECTs).
const fixturePath = process.env.S2_LIVE_FIXTURE;
const origin = process.env.E2E_BASE_URL;
const outDir = process.env.S2_LIVE_OUT;
const dbUrl = process.env.DATABASE_URL;
const MAX_CALLS = 14;
const MAX_USD = 0.6;
const only = (process.env.S2_LIVE_TURNS ?? '1,2,3').split(',').map(Number);

type Fixture = { userId: string; email: string; password: string; designId: string; scene: SceneDocument };
type Draft = { version: number; scene: SceneDocument };
type Item = SceneDocument['items'][number];

test.use({
  channel: 'chrome',
  launchOptions: { args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  viewport: { width: 1440, height: 960 },
  reducedMotion: 'reduce',
});

const TV_UNIT = 'ai-c4b2ce1e5b-p1';
const TABLE = 'ai-c4b2ce1e5b-p3';
const TV = 'ai-c4b2ce1e5b-p2';

test('S2.4 live: genuine multi-action chat turns in the editor', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop' || !fixturePath || !origin || !outDir || !dbUrl, 'Opt-in live desktop run');
  test.setTimeout(600_000);
  page.setDefaultTimeout(30_000);
  const fx = JSON.parse(readFileSync(fixturePath!, 'utf8')) as Fixture;
  expect(new URL(origin!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  const { email, password, designId, scene, userId } = fx;
  const designPath = `/api/v1/designs/${designId}`;
  const db = new URL(dbUrl!); db.search = '';
  const resultPath = process.env.S2_LIVE_RESULT ?? `${outDir}/result.json`;
  const result: Record<string, unknown> = { turns: [] as unknown[], startedAt: new Date().toISOString() };
  const turns = result.turns as Array<Record<string, unknown>>;
  const flush = () => writeFileSync(resultPath, JSON.stringify(result, null, 1));

  const proxyCount = () => (JSON.parse(readFileSync(`${outDir}/proxy-count.json`, 'utf8')) as { forwarded: number }).forwarded;
  function ledger() {
    // read-only SELECT of the disposable fixture user's provider rows
    const sql = `select count(*), coalesce(sum(cost_micro_usd),0), coalesce(string_agg(distinct model, ','),''), coalesce(sum(duration_ms),0), coalesce(string_agg(outcome||':'||duration_ms, ' '), '') from ai_calls where user_id='${userId}';`;
    const r = spawnSync('psql', [db.toString(), '-X', '-At', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('ledger read failed');
    const [count, micro, models, ms, rows] = r.stdout.trim().split('|');
    return { dbCalls: Number(count), usd: Number(micro) / 1e6, models, durationMs: Number(ms), rows };
  }
  function budgetAllows(turnIndex: number): { ok: boolean; why: string } {
    const forwarded = proxyCount();
    const l = ledger();
    if (forwarded <= MAX_CALLS - 13) return { ok: true, why: `strict: forwarded ${forwarded} <= 1` };
    const prior = Math.max(1, Number(process.env.S2_LIVE_PRIOR_TURNS ?? turnIndex - 1));
    const avg = l.dbCalls / prior; // provider calls = ai_calls rows (the proxy additionally counts count_tokens requests)
    const relaxed = avg <= 3 && MAX_CALLS - forwarded >= 4 && MAX_USD - l.usd >= 0.15;
    return { ok: relaxed, why: `relaxed: avg ${avg.toFixed(2)} provider calls/turn, remaining proxy requests ${MAX_CALLS - forwarded}, remaining USD ${(MAX_USD - l.usd).toFixed(3)}` };
  }

  const chat: Array<{ url: string; status: number }> = [];
  const proposeBodies: Array<Record<string, any>> = [];
  const proposeResponses: Array<{ status: number; body: any }> = [];
  const accepts: number[] = [];
  const saves: number[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path === `${designPath}/ai/propose`) proposeBodies.push(request.postDataJSON() as Record<string, any>);
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    const method = response.request().method();
    if (method === 'PUT' && url.pathname === designPath) saves.push(response.status());
    if (method === 'POST' && /^\/api\/v1\/chat\/conversations\/[^/]+\/messages$/.test(url.pathname)) chat.push({ url: url.pathname, status: response.status() });
    if (method === 'POST' && url.pathname === `${designPath}/ai/propose`) void response.json().then((body) => proposeResponses.push({ status: response.status(), body }), () => undefined);
    if (method === 'POST' && url.pathname === `${designPath}/ai/accept`) accepts.push(response.status());
  });

  const login = await page.request.post('/api/v1/auth/login', { data: { email, password } });
  expect(login.status(), 'authenticated fixture login').toBe(200);
  const { accessToken } = await login.json() as { accessToken: string };
  const auth = { Authorization: `Bearer ${accessToken}` };
  async function readDesign(): Promise<Draft> {
    const response = await page.request.get(designPath, { headers: auth });
    expect(response.status(), 'real design read').toBe(200);
    const { version, scene: persisted } = await response.json() as Draft;
    return { version, scene: persisted };
  }
  async function clientScene() {
    return page.evaluate(async () => {
      const editorModule = '/src/editor/editor.store.ts';
      const { useEditorStore } = await import(/* @vite-ignore */ editorModule) as typeof EditorStoreModule;
      return useEditorStore.getState().scene;
    });
  }
  const item = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!;
  const poseEq = (a: Item, b: Item) => ['x', 'y', 'z'].every((k) => Math.abs((a.position as any)[k] - (b.position as any)[k]) < 1e-6) && Math.abs(a.rotationY - b.rotationY) < 1e-6;
  const changedIds = (from: SceneDocument, to: SceneDocument) => to.items.filter((i) => JSON.stringify(i) !== JSON.stringify(item(from, i.id))).map((i) => i.id);

  const baseline = await readDesign();
  expect(baseline.scene).toEqual(scene);
  result.baselineVersion = baseline.version;
  await page.context().setStorageState({
    cookies: await page.context().cookies(),
    origins: [{ origin: new URL(login.url()).origin, localStorage: [
      { name: 'keyif.auth', value: JSON.stringify({ state: { accessToken }, version: 0 }) },
      { name: 'i18nextLng', value: 'tr' },
    ] }],
  });
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByTestId('ai-fab').click();
  const input = page.locator('#assistant-input');
  if (!await input.isVisible()) await page.getByRole('button', { name: /Ürün bul \/ sor|Find products \/ ask/i }).first().click();
  const planCards = page.getByTestId('plan-card');
  const shot = (name: string) => page.screenshot({ path: `${outDir}/${name}.png` });

  // One genuine live turn. Nothing is scripted or retried; whatever happens is recorded.
  async function liveTurn(n: number, text: string) {
    const rec: Record<string, any> = { turn: n, brief: text };
    turns.push(rec);
    const gate = budgetAllows(n);
    rec.budgetGate = gate;
    if (!gate.ok) { rec.skipped = true; flush(); return rec; }
    const proxyBefore = proxyCount(); const ledgerBefore = ledger();
    const cardsBefore = await planCards.count();
    const bubblesBefore = await page.getByTestId('assistant-text-bubble').count();
    const messages = page.waitForResponse((r) => r.request().method() === 'POST' && /\/chat\/conversations\/[^/]+\/messages$/.test(new URL(r.url()).pathname), { timeout: 120_000 });
    const t0 = Date.now();
    await input.fill(text);
    await input.press('Enter');
    try { const r = await messages; await r.finished(); rec.chatStatus = r.status(); } catch (e) { rec.chatError = String(e).slice(0, 200); }
    rec.streamEndMs = Date.now() - t0;
    try { await expect(planCards).toHaveCount(cardsBefore + 1, { timeout: 4000 }); rec.cardType = 'plan-card'; rec.cardVisibleMs = Date.now() - t0; } catch { rec.cardType = 'none'; }
    await page.waitForTimeout(800);
    if (rec.cardType === 'none') {
      const labels = await page.locator('[role="dialog"] section[aria-label], aside section[aria-label], section[aria-label]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
      rec.otherSectionLabels = labels.slice(-3);
      if (rec.otherSectionLabels.length) rec.cardType = 'other-card (see otherSectionLabels)';
    }
    const bubbles = page.getByTestId('assistant-text-bubble');
    rec.newTextBubbles = (await bubbles.count()) - bubblesBefore;
    rec.assistantText = ((await bubbles.last().innerText().catch(() => '')) || '').slice(0, 300);
    const failedBanner = page.getByTestId('proposal-failed');
    rec.errorBannerVisible = await failedBanner.isVisible().catch(() => false);
    await shot(`t${n}-1-after-chat`);
    rec.proxyCalls = proxyCount() - proxyBefore;
    const after = ledger();
    rec.dbCalls = after.dbCalls - ledgerBefore.dbCalls;
    rec.usd = Number((after.usd - ledgerBefore.usd).toFixed(6));
    rec.models = after.models; rec.callRows = after.rows;
    rec.cumulative = { proxyForwarded: proxyCount(), dbUsd: after.usd, dbCalls: after.dbCalls };
    flush();
    return rec;
  }
  const rowsOf = () => planCards.last().getByTestId('plan-action-row');
  async function openPreview(rec: Record<string, any>, t0Ref: number) {
    const before = proposeResponses.length;
    await planCards.last().getByRole('button').first().click();
    await expect(page.getByTestId('proposal-preview').or(page.getByTestId('proposal-result')).or(page.getByTestId('proposal-failed')).first()).toBeVisible({ timeout: 40_000 });
    rec.previewVisibleMs = Date.now() - t0Ref;
    rec.previewKind = (await page.getByTestId('proposal-preview').isVisible()) ? ((await page.getByTestId('proposal-partial').isVisible().catch(() => false)) ? 'partial-preview' : 'preview') : ((await page.getByTestId('proposal-result').isVisible()) ? 'applied-directly' : 'failed');
    rec.planOutcome = await page.getByTestId('plan-summary').last().getAttribute('data-outcome').catch(() => null);
    rec.rows = await rowsOf().evaluateAll((els) => els.map((e) => ({ id: e.getAttribute('data-action-id'), status: e.getAttribute('data-status'), text: (e.textContent || '').slice(0, 160) })));
    rec.proposeCount = proposeResponses.length - before;
    rec.planActionsSent = (proposeBodies.at(-1)?.plan?.actions ?? []).map((a: any) => ({ id: a.id, targetId: a.targetId, mode: a.mode, dependsOn: a.dependsOn, destination: a.destination }));
    rec.userRequestSent = proposeBodies.at(-1)?.plan?.userRequest;
    flush();
  }

  // ---------------- T1 ----------------
  if (only.includes(1)) {
    const tStart = Date.now();
    const rec = await liveTurn(1, 'Sehpayı 30 cm kuzeye, TV ünitesini 30 cm güneye taşı.');
    if (!rec.skipped && rec.cardType === 'plan-card') {
      try {
        await openPreview(rec, tStart);
        await shot('t1-2-preview');
        const resp = proposeResponses.at(-1)!;
        rec.proposeStatus = resp.status; flush();
        rec.propose = { outcome: resp.body?.plan?.outcome, applicable: resp.body?.plan?.applicable, actions: resp.body?.plan?.actions?.map((a: any) => ({ id: a.actionId, status: a.status, movedM: a.movedM })), warnings: resp.body?.warnings?.map((w: any) => w.code) };
        const responseScene = resp.body?.scene as SceneDocument | undefined;
        if (rec.planOutcome === 'satisfied' && responseScene) {
          const approve = page.getByTestId('proposal-approve');
          if (await approve.isVisible()) await approve.click();
          await expect(page.getByTestId('proposal-result')).toBeVisible({ timeout: 40_000 });
          await expect.poll(async () => (await readDesign()).version, { timeout: 25_000 }).toBe(baseline.version + 1);
          const saved = await readDesign();
          rec.appliedVersion = saved.version;
          const changed = changedIds(baseline.scene, responseScene);
          rec.changedByResponse = changed;
          const problems: string[] = [];
          for (const it of saved.scene.items) {
            if (changed.includes(it.id)) { if (!poseEq(it, item(responseScene, it.id))) problems.push(`saved pose != response pose: ${it.id}`); }
            else if (JSON.stringify(it) !== JSON.stringify(item(baseline.scene, it.id))) problems.push(`unrelated item changed: ${it.id}`);
          }
          if (saved.scene.items.length !== baseline.scene.items.length) problems.push('item count changed');
          rec.savedVsResponseProblems = problems;
          rec.deltas = Object.fromEntries(changed.map((id) => [id, { dx: +(item(saved.scene, id).position.x - item(baseline.scene, id).position.x).toFixed(4), dz: +(item(saved.scene, id).position.z - item(baseline.scene, id).position.z).toFixed(4) }]));
          const d = rec.deltas as Record<string, { dx: number; dz: number }>;
          const near = (v: number | undefined, t: number) => v !== undefined && Math.abs(v - t) < 0.01;
          rec.geometryVsBrief = {
            tableNorth0_3: near(d[TABLE]?.dz, -0.3) && near(d[TABLE]?.dx, 0),
            tvUnitSouth0_3: near(d[TV_UNIT]?.dz, 0.3) && near(d[TV_UNIT]?.dx, 0),
            tvCarried: near(d[TV]?.dz, 0.3),
            movedSet: changed,
          };
          rec.clientEqualsSaved = await clientScene().then((c) => c.items.every((i) => poseEq(i, item(saved.scene, i.id))));
          rec.acceptStatuses = [...accepts]; rec.saveStatuses = [...saves];
          await shot('t1-3-applied');
          // one undo
          await page.getByTestId('proposal-result').last().getByRole('button', { name: /Geri al|Undo/ }).click();
          await expect.poll(async () => (await readDesign()).version, { timeout: 25_000 }).toBe(baseline.version + 2);
          const undone = await readDesign();
          rec.undoVersion = undone.version;
          rec.undoRestoredExactly = JSON.stringify(undone.scene) === JSON.stringify(baseline.scene);
          await shot('t1-4-undone');
          // reload: the (restored) saved scene persists and loads in the editor
          await page.reload();
          await expect(page.getByTestId('editor')).toBeVisible();
          await page.waitForTimeout(1500);
          const reloaded = await clientScene();
          rec.reloadClientEqualsSaved = reloaded.items.length === undone.scene.items.length && reloaded.items.every((i) => poseEq(i, item(undone.scene, i.id)));
          rec.reloadVersionAfter = (await readDesign()).version;
          await shot('t1-5-reloaded');
          flush();
          await page.getByTestId('ai-fab').click({ timeout: 5000 }).catch(() => undefined);
          if (!await input.isVisible()) await page.getByRole('button', { name: /Ürün bul \/ sor|Find products \/ ask/i }).first().click({ timeout: 5000 }).catch(() => undefined);
        } else {
          rec.note = 'plan not satisfied or no response scene; not applied';
          const reject = page.getByTestId('proposal-reject');
          if (await reject.isVisible().catch(() => false)) await reject.click();
          rec.savedUnchanged = (await readDesign()).version === baseline.version;
        }
      } catch (e) { rec.stepError = String(e).slice(0, 400); await shot('t1-error').catch(() => undefined); }
    }
    flush();
  }

  // ---------------- T2 ----------------
  if (only.includes(2)) {
    const cur = await readDesign();
    const tStart = Date.now();
    const rec = await liveTurn(2, 'Sehpayı 30 cm kuzeye al ve TV ünitesini sehpadan 12 m uzağa koy.');
    if (!rec.skipped && rec.cardType === 'plan-card') {
      try {
        await openPreview(rec, tStart);
        await shot('t2-2-preview');
        const resp = proposeResponses.at(-1)!;
        rec.proposeStatus = resp.status; flush();
        rec.propose = { outcome: resp.body?.plan?.outcome, applicable: resp.body?.plan?.applicable, actions: resp.body?.plan?.actions?.map((a: any) => ({ id: a.actionId, status: a.status, movedM: a.movedM, requirements: a.requirements?.map((r: any) => r.status) })), warnings: resp.body?.warnings?.map((w: any) => w.code) };
        const reject = page.getByTestId('proposal-reject');
        if (await reject.isVisible().catch(() => false)) { await reject.click(); rec.decision = 'explicit Reject'; }
        else rec.decision = 'no reject button (preview kind: ' + rec.previewKind + ')';
        await page.waitForTimeout(1000);
        const after = await readDesign();
        rec.savedUnchanged = after.version === cur.version && JSON.stringify(after.scene) === JSON.stringify(cur.scene);
        rec.savedVersion = after.version;
        await shot('t2-3-rejected');
      } catch (e) { rec.stepError = String(e).slice(0, 400); await shot('t2-error').catch(() => undefined); }
    }
    flush();
  }

  // ---------------- T3 ----------------
  if (only.includes(3)) {
    const cur = await readDesign();
    const tStart = Date.now();
    const rec = await liveTurn(3, 'Reddettiğim öneriyi sadece sehpa için tekrar öner.');
    if (!rec.skipped && rec.cardType === 'plan-card') {
      try {
        await openPreview(rec, tStart);
        await shot('t3-2-preview');
        const targets = (rec.planActionsSent as Array<{ targetId: string }>).map((a) => a.targetId);
        rec.cardTargetsOnlyTable = targets.length > 0 && targets.every((t) => t === TABLE);
        const resp = proposeResponses.at(-1)!;
        rec.proposeStatus = resp.status; flush();
        rec.propose = { outcome: resp.body?.plan?.outcome, applicable: resp.body?.plan?.applicable, actions: resp.body?.plan?.actions?.map((a: any) => ({ id: a.actionId, status: a.status, movedM: a.movedM })) };
        rec.savedUnchangedAfterPreview = JSON.stringify((await readDesign()).scene) === JSON.stringify(cur.scene);
      } catch (e) { rec.stepError = String(e).slice(0, 400); await shot('t3-error').catch(() => undefined); }
    }
    flush();
  }
  result.finishedAt = new Date().toISOString();
  result.finalSaves = saves; result.finalAccepts = accepts; result.chatResponses = chat;
  result.finalLedger = ledger(); result.finalProxy = proxyCount();
  flush();
});
