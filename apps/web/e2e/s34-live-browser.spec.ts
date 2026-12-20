/* eslint-disable @typescript-eslint/no-explicit-any -- the S3.4 ledger, proxy log, SSE events, HTTP bodies and psql rows are untyped JSON, and the editor stores are reached through a dynamic import inside the page */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { SceneDocument } from '@keyif/scene-schema';
import { expect, test, type Page } from '@playwright/test';
import type * as EditorStoreModule from '../src/editor/editor.store';
import type * as AiStoreModule from '../src/editor/ai/ai.store';

// S3.4 browser run through the cumulative ledger proxy (apps/web/e2e/support/s34-ledger-proxy.mjs). The isolated API's AI_BASE_URL is that proxy, so every
// provider request of this run is counted in the SAME ledger file as the paid A+B evaluation. Real: login, editor, chat route, tool loop, card issue,
// /ai/propose, approval, save, /ai/accept, undo, DB. The provider is the REAL one in a live run (S34_MODE=live) or the offline scripted provider in a
// rehearsal (S34_MODE=offline); this file never reads a key and never logs a request body.
// Opt-in: skipped unless S34_LIVE_BROWSER=1 and ALL of: E2E_BASE_URL (localhost), S34_LEDGER (ledger path), S34_PROXY_URL (the API's AI_BASE_URL, 127.0.0.1),
// S34_PROXY_LOG, S34_FIXTURE (s34-seed.mjs output), S34_OUT (evidence dir), DATABASE_URL (read-only SELECTs; a local database only).
// At most TWO paid turns, exactly one attempt each; no retry, no polling beyond the bounded waits below. No request-count assertions: the observed counts
// come from the ledger and the proxy log.
const enabled = process.env.S34_LIVE_BROWSER === '1';
const fixturePath = process.env.S34_FIXTURE;
const origin = process.env.E2E_BASE_URL;
const outDir = process.env.S34_OUT;
const ledgerPath = process.env.S34_LEDGER;
const proxyUrl = process.env.S34_PROXY_URL;
const proxyLog = process.env.S34_PROXY_LOG;
const dbUrl = process.env.DATABASE_URL;
const mode = process.env.S34_MODE ?? 'live';

type Fixture = { userId: string; email: string; password: string; designId: string; scene: SceneDocument };
type Draft = { version: number; scene: SceneDocument };
type Item = SceneDocument['items'][number];
type Ledger = { http: number; actualMicroUsd: number; unaccountedMicroUsd: number; entries: Array<Record<string, any>> };

test.use({
  channel: 'chrome',
  launchOptions: { args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  viewport: { width: 1440, height: 960 },
  reducedMotion: 'reduce',
});

const TV_UNIT = 'ai-c4b2ce1e5b-p1';
const TV = 'ai-c4b2ce1e5b-p2';
const TABLE = 'ai-c4b2ce1e5b-p3';
const SOFA = 'ai-0e06343f75-p1';
const T1_TEXT = 'Sehpayı 30 cm kuzeye al ve TV ünitesini de 30 cm kuzeye al; kanepe olduğu yerde kalsın.';
const T2_TEXT = 'Az önce kuzeye aldığın sehpayı ve TV ünitesini 10 cm geri al (güneye).';
const WAIT = { card: 12_000, propose: 90_000, result: 60_000, save: 30_000, accept: 25_000, reload: 30_000 };

test('S3.4 browser run through the ledger proxy: recovery/correction -> card -> propose -> approval -> save -> accept -> follow-up -> undo', async ({ page, context }, info) => {
  test.skip(info.project.name !== 'desktop' || !enabled || !fixturePath || !origin || !outDir || !ledgerPath || !proxyUrl || !proxyLog || !dbUrl,
    'Opt-in desktop run: S34_LIVE_BROWSER=1 plus the environment named in the header of this file');
  test.setTimeout(480_000);
  page.setDefaultTimeout(30_000);
  expect(new URL(origin!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(new URL(proxyUrl!).hostname, 'AI_BASE_URL must be the local ledger proxy').toBe('127.0.0.1');
  expect(ledgerPath!.startsWith('/tmp/renoda-s3-4/'), 'ledger under /tmp/renoda-s3-4').toBe(true);
  const dbParsed = new URL(dbUrl!); dbParsed.search = '';
  expect(['localhost', '127.0.0.1']).toContain(dbParsed.hostname);
  expect(dbParsed.pathname, 'isolated database only').toBe('/keyif_ai_rules');
  mkdirSync(outDir!, { recursive: true });

  const fx = JSON.parse(readFileSync(fixturePath!, 'utf8')) as Fixture;
  const { email, password, designId, scene, userId } = fx;
  const designPath = `/api/v1/designs/${designId}`;
  const result: Record<string, any> = { kind: `browser run through the S3.4 ledger proxy (provider: ${mode})`, startedAt: new Date().toISOString(), checks: {}, observations: {}, skipped: [] };
  const flush = () => writeFileSync(`${outDir}/result.json`, JSON.stringify(result, null, 1));
  const check = (name: string, pass: boolean, evidence: unknown) => { result.checks[name] = { pass, evidence }; flush(); expect.soft(pass, `${name}: ${JSON.stringify(evidence)}`).toBe(true); };
  const observe = (name: string, evidence: unknown) => { result.observations[name] = evidence; flush(); };
  const skip = (step: string, why: string) => { result.skipped.push({ step, why }); flush(); };
  const evidence = async (step: string, data: unknown, target: Page = page) => {
    writeFileSync(`${outDir}/${step}.json`, JSON.stringify(data, null, 1));
    await target.screenshot({ path: `${outDir}/${step}.png` });
  };
  const psql = (sql: string) => {
    const r = spawnSync('psql', [dbParsed.toString(), '-X', '-At', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('db read failed');
    return r.stdout.trim();
  };

  // ---- ledger and proxy log (read-only; the proxy writes them, settling BEFORE the client sees the end of a response) ----
  const readLedger = (): Ledger => (existsSync(ledgerPath!) ? JSON.parse(readFileSync(ledgerPath!, 'utf8')) as Ledger : { http: 0, actualMicroUsd: 0, unaccountedMicroUsd: 0, entries: [] });
  const totals = (l: Ledger) => ({ http: l.http, actualMicroUsd: l.actualMicroUsd, unaccountedMicroUsd: l.unaccountedMicroUsd, entries: l.entries.length });
  const proxyRows = () => (existsSync(proxyLog!) ? readFileSync(proxyLog!, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, any>) : []).filter((r) => r.path);
  const delta = (before: ReturnType<typeof totals>, rowsBefore: number) => {
    const l = readLedger();
    const rows = proxyRows().slice(rowsBefore);
    const byPath: Record<string, number> = {};
    for (const r of rows) byPath[`${r.path} ${r.status}`] = (byPath[`${r.path} ${r.status}`] ?? 0) + 1;
    return { http: l.http - before.http, actualMicroUsd: l.actualMicroUsd - before.actualMicroUsd, unaccountedMicroUsd: l.unaccountedMicroUsd - before.unaccountedMicroUsd,
      requests: rows.length, byPath, refused: rows.filter((r) => r.refused).length, totalsAfter: totals(l) };
  };
  const usd = (micro: number) => +(micro / 1_000_000).toFixed(6);

  // ---- pre-flight (no provider call): the proxy is up and refuses a foreign path; the ledger is readable ----
  const probe = await fetch(`${proxyUrl}/__s34/probe`, { method: 'POST', body: '{}' }).catch(() => undefined);
  expect(probe?.status, 'ledger proxy answers (403 for a non-provider path)').toBe(403);
  const ledgerStart = totals(readLedger());
  observe('ledger_at_start', ledgerStart);

  const proposeBodies: Array<Record<string, any>> = [];
  const proposeResponses: Array<{ status: number; body: any }> = [];
  const acceptBodies: Array<Record<string, any>> = [];
  const chatBodies: Array<Record<string, any>> = [];
  const accepts: number[] = [];
  const saves: number[] = [];
  const chatStreams: Array<{ status: number; events: Array<{ event: string; data: any }> }> = [];
  const wire = (p: Page) => {
    p.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== 'POST') return;
      if (path === `${designPath}/ai/propose`) proposeBodies.push(request.postDataJSON() as Record<string, any>);
      if (path === `${designPath}/ai/accept`) acceptBodies.push(request.postDataJSON() as Record<string, any>);
      if (/^\/api\/v1\/chat\/conversations\/[^/]+\/messages$/.test(path)) chatBodies.push(request.postDataJSON() as Record<string, any>);
    });
    p.on('response', (response) => {
      const url = new URL(response.url());
      const method = response.request().method();
      if (method === 'PUT' && url.pathname === designPath) saves.push(response.status());
      if (method === 'POST' && url.pathname === `${designPath}/ai/propose`) void response.json().then((body) => proposeResponses.push({ status: response.status(), body }), () => undefined);
      if (method === 'POST' && url.pathname === `${designPath}/ai/accept`) accepts.push(response.status());
      if (method === 'POST' && /^\/api\/v1\/chat\/conversations\/[^/]+\/messages$/.test(url.pathname)) {
        void response.text().then((text) => {
          const events = text.split('\n\n').filter(Boolean).map((chunk) => {
            const event = /^event: (.+)$/m.exec(chunk)?.[1] ?? '';
            const data = /^data: (.+)$/m.exec(chunk)?.[1];
            let parsed: unknown; try { parsed = data ? JSON.parse(data) : undefined; } catch { parsed = data; }
            return { event, data: parsed };
          });
          chatStreams.push({ status: response.status(), events });
        }, () => undefined);
      }
    });
  };
  wire(page);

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
  const dbScene = (): SceneDocument => JSON.parse(psql(`select scene::text from designs where id='${designId}';`)) as SceneDocument;
  const storeScene = (target: Page) => target.evaluate(async () => {
    const editorModule = '/src/editor/editor.store.ts';
    const { useEditorStore } = await import(/* @vite-ignore */ editorModule) as typeof EditorStoreModule;
    return useEditorStore.getState().scene;
  });
  const previewScene = () => page.evaluate(async () => {
    const aiModule = '/src/editor/ai/ai.store.ts';
    const { useAiStore } = await import(/* @vite-ignore */ aiModule) as typeof AiStoreModule;
    return useAiStore.getState().previewScene;
  });
  const item = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id);
  const poseEq = (a?: Item, b?: Item) => Boolean(a && b) && ['x', 'y', 'z'].every((k) => Math.abs((a!.position as any)[k] - (b!.position as any)[k]) < 1e-6) && Math.abs(a!.rotationY - b!.rotationY) < 1e-6;
  const sameItem = (a?: Item, b?: Item) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
  const changedIds = (from: SceneDocument, to: SceneDocument) => to.items.filter((i) => !sameItem(i, item(from, i.id))).map((i) => i.id);
  const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v;
  const sceneEq = (a: SceneDocument, b: SceneDocument) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
  const poseOf = (s: SceneDocument, id: string) => { const i = item(s, id); return i ? { x: +i.position.x.toFixed(4), y: +i.position.y.toFixed(4), z: +i.position.z.toFixed(4), rotationY: +i.rotationY.toFixed(4) } : null; };
  const bounded = async (what: string, ms: number, probe: () => boolean | Promise<boolean>) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(250); }
    skip(`wait:${what}`, `not reached within ${ms} ms`);
    return false;
  };

  const baseline = await readDesign();
  expect(baseline.version, 'fresh disposable design').toBe(1);
  expect(baseline.scene).toEqual(scene);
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
  // Any rearrange card (a coordinated plan card or a single targeted move): the Propose button.
  const planCards = page.getByRole('button', { name: /^Yerleşimi düzenle$|^Arrange existing items$/i });

  /** ONE paid turn, ONE attempt. The response is awaited once (the live model may take a while); nothing is re-sent. */
  const sendTurn = async (text: string) => {
    const done = page.waitForResponse((r) => r.request().method() === 'POST' && /\/chat\/conversations\/[^/]+\/messages$/.test(new URL(r.url()).pathname), { timeout: 180_000 });
    await input.fill(text);
    await input.press('Enter');
    const response = await done;
    await Promise.race([response.finished(), new Promise((resolve) => setTimeout(resolve, 150_000))]);
    return response.status();
  };
  const dbConversation = () => {
    const rows = psql(`select role, content::text from ai_chat_messages where conversation_id in (select id from ai_conversations where user_id='${userId}' order by updated_at desc limit 1) order by created_at, id;`)
      .split('\n').filter(Boolean).map((line) => ({ role: line.slice(0, line.indexOf('|')), content: line.slice(line.indexOf('|') + 1) }));
    return rows.map((row) => { let blocks: any[] = []; try { blocks = JSON.parse(row.content) as any[]; } catch { /* not json */ } return { role: row.role, blocks: Array.isArray(blocks) ? blocks : [] }; });
  };
  const summariseRows = (rows: ReturnType<typeof dbConversation>) => rows.map((row) => ({
    role: row.role,
    blocks: row.blocks.map((b) => {
      if (b.type === 'tool_use') return { type: 'tool_use', name: b.name };
      if (b.type === 'tool_result') { const body = typeof b.content === 'string' ? b.content : JSON.stringify(b.content); return { type: 'tool_result', isError: b.is_error === true, error: /"error":\s*"([A-Z_]+)"/.exec(body)?.[1] ?? null, normalized: body.includes('"normalized"') ? /"normalized":\s*(\[[^\]]*\])/.exec(body)?.[1]?.slice(0, 400) ?? true : false, hasLastApplied: /"lastApplied":\s*\{/.test(body) }; }
      if (b.type === 'renoda_plan_card') return { type: 'renoda_plan_card', parentAttemptId: b.parentAttemptId ?? null, attemptId: b.attempt?.attemptId ?? null };
      return { type: b.type };
    }),
  }));
  const streamSummary = (s?: { status: number; events: Array<{ event: string; data: any }> }) => s && ({
    status: s.status,
    tier: s.events.find((e) => e.event === 'tier')?.data,
    tools: s.events.filter((e) => e.event === 'tool').map((e) => `${e.data?.name}:${e.data?.status}${e.data?.error ? `:${e.data.error}` : ''}`),
    notices: s.events.filter((e) => e.event === 'notice').map((e) => e.data?.code),
    errors: s.events.filter((e) => e.event === 'error').map((e) => e.data?.code ?? e.data),
    placements: s.events.filter((e) => e.event === 'placement').map((e) => ({ actions: e.data?.planProposal?.actions?.length ?? null, source: e.data?.planProposal?.source ? { assistantMessageId: e.data.planProposal.source.assistantMessageId, attemptId: e.data.planProposal.source.attemptId, parentAttemptId: e.data.planProposal.source.parentAttemptId ?? null } : null })),
    textChars: s.events.filter((e) => e.event === 'delta').reduce((n, e) => n + String(e.data?.text ?? '').length, 0),
  });
  const reachProposal = async (label: string) => {
    const proposesBefore = proposeResponses.length;
    await planCards.last().click();
    const shown = page.getByTestId('proposal-preview').or(page.getByTestId('proposal-failed')).or(page.getByTestId('proposal-result')).first();
    const ok = await shown.waitFor({ state: 'visible', timeout: WAIT.propose }).then(() => true, () => false);
    if (!ok) skip(`${label}:proposal`, 'no preview / failure / result within the bound');
    await bounded(`${label}:propose-response`, 15_000, () => proposeResponses.length > proposesBefore);
    return proposeResponses.length > proposesBefore ? proposeResponses.at(-1)! : undefined;
  };
  const planSummary = (p?: { status: number; body: any }) => p && ({ status: p.status, outcome: p.body?.plan?.outcome, applicable: p.body?.plan?.applicable, requiresApproval: p.body?.plan?.requiresApproval,
    corrected: p.body?.plan?.corrected ?? false, replanned: p.body?.plan?.replanned ?? false, refusal: p.body?.plan?.refusal ?? null, errorBody: p.status >= 400 ? JSON.stringify(p.body ?? null).slice(0, 240) : undefined, unmetReason: p.body?.plan?.unmetReason ?? null, trace: p.body?.plan?.trace ? 'present' : 'absent' });

  // =================================================================== Step 1: turn 1 (paid, one attempt)
  const l0 = totals(readLedger()); const rows0 = proxyRows().length; const cardsBefore = await planCards.count();
  const chat1 = await sendTurn(T1_TEXT);
  const turn1 = delta(l0, rows0);
  // Safety: a chat turn always reaches the provider through the proxy. If the ledger did not move, the API is NOT using the proxy: stop at once.
  if (turn1.http === 0) throw new Error('S34 STOP: the ledger did not move during turn 1; the API is not routed through the ledger proxy');
  expect(chat1, 'turn 1 chat HTTP').toBeLessThan(500);
  await bounded('t1:card', WAIT.card, async () => (await planCards.count()) > cardsBefore);
  await bounded('t1:stream-captured', 5_000, () => chatStreams.length >= 1);
  const cardArrived = (await planCards.count()) > cardsBefore;
  const rows1 = summariseRows(dbConversation());
  const t1 = streamSummary(chatStreams[0]);
  const issued = chatStreams[0]?.events.find((e) => e.event === 'placement')?.data;
  const source = issued?.planProposal?.source;
  observe('t1', { chatStatus: chat1, cardArrived, stream: t1, dbRows: rows1, ledgerDelta: { ...turn1, actualUsd: usd(turn1.actualMicroUsd), unaccountedUsd: usd(turn1.unaccountedMicroUsd) },
    toolErrorsSeen: rows1.flatMap((r) => r.blocks).filter((b: any) => b.type === 'tool_result' && b.isError).map((b: any) => b.error),
    recoveryOrCorrection: Boolean(source?.parentAttemptId), parentAttemptId: source?.parentAttemptId ?? null, attemptId: source?.attemptId ?? null,
    normalizedProvenance: rows1.flatMap((r) => r.blocks).filter((b: any) => b.type === 'tool_result' && b.normalized).map((b: any) => b.normalized) });
  await evidence('t1-1-card', result.observations.t1);

  let proposal: { status: number; body: any } | undefined;
  let approvalClicked = false;
  let applied = false;
  let responseScene: SceneDocument | undefined;
  let previewSnapshot: SceneDocument | null = null;
  let saved: Draft = baseline;
  let moved: string[] = [];
  if (!cardArrived) {
    skip('step2-6', `turn 1 produced no plan card (stream tools: ${t1?.tools.join(',') ?? 'none'}; errors: ${t1?.errors.join(',') ?? 'none'}); recorded, not retried`);
  } else {
    // ================================================================= Step 2: real /ai/propose, explicit approval when required
    const l1 = totals(readLedger()); const rowsP = proxyRows().length;
    proposal = await reachProposal('t1');
    const proposeDelta = delta(l1, rowsP);
    const plan1 = proposal?.body?.plan;
    responseScene = proposal?.body?.scene as SceneDocument | undefined;
    if (await page.getByTestId('proposal-preview').isVisible()) { try { previewSnapshot = await previewScene(); } catch { previewSnapshot = null; } }
    observe('t1_propose', { ...planSummary(proposal), sentParentAttemptId: proposeBodies.at(-1)?.plan?.source?.parentAttemptId ?? null, ledgerDelta: proposeDelta, previewSceneCaptured: Boolean(previewSnapshot) });
    await evidence('t1-2-propose', result.observations.t1_propose);
    const approve = page.getByTestId('proposal-approve');
    if (proposal && await approve.isVisible().catch(() => false)) {
      await approve.click({ timeout: 15_000 });
      approvalClicked = true;
    }
    const resultShown = await page.getByTestId('proposal-result').first().waitFor({ state: 'visible', timeout: WAIT.result }).then(() => true, () => false);
    if (!resultShown) skip('t1:apply', approvalClicked ? 'approval clicked but no result card' : 'no approvable preview and no auto-applied result');
    applied = resultShown && await bounded('t1:saved-version', WAIT.save, async () => (await readDesign()).version > baseline.version);
    saved = await readDesign();
    observe('t1_apply', { approvalClicked, applied, savedVersion: saved.version, saves: [...saves] });
    if (applied) {
      await evidence('t1-3-applied', result.observations.t1_apply);

      // =============================================================== Step 3: server proposal scene == editor preview == saved scene (DB), then a fresh page load
      moved = responseScene ? changedIds(baseline.scene, responseScene) : [];
      const db = dbScene();
      const agree = {
        movedIds: moved,
        responseVsSaved: moved.filter((id) => !poseEq(item(responseScene!, id), item(saved.scene, id))),
        responseVsDb: moved.filter((id) => !poseEq(item(responseScene!, id), item(db, id))),
        previewVsResponse: previewSnapshot ? moved.filter((id) => !poseEq(item(previewSnapshot!, id), item(responseScene!, id))) : 'preview not captured (auto-applied without a preview)',
        apiVsDb: sceneEq(db, saved.scene),
        clientVsSaved: (await storeScene(page)).items.filter((i) => !poseEq(i, item(saved.scene, i.id))).map((i) => i.id),
      };
      check('t1_agreement_response_preview_saved_db', moved.length > 0 && agree.responseVsSaved.length === 0 && agree.responseVsDb.length === 0 && agree.apiVsDb && agree.clientVsSaved.length === 0
        && (Array.isArray(agree.previewVsResponse) ? agree.previewVsResponse.length === 0 : true), agree);
      await evidence('t1-4-agreement', { agree, poses: Object.fromEntries(moved.map((id) => [id, { baseline: poseOf(baseline.scene, id), response: poseOf(responseScene!, id), saved: poseOf(saved.scene, id) }])) });
      // A fresh page load of the editor (a second tab, so the first tab keeps its undo history): the loaded scene must equal the saved scene.
      const fresh = await context.newPage();
      wire(fresh);
      await fresh.goto(`/editor/${designId}`);
      await expect(fresh.getByTestId('editor')).toBeVisible();
      const reloaded = await bounded('t1:fresh-load', WAIT.reload, async () => (await storeScene(fresh)).items.length === saved.scene.items.length);
      const freshScene = await storeScene(fresh);
      const freshDiff = freshScene.items.filter((i) => !poseEq(i, item(saved.scene, i.id))).map((i) => i.id);
      check('t1_fresh_load_equals_saved', reloaded && freshDiff.length === 0 && moved.every((id) => poseEq(item(freshScene, id), item(responseScene!, id))), { reloaded, freshDiff });
      await evidence('t1-5-fresh-load', { freshDiff, itemCount: freshScene.items.length }, fresh);
      await fresh.close();

      // =============================================================== Step 4: server acceptance receipt
      await bounded('t1:accept-call', WAIT.accept, () => accepts.length >= 1);
      const receipt = psql(`select metadata::text from interaction_events where user_id='${userId}' and type='AI_ACCEPT' order by created_at desc limit 5;`).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, any>);
      observe('t1_receipt', { acceptStatuses: [...accepts], acceptBody: { approvedPartial: acceptBodies[0]?.approvedPartial ?? null, savedVersion: acceptBodies[0]?.savedVersion ?? null }, interactionEvents: receipt.map((r) => ({ approvedPartial: r.approvedPartial, savedVersion: r.savedVersion })) });
      check('t1_accept_receipt', accepts.length === 1 && accepts[0]! >= 200 && accepts[0]! < 300 && receipt.length === 1 && receipt[0]!.savedVersion === saved.version
        && (receipt[0]!.approvedPartial ?? false) === (acceptBodies[0]?.approvedPartial ?? false) && acceptBodies[0]?.savedVersion === saved.version, { accepts, receipt: receipt.map((r) => ({ approvedPartial: r.approvedPartial, savedVersion: r.savedVersion })), savedVersion: saved.version, outcome: plan1?.outcome, requiresApproval: plan1?.requiresApproval });
      await evidence('t1-6-receipt', result.observations.t1_receipt);

      // =============================================================== Step 5: protected furniture is pose-exact (kept item and every other item)
      const allowed = new Set([TABLE, TV_UNIT, TV]);
      const unexpectedMoves = moved.filter((id) => !allowed.has(id));
      const protectedDiff = baseline.scene.items.filter((i) => !moved.includes(i.id) && !sameItem(i, item(saved.scene, i.id))).map((i) => i.id);
      check('t1_protected_pose_exact', item(saved.scene, SOFA) !== undefined && sameItem(item(baseline.scene, SOFA), item(saved.scene, SOFA)) && protectedDiff.length === 0 && unexpectedMoves.length === 0 && saved.scene.items.length === baseline.scene.items.length,
        { sofa: { baseline: poseOf(baseline.scene, SOFA), saved: poseOf(saved.scene, SOFA) }, protectedDiff, unexpectedMoves, itemCount: saved.scene.items.length });
      observe('t1_displacements', Object.fromEntries([TABLE, TV_UNIT, TV].map((id) => [id, { dx: +((item(saved.scene, id)?.position.x ?? 0) - (item(baseline.scene, id)?.position.x ?? 0)).toFixed(4), dz: +((item(saved.scene, id)?.position.z ?? 0) - (item(baseline.scene, id)?.position.z ?? 0)).toFixed(4) }])));
      await evidence('t1-7-protected', { moved, protectedDiff, unexpectedMoves, displacements: result.observations.t1_displacements });
    } else {
      skip('step3-5', 'turn 1 card was not applied (see t1_propose / t1_apply)');
    }
  }

  // =================================================================== Step 7: turn 2, a follow-up that refers to the operation just applied (second and last paid turn)
  let turn2Applied = false;
  let postTurn1: Draft;
  if (applied) {
    const l2 = totals(readLedger()); const rows2 = proxyRows().length; const cards2 = await planCards.count(); const streams2 = chatStreams.length;
    const chat2 = await sendTurn(T2_TEXT);
    const turn2 = delta(l2, rows2);
    expect(chat2, 'turn 2 chat HTTP').toBeLessThan(500);
    await bounded('t2:card', WAIT.card, async () => (await planCards.count()) > cards2);
    await bounded('t2:stream-captured', 5_000, () => chatStreams.length > streams2);
    const dbRows2 = summariseRows(dbConversation());
    const secondUser = dbRows2.map((r, i) => ({ r, i })).filter(({ r }) => r.role === 'user' && r.blocks.some((b: any) => b.type === 'text')).at(-1)?.i ?? -1;
    const afterSecondUser = secondUser >= 0 ? dbRows2.slice(secondUser + 1) : [];
    const lastAppliedInTools = afterSecondUser.flatMap((r) => r.blocks).filter((b: any) => b.type === 'tool_result' && b.hasLastApplied).length;
    const sentInteraction = chatBodies.at(-1)?.interaction as Record<string, any> | undefined;
    const t2 = streamSummary(chatStreams[streams2]);
    observe('t2', { chatStatus: chat2, cardArrived: (await planCards.count()) > cards2, stream: t2, ledgerDelta: { ...turn2, actualUsd: usd(turn2.actualMicroUsd), unaccountedUsd: usd(turn2.unaccountedMicroUsd) },
      browserSentInteraction: { present: Boolean(sentInteraction), lastAppliedPresent: Boolean(sentInteraction?.lastApplied), lastAppliedTargets: (sentInteraction?.lastApplied?.target ?? []).map((t: any) => t.itemId) },
      toolResultsWithLastApplied: lastAppliedInTools,
      providerRequestContext: lastAppliedInTools > 0
        ? 'verified indirectly: the API-built get_my_design tool_result carrying interaction.lastApplied was persisted in this turn (it is the input of the next provider round); the proxy does not log request bodies'
        : 'not verified: no persisted tool_result with lastApplied in turn 2 (the model may not have called get_my_design); the provider request body is not logged by design' });
    await evidence('t2-1-card', result.observations.t2);
    if (!result.observations.t2.cardArrived) {
      skip('t2:apply', `turn 2 produced no plan card (tools: ${t2?.tools.join(',') ?? 'none'}); recorded, not retried`);
    } else {
      const versionBefore2 = (await readDesign()).version;
      const prop2 = await reachProposal('t2');
      observe('t2_propose', planSummary(prop2));
      await evidence('t2-2-propose', result.observations.t2_propose);
      const approve2 = page.getByTestId('proposal-approve');
      const reject2 = page.getByTestId('proposal-reject');
      if (await approve2.isVisible().catch(() => false)) {
        // A partial / approval-gated turn-2 card is REJECTED: it must leave the scene untouched and send no second accept.
        await reject2.click({ timeout: 15_000 });
        await expect(page.getByTestId('proposal-preview')).toHaveCount(0, { timeout: 15_000 });
        const afterReject = await readDesign();
        check('t2_reject_keeps_scene', afterReject.version === versionBefore2 && sceneEq(afterReject.scene, saved.scene) && accepts.length === 1, { version: afterReject.version, accepts: accepts.length });
        await evidence('t2-3-rejected', { version: afterReject.version });
      } else if (await page.getByTestId('proposal-result').count() > 1) {
        turn2Applied = true;
        await bounded('t2:saved-version', WAIT.save, async () => (await readDesign()).version > versionBefore2);
        const after2 = await readDesign();
        const resp2 = prop2?.body?.scene as SceneDocument | undefined;
        const moved2 = resp2 ? changedIds(saved.scene, resp2) : [];
        check('t2_applied_saved_equals_response', Boolean(resp2) && moved2.every((id) => poseEq(item(after2.scene, id), item(resp2!, id))) && after2.scene.items.filter((i) => !moved2.includes(i.id)).every((i) => sameItem(i, item(saved.scene, i.id))), { moved2, version: after2.version });
        observe('t2_apply', { moved2, version: after2.version, tablePose: poseOf(after2.scene, TABLE), tablePoseAfterTurn1: poseOf(saved.scene, TABLE), baselineTablePose: poseOf(baseline.scene, TABLE) });
        await evidence('t2-3-applied', result.observations.t2_apply);
        postTurn1 = saved;
        // The first tab's undo history stays intact: undo the turn-2 step first (atomic), it must restore the post-turn-1 scene exactly.
        await page.getByTestId('proposal-result').last().getByRole('button', { name: /Geri al|Undo/ }).click({ timeout: 15_000 });
        await bounded('t2:undo-saved', WAIT.save, async () => (await readDesign()).version > after2.version);
        const undone2 = await readDesign();
        check('t2_undo_restores_post_turn1_scene', sceneEq(undone2.scene, postTurn1.scene), { version: undone2.version });
        await evidence('t2-4-undone', { version: undone2.version });
        saved = undone2;
      } else {
        skip('t2:apply', 'turn 2 proposal ended neither approvable nor applied (see t2_propose)');
      }
    }
  } else {
    skip('step7', 'turn 2 not sent: turn 1 produced no applied operation to refer to');
  }

  // =================================================================== Step 6: ONE atomic undo of turn 1 restores the baseline exactly
  if (applied) {
    const versionBeforeUndo = (await readDesign()).version;
    await page.getByTestId('proposal-result').first().getByRole('button', { name: /Geri al|Undo/ }).click({ timeout: 15_000 });
    await bounded('t1:undo-saved', WAIT.save, async () => (await readDesign()).version > versionBeforeUndo);
    const undone = await readDesign();
    const exact = sceneEq(undone.scene, baseline.scene);
    check('t1_one_undo_restores_baseline_exactly', exact && undone.version > versionBeforeUndo, { exact, version: undone.version, differing: baseline.scene.items.filter((i) => !sameItem(i, item(undone.scene, i.id))).map((i) => i.id) });
    await evidence('t1-8-undone', { version: undone.version, exact });
    // A reload after the undo: the loaded editor equals the persisted (baseline) scene.
    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible();
    await bounded('undo:reload', WAIT.reload, async () => (await storeScene(page)).items.length === baseline.scene.items.length);
    const afterReload = await storeScene(page);
    check('undo_reload_equals_baseline', afterReload.items.every((i) => sameItem(i, item(baseline.scene, i.id))) && afterReload.items.length === baseline.scene.items.length, { items: afterReload.items.length });
    await evidence('t1-9-reload-after-undo', { items: afterReload.items.length });
  } else {
    skip('step6', 'nothing applied, nothing to undo');
  }

  // =================================================================== whole-run accounting
  const end = readLedger();
  const allRows = proxyRows();
  observe('accounting', {
    ledgerAtStart: ledgerStart, ledgerAtEnd: totals(end), http: end.http - ledgerStart.http, actualUsd: usd(end.actualMicroUsd - ledgerStart.actualMicroUsd),
    unaccountedUsdAtEnd: usd(end.unaccountedMicroUsd), unaccountedDeltaUsd: usd(end.unaccountedMicroUsd - ledgerStart.unaccountedMicroUsd),
    browserEntries: end.entries.filter((e) => e.phase === 'browser').length, proxyRequests: allRows.length, refused: allRows.filter((r) => r.refused).length,
    byPath: allRows.reduce<Record<string, number>>((acc, r) => { const k = `${r.path} ${r.status}`; acc[k] = (acc[k] ?? 0) + 1; return acc; }, {}),
    paidTurns: 1 + (applied ? 1 : 0), turn2Applied,
  });
  check('app_responses_ok', saves.every((s) => s >= 200 && s < 300) && proposeResponses.every((r) => r.status >= 200 && r.status < 300) && chatStreams.every((c) => c.status === 200), { saves, accepts, propose: proposeResponses.map((r) => r.status), chat: chatStreams.map((c) => c.status) });
  check('no_request_refused_by_cap', allRows.every((r) => !(r.refused && r.status === 529)), { capRefused: allRows.filter((r) => r.refused && r.status === 529).length, otherRefused: allRows.filter((r) => r.refused && r.status !== 529).length });
  result.finishedAt = new Date().toISOString();
  flush();
});
