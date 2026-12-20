/* eslint-disable @typescript-eslint/no-explicit-any -- HTTP bodies and psql rows are untyped JSON, and the editor stores are reached through a dynamic import inside the page */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import type { SceneDocument } from '@keyif/scene-schema';
import { expect, test } from '@playwright/test';
import type * as EditorStoreModule from '../src/editor/editor.store';

// S3.3 scripted-provider browser gate: the REAL authenticated recovery-to-approval path; ONLY the model provider is scripted
// (apps/web/e2e/support/s33-scripted-provider.mjs, a local Anthropic-compatible server). Real: login, editor, chat route, tool loop,
// propose_rearrange, AI_TOOL_RECOVERY, plan-card issue, /ai/propose, approval, save, /ai/accept, undo, DB. This is NOT live-model evidence.
// Opt-in. Needs: E2E_BASE_URL (localhost), S33_FIXTURE (disposable seed json), S33_PROVIDER_LOG (jsonl), S33_OUT (evidence dir),
// S33_AI_BASE_URL (the API's AI_BASE_URL, must be 127.0.0.1), DATABASE_URL (read-only SELECTs; a local database only).
const fixturePath = process.env.S33_FIXTURE;
const origin = process.env.E2E_BASE_URL;
const outDir = process.env.S33_OUT;
const providerLog = process.env.S33_PROVIDER_LOG;
const aiBase = process.env.S33_AI_BASE_URL;
const dbUrl = process.env.DATABASE_URL;

type Fixture = { userId: string; email: string; password: string; designId: string; scene: SceneDocument };
type Draft = { version: number; scene: SceneDocument };
type Item = SceneDocument['items'][number];
type ProviderEntry = { seq: number; path: string; status?: number; turn: string | null; round: number; retryHint?: boolean; unexpected?: string;
  toolResults?: Array<{ isError: boolean; error: string | null }>; stream?: boolean; model?: string };

test.use({
  channel: 'chrome',
  launchOptions: { args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  viewport: { width: 1440, height: 960 },
  reducedMotion: 'reduce',
});

const TV_UNIT = 'ai-c4b2ce1e5b-p1';
const TABLE = 'ai-c4b2ce1e5b-p3';
const TV = 'ai-c4b2ce1e5b-p2';
const T1_TEXT = 'Sehpayı 30 cm kuzeye al ve TV ünitesini de 30 cm kuzeye al.';
const T2_TEXT = 'Sehpayı 30 cm doğuya al ve TV ünitesini sehpadan 12 m uzağa koy.';

test('S3.3 recovery -> corrected card -> approval -> accept -> undo -> reject (scripted provider only)', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop' || !fixturePath || !origin || !outDir || !providerLog || !aiBase || !dbUrl, 'Opt-in desktop run: see the header of this file');
  test.setTimeout(300_000);
  page.setDefaultTimeout(30_000);
  expect(new URL(origin!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  // No real provider is ever contacted: the API's provider base URL is the local scripted server, and the key is a dummy.
  expect(new URL(aiBase!).hostname, 'AI_BASE_URL must be the local scripted provider').toBe('127.0.0.1');
  const db = new URL(dbUrl!); db.search = '';
  expect(['localhost', '127.0.0.1']).toContain(db.hostname);
  mkdirSync(outDir!, { recursive: true });
  const fx = JSON.parse(readFileSync(fixturePath!, 'utf8')) as Fixture;
  const { email, password, designId, scene, userId } = fx;
  const designPath = `/api/v1/designs/${designId}`;
  const resultPath = `${outDir}/result.json`;
  const result: Record<string, any> = { kind: 'scripted-provider (no live model)', startedAt: new Date().toISOString(), checks: {} };
  const flush = () => writeFileSync(resultPath, JSON.stringify(result, null, 1));
  const check = (name: string, pass: boolean, evidence: unknown) => { result.checks[name] = { pass, evidence }; flush(); expect(pass, `${name}: ${JSON.stringify(evidence)}`).toBe(true); };

  const psql = (sql: string) => {
    const r = spawnSync('psql', [db.toString(), '-X', '-At', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('db read failed');
    return r.stdout.trim();
  };
  const provider = (): ProviderEntry[] => readFileSync(providerLog!, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as ProviderEntry);
  const providerBody = (seq: number, kind: 'messages' | 'count_tokens') => {
    const dir = `${providerLog!.replace(/[^/]+$/, '')}provider-bodies`;
    const file = readdirSync(dir).find((name) => name.startsWith(String(seq).padStart(3, '0') + '-') && name.endsWith(`${kind}.json`));
    return file ? JSON.parse(readFileSync(`${dir}/${file}`, 'utf8')) as Record<string, any> : undefined;
  };
  expect(provider().length, 'fresh scripted provider log').toBe(0);

  const proposeBodies: Array<Record<string, any>> = [];
  const proposeResponses: Array<{ status: number; body: any }> = [];
  const acceptBodies: Array<Record<string, any>> = [];
  const accepts: number[] = [];
  const saves: number[] = [];
  const chatStreams: Array<{ status: number; events: Array<{ event: string; data: any }> }> = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'POST') return;
    if (path === `${designPath}/ai/propose`) proposeBodies.push(request.postDataJSON() as Record<string, any>);
    if (path === `${designPath}/ai/accept`) acceptBodies.push(request.postDataJSON() as Record<string, any>);
  });
  page.on('response', (response) => {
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
  const clientScene = () => page.evaluate(async () => {
    const editorModule = '/src/editor/editor.store.ts';
    const { useEditorStore } = await import(/* @vite-ignore */ editorModule) as typeof EditorStoreModule;
    return useEditorStore.getState().scene;
  });
  const item = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!;
  const poseEq = (a: Item, b: Item) => ['x', 'y', 'z'].every((k) => Math.abs((a.position as any)[k] - (b.position as any)[k]) < 1e-6) && Math.abs(a.rotationY - b.rotationY) < 1e-6;
  const changedIds = (from: SceneDocument, to: SceneDocument) => to.items.filter((i) => JSON.stringify(i) !== JSON.stringify(item(from, i.id))).map((i) => i.id);
  const shot = (name: string) => page.screenshot({ path: `${outDir}/${name}.png` });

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
  const planCards = page.getByTestId('plan-card');
  const sendTurn = async (text: string) => {
    const done = page.waitForResponse((r) => r.request().method() === 'POST' && /\/chat\/conversations\/[^/]+\/messages$/.test(new URL(r.url()).pathname), { timeout: 60_000 });
    await input.fill(text);
    await input.press('Enter');
    const response = await done;
    await response.finished();
    return response.status();
  };

  // ------------------------------------------------------------------ Turn 1: tool error -> ONE retry -> corrected card
  const cardsBefore = await planCards.count();
  const chat1 = await sendTurn(T1_TEXT);
  check('chat1_http_200', chat1 === 200, chat1);
  await expect(planCards).toHaveCount(cardsBefore + 1, { timeout: 30_000 });
  await expect.poll(() => chatStreams.length, { timeout: 10_000 }).toBe(1);
  await shot('t1-1-card');

  const t1 = provider().filter((e) => e.turn === 'T1');
  const t1Msg = t1.filter((e) => e.path === '/v1/messages');
  const t1Count = t1.filter((e) => e.path === '/v1/messages/count_tokens');
  const r1Results = t1Msg.find((e) => e.round === 1)?.toolResults ?? [];
  const r1Body = t1Msg.find((e) => e.round === 1) ? providerBody(t1Msg.find((e) => e.round === 1)!.seq, 'messages') : undefined;
  const lastResultOfR1 = (r1Body?.messages?.at(-1)?.content ?? []).find((b: any) => b.type === 'tool_result');
  check('t1_initial_tool_error_in_round2_request', r1Results.length === 1 && r1Results[0]!.isError && r1Results[0]!.error === 'ACTIONS_EXCLUSIVE' && lastResultOfR1?.is_error === true && JSON.stringify(lastResultOfR1).includes('ACTIONS_EXCLUSIVE'),
    { toolResults: r1Results, rawIsError: lastResultOfR1?.is_error });
  check('t1_exactly_one_planner_retry_request_count', t1Msg.length === 3 && t1Count.length === 3 && t1Msg.map((e) => e.round).join() === '0,1,2' && t1Msg.map((e) => e.retryHint).join() === 'false,true,false' && t1.every((e) => e.status === 200),
    { messages: t1Msg.map((e) => ({ seq: e.seq, round: e.round, retryHintSystemBlock: e.retryHint })), countTokens: t1Count.length });
  const toolEvents = chatStreams[0]!.events.filter((e) => e.event === 'tool').map((e) => `${e.data.name}:${e.data.status}`);
  check('t1_stream_tool_events_error_then_done', toolEvents.join() === 'propose_rearrange:started,propose_rearrange:error,propose_rearrange:started,propose_rearrange:done', toolEvents);
  const placements = chatStreams[0]!.events.filter((e) => e.event === 'placement');
  const issued = placements[0]?.data;
  const source = issued?.planProposal?.source;
  const stored = psql(`select id, content::text from ai_chat_messages where conversation_id in (select id from ai_conversations where user_id='${userId}') and role='assistant' and content::text like '%renoda_plan_card%' order by created_at desc limit 5;`);
  const storedRows = stored.split('\n').filter(Boolean);
  const storedCard = storedRows.map((line) => ({ id: line.split('|')[0]!, content: line.slice(line.indexOf('|') + 1) })).find((row) => row.id === source?.assistantMessageId);
  const storedBlock = storedCard ? (JSON.parse(storedCard.content) as any[]).find((b) => b.type === 'renoda_plan_card') : undefined;
  check('t1_corrected_card_server_issued_with_parent_attempt', placements.length === 1 && Boolean(source?.assistantMessageId) && Boolean(source?.attemptId) && Boolean(source?.parentAttemptId) && source.parentAttemptId !== source.attemptId
      && storedBlock?.parentAttemptId === source.parentAttemptId && storedBlock?.attempt?.attemptId === source.attemptId && issued.planProposal.actions.length === 2,
    { assistantMessageId: source?.assistantMessageId, attemptId: source?.attemptId, parentAttemptId: source?.parentAttemptId, storedParent: storedBlock?.parentAttemptId, actions: issued?.planProposal?.actions?.length });

  // ------------------------------------------------------------------ real /ai/propose: corrected cards are approval-gated
  const proposesBefore = proposeResponses.length;
  await planCards.last().getByRole('button').first().click();
  await expect(page.getByTestId('proposal-preview').or(page.getByTestId('proposal-failed')).or(page.getByTestId('proposal-result')).first()).toBeVisible({ timeout: 40_000 });
  await expect.poll(() => proposeResponses.length, { timeout: 15_000 }).toBe(proposesBefore + 1);
  const proposal = proposeResponses.at(-1)!;
  const plan1 = proposal.body?.plan;
  await shot('t1-2-preview');
  check('t1_propose_real_execution_requires_approval', proposal.status >= 200 && proposal.status < 300 && plan1?.outcome === 'satisfied' && plan1?.requiresApproval === true && plan1?.applicable === false && plan1?.corrected === true
      && proposeBodies.at(-1)?.plan?.source?.parentAttemptId === source.parentAttemptId,
    { status: proposal.status, outcome: plan1?.outcome, applicable: plan1?.applicable, requiresApproval: plan1?.requiresApproval, corrected: plan1?.corrected, replanned: plan1?.replanned, sentParent: proposeBodies.at(-1)?.plan?.source?.parentAttemptId });
  await expect(page.getByTestId('proposal-preview')).toBeVisible();
  await expect(page.getByTestId('proposal-approve')).toBeVisible();
  const afterPreview = await readDesign();
  check('t1_preview_does_not_save', afterPreview.version === baseline.version && JSON.stringify(afterPreview.scene) === JSON.stringify(baseline.scene) && accepts.length === 0 && saves.length === 0, { version: afterPreview.version, accepts: [...accepts], saves: [...saves] });

  // ------------------------------------------------------------------ explicit approval -> exact persisted scene
  const responseScene = proposal.body.scene as SceneDocument;
  await page.getByTestId('proposal-approve').click({ timeout: 15_000 });
  await expect(page.getByTestId('proposal-result')).toBeVisible({ timeout: 40_000 });
  await expect.poll(async () => (await readDesign()).version, { timeout: 25_000 }).toBe(baseline.version + 1);
  const saved = await readDesign();
  const changed = changedIds(baseline.scene, responseScene);
  const problems: string[] = [];
  for (const it of saved.scene.items) {
    if (changed.includes(it.id)) { if (!poseEq(it, item(responseScene, it.id))) problems.push(`saved != response: ${it.id}`); }
    else if (JSON.stringify(it) !== JSON.stringify(item(baseline.scene, it.id))) problems.push(`unrelated item changed: ${it.id}`);
  }
  if (saved.scene.items.length !== baseline.scene.items.length) problems.push('item count changed');
  const dz = (id: string) => +(item(saved.scene, id).position.z - item(baseline.scene, id).position.z).toFixed(4);
  const near = (v: number, t: number) => Math.abs(v - t) < 0.01;
  await shot('t1-3-applied');
  check('t1_persisted_scene_equals_response_scene_others_unchanged', problems.length === 0 && changed.length >= 2 && near(dz(TABLE), -0.3) && near(dz(TV_UNIT), -0.3) && near(dz(TV), -0.3),
    { changed, problems, dzTable: dz(TABLE), dzTvUnit: dz(TV_UNIT), dzTv: dz(TV), version: saved.version });
  check('t1_client_equals_saved', (await clientScene()).items.every((i) => poseEq(i, item(saved.scene, i.id))), 'editor store == saved scene');

  // ------------------------------------------------------------------ server acceptance receipt
  await expect.poll(() => accepts.length, { timeout: 25_000 }).toBe(1);
  const receipt = psql(`select metadata::text from interaction_events where user_id='${userId}' and type='AI_ACCEPT' order by created_at desc limit 5;`).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, any>);
  check('t1_accept_receipt_approvedPartial_and_savedVersion', accepts[0]! >= 200 && accepts[0]! < 300 && receipt.length === 1 && receipt[0]!.approvedPartial === true && receipt[0]!.savedVersion === saved.version && acceptBodies[0]?.approvedPartial === true && acceptBodies[0]?.savedVersion === saved.version,
    { acceptStatus: accepts[0], acceptBody: { approvedPartial: acceptBodies[0]?.approvedPartial, savedVersion: acceptBodies[0]?.savedVersion }, interactionEvent: receipt });

  // ------------------------------------------------------------------ Turn 2 (while turn 1 is applied): interaction context + partial plan + explicit Reject
  const cards2 = await planCards.count();
  const chat2 = await sendTurn(T2_TEXT);
  check('chat2_http_200', chat2 === 200, chat2);
  await expect(planCards).toHaveCount(cards2 + 1, { timeout: 30_000 });
  const t2 = provider().filter((e) => e.turn === 'T2');
  const t2Msg = t2.filter((e) => e.path === '/v1/messages');
  const t2Round1 = t2Msg.find((e) => e.round === 1);
  const t2Body = t2Round1 ? providerBody(t2Round1.seq, 'messages') : undefined;
  const designToolResult = JSON.stringify((t2Body?.messages ?? []).flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((b: any) => b.type === 'tool_result').at(-1) ?? {});
  const t2UserBody = JSON.stringify(t2Body?.messages ?? []);
  check('t2_next_provider_request_reflects_last_applied_interaction', t2Msg.length === 3 && t2Msg.every((e) => e.status === 200) && designToolResult.includes('lastApplied') && designToolResult.includes(TABLE) && t2UserBody.includes(TV_UNIT),
    { providerRequests: t2Msg.map((e) => e.round), lastAppliedInRequest: designToolResult.includes('lastApplied'), mentionsTable: designToolResult.includes(TABLE), excerpt: designToolResult.slice(designToolResult.indexOf('lastApplied') - 20, designToolResult.indexOf('lastApplied') + 380) });
  const proposes2 = proposeResponses.length;
  await planCards.last().getByRole('button').first().click();
  await expect(page.getByTestId('proposal-preview')).toBeVisible({ timeout: 40_000 });
  await expect.poll(() => proposeResponses.length, { timeout: 15_000 }).toBe(proposes2 + 1);
  const plan2 = proposeResponses.at(-1)!.body?.plan;
  await shot('t2-1-preview');
  check('t2_plan_partial_needs_approval', plan2?.outcome === 'partial' && plan2?.requiresApproval === true, { outcome: plan2?.outcome, requiresApproval: plan2?.requiresApproval });
  await page.getByTestId('proposal-reject').click({ timeout: 15_000 });
  await expect(page.getByTestId('proposal-preview')).toHaveCount(0, { timeout: 15_000 });
  const afterReject = await readDesign();
  check('t2_reject_keeps_scene_no_accept', afterReject.version === saved.version && JSON.stringify(afterReject.scene) === JSON.stringify(saved.scene) && accepts.length === 1
      && (await clientScene()).items.every((i) => poseEq(i, item(saved.scene, i.id))), { version: afterReject.version, accepts: accepts.length });
  await shot('t2-2-rejected');

  // ------------------------------------------------------------------ atomic undo of turn 1: ONE undo restores every pose, saved
  await page.getByTestId('proposal-result').last().getByRole('button', { name: /Geri al|Undo/ }).click({ timeout: 15_000 });
  await expect.poll(async () => (await readDesign()).version, { timeout: 25_000 }).toBe(saved.version + 1);
  const undone = await readDesign();
  await shot('t1-4-undone');
  check('t1_one_undo_restores_exact_poses_saved', JSON.stringify(undone.scene) === JSON.stringify(baseline.scene) && undone.version === baseline.version + 2, { version: undone.version, exact: JSON.stringify(undone.scene) === JSON.stringify(baseline.scene) });

  // ------------------------------------------------------------------ whole-run provider accounting: nothing unexpected, nothing real
  const all = provider();
  const bad = all.filter((e) => e.status !== 200 || e.unexpected);
  check('provider_log_no_unexpected_requests', bad.length === 0 && all.length === 12 && all.filter((e) => e.path === '/v1/messages').length === 6, { total: all.length, bad, messages: all.filter((e) => e.path === '/v1/messages').length, models: [...new Set(all.map((e) => e.model))] });
  check('app_responses_ok', saves.every((s) => s >= 200 && s < 300) && proposeResponses.every((r) => r.status >= 200 && r.status < 300) && chatStreams.every((c) => c.status === 200), { saves, accepts, propose: proposeResponses.map((r) => r.status), chat: chatStreams.map((c) => c.status) });
  result.finishedAt = new Date().toISOString();
  flush();
});
