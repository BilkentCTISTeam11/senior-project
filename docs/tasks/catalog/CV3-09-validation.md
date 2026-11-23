# CV3-09 validation (part 09k): end-to-end, performance gate, what is left for a real iPhone

Date: 2026-11-23. Branch `feature/cv3-09k` (on `feature/cv3-09j`). Nothing pushed, no PR.
Spec: `CV3-09-storage-systems.md` §9 (tests), §10 (phone performance gate), §12 09k. Handoff: `CV3-09-HANDOFF-jarvis.md` §6–7.

**Verdict.** Every automated gate passes: lint, typecheck, the four unit suites, the new API e2e and the Playwright specs on the desktop
and mobile projects, and the §10 draw-call and triangle budgets (with a wide margin, no fallback needed). The §10 **frame-rate gate is
not decided here**: the browser runs without a GPU (software WebGL), so its fps says nothing about an iPhone. That round is the owner's
(section 5).

## 1. The stack the tests ran on (disposable, own names)

| Part | Value |
|---|---|
| Database for the browser stack | `keyif_cv3_09k_e2e` on the Docker container `keyif-postgres-1` (migrated, `pnpm seed`, `config-line:seed --line renoda-dolap --apply --activate`) |
| Database for the API e2e | `keyif_cv3_09k_api_e2e` (the API e2e suite purges and re-seeds the platform owner, so it must not share a database with the browser stack; the `*_e2e` name is what the e2e guard asks for) |
| Redis / bucket | DB index 11 / `keyif-cv3-09k` (`S3_REGION=us-east-1`, `ASSET_PUBLIC_URL=http://localhost:9000/keyif-cv3-09k`) |
| Ports | API 3301 (`node dist/main`), web 5474 (`vite`); a second pair 3302/5475 with `CUSTOM_STORAGE_ENABLED=false` ran the unchanged kitchen specs and was stopped afterwards |
| Flags | `CUSTOM_FURNITURE_ENABLED=true CUSTOM_STORAGE_ENABLED=true` (the 3302 stack: storage off) |

The databases and the bucket are scratch: drop them with `DROP DATABASE keyif_cv3_09k_e2e; DROP DATABASE keyif_cv3_09k_api_e2e;` (the bucket
holds only the seeded catalogue objects). Ports 3201/5374 (the owner's manual-test stack) and the `keyif` / `keyif_cv3_try` databases were
not touched.

## 2. What ran

| Check | Result |
|---|---|
| `pnpm lint` (`--max-warnings 0`) | clean |
| `pnpm typecheck` (api, web, worker, mobile) | clean |
| scene-schema unit | 518 passed |
| scene-engine unit | 8 189 passed |
| api unit | 3 970 passed |
| web unit (vitest, e2e excluded) | 6 747 passed, 3 skipped (review: +1 open-button label test) |
| API e2e `apps/api/test/storage-scene.e2e.ts` (new, 6 tests) | 6 passed on `keyif_cv3_09k_api_e2e` |
| Playwright `e2e/storage-editor.spec.ts` (new, 12 tests x 2 projects after review, one worker, final run) | 23 passed, 1 skipped (its own project skip) |
| Playwright `e2e/storage-perf.spec.ts` (new, 1 test x 2 projects) | 2 passed (the numbers are in section 3) |
| Existing `kitchen-editor.spec.ts` + `kitchen-runs.spec.ts`, storage flag off; after review also with both flags on (the kitchen specs go through the hub when it shows) | 22 passed, 2 skipped (their own skips) on both stacks |

`config-lines-storage.e2e.ts` (09f) is pinned to the database name `keyif_cv3_e2e` by `cv3E2eDatabase()` and was not run here (it passed in 09f);
the new suite uses `assertE2eDatabase()` (any `*_e2e` name) so it runs on its own database.

### 2.1 What the API e2e proves (`storage-scene.e2e.ts`)

* save with `custom-furniture-v3` and reload: interior, options, finishes and widths come back as saved; poses are server-derived; the stored scene is a fixpoint; `check` agrees with the save;
* without the capability (v1+v2 header) the save and the check are `409 SCENE_CAPABILITY_REQUIRED`, nothing is written, and a v2-only client cannot overwrite a stored storage scene; a kitchen scene still saves without v3;
* flag off (`CUSTOM_STORAGE_ENABLED=false`): a new or changed storage module is `422 FEATURE_DISABLED` with `details.feature = custom-furniture-v3`; an unchanged stored design still saves; the design read says `features.customStorage = false`;
* a zone kind the template does not declare is `422 CONFIG_INVALID` (`interior.zone-kind`) and nothing is written;
* the estimate never leaves the screen: no key like `estimate`, `cardVersion`, `rateCard`, `referencePrice` in the save, check, GET, share, public share and inquiry bodies, in the stored inquiry snapshot or in the stored scene; a top-level `estimate` is `400`, one inside the scene is stripped. This is the HTTP e2e that 09j deferred.

### 2.2 What the Playwright spec covers (`e2e/storage-editor.spec.ts`, helpers in `e2e/storageEditor.ts`)

Both projects (desktop Chrome, Pixel 7 emulation), one worker, real API, real seeded line:

1. hub, hinged wardrobe, wall pick, create (4 modules on a 4 m wall, closed); open and close by the toolbar button, by tapping the item (select first, then tap) and by `O` (desktop); opening is view state (no dirty flag, one undo entry);
2. interior editor: zone select (opens what uncovers it), height stepper, drawer count stepper, remove the top shelf zone and split the hanging zone (new zone), phone steppers measured at 44 px, elevation at most 40 % of the viewport, desktop divider drag (one undo step) and Escape cancelling only the drag, closing the sheet closes what the editor opened;
3. sliding wardrobe (Sürgülü chip): one bay at a time, last press closes;
4. "Tavana kadar" and the 40 cm top box on a 2 m hinged wardrobe (offered, no blocker), then "Tavana kadar" in the run sheet fits to 2.59 m on a 2.6 m ceiling;
5. bookcase, TV unit and vestiyer on 2.4 m and 2.6 m ceilings: created without blockers, the tall two reach the ceiling less the 4 mm gap, the TV unit stays low;
6. reduced motion (`prefers-reduced-motion`): no animated frames are sampled and the leaf is where it ends; without it the transition runs for several frames;
7. the open-item cap: 2 on the phone project, 6 on desktop, the oldest closes;
8. save (Ctrl+S: `custom-furniture-v3` declared, no estimate in the request or response) and reload: the same four modules, nothing open, editable; the chip "+ Dolap ~₺…" and, in the cost sheet, "Dolap (tahmini)" with the disclaimer;
9. storage flag off: "Özel tasarım" opens the kitchen sheet and offers no storage cards;
10. kitchen smoke through the hub (Mutfak card, an L, saved);
11. L wardrobe (review): walls 1 and 4 give one `STORAGE_CORNER` module, two runs, closed, no blocks; its two leaves (`door-b1-1`, `door-b2-1`) open from the toolbar.

A stale-capability save (v2-only client) is covered by the API e2e (409), not in the browser.

## 3. Performance gate (§10), measured

Fixture `storage-perf` (`e2e/storagePerfFixture.ts`): 4.0 x 3.5 m bedroom, ceiling 2.6 m; wall 1 a 3.4 m sliding wardrobe (wide template, 3 panels),
wall 2 a 2.4 m hinged wardrobe (3 modules of 0.8 m), wall 3 a 2.4 m filled bookcase (3 modules of 0.8 m), wall 4 a 1.6 m TV unit. It is built
through the real tool flow and the store's module actions, so it is what a person can make (the owner's local perf design was not touched; the
spec's "seeded on the local perf design" is replaced by a fixture built in the test, see deviations).
States: S0 all closed; S1 one hinged module open; S2 the phone cap, the sliding wardrobe and one hinged module open.

Method: `window.__storagePerf` (`?perf=1`) gives the renderer's last frame (shadow passes included). **Storage = that frame minus the same view
with every storage item hidden** (room, walls, lights are the baseline). It is read from five camera views (the editor default and the four sides,
because the near walls fade and the view decides what is drawn) and the **worst view** is gated.

| State | Budget (calls / triangles) | Desktop Chrome, worst view | Mobile project, worst view | Result |
|---|---|---|---|---|
| S0 all closed | 60 / 14 000 | 21 calls / 2 904 tris | 17 calls / 3 076 tris | pass |
| S1 one hinged module open | 85 / 18 000 | 33 calls / 3 288 tris | 32 calls / 3 468 tris | pass |
| S2 sliding + one hinged open | 100 / 22 000 | 45 calls / 3 804 tris | 45 calls / 3 912 tris | pass |

(Default view: S0 5 / 432 desktop, 5 / 504 mobile; S1 32 / 3 288 and 32 / 3 468; S2 45 / 3 804 and 45 / 3 912.) The per-item budgets (closed module
at most 5 draws and 600 triangles and so on) stay asserted by the R3F smoke in `StorageItemMesh.test.tsx` (unchanged, passing).

**No fallback was needed** (`MAX_OPEN_ITEMS` 1 for phones, fill scene cap 400, merging closed modules per run are all unapplied; the spec lists them in that order).

Frame times, measured in headless Chromium **without a GPU** (software WebGL; read as a relative trend only, not against the iPhone gate):

| Measure | Desktop project | Mobile project |
|---|---|---|
| S0 orbit (3 s of dragging), render time p50 / p95 | 52.2 / 88.9 ms (19 fps p50, 16 fps p10) | 81.4 / 102.2 ms (12 fps p50, 10 fps p10) |
| S2 orbit, p50 / p95 | 56.3 / 89.0 ms (18 fps p50, 14 fps p10) | 98.6 / 124.4 ms (10 fps p50, 9 fps p10) |
| Five open/close pairs, transition frame time p50 / p95 / max | 53.7 / 63.4 / 74.1 ms (122 frames) | 72.1 / 79.6 / 87.6 ms (97 frames) |

The same software renderer draws the empty room at a comparable rate (the `?perf=1` overlay showed 22 fps with 95 draws before any state was
opened), so these numbers are the renderer's, not the storage's. The CPU-side cost of storage is small: a few dozen draws and a few thousand
triangles over the room.

Flakiness note (review): the tap-to-close step tapped bounding-box points of each leaf until one closed it, which timed out on the mobile project under load. It now taps a point where the editor's own ray finds the opened leaf as the nearest part, once the swing has settled, and expects exactly that group closed.

## 4. Findings of this part

* **Fixed (commit `fix(web): tap-to-toggle storage doors on touch`)**: on a phone, tapping a selected storage item never opened it. `StorageItemMesh` read "was selected" in an R3F `onPointerDown`, but a finger lands first on the item's enlarged touch hit box, which takes and stops the press, so the storage group never saw it. The press is now read on the canvas element in the capture phase. Found by the mobile Playwright run; the unit test dispatches the same DOM event.
* **Checked in review, not a bug**: a tap toggles the group of the nearest part under the finger. A probe compared the nearest storage hit with the group each tap toggled (desktop, a hinged wardrobe with drawers): they matched every time; a tap on a swung leaf closes it, a drawer behind a swung door opens only when the finger is on that drawer (the leaf is out of the way there). A drawer behind a closed door cannot be hit. A swung leaf is still a thin target on a phone: for the owner's phone round.
* **Fixed in review**: the toolbar button of a sliding wardrobe whose bays contain drawers said "Kapakları aç"; any sliding panel without a hinged leaf now names panels ("Panelleri aç").
* **Fixed in review**: the kitchen Playwright specs assumed the storage flag off ("Özel tasarım" opens the hub with it on). `kitchen-editor.spec.ts` now clicks the hub's Mutfak card when the hub shows, so the specs pass with either flag. Web Playwright is not part of CI (`ci.yml`), so CI needs no storage stack.
* In the interior editor a 2-drawer or 1-shelf zone of 36 cm cannot be split (a drawer is at least 12 cm, a shelf pitch at least 12 cm), so "add a zone" works on the hanging zone, not on the short zones; the notice says why.

## 5. What remains for the owner on a real iPhone (and a desktop Chrome with a GPU)

The §10 frame-rate gate: **Low Power mode p50 >= 29 fps and p10 >= 25 fps; normal mode p10 >= 45 fps**, during (a) an orbit in S0, (b) five open/close
transitions in a row, (c) a module drag in S2.

How: open the test web with `?perf=1` appended to the editor URL (`/editor/<designId>?perf=1`); the overlay at the top left shows fps p50, p10,
draws and triangles. Build the fixture by hand in a 4.0 x 3.5 m room (about 5 minutes) or ask for the test user to be given the design: Özel tasarım,
Gardırop on wall 1 with "Sürgülü", then in its module sheet set width 3.4 m and 3 panels; Gardırop on wall 2 (3 modules, width 80 cm each); Kitaplık on
wall 3 (3 modules, 80 cm each, dekor otomatik); TV ünitesi on wall 4 (width 1.6 m).
Then, in Safari on the iPhone (and in Chrome on the Mac), for each of Low Power mode and normal mode:

1. S0: all closed, orbit slowly for 10 seconds: read p50/p10.
2. Select the middle hinged module, press Aç/Kapat five times: read p50/p10 and watch for a hitch at the start of the swing.
3. S2: open the sliding wardrobe and one hinged module (a third open item closes the oldest on a phone: that is the cap), drag a selected module along its wall for 10 seconds: read p50/p10.

Record the numbers here. If the gate fails apply the fallbacks in the order of §10: phone `MAX_OPEN_ITEMS` 1; fill scene cap 400; merge closed
storage modules per run, then re-measure.

Other things only a real phone can show (never seen in a real browser by the tests): the tap-to-open feel and hit targets on a swung door;
the multi-touch conflict between a pinch and a divider or module drag; Safari's WebGL context loss under memory pressure with two items open;
text legibility of the estimate chip at 390 px; the elevation and the sheet detent with the on-screen keyboard open (height field); shadows and
the fluted/cane materials under iOS colour management.
