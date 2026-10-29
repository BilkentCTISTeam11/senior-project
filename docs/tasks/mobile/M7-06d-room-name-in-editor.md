# M7-06d — Room name in the editor menu (web)

Status: open. Branch `feature/mobile-m7`.

This is a small change to the shared web editor; announce it in the M7 PR. AGENTS.md scope rule: this spec
explicitly allows these `apps/web` files and no others:
- `apps/web/src/editor/chrome/EditorMenu.tsx`;
- `apps/web/src/editor/sheets/DimensionsTab.tsx` (minimal diff; it also changes on `feature/editor`);
- `apps/web/src/embed/EmbedHost.tsx` (one selector);
- `apps/web/src/i18n/locales/en.json`, `tr.json` (new keys only);
- new or updated tests next to these files.

**Rules:** no dependencies, do not commit, do not restart servers.

## Why
- M7 phone test B2: the owner could not rename the room from inside the editor.
- The field exists but is hidden (Customise → Customise room → Dimensions tab, `DimensionsTab.tsx` ≈ 94, 157,
  198–204).
- The editor menu shows only the **design** name (`EditorMenu.tsx` ≈ 59–66, `useEditorStore` `name` / `setName`).

## What to build

### 1. EditorMenu: a "Room name" field below the design name
**Reading the name:**
- `roomId` comes from `useEditorStore((s) => s.roomId)` (`editor.store.ts` ≈ 49).
- The name comes from `useRoom(roomId)` (`editor.api.ts` ≈ 69–74, `staleTime: Infinity`). The store holds no room
  name.
- While the query is loading or has no data, show no field.

**The field:**
- A local draft is initialised from the query, with the same input styling as the design-name field.
- Commit on **blur** or **Enter** (not on every keystroke):
  - `value.trim()`; if it is empty, or longer than 80 characters (`UpdateRoomDto` 1–80), restore the saved name and
    show an inline error. The server does not trim.
  - If the trimmed value equals the current name, do nothing.
  - Otherwise call `useUpdateRoom().mutateAsync({ id: roomId, input: { name } })` with **name only**. A name-only
    PATCH is allowed (`room.dto.ts` ≈ 117).
  - On success, `queryClient.setQueryData(['room', roomId], result)`. `useRoomMutation` does not invalidate
    `['room', id]` (`rooms.api.ts` ≈ 81–84); it already invalidates the rooms list.
  - On failure, restore the saved name and show the existing generic error pattern (inline text or toast; reuse
    what the editor already uses).
- **Never** call `setRoom` or `setName`. `setRoom` sets `dirty` (`editor.store.ts` ≈ 657), which would trigger
  autosave and a version bump.
- While the request runs, disable the field. Escape cancels the edit (restores the draft) before the menu's own
  Escape handling closes the menu.
- Accessibility: a visible label "Room name" / "Oda adı", `aria-invalid` and the error tied to it with
  `aria-describedby`.

### 2. DimensionsTab stale-name fix (smallest diff)
**Bug:**
- `const [name, setName] = useState(roomQuery.data?.name ?? '')` (≈ 94) is read once at mount.
- Save sends `name` whenever it differs from the cache (≈ 157).
- After a rename from the menu, saving dimensions writes the old name back.

**Fix:**
- Add `nameTouched` (set in the name field's `onChange`).
- Send `name` only when `nameTouched` and the trimmed value differs from `roomQuery.data?.name`.
- Also re-sync the draft from `roomQuery.data?.name` while the user has not touched it.

Keep the diff to a few lines.

### 3. Embedded host-back closes the menu
- `EmbedHost.tsx` ≈ 79 checks `document.querySelector('[role="menu"]')`, but `EditorMenu` is a `role="group"`
  disclosure (`EditorMenu.tsx` ≈ 52).
- Add a stable marker, e.g. `data-editor-menu-open` on the open panel, and include it in the selector. Host-back then
  closes the editor menu with the same Escape dispatch.
- Do not change `role`; the comment at `EditorMenu.tsx` ≈ 14–18 explains why.

### 4. i18n
New keys only: `editor.roomName` ("Room name" / "Oda adı") and an error key if no suitable one exists.

## Tests (vitest, next to the files)
- **EditorMenu:**
  - shows the room name from the query;
  - blur with a new value sends PATCH `{name}` only;
  - Enter commits;
  - whitespace or empty restores and does not call the API;
  - the same name does not call the API;
  - API failure restores;
  - the store is not marked dirty;
  - the `['room', id]` cache is updated.
- **DimensionsTab:** after an external cache rename, saving dimensions does not send `name` (or sends the new one
  only if touched).
- **EmbedHost:** host-back with the editor menu open dispatches Escape (the menu closes) instead of navigating.

## Verify
- Web: lint and typecheck for the touched files, plus the web unit tests (`pnpm --filter @keyif/web test`; check the
  script name).
- Mobile: full `test:e2e:web` (the editor runs inside it).
- Known failures on `main` (web lint `Field.tsx:105`, web typecheck `favorites.api.ts`) are reported, not fixed.

Write `docs/tasks/mobile/M7-06d-verification.md` with results and owner steps:
1. On the phone, open a design → menu → Room name → rename → tap outside.
2. Go back to My Rooms: the new name is shown.
3. Open Dimensions and save: the name stays.
4. Android back with the menu open closes the menu.

## Architect review (must follow; overrides anything above)
1. **i18n.**
   - Reuse the existing `editor.roomNameLabel` (en/tr ≈ 2669, already used by DimensionsTab ≈ 198); do not add
     `editor.roomName`.
   - Add only `editor.roomNameInvalid` for the 1–80 error.
   - The input gets `maxLength={80}`, as in DimensionsTab ≈ 201.
2. **No effect-based re-sync.** react-hooks 7 `set-state-in-effect` fails lint. Use a nullable draft in **both**
   DimensionsTab and EditorMenu:
   - `useState<string | null>(null)`;
   - `value={draft ?? roomQuery.data?.name ?? ''}`;
   - send only when `draft !== null && trimmed && trimmed !== roomQuery.data?.name`.

   This replaces `nameTouched` and the re-sync. Keep the hooks above DimensionsTab's early return (≈ 107).
3. **DimensionsTab conflict.** Change only the `name:` expression at ≈ 157 plus the state line. That line borders
   `feature/editor`'s hunk, so a manual merge is expected later.
4. **Errors.** Use the editor's pattern, `<Alert tone="danger">` with `toErrorText(t, error, scope)`
   (`src/lib/errorText.ts`, as in DimensionsTab ≈ 177). No toast.
5. **Escape.** The input's `onKeyDown` handles Escape: revert the draft and call `e.stopPropagation()`, so the first
   Escape only reverts and the menu stays open. A second Escape closes the menu as today.
6. **Closing with a draft.**
   - Tapping the backdrop blurs first, so the draft is committed.
   - Host-back unmounts the input, and its draft is **discarded**. Test that host-back sends no PATCH.
   - The commit must not depend on component state after unmount: `setQueryData` runs in the `mutateAsync` chain
     with captured ids.
   - Never push `result.document` into the store.
7. **Tests.** Use `react-dom/client` `createRoot` + `act` + `// @vitest-environment jsdom`, like
   `EmbedHost.test.tsx`; there is no testing-library. Wrap with a `QueryClientProvider`. Add:
   - Escape reverts without an API call;
   - host-back closes the menu through the new `data-editor-menu-open` selector;
   - DimensionsTab sends the new name only after it is edited.
8. **Commands.**
   - Lint: `pnpm exec eslint <touched files> --max-warnings 0` from the repo root (`apps/web` has no lint script).
   - Typecheck: `pnpm --filter @keyif/web exec tsc -b --noEmit`.
   - Tests: `pnpm --filter @keyif/web test`.
9. Update the EmbedHost ≈ 80 comment together with the selector.
