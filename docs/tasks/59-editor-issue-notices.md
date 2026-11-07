# Task 59: editor issue notices fade out, plus a status button and an issues panel

ClickUp z8tj1hu2d5 (owner, 2026-11-02). Branch `feature/editor-notices` from main `d941b504`. Web, plus one exported
scene-engine predicate (no schema or API change).

**Rev 2 (2026-11-04):** owner answers to Q1-Q4 and the architect review applied. Changes from rev 1: the phone status
button moves to the top bar (Kaydet and Özet go icon-only), freshness keys drop severity and build on the engine's
`issueKey`, `loadSeq`/baseline rules replace the "refresh" semantics, freshness state lives in its own small store, the
3D ring fade is cut (rings unmount, pills fade), the issues panel opens only from a manual save, and
`OPENING_ABOVE_CEILING` entries come from an engine predicate.

## 1. Current code (verified on d941b504)

- **Issue pills never leave.** `EditorShell.tsx:76-85` derives `blocks` (through `groupIssues`) and `warnings` from
  `store.validation`. `EditorShell.tsx:256-275` renders up to 2 red and 2 amber pills (`<p>`, `pointer-events-none`,
  not a live region) for as long as the issue exists. They are hidden in FLOOR_PLAN and read-only.
- **Item markers never leave.** `three/Viewport.tsx:131-136` builds the `blocked` and `warned` id sets, and
  `three/Viewport.tsx:178-179` passes them to `PlacedItemMesh`. `three/PlacedItemMesh.tsx:199-201` draws
  `SelectionRing` (`:1119-1142`, a 28 % opacity footprint decal, red `#b3261e` / amber `#b7791f`). The 2D plan draws a
  red stroke for BLOCK items (`FloorPlanView.tsx:259-264`).
- **One-off refusals already time out.** `PlacementNotice.tsx:7-28` (`noticeDuration`): 4 s by default, 10 s for
  family-swap undo, and length-based up to 20 s for recess copy. `:38-53` pauses on hover/focus, and `placementNoticeSeq`
  restarts the timer.
- **Notices that must stay:** `saveError` (`EditorShell.tsx:240-254`), the structure-move and shell-action errors
  (`:135-148`), `placeNotice` / `spotsNotice` (`:229-238`), and the 61-H room-form errors (`room-errors` in
  `sheets/DimensionsTab.tsx`, raised from `openingAboveCeilingText`, `issues.ts:90`).
- **Issue shape.** `PlacementIssue { code, severity, itemIds, message, details }` (`scene-engine/validation.ts:239-247`).
  Shell problems carry no shell id. `OPENING_ABOVE_CEILING` (`validation.ts:1134-1146`) and `WALKWAY_CLEARANCE`
  (`:1183-1185`) have `itemIds: []`, as do some design-level run/slot issues (`customFurniture.ts:126-196`).
  `OPENING_FRAME_COLLISION` and `STRUCTURE_COLLISION` name the product item.
- **Helpers to reuse:**
  - `issueKey` (`editor.store.ts:1250-1252`, private, code plus sorted itemIds);
  - `select` (`:2185`) and `selectShell` (`:2379`);
  - `requestCamera('focus')` (`:2492`), which `CameraRig.tsx:155-169` frames on `selectedId` only;
  - `Sheet` (`sheets/Sheet.tsx:51-56`): a floating card on md+, a non-modal 3-snap bottom sheet on a phone, with focus
    moving in and back out;
  - `editorShortcuts.ts:76-79`: Esc closes any open sheet;
  - `nameOf` (`sheets/DimensionsTab.tsx:42`).
- **Save.** `EditorPage.tsx:95-140` `doSave`. A BLOCK only stops a save on the server (`PLACEMENT_BLOCKED`,
  `:131-132`), and the result is a persistent `saveError`.
- **Top bar on a phone is already full.** On a 390-412 px screen the measured estimate is: menu 44 + Save pill ~104
  ends near x=180, and the total pill (`EditorShell.tsx:199-226`, ~186 px) starts near x=192. A 44 px button next to
  Kaydet does not fit.

## 2. Behaviour

### 2.0 Owner answers (2026-11-04)
- **Q1 phone:** the status button sits in the top bar. On phones "Kaydet" and "Özet" become icon-only. Desktop is
  unchanged: the button is right of Kaydet.
- **Q2 timing:** 8 s for pills and markers, 6 s for one-off refusals. Hover or focus pauses.
- **Q3 old design with issues:** quiet, button only.
- **Q4 panel:** non-modal side panel / bottom sheet. Tapping an entry selects the item and focuses the camera; the
  panel stays open.

### 2.1 Issue identity and freshness (new module `editor/issueFreshness.ts`)
- **Key.** `issueNoticeKey(issue)` = scene-engine `issueKey` (`customFurniture.ts:69`: code, sorted item ids, runId,
  reason, key) plus `details.kind`. Severity is **not** part of the key: when an issue changes severity its entry is
  re-toned, not re-announced. The store's private swap `issueKey` (`editor.store.ts:1250`) is left untouched. Two run
  issues with `itemIds: []` but different `runId`s do not collide.
- **Issue list.** Freshness, pills, markers, the badge and the panel all read the same list: `groupIssues` over every
  `validation.issues` entry (recess-overlap BLOCKs merge per host, everything else passes through).
- **State.** A small separate zustand store (`useIssueNoticeStore`) holds `fresh: Record<key, expiry ms>`,
  `leaving` (keys fading out), `paused`, the previous key set and the last seen `loadSeq`/`issueBaselineSeq`. No new key
  in `editor.store`'s view state, so `VIEW_ONLY_KEYS` (`three/Lights.tsx`) needs no change.
- **Diff rule.** `useIssueNotices()` (mounted once by `EditorShell`) calls `sync(issues, { loadSeq, baselineSeq,
  dragging }, now)` whenever `validation` changes:
  - a key not in the previous set becomes fresh until `now + ISSUE_NOTICE_MS` (8000);
  - a key that persists is unchanged; a key that disappears is dropped;
  - **a key that disappears and comes back is new** (no refresh semantics);
  - **load:** `editor.store` gets a `loadSeq` counter bumped by `load` (also reached by a full page reload after a
    conflict). A changed `loadSeq` is baseline-only: nothing becomes fresh and the old fresh set is cleared, so an old
    design opens quietly with only the status button (Q3);
  - **save / room relevel:** `markSaved`'s revalidation (`editor.store.ts` ~3931) and the `setRoom` relevel (~3965, also
    the 409 conflict reload of a captured-object retype) bump `issueBaselineSeq`. A changed `issueBaselineSeq` is a new
    baseline: disappeared keys are dropped, new keys are not fresh, so no pill pops after an autosave or a room
    relevel;
  - **dragging:** while `dragging` nothing is evaluated and the pre-drag key set is kept. Drag end (`setDragging(false)`)
    and `cancelDrag` both write the settled validation with `dragging: false`, which is diffed against the pre-drag set.
- **Timers.** One timeout to the earliest expiry (fresh or leaving). Hover or focus in the pill stack pauses: the
  timeout is cleared. Resuming sets **every** fresh expiry to `now + 8 s` (WCAG 2.2.1), so a pause that spans an expiry
  still gives the full 8 s after leaving.
- **Fade.** An expired key moves to `leaving` for 300 ms: its pill fades out with a CSS opacity transition
  (`motion-safe` only), its marker unmounts at once. A fixed issue's pill goes immediately.

### 2.2 Notices (pills)
- They render only fresh (and leaving) issues: at most 2 BLOCK + 2 WARNING, BLOCK first, newest first.
- Each pill is a `button` (`pointer-events-auto`, min height 32 px, 44 px hit area through a transparent outline
  padding). The stack stays `pointer-events-none`. Tapping a pill opens the issues panel scrolled to that entry.
- **Pause:** hover or focus anywhere in the pill stack pauses every pill and marker (2.1 Timers).
- **Announcements:** one polite announcement per validation diff with new keys: "2 yeni sorun: A; B" (at most 2 issue
  texts), "Yeni sorun: A" for one. It is rendered by `EditorAnnouncements` (`capturedAccessibility.tsx:13`) in its own
  `role="status"` region so it does not compete with the selection message.
- `PlacementNotice` `BASE_MS` goes from 4000 to 6000 (Q2). The 10 s undo and the recess length formula stay.
- **Never auto-dismiss:** `saveError`, the structure-move and shell-action errors, `placeNotice` / `spotsNotice` and
  61-H `room-errors`. Untouched.

### 2.3 Markers
- A marker (the item's footprint ring / the 2D red stroke) is visible when its issue is fresh, **or** the issues panel
  is open, **or** the item is hovered (`hoveredItemId`), **or** the item is selected (a selected item keeps its ring in
  the severity colour).
- Pure `visibleIssueIds(issues, fresh, { panelOpen, hoveredId, selectedId, readOnly })` returns `{ blocked, warned }`;
  `readOnly` (shared view, outdated scene) returns empty sets. It replaces `Viewport.tsx:131-136` and the
  `FloorPlanView.tsx:259-261` stroke rule.
- **Cut (architect 7):** no 3D ring fade. `PlacedItemMesh` already mounts `SelectionRing` only while
  selected/blocked/warned, so a ring that is not visible is unmounted (no per-ring `useFrame`).

### 2.4 Status button (`IssuesStatusButton`)
- **States:** red `bg-danger-600` + white `CircleAlert` with at least one BLOCK; amber `bg-warning-600` + white
  `TriangleAlert` with only warnings; not rendered with no issues, in read-only or while walking. Visible in FLOOR_PLAN.
- **Component:** `Fab size="sm"` (44 / 48 px) with a count badge (top right, `min-w-[18px]`, `bg-ink-950 text-ink-50
  text-[11px]`, `aria-hidden`, "9+" above 9). **The badge count equals the number of listed panel entries** (an
  `OPENING_ABOVE_CEILING` issue counts once per opening).
- **A11y:** name `editor.issuesPanel.button` = "2 hata, 1 uyarı" (plural parts, a zero part omitted: "1 uyarı");
  `aria-haspopup="dialog"`, `aria-expanded`, `aria-controls="editor-issues-panel"` while open,
  `data-testid="issues-button"`, `data-tone="danger|warning"`. A tap toggles the panel.
- **Placement:** in the top-left group directly right of Kaydet on every width.
- **Phone top bar** (`EditorShell.tsx:178-226`, below md):
  - Kaydet is an icon button with `aria-label={t('common.save')}`; it keeps `aria-describedby="editor-save-status"` and
    shows a visible dirty dot (`aria-hidden`) while there are unsaved changes;
  - Özet is an icon button with `aria-label={t('editor.summary')}`;
  - the price button keeps its visible price; its aria-label includes the value ("Genel toplam: ₺…");
  - the gaps shrink to 8 px and the price may truncate before it would overlap the status button (E2E at 360 px).
  - md+ keeps the text pills exactly as before.

### 2.5 Issues panel (`IssuesSheet`)
- A new `Sheet` kind `'issues'` rendered through `Sheet` (non-modal card on md+, bottom sheet at `half` on a phone),
  titled "Sorunlar", `id="editor-issues-panel"`. Esc closes it (`editorShortcuts.ts:76`) and focus returns to the
  opener (Sheet already does this).
- On open the panel heading takes focus (`Sheet` gets an optional `focusTitle`), including the auto-open after a BLOCK
  refusal.
- **Content:** "Hatalar (N)" then "Uyarılar (M)", live from the issue list (a fixed issue's entry disappears). Empty
  state "Tasarımda sorun yok"; the panel stays open until closed.
- **Entry:** a ≥ 44 px `button` row with a severity icon, a bold label (product names through `nameOf`, two joined as
  "A · B"; an opening "Kapı, duvar 2") and the `issueText` message. `data-testid="issue-entry"`, `data-code`,
  `data-key`.
- **Tap:** focus stays in the panel and the panel stays open (Q4).

  | Issue | Action |
  |---|---|
  | Has `itemIds` | `select(itemIds[0])`, then `requestCamera('focus')` in ORBIT / DOLLHOUSE / TOP_DOWN. In TOP_3D, ELEVATION and FLOOR_PLAN the camera focus is a no-op (`CameraRig.tsx:157`), so it only selects. |
  | `OPENING_ABOVE_CEILING` | One entry per opening from the exported engine predicate `roomOpeningsAboveCeiling(room)` (the validator uses the same function; the UI never re-implements the rule). Tap = `selectShell({ kind: 'opening', id })`. Camera focus on openings is cut (optional per architect 11). |
  | Other `itemIds: []` issues | Plain text, not a button. |

### 2.6 BLOCK on save
- The panel opens **only** from `saveNow` (the Kaydet button) and Ctrl+S after a `PLACEMENT_BLOCKED` refusal, never
  inside `doSave`: autosave and `flushDesignSave` (the 61-H room form, which must keep `sheet === 'room'`) never open
  it. The persistent `saveError` stays.
- No client pre-check: Kaydet stays enabled and the server stays the authority.

## 3. Test plan

**Unit (Vitest):**
- `issueFreshness.test.ts`: a new key is fresh for 8 s; a persisting key is not refreshed; a key that disappears and comes
  back is new; the `loadSeq` baseline is quiet; a `issueBaselineSeq` change (markSaved, setRoom) adds nothing new but
  drops disappeared keys; a severity change re-tones without a new freshness; dragging is ignored and the drag-end and
  `cancelDrag` diffs work; two `itemIds: []` run issues with different `runId`s do not collide; CHAIR_UNDER_TABLE vs
  ITEM_OVERLAP keys differ; pause/resume, including "a pause spanning an expiry then leaving gives the full 8 s";
  `visibleIssueIds` matrix (fresh / panel / hover / selected / read-only); entries and counts (opening expansion).
- Store integration: after `load`, `markSaved` and `setRoom` no key is fresh; drag end and `cancelDrag` diff against the
  pre-drag set.
- `IssuesStatusButton.test.tsx`: hidden at 0 issues, red with any BLOCK, amber with warnings only, badge count and
  "9+", names "2 hata, 1 uyarı" and "1 uyarı", hidden in read-only and walkthrough.
- `IssuesSheet.test.tsx`: errors before warnings; entry tap calls `select` + `requestCamera('focus')` and focus stays;
  no camera request in TOP_3D; the opening entry calls `selectShell`; an `itemIds: []` entry is not a button; an entry
  disappears with its issue; Esc closes.
- Pills (fake timers): gone after 8 s; hover/focus pauses; one announcement per diff.
- `EditorPage.issues.test.tsx`: a manual save and Ctrl+S with `PLACEMENT_BLOCKED` open `'issues'`; autosave does not;
  `flushDesignSave` keeps `sheet === 'room'`.
- `PlacementNotice.family.test.tsx`, `recessUI.test.tsx`, `SurfacePlacementUI.test.tsx`: 4000 → 6000.

**Playwright** `e2e/issue-notices.spec.ts`, mobile (Pixel 7) + desktop. Seed: a room with a door and two chairs; the
store moves one chair into the door swing (BLOCK) and the other onto it (WARNING).
- Pills visible, then gone within 10 s; `visibleIssueIds` (read through the store) empty after expiry.
- Button `data-tone="danger"`, name "1 hata, 1 uyarı"; panel lists 2 entries; markers back while open.
- Entry tap selects the item, keeps the panel open and focus inside it.
- Fix the BLOCK: `data-tone="warning"`; fix the overlap: button hidden.
- Manual save with the BLOCK opens the panel.
- Desktop: the button is right of Kaydet. Mobile 360 px with a long price: the price box does not overlap the button.
- Evidence: `docs/tasks/59-evidence/*-{desktop,mobile}.png` (pills, button red/yellow, open panel, phone top bar).

## 4. Risks
- **Tappable pills over the canvas:** small and centred; the stack stays `pointer-events-none`.
- **Long kitchen runs:** the panel scrolls; the badge caps at "9+".
- **Grouped recess BLOCKs:** the merged issue's key changes as pairs merge, so a new pair makes the group fresh again.
- **Baseline after `setRoom`:** a room edit that creates new issues shows them in the button and panel but pops no pill
  (architect 2, deliberate).

## 5. Implementation notes (2026-11-07)

- **Files.** New: `editor/issueFreshness.ts` (pure diff/expiry/pause rules, `visibleIssueIds`, `issueEntries`,
  `useIssueNoticeStore`), `editor/IssueNotices.tsx` (`useNoticeIssues`, `useIssueNoticeClock`, `useVisibleIssueIds`,
  `IssuesStatusButton`, `IssuePills`, `useIssueAnnouncement`), `editor/sheets/IssuesSheet.tsx`. Changed: `EditorShell`
  (top bar, pills, panel), `EditorPage` (`runSave` / `doSave` / `saveNow`), `editor.store` (`'issues'` sheet,
  `loadSeq`, `issueBaselineSeq`), `Sheet` (`id`, `focusTitle`), `Viewport` and `FloorPlanView` (markers),
  `capturedAccessibility` (second polite region), `PlacementNotice` (6 s), `DimensionsTab` (`nameOf` exported),
  scene-engine `validation.ts` (`roomOpeningsAboveCeiling`, used by the validator itself), TR/EN locales.
- **Module name.** The pure module is `issueFreshness.ts`, not `issueNotices.ts`: macOS's case-insensitive file system
  treats `issueNotices.ts` and `IssueNotices.tsx` as the same import path (TS1261).
- **Seq counters.** `loadSeq` and `issueBaselineSeq` live in `editor.store` (they must be bumped atomically with the
  validation they describe); the freshness itself lives in `useIssueNoticeStore`. Both counters change only together with
  `scene`/`validation`, so `VIEW_ONLY_KEYS` is unchanged. The design conflict reload is a full page reload (`load`); the
  captured-object retype's 409 reload goes through `setRoom` (a baseline).
- **Severity re-tone.** A key keeps its freshness when only its severity changes; pills, markers and the panel read the
  current severity.
- **Pill fade.** An expired pill stays 300 ms with `opacity-0` (`motion-safe` transition), `aria-hidden` and
  `tabIndex=-1`, then unmounts; its marker goes at once. Pills fade in with the existing `animate-toast-in`
  (`motion-safe`). The 44 px hit area is a transparent `::after` band 6 px above and below the 32 px pill.
- **Pill visibility.** Pills keep the old rule (hidden in read-only and FLOOR_PLAN, still shown while walking); the
  button is hidden while walking.
- **Phone panel.** An entry tap keeps the sheet at its height (no drop to `small`): at small the content is inert and focus
  would leave the panel (architect 10). The selected item stays visible above a half sheet.
- **Opening entries.** Tap selects the opening shell only; camera focus on openings is cut (architect 11).
- **Long totals.** Below md the total pill is capped at `100% - 188px` and the price truncates with an ellipsis before it
  could reach the status button (its full value is in the aria-label). At 360 px a total of ₺296.296.296 truncates
  (`59-evidence/topbar-360-mobile.png`); realistic totals (₺29.400 in the evidence) show in full.
- **Announcements.** `EditorAnnouncements` renders a second `role="status"` region (`data-testid="issue-announcer"`)
  so a selection message never hides a new-issue announcement; nothing is announced in read-only views.
- **Evidence.** `docs/tasks/59-evidence/{pills,button-danger,panel-open,button-warning}-{desktop,mobile}.png` and
  `topbar-360-mobile.png`.

## Review fixes

- **Drag baseline.** `syncNotices` records a `baselineSeq` change seen while dragging (without touching `known`), so a save
  or `setRoom` mid-drag no longer turns the drop's new issue into baseline.
- **Touch pause.** The pill stack pauses on `onPointerEnter`/`onPointerLeave` only for `pointerType === 'mouse'` (mobile
  browsers emulate `mouseenter` on tap and never send `mouseleave`); a pill tap also clears hover. Focus pause unchanged.
- **Announcements.** The announcement text is snapshotted when a diff's `seq` first renders (a later product-name change
  cannot re-announce), and the region renders `<span key={seq}>` so an identical message is announced again.
- **Early timer.** The timeout is scheduled `deadline - now + 1` and `expireNotices` treats `expiry <= now + 5` as expired.
- **Panel markers.** `useVisibleIssueIds` derives `panelOpen` as `sheet === 'issues' && !readOnly && cameraMode !== 'WALKTHROUGH'`
  (chosen over closing the sheet: one place, no store side effect).
