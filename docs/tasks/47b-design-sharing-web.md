# 47b — Share a design from the web: read-only link page, share dialog, image, copy invite

Status: done (feature/sharing, committed together with this file). ClickUp: "Oda ve tasarım paylaşımı: salt-okuma bağlantısı, görüntü, başka hesaba kopya"
(`z8tj1hg5ry`). Branch `feature/sharing`.

This is part 2 of 2. Part 1 (47a, commit `af21c44`) is the API. Read
`docs/tasks/47a-design-sharing-api.md` and its report for the endpoint contract. Use the generated types in
`packages/api-client`.

## Why

The owner wants three kinds of sharing:

- a read-only link anyone can open;
- a PNG of the current view;
- a copy into another account.

The API exists. This task builds the web UI. The mobile team adds the native side on `feature/mobile-m8` later, using
the same API and one new bridge message (below).

## Decisions (final)

### 1. Read-only mode in the editor

**The store flag.** Add `readOnly: boolean` to `editor.store.ts`:

- default `false`;
- set by `load(...)` through a new optional argument;
- reset on every load.

**What `readOnly` does.** Every editing path checks it, not just the UI:

- the store actions that mutate the scene or room must be no-ops while `readOnly`. Use one guard helper; do not add an
  `if` to every action by hand;
- `three/Viewport.tsx:72` `editable` also requires `!readOnly`;
- these click paths are gated: `FloorPlanView.tsx:251`, `RoomShell.tsx` (deselect, structures, wall pick),
  `DraggableOpening`, `SunHandle`.

**What `EditorPage`/shell hides while `readOnly`.** The walkthrough already hides most of this, which is a good
precedent:

- Save and the dirty/saving state;
- `ToolRail`, every sheet except `CostSheet`;
- undo/redo, the keyboard shortcuts except camera ones, autosave and the `beforeunload` guard.

**What stays.** `CameraMenu`, `ResetViewButton`, every camera mode (including FLOOR_PLAN = 2D and WALKTHROUGH), and
`CostSheet`.

In `CostSheet`, each product line gets a "Ürüne git" link to `/products/:slug` that opens in a new tab.

### 2. `/share/:token` page

- A new route in `router.tsx`, **not** wrapped in `RequireAuth`, outside `AppLayout`, like the editor route.
- New `pages/SharePage.tsx` calls `GET /api/v1/public/shares/:token` **without auth**. Check that `api()` in
  `src/api/client.ts:76` neither sends a stale token nor redirects on 401 for this call. Add a `{ auth: false }` option
  if needed.
- It renders the editor shell in read-only mode with the returned `design`, `room` and `products`.
- A slim top bar shows:
  - the design name;
  - a "Salt okunur" badge;
  - for guests, "Kendi odanı tasarla" linking to `/register`;
  - for logged-in users, a link to `/rooms`.
- **404** shows a friendly "Bu bağlantı geçersiz ya da kaldırılmış" page with a link home. A network error shows a
  retry.
- `<title>` is the design name. Add `<meta name="robots" content="noindex">` while the page is mounted.

### 3. Share dialog (owner)

New `editor/share/ShareDialog.tsx`, opened from:

- a new **"Paylaş"** item in `chrome/EditorMenu.tsx`;
- a new share icon button on each design row in `pages/RoomsPage.tsx`, next to duplicate (`:297`). The Image tab is
  hidden there, because there is no canvas.

`components/ui` has no Dialog or Tabs component. Reuse the dialog pattern already in `pages/RoomsPage.tsx`
(`role="dialog"` / `aria-modal`). In the editor, `editor/sheets/Sheet.tsx` may be the better host, so check which one
fits. If you extract a small shared `Dialog` and `Tabs` into `components/ui`, keep them minimal and accessible. Do not
add a library.

| Tab | Content |
| --- | --- |
| **Bağlantı** | An expiry select (Süresiz / 1 gün / 7 gün / 30 gün) and "Bağlantı oluştur". After creation, show the URL in a read-only field with "Kopyala" (`navigator.clipboard`, with a toast). Explain once that the link is shown only now. Below that, a list of existing links: created date, expiry, status (Aktif / Süresi doldu / Kaldırıldı) and "Kaldır" for active ones. Handle `SHARE_LIMIT`. |
| **Hesaba kopya** | "Davet oluştur" → URL + Kopyala, valid 7 days and single use (say so). A list with status (Aktif / Kullanıldı / Süresi doldu) and "İptal" for active ones. Handle `INVITE_LIMIT`. |
| **Görüntü** | "Görüntü olarak paylaş" (see 4). Editor only. |

- **Unsaved changes.** When the editor is dirty, the link and invite tabs show a warning that the link serves the
  **last saved** version, plus a "Kaydet" button that calls the existing `doSave`.
- **Data fetching.** Use React Query, with hooks in `editor/share/share.api.ts`, and invalidate lists after mutations.

### 4. Share as image

**Capture**

- Capture the current WebGL view on demand.
- Do **not** turn on `preserveDrawingBuffer` globally, because it costs performance.
- Instead, inside the canvas, expose a capture function. Use `useThree()` and register it in the store or a ref, like
  the ref trick at `Viewport.tsx:123-131`. It calls `gl.render(scene, camera)` and then `gl.domElement.toBlob(...,
  'image/png')` in the same tick.
- The Canvas is re-keyed between ortho and perspective (`:183`), so re-register the capture function on remount.
- Cap the output at 2048 px on the long edge. Downscale through an offscreen 2D canvas if the drawing buffer is larger.
- FLOOR_PLAN has no WebGL canvas. In that mode, the button switches nothing; it is disabled with a tooltip saying it
  works in the 3D views.
- File name: `<design-name-slug>-<yyyy-mm-dd>.png`.

**Delivery**

- **Embedded in the mobile WebView** (`isEmbedded()`, `embed/host.ts:46`): send the bridge message below.
- **Otherwise:** if `navigator.canShare?.({ files: [file] })`, call `navigator.share({ files: [file], title })`.
  Otherwise trigger a download through an object URL.
- Cancelling the share sheet is not an error.

**Bridge message.** Add it to `WebToHostSchema` in `src/embed/protocol.ts`:

```ts
{ type: 'share/image', filename: string, mimeType: 'image/png', dataBase64: string } // no data: prefix
```

Add a unit test in `protocol.test.ts`.

- **Do not touch `apps/mobile`.** The mobile team owns its copy (`apps/mobile/src/editor/protocol.ts`) and the native
  share sheet. The mobile parser already ignores unknown types, so this is safe.
- Put the exact message shape in the report so I can hand it to them.

### 5. `/invite/:code` page

- Wrap it in `RequireAuth`. A guest gets the existing `GuestGate`, with `returnTo` back to the invite (`LoginPage.tsx:16`).
- Load `GET /copy-invites/:code` and show:
  - the design name, room name and item count;
  - the expiry;
  - "Hesabıma kopyala".
- **On 201:** a toast, then navigate to `/editor/:designId`.
- **Errors:**
  - `404`: "Davet geçersiz, kullanılmış ya da süresi dolmuş".
  - `409 OWN_DESIGN`: "Bu tasarım zaten sizin".
  - `403 QUOTA_EXCEEDED`: show the `action`, `used` and `limit` in plain Turkish ("Ücretsiz planda en fazla 1 oda"),
    with a link to the plans page that already exists for the plan gates.
- A vendor or admin account hitting this page gets the same flow. The API decides.

### 6. i18n and accessibility

- Every string goes in tr and en (`i18n/locales/{tr,en}.json`), in the same key order, under `share.*`, `invite.*` and
  `editor.share*`.
- Every icon button has an `aria-label`.
- The dialog traps focus and closes on Esc. Tabs are keyboard-navigable.
- The copied-to-clipboard toast is announced (`role="status"`).

## Tests

**Unit (vitest, colocated)**

- store: in `readOnly`, every mutating action leaves the scene unchanged, and loading a normal design resets
  `readOnly`;
- `protocol.test.ts`: `share/image` is accepted, and a malformed message is rejected;
- the filename slug helper;
- the 2048 px downscale size helper;
- ShareDialog status mapping (active/expired/revoked/used).

**Playwright** (`apps/web/e2e/share.spec.ts`, both projects). Set up through the API, like `e2e/editor.spec.ts:6-19`.

- The owner creates a link in the dialog and copies the URL from the field.
- A **fresh browser context with no storage state** opens it:
  - the canvas renders and the "Salt okunur" badge is visible;
  - there is no Save button, no ToolRail and no catalog;
  - clicking where an item is does not show the selection toolbar;
  - the camera menu and 2D/3D switching work;
  - the cost sheet lists the item with a "Ürüne git" link.
- The owner revokes the link; the guest reloads and sees the invalid-link page.
- **Invite:** user A creates an invite. User B (a new account) opens `/invite/<code>` → preview → copy → lands in
  `/editor/<new id>` with the same items. A second visit to the same code shows the invalid message.
- **Quota:** B, now holding one room, opens a fresh invite and sees the quota message.
- **Image:** in the 3D view, "Görüntü olarak paylaş" produces a download (`page.waitForEvent('download')`), and the
  file is a PNG (check the magic bytes) with a non-zero size.
- **Unchanged:** the existing `editor`, `walkthrough`, `rooms` and `embed` specs stay green.

## Out of scope

- API changes. If you find an API bug, stop and report it; do not patch 47a silently.
- Mobile.
- Analytics.
- OG/social preview images.
- Embedding the share page in other sites.

## Environment

- Worktree `/Users/dilara/Desktop/Senior Project-worktrees/sharing`. Database `keyif_sharing`, Valkey db 2.
- **Do not** touch other worktrees or the `keyif` / `keyif_surfaces` databases.
- **Ports.** Playwright and the Vite dev server need 5173, with its proxy hard-wired to API :3000. These ports are shared
  with other work.
  - Before running Playwright, check `lsof -nP -iTCP:5173 -iTCP:3000 -sTCP:LISTEN`.
  - If anything is listening, do **not** kill it. Skip Playwright and say so; I will run it.
- **API.** You may run this worktree's API on :3002 for your own checks: `API_PORT=3002 pnpm --filter @keyif/api dev`.
- **Fixed commands.** Use these exact commands so standing approvals apply:
  - `pnpm --filter @keyif/api test:e2e > /tmp/47a-e2e.log 2>&1`
  - `API_PORT=3002 LOG_LEVEL=warn pnpm --filter @keyif/api dev`
- **Helper scripts** go in `tmp/`, which is not committed.

## Verify — report each with its output

1. **Build:** `pnpm --filter './packages/*' build && pnpm --filter @keyif/web build`.
2. **Static + unit:** `pnpm lint && pnpm typecheck && pnpm test`.
3. **API e2e** stays green (fixed command above).
4. **Playwright:** `pnpm --filter @keyif/web test:e2e --project=desktop` **and** `--project=mobile`, when the ports are
   free. Otherwise say it was skipped.
5. **Smoke test:** with the API on :3002, create a share with `curl`, then render `SharePage` against the real response
   in a vitest + jsdom test or a small script, and show that it mounts read-only. If you cannot run a browser, say
   exactly what you checked instead.
6. **Manual test steps** for me: a numbered list covering:
   - the dialog (all three tabs, the unsaved warning);
   - the guest share page on desktop and phone width (camera, 2D/3D, walkthrough, cost links, no editing anywhere,
     including keyboard shortcuts);
   - revoke;
   - the invite as a guest (the login round-trip) and as a logged-in user;
   - the quota error;
   - the image in 3D vs the disabled state in 2D;
   - TR/EN switching.

Do **not** commit. Write the report to `docs/tasks/47b-design-sharing-web.report.md`. List:

- every new or changed file;
- the read-only guard design;
- the exact `share/image` message shape for the mobile team;
- anything decided beyond this brief.
