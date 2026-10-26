# 47a — Designs can be shared: read-only links and copy invites (API)

Status: done (feature/sharing, committed together with this file). ClickUp: "Oda ve tasarım paylaşımı: salt-okuma bağlantısı, görüntü, başka hesaba kopya"
(`z8tj1hg5ry`). Branch `feature/sharing` (from `origin/feature/editor` @ `b9694b0`). Part 2 (web: share page, menus,
image share, invite accept page) is task 47b and comes after this one is committed — do not build web UI here.

## Why

The owner wants saved designs to be shareable. Today there is no sharing anywhere (API, web, mobile). This task is the
API that both the web (47b) and the mobile team (`feature/mobile-m8`) build on, so the contract matters more than usual.

## Decisions (final)

- **Tokens and codes are stored hashed**, like `UserToken` (`apps/api/prisma/schema.prisma:62`): `tokenHash` = SHA-256 hex
  of the raw value, `@unique`. The raw value is returned **only** in the create response. Consequence: a share link can be
  copied right after creation, not later from the list; to share again the owner creates a new link. Raw values come from
  `crypto.randomBytes(32)` → base64url (256 bit, URL-safe, ≥128 bit as required).
- **A share points at a design, and always serves its current saved state** (no snapshot). Deleting the design
  (`deletedAt`) makes every share and invite 404.
- **Ownership**: same pattern as `DesignsService.owned()` (`designs.service.ts:255`) — filter by `userId`, otherwise
  `404 NOT_FOUND`. Never 403 for someone else's design or share (no existence leak / IDOR).
- **Unknown, revoked, expired and deleted-design tokens all return the same `404 NOT_FOUND`** body.
- **Limits**: at most 20 active (not revoked, not expired) shares per design → `409 SHARE_LIMIT`. Copy invites: at most 20
  unused, unexpired per design → `409 INVITE_LIMIT`.

## Data model (new migration `<timestamp>_design_sharing`)

Follow the existing conventions: `@default(uuid(7))` ids, snake_case `@map`, plural `@@map`, cascade from Design and User.

```prisma
model DesignShare {
  id          String    @id @default(uuid(7))
  designId    String    @map("design_id")
  tokenHash   String    @unique @map("token_hash")
  createdById String    @map("created_by_id")
  createdAt   DateTime  @default(now()) @map("created_at")
  expiresAt   DateTime? @map("expires_at")
  revokedAt   DateTime? @map("revoked_at")
  // relations to Design and User, onDelete: Cascade; @@index([designId])
  @@map("design_shares")
}

model DesignCopyInvite {
  id          String    @id @default(uuid(7))
  designId    String    @map("design_id")
  codeHash    String    @unique @map("code_hash")
  createdById String    @map("created_by_id")
  createdAt   DateTime  @default(now()) @map("created_at")
  expiresAt   DateTime  @map("expires_at")          // createdAt + 7 days
  usedAt      DateTime? @map("used_at")
  usedById    String?   @map("used_by_id")          // onDelete: SetNull
  // @@index([designId])
  @@map("design_copy_invites")
}
```

## Endpoints (new `apps/api/src/sharing/` module; DTOs + OpenAPI decorators like the rooms module)

All under the global `/api/v1` prefix.

| Method & path | Auth | Behaviour |
| --- | --- | --- |
| `POST /designs/:id/shares` | owner | Body `{ expiresInDays?: 1..365 }` (omitted = no expiry). Returns `201 { id, token, url, createdAt, expiresAt }`; `url` = `${WEB_PUBLIC_URL}/share/${token}`. |
| `GET /designs/:id/shares` | owner | Active and revoked shares, newest first: `{ id, createdAt, expiresAt, revokedAt, active }`. Never the token or hash. |
| `DELETE /shares/:id` | owner of the share's design | Sets `revokedAt` (idempotent) → `204`. |
| `GET /public/shares/:token` | `@Public()` | `200 { design, room, products }` (see below) or `404 NOT_FOUND`. `@Throttle` 60/min per IP. |
| `POST /designs/:id/copy-invites` | owner | Returns `201 { id, code, url, expiresAt }`; `url` = `${WEB_PUBLIC_URL}/invite/${code}`. `code` is the same 256-bit base64url value. |
| `GET /designs/:id/copy-invites` | owner | `{ id, createdAt, expiresAt, usedAt, active }`. |
| `DELETE /copy-invites/:id` | owner | Revokes an unused invite (sets `expiresAt = now`) → `204`. |
| `GET /copy-invites/:code` | logged in | Preview for the accept page: `{ designName, roomName, itemCount, expiresAt }` or `404`. No owner data. `@Throttle` 30/min. |
| `POST /copy-invites/:code/accept` | logged in | Copies room + design into the caller's account → `201 { roomId, designId }`. `@Throttle` 10/min. |

Put the per-route `@Throttle` overrides in the same style as `products.controller.ts:25`. Rate limiting stays globally
skippable through `RATE_LIMIT_ENABLED=false` (as today).

### Public share response — exact shape, nothing more

- `design`: `{ id, name, scene, updatedAt, cost }` — `cost` from the existing `evaluate()`/`summarizeCost` path.
  **Not**: `userId`, `version`, `thumbnailUrl` source paths that reveal the owner, `validation`.
- `room`: `{ id, name, area, ceilingHeight, document }`. **Not**: `userId`, `source`/`originClass` (whether it was a
  scan), `templateKey`, `designCount`.
- `products`: the same item shape `/products/batch` returns (`ProductsService.editorBatch()`, `products.service.ts:249`)
  for the product ids in `scene.items`. Products that are no longer published are simply missing (as in the editor).
- Write explicit view mappers (`toPublicDesign`, `toPublicRoom`); do not spread the Prisma rows. No owner name/e-mail,
  no messages or inquiries, no raw capture data anywhere.

### Accepting a copy invite — rules

In one `prisma.$transaction`:

1. Find the invite by `codeHash`; 404 if missing, used, expired, or the design/room is deleted.
2. `409 OWN_DESIGN` if the caller owns the design.
3. Quotas: `entitlements.assertUser(userId, 'room.create')` and `'design.create'`, and `'design.place'` with the item
   count — the existing `QuotaExceededException` (`403 QUOTA_EXCEEDED { action, used, limit }`) is the error. Check before
   writing anything.
4. Create the room for the caller through the same path templates use (`RoomsService` private `create()`,
   `rooms.service.ts:230` — expose a small internal method rather than duplicating it), copying `name`, `floorPolygon`,
   `ceilingHeight`, `document` and the openings. Keep `source` as is; never copy any field beyond the room document.
5. Create the design with `scene` copied and **`scene.roomId` rewritten** to the new room id (save rejects
   `SCENE_ROOM_MISMATCH` otherwise, `designs.service.ts:115`), `version` 1, name `"<name>"` (no "copy of", the UI can rename).
6. Mark the invite `usedAt`/`usedById` with a conditional update (`where: { id, usedAt: null }`) so two parallel accepts
   cannot both succeed — the loser gets 404.

Nothing about the original owner, their messages or their other designs is copied.

## Tests

**API e2e** (`apps/api/test/sharing.e2e.ts`, new; use the helpers in `test/helpers/app.ts`). The worktree's `.env`
points at its own database `keyif_sharing`, so this is already isolated from other work.

- Owner creates a share → the public endpoint returns design/room/products **without a session**; assert the JSON
  contains none of: owner e-mail, owner name, `userId`, `source`, `originClass`. (Serialise the body and search for the
  owner's e-mail and id as strings.)
- Revoked → 404; expired (set `expiresAt` in the past through Prisma) → 404; random token → 404; deleted design → 404.
- IDOR: user B cannot list/create/revoke shares or invites on A's design, and gets 404 (not 403).
- The list endpoints never return a token, code or hash.
- Share limit → 409 `SHARE_LIMIT`.
- Copy invite: B accepts → B has a new room + design, `scene.roomId` equals the new room, the design opens via
  `GET /designs/:id` for B and still not for A's other designs; the invite cannot be used twice (second accept 404);
  A accepting their own → 409 `OWN_DESIGN`; B already at the free room quota → 403 `QUOTA_EXCEEDED` and nothing created
  (count rooms/designs before and after); two parallel accepts → exactly one 201.
- Token entropy: created tokens are ≥43 base64url chars and two creations differ.

**Unit**: the view mappers drop the forbidden fields; hashing helper.

## Out of scope

All web UI (47b), the PNG / bridge message (47b), mobile, analytics, sharing raw scans, editing through a link.

## Environment

- Worktree `/Users/dilara/Desktop/Senior Project-worktrees/sharing`, database `keyif_sharing`, Valkey db 2 (already in
  `.env`). Docker services are running; migrations and seed are applied.
- Another agent works in a sibling worktree. **Do not** touch other worktrees, the `keyif` / `keyif_surfaces` databases,
  or ports 3000 / 5173.
- For the live smoke test start the API on its own port: `API_PORT=3002 pnpm --filter @keyif/api dev`, and stop it when
  done.
- After changing Prisma: `pnpm --filter @keyif/api prisma:migrate --name design_sharing` then `pnpm db:generate`.
- Regenerate the client: `pnpm --filter @keyif/api openapi:export && pnpm --filter @keyif/api-client generate`.

## Verify — report each of these with its output

1. **Build**: `pnpm --filter './packages/*' build && pnpm --filter @keyif/api build`.
2. **Static + unit**: `pnpm lint && pnpm typecheck && pnpm test`.
3. **API e2e**: `pnpm --filter @keyif/api test:e2e` (all suites, not only the new one).
4. **Smoke test** against the live API on :3002 with `curl`: register two users, create a room + design as A, create a
   share, fetch `/api/v1/public/shares/<token>` without a cookie, revoke, fetch again (404), create a copy invite, accept
   as B, list B's designs. Paste the commands and the status codes.
5. **Manual test steps** for me: a short numbered list (Swagger at `http://localhost:3002/docs` is fine) covering the
   share, revoke, invite, quota and IDOR cases.

Do **not** commit. In the report also list: the migration name, every new/changed file, the final OpenAPI paths, and
anything you decided that this brief did not cover.
