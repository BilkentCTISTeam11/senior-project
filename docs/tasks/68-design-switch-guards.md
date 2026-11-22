# Task 68: guards for switching from one design to another in the editor (RoomPlan P3-7 S5)

Owner, 2026-11-21: "1. yap" (the room-switch save guards the RoomPlan window is waiting for). RoomPlan's home-wide design (P3-7,
`docs/tasks/mobile/P3-7-home-wide-design.md`, PR #165) wants to switch rooms by navigating `/editor/:designId` from design A to
design B. The editor supports that navigation by design (`EmbedHost` allows `/editor/` → `/editor/`; the route has no `key`, so
`EditorPage` stays mounted and `load()` replaces the store), but the save path was written for one design per mount. This task makes
the switch safe; it adds no UI. RoomPlan stays out of `EditorPage`, `EditorShell` and `editor.store.ts`.

Branch `fix/design-switch-guards` from main (3931aa3a). Web only; no API, schema or data change.

## 1. Hazards (read from code on main, not run; line numbers are of `apps/web/src/editor/EditorPage.tsx` unless noted)

H1. `runSave` (~142) reads the store (`first.designId`, `first.scene`) but sends through `useSaveDesign(designId)` (~47), which is bound to
    the ROUTE's `designId` at render time. After a route change and before `load()` of B finishes, the store still holds A's scene; an
    autosave timer (~262) or Ctrl+S then calls `save.mutateAsync` for design B with A's scene and A's version: a PUT of A's data into
    B (or a 409). There is no `s.designId === designId` check.
H2. `sent.markSaved(result.version, result.scene, …)` (~180, `editor.store.ts` `markSaved`) takes no design id: a save of A that resolves
    after the switch stamps A's version and scene baseline onto the store that now holds B.
H3. Page-local state survives the switch (the component is not remounted): `shareOpen`, `loadError`, `saveError` (state), and the refs
    `outdated` (a design that needs a newer client stops all saves) and `autosaveOff` (a too-large or over-quota save stopped autosave).
    If A was read-only or over quota, B's saves stay blocked; a stale error banner stays.
H4. `load()` resets selection, past/future, drag, validation baselines, AI state, caches, but not `sheet` (an open room or wall sheet of A
    stays open on B) and not `cameraMode`.
H5. `flushDesignSave` resolves to an error text or null and never rejects, but null does not always mean saved: it is also returned for
    `aiPhase === 'pending'`, a tripped autosave guard and `saveSkipped` states. A caller that navigates after `await flushDesignSave()`
    can therefore lose unsaved changes. There is no unsaved-changes guard for in-app navigation (only `beforeunload`).

## 2. Target behaviour

G1. **`runSave` guard.** When `useEditorStore.getState().designId !== designId` (route design), nothing is saved: an autosave returns
    `{ message: null, blocked: false }` (silent, it is a stale timer), a manual or flush call returns `{ message: t('editor.switch.notReady') }`
    (new key, tr "Tasarım henüz yüklenmedi", en "The design is not loaded yet"), never a PUT. The same check is repeated after
    `flushRunSteps()` and inside the retry loop, because those run after awaits.
G2. **`markSaved` carries the design.** The store action takes the design id the save was started for (`markSaved(version, scene, baseline,
    forDesignId)`); when it differs from the store's current `designId` the action does nothing (the save result belongs to a design the
    store no longer holds). `runSave` captures `const startedFor = s.designId` before the request and passes it; the
    `fetchModularCatalogueForScene(...).then(setModularCatalogue)` callback is dropped the same way when the store has moved on.
G3. **Page state resets on a design change.** An effect keyed on `designId` resets `shareOpen`, `loadError`, `saveError` and the refs
    `outdated` and `autosaveOff` (the load effect sets `outdated` again for an outdated scene). The first mount is a no-op.
G4. **`load()` for a different design** closes the open sheet (`sheet: null`) and clears `replaceTarget`, `guestListReturn` and any open
    guest-list state; `cameraMode` is kept (it is a view preference). Loading the same design again (a refresh) keeps today's behaviour.
G5. **A documented, tested switching helper.** New `apps/web/src/editor/designSwitch.ts`:
    `flushBeforeSwitch(): Promise<{ ok: true } | { ok: false; message: string }>` calls `flushDesignSave()` (or nothing when the store is
    clean and has no flush), and succeeds only when the call returned null AND the store is not `dirty` afterwards AND no AI proposal is
    pending; otherwise it fails with the error text (or `t('editor.switch.unsaved')`, tr "Kaydedilmemiş değişiklikler var", en "There are
    unsaved changes"). It never navigates and never opens UI: RoomPlan awaits it, then calls `navigate`. Contract written in its header:
    409 conflict text is `t('editor.conflict')`; a save in flight is awaited by the flush (the `save.isPending` busy text is a failure, retry).
G6. **Unchanged:** no navigation blocker or confirm dialog is added (a product decision, later), no new UI string beyond the two keys,
    nothing for a single design session: with one design all new checks are no-ops.

## 3. Tests

Unit/UI (web vitest, mount `EditorPage` or test the extracted pieces like the existing EditorPage tests do): G1 route design differs from
the store's → no request is sent for autosave, manual and flush (a mocked `save.mutateAsync` is not called), flush returns the new text;
equal ids save as before; G2 a save started for A that resolves after the store loaded B leaves B's `version`, `dirty` and baseline
untouched (and the modular catalogue callback does nothing); a normal save still marks saved; G3 after a route change the share dialog,
load error and save banner are gone and an `outdated`/`autosaveOff` of A does not block B (A read-only then B editable); G4 `load()` of a
different design closes the sheet and clears the guest-list return state, `cameraMode` stays; the same design keeps the sheet; G5 the helper
returns ok for a clean store, fails with the text when the flush returns text, fails with `unsaved` when the flush returns null but
`dirty` is still true, fails while `aiPhase` is pending.
Playwright (desktop and mobile): two designs for one user; edit design A (move a chair), `await flushBeforeSwitch()` through the store
helper, navigate to design B, check: A's change is saved on the server (GET), B shows its own scene, no PUT to B happened with A's scene
(count requests), no stale banner, the room sheet opened on A is closed on B; then a forced race: edit A, navigate to B without flushing,
wait past the autosave delay: B on the server is unchanged and A's edit is not lost silently (it is either saved to A before the switch
or reported by `flushBeforeSwitch`).

## 4. Risks and questions

- `EditorPage` is also touched by the AI chat (#138), kitchen UX (#164) and P3 windows: keep the diff small and tell them before merging.
- G4 closes an open sheet on a design switch: any other window that relies on a sheet surviving a `load()` of another design?
  (RoomPlan's room strip must not depend on it.)
- A real unsaved-changes dialog for in-app navigation (a `useBlocker`) is not in this task; RoomPlan's room strip calls the helper and
  shows its own message.

## 5. Revision 2 (architect review 2026-11-21); overrides sections 1 to 4 where they differ

Verified corrections: the route has no `key` and `EmbedHost` allows /editor/ → /editor/, so `EditorPage` stays mounted and the "Loading"
branch hides the Shell while the autosave timer effect and `flushDesignSave` stay alive. `useDesign` has `staleTime: Infinity` and no
`keepPreviousData` (design.data is undefined until B arrives). `useSaveDesign(designId)` takes the id from the render closure; the autosave
timer effect (~262-270) does not depend on `designId`.

1. **Worse variant (new, required):** the keydown effect (~274-279) has `[]` deps, so `saveNow`/`runSave` (Ctrl+S) come from the FIRST
   render, bound to the first design's `save`: after A → B and a completed load, Ctrl+S sends B's store scene to `/designs/A`. Route
   Ctrl+S through a ref (`saveNowRef` updated every render, like `doSaveRef`); test: Ctrl+S on B after a switch PUTs to B, not A.
2. **G1 uses a live id:** compare the store's `designId` with the route id read fresh (a ref updated every render), not only the
   render-time closure value; `runSave` captures `startedFor = store.designId` and the request is made for that id (make the save mutation
   take the id as a variable if `useSaveDesign` cannot otherwise guarantee it), so a request can never target a different design than the
   scene it carries. The check is repeated after `flushRunSteps()` and inside the retry loop.
3. **G5 retries on busy:** `runSave` returns the busy text when `save.isPending` and does not wait. `flushBeforeSwitch` retries only on
   that text (the `usePlaceProduct.ts` ~194-206 pattern: 150 ms × 3^n, at most 3 tries), then fails. It reads `dirty` after the flush
   (`dirty` stays true during an in-flight save and `markSaved` compares against the sent scene).
4. **G5 failure cases:** `flushDesignSave` undefined (page not mounted or mid-load) with a dirty store fails; a non-dirty store is ok only
   when the store's `designId` equals the id the caller expects (the helper takes `expectedDesignId`). Contract notes: undo history is
   dropped by `load()` of the other design; an edit made after the flush and before the navigation is lost (the helper cannot prevent it:
   call it, then navigate synchronously).
5. **G3:** the reset effect keys on `designId` and skips the first run with a ref holding the previous id; it runs before the load effect
   can read `loadError` (a stale `loadError` otherwise replaces B's page for good).
6. **G4 narrowed:** `load()` already clears replaceTarget, guestListReturn, addOnTopHostId, catalogBranch, aiPhase/aiPreview, modularSheet,
   dirty, past, future and lastChangeAt; `sheet` is cleared only when `readOnly`. G4 is just `sheet: null` when the previous `designId`
   differs and is non-null (first load and same-design reload unchanged); `cameraMode` stays.
7. **Not needed:** the AI store (ai.store.ts ~334) already checks `editor().designId !== req.designId`; `useEditorDeepLink` and
   `usePendingPlacements` already key on `designId`; an in-flight A save's `onSuccess` writes `['design', A]` correctly.
8. **Tests:** deterministic races in vitest (a mocked `api` with a manually resolved promise; set the store to A, render at route B, assert
   zero PUTs; resolve A's request after `load()` of B and assert version/dirty/baseline; fake timers for autosave); Playwright only the
   happy path plus a request-log assertion (no PUT carries A's scene to B), no wall-clock race tests.
