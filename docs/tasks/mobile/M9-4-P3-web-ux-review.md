# M9-4 P3 web/editor UX + accessibility review (c206d502, B1 tray in eaec1751/382555ee)

Reviewer: independent web/editor pass, read-only. Date 2026-11-14. Branch `feature/m9-5-editor`.
Read: `MatchSurfaceSection.tsx`, `MatchLightsSection.tsx`, `MatchSheet.tsx` diff, `surfaceRows.ts`, `surfaceActions.ts`, `lightRows.ts`, `useMatchProposal.ts`,
`MatchBanner.tsx`, `PendingPlacementsTray.tsx`, `editor.store.ts` (tray, carrier path), `tr.json`/`en.json` diff, `e2e/match-surface.spec.ts`, the vitest files.
Run: `pnpm exec vitest run src/editor/match` in apps/web, 11 files, 138 tests pass. Playwright not run (needs a dev server).

## Verdict
No BLOCK. The contract holds: no code path changes the scene without a tap (no effect in either section; `ensureSurfaceProducts` only fills the product
cache; the auto-apply still sees no AUTO entry), "Yaklasik" is on every candidate, stale is read-only, decisions go to the shown run for listed keys
only. Eight SHOULD items below, mostly accessibility and honesty of text.

## BLOCK
None.

## SHOULD
1. **Focus is lost after a chip is placed** (`PendingPlacementsTray.tsx:44` `if (result.ok) return clear(id)`). The focused button leaves the DOM, so
   focus falls to `body`; `remove()` (line 47-55) already restores it. B1 makes this a loop (up to 16 chips placed one after another). Fix: after a
   successful `place`, focus the chip that took its place (same `queueMicrotask` as `remove`), or the canvas/selected item when the tray is empty.
2. **Keyed chips of one product are indistinguishable** (tray `:75-78`, label `placeLabel` = "{{name}} urununu yerlestir"). Six cushions give six
   buttons with the same name (and the same `data-testid`, `pending-error-<productId>`). Screen-reader and sighted users cannot tell which sits on
   which sofa. Fix: add the carrier word or an ordinal to the label when `entry.key` is set ("Kirlent Beta, kanepe uzerine, 2/6"), reuse
   `capturedLabel(carrier)`; keep testids but add `data-key`.
3. **Live status repeats the same text** (`MatchSurfaceSection.tsx:67,130,135`; strings `kept_status`, `reopened_status`). Two rows "Gerek yok" in a
   row set an identical `summary`, the DOM text does not change, a screen reader says nothing the second time. The focus move announces only the
   heading. Fix: put the row name in the message ("Kirlent x 6: Gerek yok olarak isaretlendi") or toggle a key so the node re-mounts.
4. **"Gerek yok" cannot be reversed for a mixed row** (`MatchSurfaceSection.tsx:134` shows "Yeniden goster" only when `row.state === 'kept'`).
   Reachable: tray nearly full, "Ekle" adds some chips, the rest stay open, "Gerek yok" keeps those, the row becomes `added` with kept items and no
   reopen button. Same when a new run adds an item to a class whose other items were kept. Fix: show the reopen button when `row.keptItems.length > 0`
   (`reopenSurface` already acts on `keptItems`).
5. **An unkeyed hand-off chip makes the row loop** (`surfaceActions.ts:60-66`, string `covered`). The item is counted as "karsilandi", no keyed
   chip is made, so the item stays `open`: the add button stays, the banner keeps counting the row, tapping again says the same line forever, and
   placing the unkeyed chip never records `accepted` for the key. Fix: when an item is covered, still create the keyed chip (replace the unkeyed one
   in the tray by the keyed one, same product), or record the item as `chipped` by another way; at least do not offer "Ekle" for a row whose open
   items are all covered. Spec 5 wanted dedupe by product and class; the code dedupes by product only.
6. **Default-spot removal over-promises** (`MatchLightsSection.tsx:16,34`, `lightRows.ts:51`, string `removeHint` "Taranan isiklar yerlestirildi").
   `anyLightPlaced` is true for one floor lamp or one wall sconce, and for 1 of 24 spots; the hint then says the scanned lights were placed and offers
   to delete the default ceiling spots that may be the room's only light. The explicit tap and the undo step are right, the wording and trigger are
   not. Fix: offer only when a ceiling-type class (spot, ceiling, chandelier, track) has `placed > 0`; word it with the counts ("Taramadaki
   {{n}} spottan {{m}} tanesi yerlestirildi; odaya eklenen varsayilan spotlar duruyor. Kaldirirsan oda daha karanlik olabilir. Geri alabilirsin.")
   and mention undo in the status line.
7. **`carrierLookupFor` can answer `'pending'` for ever** (`useMatchProposal.ts:98-104`). `pending` while status is QUEUED/RUNNING; after the 5-minute
   cap (`gaveUp`) the run may still read RUNNING, every tap then says "Konum hazirlaniyor" and opens the host pick (not a dead end, but a false
   promise). Also a re-run drops `proposal` to null (stale), so chips lose their carrier for that window. Fix: return `undefined` when `ui.gaveUp`,
   and keep the last proposal's `surface` while a new run is queued (lookup by key is still valid; placement re-checks the host).
8. **Playwright overflow check is made in the wrong state** (`e2e/match-surface.spec.ts:152`). The sheet is closed (`openSheet(null)` via the store)
   and the tray is in view; the part that can overflow (sheet with rows, candidates, long strings) is never measured. Fix: assert
   `scrollWidth <= clientWidth` for the document and for the sheet panel while the section is open (before the chip step), also in the "Gerek yok"
   test. Close the sheet with the real close button once to cover focus return.

## NIT
- `MatchSurfaceSection.tsx:86` builds `id=...-why` but no control uses `aria-describedby` for it; wire it to add/keep (as `MatchRowView` does at
  its `reasonId`).
- `MatchSurfaceSection.tsx:78` prints one line per item; six cushions repeat the same line six times on a phone. Group equal `where + size` lines
  ("kanepenin ustunde x 6").
- `surface.summary` says "0 esya grubu icin oneri" when nothing is left or only NO_PRODUCT rows exist (`:27`); use a "Bekleyen oneri yok" string.
- Add button while `busy` only carries `aria-disabled` (`:125`); no visual busy cue (`aria-disabled:opacity-50` class missing).
- Row does not warn that a "kanepenin ustunde" item needs the sofa replaced first; the tray says it later ("Once kanepe yerine bir urun yerlestir").
  A one-line hint in the add status would save a tap. The add path also ignores the plan quota that the hand-off path checks
  (`placeDecision`), so chips can be added that later fail with "plan siniri".
- A placed key stays "Yerlestirildi" for ever, also after the user deletes the guest (`placedKeys` has no TTL by design). Say "Yerlestirildi" only
  as history, or let `reverted` clear a placed key (owner decision).
- `buildSurfaceRows` calls `keyPlaced` per item (localStorage read + sanitize each time, 30 items, in banner and sheet memos). Read the record once
  per build.
- tr strings: ASCII apostrophe in "Yerlestirilecekler'e/'de" while the file mostly uses the typographic one (`Vendor’a`); the test, e2e and spec use
  ASCII, so change all together or keep. `on.storage` "dolabin ustunde" also covers shelves (heading says "raf"): "dolabin/rafin ustunde".
  Lights lines read tersely ("tavana yerlestirilen 1"); "Taramada 2 spot, 1'i tavana yerlestirildi" reads better. en: "Add to To place" is awkward
  (tray title is "To place"): "Add to the To place list".
- Key parity: all new keys exist in both files (checked by script); the existing `_one/_other` gaps are old and not from this commit.
- `hasScan` now true for every CAPTURE room (`EditorPage.tsx:282`): a scan with no objects polls, and shows "Taranan esyalar eslestiriliyor..."
  while a run is queued. Acceptable (one request, 404 handled), note for the banner copy.
- `pollTick` after `refreshMatch` can leave two timer chains (old tick in flight when `startPolling` runs); P1c leftover, harmless because both end
  at READY.
- Same `data-testid`/duplicate ids: `pending-error-<productId>` repeats for same-product chips; use the entry id.

## Checked and fine (evidence)
- No automatic scene change: no effect in `MatchSurfaceSection`/`MatchLightsSection`; `removeDefaultSpots` only in an `onClick`; vitest "rendering never
  calls it" asserts `past.length === 0`. `keepSurface`/`reopenSurface`/`addSurfaceToTray` touch decisions and the tray only (test "changes no scene").
- Decisions: `keyPlacedDecision` checks `proposal.surface` contains the key and sends `ui.runId`; `keepSurface` acts on `openItems` only; reopen on
  `keptItems`; batch is per run (`flush`), key shape `s-<uuid>` parsed by `SURFACE_KEY`. E2E asserts exactly `[[KEY_1,'accepted']]`.
- Lifecycle: effect installs lookup/hook after `reset`, cleanup stops polling, clears both hooks and resets the store (flushes queued decisions
  first). `applied` is a per-instance ref and no surface path claims anything, so a remount cannot double-apply; chip ids are deterministic, so a
  re-add cannot duplicate.
- Counts: banner and sheet use the same `buildSurfaceRows` inputs (decisions, tray keys, `keyPlaced`) and `openSurfaceRows` (addable open rows).
  The light counts use visible DETECTOR marks only, `placed` needs an entry plus a MATCH replacement; the note is always shown.
- Text honesty: reason line says "Yalnizca olcu karsilastirildi: fotograf yok"; every candidate carries "Yaklasik"; add says "eklendi", never
  "yerlestirildi"; full tray reports "N eklenemedi" with the reason.
- A11y: sections are `section aria-labelledby` with h2, rows `li aria-labelledby` with focusable h3, buttons named "action: row" and `min-h-11`,
  `aria-pressed` on the choose buttons, live region `role=status` in the sheet; disabled while stale. Colour classes (`ink-700`, `ink-100`,
  `emerald-600/700`) are the ones P1c/P2 use. Tray container is `inset-x-3` with `overflow-x-auto` inside, above the safe-area offset.
- E2E asserts real behaviour (real store, real placement maths: seat plane y 0.45, x 2.8, MANUAL origin, parent item, PATCH body); the mock only
  stands for the API. Missing coverage: tray full, stale, reload, default-spot tap, keyboard path.
