# RS-04 — Room-scan cost: in-room dedupe, cross-user model cache, on-demand generation, per-room metrics (PR-3)

GitHub issue #189 (founder approval 2026-11-23). ClickUp: z8tj1j2x6y. Base: `feature/roomscan-chain` (PR-2 #188, on PR-1 #187, both drafts).
Branch `feature/roomscan-dedupe`. Benchmark: Company OS `docs/ROOMSCAN_BENCH.md`.

**Production behaviour does not change.** As in PR-2, nothing in `main` calls SAM 3D. This PR adds pure TypeScript in `apps/worker/src/roomscan/`.
The generator, the preview adapter and the cache store are injected. Nothing is wired: no API route, no table, no migration, no bucket prefix,
no web change. The M9 tool and the editor have to call it in a follow-up (see "Wiring").

## What it adds

| File | What |
|---|---|
| `room-config.ts` | PR-3 switches (below); `ROOMSCAN_GEN_ALIGN=legacy` turns all of PR-3 off and is parsed first |
| `dedupe.ts` | `pairEvidence`, `clusterRoom` (complete linkage), `pickRepresentative`, stable `clusterId` |
| `room-session.ts` | `RoomGenSession`: clusters → cache offer → preview → SAM 3D on the representative (eager or on demand) → per-member copy alignment + QA → metrics |
| `model-cache.ts` | Strict cache entry (geometry only), separate provenance, `contributorRef` (HMAC), `contentKey`, `cacheOffer` (ask only), `contributeModel`, `InMemoryModelCache` with `purgeContributor` / `sweepRetention`, `canonicalModel` / `placeCanonical` |
| `preview.ts` | `PreviewAdapter`; `boxPreview` (default); `sf3dLocalPreview(client?)`, an interface only, with gravity correction; without a client it falls back to the box |
| `room-metrics.ts` | `expectedCalls` (PR-2 baseline per object), `RoomScanMetrics`, `roomMetricsEvent` (counts only, never throws), `SAM3D_USD_PER_CALL = 0.02` |
| `gen-chain.ts` | Only change: `posed()` is exported |

## Decisions

### 1. In-room dedupe (`dedupe.ts`, `room-session.ts`)
- **The composite score is not the gate.** PR-2's bench showed it cannot tell "same product" from "look-alike". A same-size look-alike at cos 0.85 still scores > 0.95, because the matcher's mapped appearance saturates at cos 0.8; there is a test for this. PR-2's `similarity()` is reused for its components, and **each one must pass on its own**:
  - exact category;
  - raw SigLIP cosine ≥ `ROOMSCAN_DEDUPE_MIN_COS` (0.9) in both directions, with embeddings required;
  - box size error ≤ `ROOMSCAN_DEDUPE_MAX_DIM_ERR` (0.08) in both directions;
  - colour ΔE2000 ≤ `ROOMSCAN_DEDUPE_MAX_DE` (10) when both objects have a colour.
- **Complete linkage, greedy, in id order**: an object joins a group only if it matches every member. The result is deterministic, and there is no chaining: A~B and B~C with A!~C never end up in one group.
- **Representative**: the member with the best GEN input (the M9 `view_value` of its best view; ties go to more GEN views, then the id). SAM 3D runs once per cluster, on the representative, through PR-2's `runGenChain`, which is unchanged. With depth that is best-of-4; without, 1 view.
- **Copy**: the representative's **raw** mesh, captured from the generator without changing the chain's contract, is aligned to **each member's own box and measured points** (`alignMeasured`). Each member gets its own measured turn, its own BOX stretch and its own QA residual.
  - **QA fail** (residual > `ROOMSCAN_GEN_QA_MAX_RESIDUAL_M`): the member leaves the cluster and gets its own call (eagerly, or on its own trigger). This is counted (`detachedByQa`). Retries are bounded, because a detached member is a singleton.
  - **No measured points** (e.g. a member without GEN photos; 40/61 real objects had none in LOCAL_GPU §6): legacy placement with the representative's azimuth in its own box, flagged `alignFallback`, as for an own call without masks. Such objects now get a model at all.
  - **The representative fails** (box, or hull): members get `box` with `REPRESENTATIVE_<reason>`. A hull is never copied, because it is the representative's own measured shape.
  - **User split** (`split`): "this one is different". The object gets its own preview and its own call.
- Every object records `clusterId` and `role` (`representative` / `member`).

### 2. Cross-user model cache (`model-cache.ts`), **default OFF** (`ROOMSCAN_MODEL_CACHE=off`) until the CLO review
- **When it stores**: only when a user **approves** a SAM 3D model, and only with `consented: true`.
  - `approve` accepts an own call or a copy whose turn was measured. It never accepts an `alignFallback` copy, a hull, a box or a cached model.
  - The embedding stored is the approving object's own crops.
  - `canonical` is returned only when an entry was created, so the caller never uploads an unreferenced GLB.
- **No automatic confirmation.** Every approval is a new entry. A confirmation comes only from an explicit user choice of a cached candidate. An automatic "same as an existing entry" rule would rest on the composite score, which cannot tell a look-alike, and would keep another account's entry alive past its origin's withdrawal and past retention. Near-duplicate entries can therefore accumulate; merging them is a follow-up that needs explicit evidence.
- **What the shared entry holds** (`cacheEntrySchema`, strict):
  - category;
  - the approving object's measured size;
  - one mean crop embedding and its model key;
  - the dominant colour;
  - the GLB key under `gen-cache/<uuid>.glb` in the **canonical frame** (unit box, +Y up, the box's own front);
  - `createdAt`.
  It holds no room/object/user id, no world or camera matrix and no image. The test rejects each of these keys, and rejects a room asset key `gen/<room>/…`.
- **Provenance is separate** (`contributions(entryId)`): `{ contributor: HMAC-SHA256(server secret, account id), kind: origin|confirmation, at }`. It is never part of an offer.
- **Content key** (`contentKey`) = category : swap-invariant 10 % size bucket : 16-bit sign hash of the embedding. It is a coarse bucket for indexing and logs. **Lookup is by similarity, never by key equality**: two users' photos never hash equal. The test uses a second account with a perturbed embedding and ±3 % size.
- **Ask only**: `cacheOffer` returns at most 5 candidates scoring ≥ `ROOMSCAN_CACHE_MIN_SCORE` (0.85), with appearance evidence and the PR-2 breakdown. "None" means generate. There is **no accept path**: even at score 1.0 the user is asked. The offer is made once per cluster.
  - Eager mode: a cluster with an open offer waits for the answer.
  - On demand: an edit/place before the answer **closes the offer when the call starts**. A choice made during the call, or one that races it while the cached model loads, is refused.
  - Choosing an entry places the canonical model in every member's box (measured turn + QA).
  - A member that fails QA, the representative included, leaves the cluster; the best remaining member becomes the representative.
  - The choosing account adds a confirmation when it consented, and only if the model fit at least one of its objects. The contribution is validated before anything changes.
- **Deletion hooks** (`InMemoryModelCache`; a production store keeps the same contract):
  - `purgeContributor(ref)` runs on consent withdrawal and on account deletion. It removes every contribution of that account. An entry is **deleted unless a different account still stands behind it**: another account's origin, or a confirmation by someone else.
    - An own re-confirmation is ignored (`confirm` returns false).
    - A confirmer who withdraws later removes the entry if nobody else is left.
    - The purge is idempotent and returns counts plus the cache GLB keys to delete. `purgeLog` holds counts only.
  - `sweepRetention(now)`: an entry that no other account confirmed expires after `DEFAULT_UNCONFIRMED_DAYS` (180, **provisional**, for the CLO to set).

### 3. On-demand generation (`ROOMSCAN_ON_DEMAND=1`, default ON; `0` = eager, PR-2 behaviour)
- `start()` shows a **preview** for every object and makes **no call**. Previews are computed before a new or re-formed cluster is published, so a late preview can never overwrite a finished result. `onUserAction(objectId, 'edit'|'place'|'request')` generates the object's cluster once and copies the model to all its members.
  - Two concurrent edits on two members share **one** in-flight call.
  - A failed generation is not retried on every edit.
- **Preview adapter** (`ROOMSCAN_PREVIEW=box|sf3d`, default `box`): `box` is the measured box, the editor's existing proxy. `sf3d` is an **interface only** (`Sf3dLocalClient`).
  - The switch decides: an injected SF3D adapter is ignored under `box` and under the legacy rollback.
  - Without a client it throws `PreviewUnavailable('NO_CLIENT')`; the session falls back to the box and counts `previewFallbacks`.
  - The adapter undoes the phone's camera pitch (`undoCameraPitch`). Without that step SF3D scored 7.5–8.8 cm in the bench; with it, 3.7 cm.
  - Adding a client needs the founder's licence decision (Stability AI Community License) and the GPU lease.

### 4. Per-room metrics (`room-metrics.ts`)
`roomMetricsEvent(() => session.metrics())` returns `{ event: 'roomscan.room_metrics', mode: 'observe', … }`. It carries counts only, in the style of PR-1's `object_crops.gen_meta_observed`. A broken metrics object gives `roomscan.room_metrics_failed`; it never throws. Fields:
- objects, clusters, dedupedObjects, detachedByQa, splitByUser;
- **sam3dCalls** (every call made, failed ones included);
- **baselineCalls** (PR-2 eager, per object, `expectedCalls`), split into exclusive buckets: `calledBaselineCalls + dedupeSavedCalls + cacheSavedCalls + deferredCalls`. Every test asserts this invariant.
  - A cache saving counts only when the user **chose** a cached model before any call; an offer alone saves nothing.
  - "Deferred" is a saving only while the object stays deferred.
- cacheOffers / cacheAccepted, onDemandTriggers, previews by kind, previewFallbacks, outcomes by kind;
- costUsd / baselineCostUsd / savedUsd at $0.02 per call (fal catalogue).

## Flags (defaults first; all parsed by `roomConfig(env)`)
- `ROOMSCAN_DEDUPE=1|0`
- `ROOMSCAN_DEDUPE_MIN_COS=0.9`, `ROOMSCAN_DEDUPE_MAX_DIM_ERR=0.08`, `ROOMSCAN_DEDUPE_MAX_DE=10`: provisional
- `ROOMSCAN_ON_DEMAND=1|0`
- `ROOMSCAN_PREVIEW=box|sf3d`
- `ROOMSCAN_MODEL_CACHE=off|offer`
- `ROOMSCAN_CACHE_MIN_SCORE=0.85`: provisional
- Rollback of everything: `ROOMSCAN_GEN_ALIGN=legacy` (PR-2) gives `LEGACY_ROOM`. It is parsed first, so a bad PR-3 value cannot block it.

## Savings estimate (synthetic; `room-session.test.ts` "savings scenarios" computes every number through the session)

Per-object call counts follow PR-2's rules on the bench capture profile: 4 posed GEN views with masks. **No depth** is today's capture: `auto` sends 1 view. **Depth** assumes #186 (`sceneDepth`) is stored: `auto` sends 4.

The on-demand column **assumes** which objects the user edits or places (2 per room; 5 of the 20 in the bench mix). The real share is what `onDemandTriggers` / `deferredCalls` will measure.

| Room | Objects / clusters | PR-2, no depth | + dedupe | + on demand | PR-2, depth | + dedupe | + on demand |
|---|---|---|---|---|---|---|---|
| Dining: 6 chairs, table, sideboard, 2 pendants | 10 / 4 | 10 ($0.20) | 4 (−60 %) | 2 (−80 %) | 40 ($0.80) | 16 | 8 |
| Bedroom: bed, 2 nightstands, 2 lamps, wardrobe, armchair | 7 / 5 | 7 ($0.14) | 5 (−29 %) | 2 (−71 %) | 28 ($0.56) | 20 | 8 |
| Living: sofa, 2 armchairs, coffee table, TV unit, floor lamp | 6 / 5 | 6 ($0.12) | 5 (−17 %) | 2 (−67 %) | 24 ($0.48) | 20 | 8 |
| Bench mix: 20 distinct products | 20 / 20 | 20 ($0.40) | 20 (0 %) | 5 (−75 %) | 80 ($1.60) | 80 | 20 |

- **Dedupe saves nothing on the bench's own 20-object mix**: they are all distinct products. Its value is in rooms with sets: dining chairs, pairs of nightstands or lamps.
- **Cache**: one accepted hit saves the whole cluster's calls (the test saves 4 chairs' worth). The hit rate is unknown until the cache runs. The bench's retrieval shows many catalogue products share a shape across brands and colours, which suggests repeats are common; that is not a measurement.
- **Quality of a copy** (recorded bench chair, real SAM 3D output, no new call): 4 rigid copies at other yaws and places with ±3 % box jitter. Metric Chamfer per copy:
  - without depth: 2.36–2.70 cm against the representative's own 2.50 cm;
  - with depth: 2.31–2.67 cm.

  The box proxy for chairs is 10.2 cm in the bench. So the copy costs no accuracy: each copy is aligned to its own measurements.

## Privacy (CLO review needed before the cache is turned on)
- **Dedupe** and **on demand** use only the room's own data, in memory. They add nothing stored and no new recipient.
- **Cache** is the first cross-account use of scan-derived data:
  - What is shared: the canonical geometry, size, category, colour and **one mean crop embedding**. The embedding is derived from the user's photo; it could carry a little of the background or lighting. The alternative is to embed renders of the cached model instead (future work).
  - Provenance is a **pseudonymous HMAC**. That is still personal data under KVKK/GDPR: the server can recompute it, and has to, for the purge.
  - Contribution needs a consent flag. **Which consent** is open for the CLO: OBJECT_PHOTOS_GEN, CAPTURE, or a new, separate "share my generated models" consent. A separate opt-in is the recommendation, because the purpose is different.
  - A model generated from user A's photo stays shared after A withdraws if B confirmed it (the issue's rule "purged unless later confirmed by others"). The CLO has to confirm this rule.
  - Retention: 180 days for unconfirmed entries is provisional.
  - When an entry survives its origin's withdrawal, it still holds the origin's crop embedding. Should it be replaced by the confirmer's? CLO decision.
- **Integration points for the purge (not wired)**:
  - `apps/api/src/capture/generated-models-purge.ts` (`GeneratedModelsPurge`, `withdrawnConsent(type)`): call `purgeContributor(contributorRef(userId, secret))` on the chosen consent's withdrawal sweep, then delete the returned `gen-cache/` keys.
  - `apps/api/src/scripts/purge-user.ts` (account deletion): the same.
  - Retention sweep: `sweepRetention(now)`.
  - The secret is a new server-only env var (proposed: `ROOMSCAN_CACHE_CONTRIBUTOR_SECRET`). It never goes in the repo, and the cache cannot be purged without it.

## Wiring (follow-up, not in this PR)
1. **M9 tool / worker job**:
   - build `RoomObject`s from the GEN crops, masks and embeddings;
   - `RoomGenSession.start` per room, with the fal client as the generator;
   - log `roomMetricsEvent` once per room.

   The ledger whitelist must allow N calls per cluster (`ledger.py:48-60`). Copies are placed like any `generatedModel` with `fit: BOX`, with each member's own `bakeYaw` (`align.bakeYaw`).
2. **Editor**: the edit/place hooks call `onUserAction`; a "this one is different" action calls `split`; the cache offer reuses PR-2's `RetrievalOfferList` shape (5 rows + "none").
3. **Cache store**: a table (entries + contributions, no FK to users) behind the CLO decision, plus the purge calls above.

## Open decisions (founder / CLO)
1. Cache default and consent (default OFF here; separate opt-in recommended), embedding-in-cache vs render embedding, retention period, and the "confirmed by others survives withdrawal" rule.
2. Dedupe thresholds (cos 0.9, size 8 %, ΔE 10): provisional, from the synthetic noise model. Calibrate them on real captures, including crop-to-crop SigLIP cosines of identical units.
3. On demand when the user never touches an object: it stays a box. Is a background "generate the rest" at low priority wanted?
4. SF3D client (licence, GPU lease).

## Tests (CI-safe: no model, no network, no FAL_KEY)
- Independent code review (2026-11-23): 2 blocking, 5 medium and 6 low findings.
  - **Blocking, both fixed with tests**: a cache choice racing a running call; an automatic confirmation by look-alike.
  - **Medium, all fixed with tests**: a stale preview overwriting a result; a cache-QA detach of the representative; a confirmation without a fitting member or with an unvalidated context; `canonical` returned without an entry; the preview switch not being read.
  - **Low**: the embedding scope and fallback copies (fixed), the `entriesKept` and preview-count docs (fixed), collision checks (fixed). Cluster ids are kept from formation after a detach (documented).
  - Also added: tests for the representative split, the confirmer withdrawing while the origin stays, and the sweep after the origin's withdrawal.
- `dedupe.test.ts`:
  - 4 chairs make 1 cluster;
  - the look-alike negative (cos 0.85 with a composite > 0.95);
  - each component gate;
  - complete linkage;
  - the representative choice;
  - determinism and the off switch.
- `model-cache.test.ts`:
  - the strict schema (rejected keys);
  - the canonical frame;
  - a second account with a perturbed embedding and ±3 % size is asked, never accepted (also at score 1);
  - the 5-row cap;
  - consent; no automatic confirmation, even by a look-alike; own re-confirmation ignored;
  - purge rules and idempotence;
  - retention;
  - the content key.
- `room-session.test.ts`:
  - config defaults and rollback; the preview switch;
  - the race fixes: a cache choice during a call; a late preview after a split; a cache-QA detach of the representative; a model that fits nobody is not confirmed; a malformed contribution;
  - 4 chairs → 1 call, with copies checked against each box's true surface;
  - depth: 4 calls instead of 16, and dedupe off;
  - QA detach (wrong RoomPlan box), a member without GEN photos, the failed-representative rule, a user split;
  - on demand: no call at start, concurrent edits share one call, no retry after a failure;
  - SF3D fallback and the mesh preview;
  - the cache across accounts (offer → choose → 0 calls → confirmation survives the origin's withdrawal);
  - "none" → on demand;
  - the metrics event leaks no ids;
  - the recorded bench chair (copy quality);
  - the savings scenarios.

  The metrics invariant is asserted throughout.
- Fixtures: `__fixtures__/synthetic-room.ts` (analytic boxes and masks, injected embeddings) plus PR-2's recorded bench fixture.
