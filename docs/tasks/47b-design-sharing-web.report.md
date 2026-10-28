# 47b — Design sharing web report

Implemented on `feature/sharing`, based on API commit `af21c44`. No commit made. API, migrations, mobile sources, other worktrees and other databases were not changed. Local API checks used `keyif_sharing` and Valkey database 2.

## Result

Owners can create, copy and revoke public links and single-use copy invites from the editor or My Rooms. The editor dialog additionally offers PNG sharing. Public links mount the shared editor shell without authentication and with editing disabled; authenticated copy-invite recipients can preview and accept a copy, with translated invalid, own-design and quota errors.

The public page retains cameras, 2D, walkthrough, reset and cost controls. It hides Save, dirty state, editing sheets, ToolRail and undo/redo. It mounts no owner autosave, editing shortcuts or unload guard. Cost lines link to `/products/:slug` in a new tab. Public requests omit cookies and Authorization and never refresh credentials on 401. Invalid links and retryable failures have separate UI. Page title and noindex metadata are restored on unmount.

## Read-only guard

`editor.store.ts` has a single guard helper applied centrally to every store action except the exported `VIEWER_ACTIONS` allowlist. New actions are denied by default in read-only mode. The allowlist permits loading, camera/navigation state and opening sheets; `openSheet` separately permits only the cost sheet or closing it. Guarded creation actions retain their empty/null return contracts, and blocked actions do not invoke callbacks or change state. Every load resets readOnly; ordinary owner loads restore editing. Public cost uses the API's cost summary.

The store guard is backed by renderer gates in Viewport, FloorPlanView, RoomShell, DraggableOpening and SunHandle. Selection and geometry click paths cannot turn on editor controls. Tests enumerate every guarded action, assert unchanged state, check allowed viewer actions and verify a normal load restores editing. Owner loading also cancels stale requests on unmount so a late response cannot override the public viewer.

## Image and mobile contract

Capture re-renders the current scene and camera, reads the canvas in the same tick, and caps the long edge at 2048 pixels using an offscreen 2D canvas when necessary. `preserveDrawingBuffer` is not enabled. Registration is cleaned up and renewed when the Canvas remounts between camera types. Floor-plan capture is disabled with an explanation. PNG filenames use an ASCII slug, a UTC date and a `design` fallback.

Exact message for the mobile team:

```ts
{ type: 'share/image', filename: string, mimeType: 'image/png', dataBase64: string }
```

`dataBase64` contains standard base64 only, without a `data:` prefix. The web protocol validates this message; tests cover acceptance and malformed payloads. Mobile's protocol and native implementation were not edited. Embedded delivery uses this bridge; standalone delivery uses file Web Share when supported, otherwise an object-URL download. Cancelling the native share sheet is ignored.

## Verification

1. `pnpm --filter './packages/*' build && pnpm --filter @keyif/web build` — exit 0. All four package builds and the Vite web build succeeded. Vite reported bundle-size/plugin-timing warnings; these were non-fatal. Web build output is retained at `/tmp/47b-web-build.log`.
2. `pnpm lint && pnpm typecheck && pnpm test` — passed. ESLint completed with zero warnings; all workspace typechecks passed. Vitest output: 13, 16, 8, 226, 2 and 197 tests passed across the workspace packages/apps (462 total). Mobile Jest: 8 suites, 47 tests passed. Root test output from the first successful run is at `/tmp/47b-root-tests.log`. The same required command was rerun after correcting fresh Playwright contexts' baseURL.
3. `pnpm --filter @keyif/api test:e2e > /tmp/47a-e2e.log 2>&1` — executed alone, exit 0. Output: `Test Files 7 passed (7)`, `Tests 53 passed (53)`, duration 29.68s. The fixed log path was preserved.
4. Playwright desktop and mobile execution **skipped**, as required when ports are occupied. `lsof -nP -iTCP:5173 -iTCP:3000 -sTCP:LISTEN` showed node PID 6852 on localhost:5173 and node PID 6877 on :3000. Those processes were left untouched. `pnpm --filter @keyif/web test:e2e --list` passed and discovered 130 tests in 27 files, including all three new sharing scenarios in both projects. Existing editor, walkthrough, rooms and embed browser specs were not executed; their browser regression status remains unverified.
5. Live smoke used this worktree's API on :3002. `bash tmp/47b-smoke.sh` called curl to register a test owner, create a room, create a design, create a share and fetch it without credentials. Output: Register 201, Room 201, Design 201, Share 201, Anonymous public response 200. Response saved to `/tmp/47b-public.json`. Then `VITE_SHARE_SMOKE_RESPONSE="$(cat /tmp/47b-public.json)" pnpm --filter @keyif/web exec vitest run src/pages/SharePage.test.tsx --exclude 'e2e/**'` passed: 1 file, 4 tests. The actual SharePage and EditorShell mounted from that real payload, readOnly was true, editing actions were blocked, editor controls were absent, 2D switching and cost dialog worked, credentials were omitted and title/noindex cleanup worked. Companion tests cover 404, retry UI and no refresh on 401. Only Viewport's WebGL renderer was mocked. This does **not** verify real GPU rendering, browser PNG capture, native Web Share, actual clipboard permissions or native bridge delivery.

A direct web Vitest invocation initially collected Playwright specs because that package's generic test command does not exclude e2e; its 197 unit tests passed, but Playwright suites cannot run under Vitest. The required root command correctly excludes `e2e/**` and passed. An earlier test-only Node type import was replaced with Vite's environment payload injection before the successful typechecks.

## Manual test steps for the reviewer

These browser steps remain for the reviewer because the shared ports were occupied.

1. Open an owned design containing a product. Open Menu → Share. In Link, create each expiry type, copy the URL, check the announced toast and active-link list. Revoke a link. In Copy to account, create and copy an invite, check its seven-day/single-use explanation and cancel another active invite. Verify Image is present here but absent when opening Share from a My Rooms design row. Use Tab/Shift+Tab to check focus trapping, arrows/Home/End for tabs, Escape to close and focus restoration.
2. Change the design without saving, reopen Share and check the last-saved-version warning on Link and Copy tabs. Save from the warning and check the existing save flow completes. Confirm public links show the last saved version before saving and the updated version afterwards.
3. Open a copied public link in a fresh guest context at desktop and phone widths. Check title, read-only badge and registration CTA; in a signed-in context check the My Rooms CTA. Orbit and reset, switch 2D/3D and other cameras, enter/exit walkthrough, and open cost. Check product links open the product page in a new tab. Click products, walls, structures and openings; try dragging, Delete, undo/redo and save shortcuts. No selection/edit controls, mutations, autosave or dirty-unload prompt should occur. Camera/navigation controls should still work.
4. Revoke that link as owner, then reload the guest page. Check the friendly invalid-link message and home link. Try an invented token; simulate a network failure and check Retry.
5. Open an invite while signed out, use the existing login gate and verify login returns to that invite. Check design name, room name, item count and expiry. Accept as a new account and confirm navigation to a new editable design with identical items. Revisit the same code and check invalid/used feedback. Repeat preview while already signed in; test accepting one's own design, and vendor/admin recipients if available.
6. With a free recipient already holding a room, accept a fresh invite from another owner. Check the translated action, used and limit numbers and the link to Plans; no copy should be created.
7. In each 3D camera, share an image. Check a nonempty valid PNG, slug/date filename and maximum 2048-pixel long edge. Switch perspective/orthographic modes and repeat to verify capture re-registration. In 2D, check the disabled control and explanation, with no camera switch. On a device supporting file Web Share, check sharing and cancellation. In an embedded host, inspect the exact bridge message and base64 payload.
8. Switch TR/EN and repeat share, invite, quota and invalid-link states. Check labels, announcements, dates and responsive dialog layout in both languages.

## Files

New:

- `apps/web/src/editor/EditorShell.tsx`
- `apps/web/src/editor/share/ShareDialog.tsx`
- `apps/web/src/editor/share/share.api.ts`
- `apps/web/src/editor/share/image.ts`
- `apps/web/src/editor/share/image.test.ts`
- `apps/web/src/pages/SharePage.tsx`
- `apps/web/src/pages/SharePage.test.tsx`
- `apps/web/src/pages/InvitePage.tsx`
- `apps/web/e2e/share.spec.ts`
- `docs/tasks/47b-design-sharing-web.report.md`

Changed:

- `apps/web/src/api/client.ts`
- `apps/web/src/components/ui/Toast.tsx`
- `apps/web/src/editor/EditorPage.tsx`
- `apps/web/src/editor/editor.store.ts`
- `apps/web/src/editor/editor.store.test.ts`
- `apps/web/src/editor/FloorPlanView.tsx`
- `apps/web/src/editor/chrome/EditorMenu.tsx`
- `apps/web/src/editor/sheets/CostSheet.tsx`
- `apps/web/src/editor/three/Viewport.tsx`
- `apps/web/src/editor/three/RoomShell.tsx`
- `apps/web/src/editor/three/DraggableOpening.tsx`
- `apps/web/src/editor/three/SunHandle.tsx`
- `apps/web/src/embed/protocol.ts`
- `apps/web/src/embed/protocol.test.ts`
- `apps/web/src/i18n/locales/tr.json`
- `apps/web/src/i18n/locales/en.json`
- `apps/web/src/pages/RoomsPage.tsx`
- `apps/web/src/router.tsx`

Local helper added: `tmp/47b-smoke.sh`; do not commit tmp. Pre-existing local `tmp/restore-indexes.sql` and `tmp/sharing-smoke.sh` were not changed. The supplied `docs/tasks/47b-design-sharing-web.md` is already untracked task input, not an implementation edit.

## Decisions beyond the brief

- Extracted EditorShell so the public page shares renderer/chrome without mounting owner persistence and editing effects.
- Generated API response types use a type-only relative import from `packages/api-client/src/schema`, avoiding a new dependency or generated-code changes.
- Added `/products/:slug` as an alias of the existing product detail page, preserving the brief's cost-link URL alongside the existing `/p/:slug` route.
- Public geometry omits private scan metadata. The renderer receives synthetic `source: CONFIGURATOR_POLYGON`, `originClass: C`, and empty captured objects to satisfy the scene schema; no private owner metadata is fetched or reconstructed.
- Quota wording describes the current plan and reports API-provided used/limit/action values rather than assuming every recipient is free-tier.
- No database reset or migration checksum edits were performed for this task. The previously documented 47a local modified-after-apply migration state was not repaired or changed.

## Review fixes

Removed the newly added `/products/:slug` route alias. CostSheet's “Ürüne git” links now use the existing `/p/:slug` route, and the sharing e2e test asserts that href as well as the new-tab target. This supersedes the route-alias decision and product URL described above.

Reran `pnpm lint && pnpm typecheck && pnpm test`: exit 0. Lint and all workspace typechecks passed; Vitest reported 462 passing tests, and mobile Jest reported 8 passing suites with 47 passing tests. `git diff --check` also passed. Playwright was not run, per the review instructions. No commit made.

Follow-up browser review: corrected the sharing spec's camera locators to `menuitemradio` with the actual TR names “Plan” (`editor.plan`, FLOOR_PLAN) and “3D” (`editor.modes.orbit`). Scoped the guest invite's “Giriş yap” link to `main` to avoid matching the banner link. UI changes were unnecessary. Raised the three sharing scenarios' overall time limit from 90 to 180 seconds: the first corrected run passed five cases but exhausted the mobile public-viewer test's old budget while returning to 3D. The successful mobile viewer run took 2.1 minutes; interaction assertions were retained.

Executed only `pnpm --filter @keyif/web exec playwright test e2e/share.spec.ts --project=desktop --project=mobile --workers=1` against the reviewer-started worktree stack. Final rerun: **6 passed (7.7m)**, exit 0. All three scenarios passed in both projects: public viewer/cameras/cost/revocation; invite preview/copy/reuse/quota; nonempty PNG download. An initial sandbox attempt failed to access port 5173; the approved unrestricted runs used the same exact command. Existing editor/walkthrough specs were not rerun; their reported baseline environment failures are outside this change. This follow-up supersedes the earlier sharing Playwright skip. Reran `pnpm lint && pnpm typecheck`: exit 0, zero ESLint warnings and all workspace typechecks passed. The reviewer-started servers were left running. No commit made.
