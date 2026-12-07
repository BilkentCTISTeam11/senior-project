# Renoda S5.1 — Real Product Experience and Unified Design Assistant

**Development verdict for S5.2 — CONDITIONAL GO. Production — NO-GO.** The local editor loaded real catalogue geometry and textured meshes. Authenticated chat produced verified, switchable furniture-placement alternatives from the existing solver. The selected scene was persisted exactly and undone through the existing server transaction. The language-model responses were scripted through a loopback provider. This establishes the development integration and leaves live language coverage, performance under load and general design quality open.

## Rendering

The editor requested six unique public GLBs at `https://assets.renoda.app/products/…/assets/…mobile.glb`. Chromium reported HTTP 200 and `Network.loadingFailed.corsErrorStatus.corsError = MissingAllowOriginHeader` on all six. A separate CDN GET with the local editor origin produced `Vary: Origin`, `Content-Type: model/gltf-binary` and no `Access-Control-Allow-Origin`. Its body was 1,523,836 bytes with a GLB signature. The URL and asset were present. The browser could not expose the cross-origin response to the loader. The editor showed fallback geometry.

The fix is an opt-in Vite route for unsigned public catalogue objects at the existing configured `ASSET_PUBLIC_URL=https://assets.renoda.app`. The editor uses a same-origin URL only in development with `VITE_LOCAL_CATALOGUE_ASSETS=on`. The route uses a fixed HTTPS host, a narrow product asset path allowlist, GET/HEAD, loopback access, credential stripping and no redirect following. No CDN, browser security or production configuration was changed. It is a relay for public assets and requires network access to that CDN. Signed URLs and unknown origins remain outside the route.

| Chromium editor observation | Before | After |
| --- | ---: | ---: |
| Distinct GLB requests | 6 | 6 |
| Missing-origin CORS rejections | 6 | 0 |
| Readable GLB bodies with meshes | 0 | 6 |
| Furniture instances using catalogue meshes | 0 | 7 |
| Instances with a loaded texture map on a mesh | 0 | 7 |

The seven after-render item roots agreed with the authenticated saved scene at test time (version 4) within 1 mm in position and the yaw assertion passed. The seven instances used six GLBs because two floor lamps share one asset. Example measured native mesh sizes in width × height × depth were 2.100 × 0.900 × 0.969 m for the sofa and 1.000 × 0.419 × 0.549 m for the coffee table. These are rendered bounds, not a catalogue-wide scale audit. The browser test compared with the saved scene rather than a historical seed copy that preceded a 1 cm edit to the armchair. A separate controlled 404 showed the named armchair as “Model unavailable. Showing placeholder.” It left the real scene and its other assets in use. The sofa mobile GLB also matched the SHA-256 of a direct HTTPS download of the same public object. The app was verified in Chromium. Safari and catalogue-wide texture checks remain open.

Source entry points are `localCatalogueAssetPath` in `apps/web/src/lib/localCatalogueAssets.ts`, the Vite development proxy in `apps/web/vite.config.ts`, `PlacedItemMesh.tsx` and `catalogueModelDiagnostics.tsx` under `apps/web/src/editor/three/`. Actual browser evidence is produced by `apps/web/e2e/s51-rendering.spec.ts`.

## Unified development chat flow

1. Specific furniture requests continue through the existing targeted `propose_rearrange` path. Coordinated requests use its existing sealed action plans. A separate, structured `request_layout_alternatives` tool is available only when the server development feature is on and the user has an authenticated editor design context.
2. For a general furniture-placement request the tool proposes scope and source quotations. The server checks coverage against the stored latest user text, reuses existing intent and target resolution to veto conflicting or unsupported claims, and binds the source user message, protected objects, owner, design, revision and baseline digest to the persisted assistant card. It exposes this card only after terminal message persistence. A targeted claim, unresolved keep reference, unsupported clause or missing text coverage can lead to clarification with no proposal. When a whole-room card is shown, it displays the original request, protected items and actual furniture-only scope. The user explicitly confirms this scope before generation. A model tool call grants no movement or save authority.
3. `LayoutAlternativesService.create` loads the server-owned card and source, checks design ownership and revision, re-resolves references, and generates using the existing S4.5 pipeline in its solver worker. The chat proposal uses the card's ID. A repeated request can reopen the same review and cannot create a second independently applicable set from that card. A mismatched preference choice for an existing review is rejected. Candidates are server materialized and capped at three. The comparison reference is never applicable.
4. The chat mounts the existing `DesignAlternativesPanel` with an isolated request identity. It can preview each exact candidate, show the current scene, and reject. Previews use the editor's transient preview state. Approve applies exactly one candidate through the existing proposal endpoint, SHA-256 identity/digest checks, accept-time verification and the compare-and-swap save transaction. The editor adopts the returned server scene and revision. Undo uses the existing receipt-bound server transaction. An ordinary later edit can make the review or undo stale. Account and design changes clear owned previews.

The reuse point is `apps/api/src/ai/layout-alternatives/layout-alternatives.service.ts` (`prepareChatRequest`, `chatAuthorization`, `create`, `approve`, `undo`). `apps/api/src/ai/chat/layout-alternatives-request.ts` owns the tool schema and quote/target binding. `apps/web/src/assistant/Assistant.tsx` handles the chat event, and `apps/web/src/editor/alternatives/alternatives.store.ts` manages the single editor review. The existing standalone development panel is retained for diagnostic use.

A request can explicitly confirm a symmetry or intentional-asymmetry preference. This is a request-scoped, sourced `DesignPreferenceProfile` value. An unchecked preference leaves the comparison neutral. The UI shows an actual preference-based recommendation only when the returned comparison says it changed the result. Conversation, TV, work and openness/compactness are not wired as independent weighting controls in S5.1. A generic room request can generate ordinary alternatives. Unsupported directives require clarification when detected. Exact source quotation and deterministic checks are not independent natural-language verification of every paraphrase. No additional semantic-verifier call was added. Catalogue style, materials and colours are not inferred or presented as matched.

### Safety and measured explanations

The generation, policy and authoritative verification code in `packages/scene-engine` did not change. S4.5's four unresolved hard disagreement cases and five advisory over-strict cases remain fail-closed. The frozen policy adjudication kept its prior recorded result of UNSAFE-ACCEPT 0/198. It was not rerun for this UI and source-binding change. A1 still requires the configured 0.60 m continuous routes from the default door/opening sources to seats and beds where applicable. That conservative policy can decline a layout the owner might still find usable. S5.1 makes no accessibility, building-code or safety-certification claim.

The general living fixture returned three verified alternatives with no measured gain. The protected-sofa/symmetry request returned one measured improvement and two no-gain options. The measured improvement was `vc2:focal.coneBreach` falling from 0.5 to 0.0. The result was labelled objective improvement. The profile record was present but this run did not establish that the profile changed the winner. The protected sofa retained its exact scene item. The dense fixture returned no satisfactory alternative, zero applicable candidates and no write. Cards show disclosed existing shortcomings and unmeasured information separately from improvements and preference-based suggestions.

## Browser and focused verification

Real Chromium drove the local web editor, authenticated requests, Nest API, persisted chat messages, solver worker and PostgreSQL. Only provider responses were scripted. The main transaction tests used the editor's Plan view to avoid contention with software 3D rendering. The rendering verification used the real editor's 3D canvas.

| Browser scenario | Observed result |
| --- | --- |
| Ordinary targeted movement | Coffee table moved 0.090 m north on a 0.100 m request, within the existing 0.015 m destination tolerance. All other item records were identical. |
| Coordinated movement | Coffee table and TV stand each moved 0.100 m north. All other item records were identical. |
| General design request and scope | Server-owned card appeared. Explicit scope confirmation generated three verified living-room alternatives. |
| Current reference and alternative switching | Editor preview was structurally equal to each of the three server scenes. Saved scene and revision remained exact. Returning to current cleared the preview. |
| Explicit preference and protected furniture | The confirmed balance profile was attached. Every offered candidate preserved the exact sofa scene record. |
| Exact approval, reload and one-step undo | Saved scene equalled the selected candidate. A reloaded editor read the same scene. One undo restored the original scene with exactly one additional revision. |
| Reject and repeat application | Reject left saved scene and revision unchanged. Trying a different candidate from the accepted proposal returned 409 `ALT_NOT_OPEN`. |
| Stale and tampered proposals | A normal edit of the disposable test design advanced the revision. The old proposal returned 409 `ALT_STALE`. A disposable candidate edited without its digest returned 422 `ALT_TAMPERED`. Neither approval wrote. |
| Cross-user, wrong design and forged scope field | Confirmation against another user or another design returned 404. Client-provided protected-item overrides returned 400. |
| None and no measured gain | Dense fixture returned no satisfactory alternative and had no Approve action. The living fixture displayed the no-gain alternatives as such. |
| Flag off | No alternative tool or chat card. The dev API returned 404. Targeted and coordinated movements still executed. |

The fixture tamper affected an isolated disposable proposal only. The 3D 404 was intentionally injected for the failure-label check. The natural CDN and remediated asset loads used the real network. No paid request was made.

Focused results were 193/193 API tests across eight files, including solver-runner, and 151/151 web tests across three files. API build and web app/config type checks passed. Scene-engine focus returned 33 passing and one failing test. The `itemDims.guard` failure listed only the three previously documented, unchanged `design-tools.ts` category reads. Presentation checklist returned 64 pass, two expected failures and two unexpected, pre-existing failures for scenario 9, “sofa has 1.5 m of room in front” and “the sofa moved”. No assertions or guards were weakened. The previously reported solver-runner timing flake remains tracked. The S5.1 focused run passed that spec. Browser results were 3/3 on and 2/2 off with the on-only test skipped. The browser CORS before/after comparison and the separate 404 test each passed.

### Local latency

These timings start at the browser action and include real HTTP. The chat latency ends at the terminal card and uses the scripted provider. The generate timing starts at scope confirmation and ends with the parsed result. Human time between clicks is excluded.

| Run | Chat to card | Confirm to generated and verified alternatives | Engine total |
| --- | ---: | ---: | ---: |
| Living | 309 ms | 6,492 ms | 6,224 ms |
| Protected sofa with requested symmetry | 153 ms | 7,857 ms | 7,756 ms |
| Living security fixtures, two requests | 159–199 ms | 5,939–5,981 ms | 5,824–5,840 ms |
| Dense room | not separately timed | no applicable proposal | 121 ms |

A first living-room browser run under simultaneous 3D software rendering returned HTTP 504 from the solver deadline. The Plan-view repeat returned 200 for all four living requests. This is one observed timeout under concurrent graphics load, not a production load test. Generation and authoritative candidate verification use the shared pool (one worker in this run). Scope/DB work, materialization orchestration, final save checks and editor validation on preview selection still have event-loop work. Pointer movement does not invoke the new generator. S5.2 should measure queue wait separately, isolate synchronous accept-time work and characterize realistic concurrency before increasing traffic.

## Owner runbook

Use the existing local clone with the disposable PostgreSQL database `keyif_ai_rules` and existing catalogue/migration data. The runner refuses a different hostname or database name and does not migrate or reset it. Docker starts the existing development volumes. A database lacking `ai_layout_proposals` or the fixture categories cannot be seeded. The current clone already has both prerequisites.

```bash
cd /Users/utkukaya/renoda/senior-project-ai-design-rules
git branch --show-current
docker compose -f infra/docker-compose.yml up -d postgres valkey s3
docker compose -f infra/docker-compose.yml ps
S51_OUT_DIR=/tmp/renoda-s5-1/owner   ASSET_PUBLIC_URL=https://assets.renoda.app   bash apps/web/e2e/support/s51-run.sh serve
```

The expected branch is `feat/ai-design-rules`. From this existing checkout the runner builds `pnpm --filter @keyif/scene-engine build` and compiles the API via `pnpm exec tsc -p tsconfig.build.json --outDir .s51-dist --incremental false` inside `apps/api`. It uses the existing development database, cache, storage and authentication settings from `.env` (or `apps/api/.env` when present). As shown above, `ASSET_PUBLIC_URL` must match the public catalogue host for the local bridge. The runner sets API port **3053**, Vite port **5253**, provider port **7151**, `NODE_ENV=development`, `AI_CHAT_ENABLED=true`, `AI_TARGETED_EXECUTOR=on`, `AI_TARGETED_MOVE=1`, `AI_ACTION_PLAN_EXECUTOR=on`, `AI_DESIGN_ALTERNATIVES_DEV=on`, `AI_SOLVER_WORKERS=1`, `VITE_DESIGN_ALTERNATIVES_DEV=on` and `VITE_LOCAL_CATALOGUE_ASSETS=on`. Its `AI_BASE_URL` points to loopback and the key is a dummy. It does not use a provider account.

Open `http://localhost:5253/login`. Read the disposable `owner.email` and `owner.password` from `/tmp/renoda-s5-1/owner/fixture-private.json` in your local terminal, then open the printed disposable editor URL after signing in. For example, in a second terminal:

```bash
jq -r '.owner | .email, .password' /tmp/renoda-s5-1/owner/fixture-private.json
jq -r '"http://localhost:5253/editor/" + .designs.living.designId'   /tmp/renoda-s5-1/owner/fixture-private.json
```

Open the AI chat in the editor and send one of these exact prompts. The provider scripts only the prompts listed here. This supports owner UI testing without a provider key or a Playwright run.

- `Move the coffee table 10 cm north.`
- `Move the coffee table 10 cm north and move the TV stand 10 cm north.`
- `Suggest layout alternatives for this room.`
- `Suggest layout alternatives for this room. Keep the sofa where it is. I prefer a symmetric layout.`

For an alternatives request, review the room scope and the protected furniture, opt into the listed balance preference when desired, confirm generation, switch between the current and candidate layouts, then Approve or Reject. Undo from the applied chat card restores the original saved scene. Keep the editor in 3D to inspect models and open the catalogue-model status when diagnosing missing assets. Switch to Camera → Plan for a lighter manual run. Stop the three host processes with **Ctrl-C** in the runner terminal. The runner leaves Docker volumes and unrelated processes intact. Use a new `S51_OUT_DIR` to seed fresh disposable designs after an experiment. Setting `S51_ALTERNATIVES=off` before launch disables the alternatives feature on both sides.

The equivalent focused browser command is `S51_OUT_DIR=/tmp/renoda-s5-1/repro bash apps/web/e2e/support/s51-run.sh test`. The default test project is desktop Chromium. The existing fixtures, provider doubles, logs, screenshots and private storage-state evidence are local.

## Visual review and evidence

The frozen S4.5 review and answer-key paths remain `/tmp/renoda-s4-5/visual-eval/review.html` and `docs/tasks/s45-visual-eval/`. The v2 review uses the same 32 supplied items, frozen left/right scene identities, ordering, camera, lighting and scene dimensions. The S4.5 products have synthetic IDs. V2 maps each of 16 synthetic IDs to a public catalogue asset using the same category, nearest recorded dimensions and a deterministic ID tie-break. It fits the visual proxy to the frozen dimensions and never alters a frozen scene. It is a visual aid for comparing geometry. It supplies no ratings, retailer/style match, professional endorsement or evidence of increased generation ability.

Open `/Users/utkukaya/renoda-captures/s5-1/visual-eval-models-v2/review.html` for the new blinded package. The same folder contains `contact-sheet.html`, `manifest.json`, `catalogue-mapping.json`, `render-report.json`, `validation.json` and `review-smoke.png`. The complete run rendered 124 PNGs at 960 × 640. All 832 furniture appearances loaded geometry and zero fell back. All 124 image hashes and dimensions were checked. The manifest matched the original ordering, scene hashes and left/right assignments. The frozen scene export SHA-256 was `385438390d12e7598ae0531f360b4f47dea71f317d672bd5a1b82997fe914a27`. Chromium opened the review and advanced to the second item with both views loaded. V2 keeps separate browser-local rating storage and exports under a different filename.

Use `docs/tasks/s45-visual-eval/tools/catalogue-proxies.mjs` to assemble model data from the frozen `/tmp/renoda-s4-5/visual-eval/scene-data.json` and the local catalogue. Run `apps/web/e2e/s45-visual-eval-render.ts` against a Vite server with the local asset flag, setting `VISUAL_EVAL_CATALOGUE=s51`, `VISUAL_EVAL_BASE` and a separate `VISUAL_EVAL_OUT`. This run used `VISUAL_EVAL_GPU=metal` and two render pages. Run `docs/tasks/s45-visual-eval/tools/build-review.mjs` with the same catalogue and output settings to assemble the review.

Screenshots and structured evidence are retained at `/Users/utkukaya/renoda-captures/s5-1/` in `before`, `after`, `browser-on` and `browser-off`. Raw run directories are `/tmp/renoda-s5-1/before`, `/tmp/renoda-s5-1/after`, `/tmp/renoda-s5-1/browser-final` and `/tmp/renoda-s5-1/browser-off`. The key files are `before/network.json`, `before/editor.png`, `after/network.json`, `after/editor.png`, `after/controlled-404.json`, `after/controlled-404.png`, `browser-final/living-consent.png`, `living-preview-0.png` through `living-preview-2.png`, `living-transaction.json`, `protected-preference-generated.json`, `protected-preference-rejected.png`, `security.json`, `dense-no-alternatives.png`, `move-1.json`, `move-2.json` and each stack's `playwright.log`. Raw local logs and traces can contain disposable session credentials and are excluded from Git.

## Outstanding work and checkpoint

- **Solver isolation and concurrency.** Bound queue behavior and timings under realistic load. Separate final save validation and remaining event-loop work from interactive UI responsiveness.
- **Authorization and interaction history.** Scope confirmation prevents silent roomwide authorization from this new tool. Existing legacy movement paths and server-side cross-turn preference/interaction handling still need consolidation. The stored current request and resolved keeps do not establish an independent full semantic interpretation. Terms unsupported by the profile or lacking evidence should continue to be disclosed.
- **Approval UI.** Both workflows retain exact approvals. The targeted, coordinated and alternatives controls still expose differing approval friction and recovery states. The legacy diagnostic panel remains.
- **Allowances.** The development alternatives generator remains outside production proposal allowance accounting. The rollout policy is still unresolved.
- **Catalogue and quality evidence.** No persistent profile storage, catalogue appearance enrichment, human ratings, live planner comparison or claim of general improvement. The current A1 rule remains fail-closed while its product trade-off is evaluated. Keep the frozen S4.5 policy gate on any later verifier change.

Branch `feat/ai-design-rules` started at report commit `c678a65cdab311d6873ee5480989133876df0de2`. The reviewed local implementation checkpoint is `061360a9628ca591b001288797b1e74309d3570e`. This report is its documentation-only child. The final tracked worktree is clean. The two pre-existing untracked entries remain `RENODA_S2_2_VERIFICATION_REPORT.md` and `apps/mobile/modules/capabilities/android/.gradle/`. Nothing was pushed.
