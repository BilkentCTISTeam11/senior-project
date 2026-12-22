# PRO-V1-2 — Clients and projects (a project links a client, homes and their designs)

Status: implemented on `feat/pro-v1-2-client-projects` (branched from `feat/pro-v1-1-professional-profile`, which is
not merged yet), **not reviewed by the team**. ClickUp: epic "İç mimar Pro paketi" (z8tj1j61x2), subtask v1-2
(z8tj1j61x6). Source: `docs/strategy/02-interior-designer-pro-plan.md` §5.1 #2 and §6.2 (branch
`docs/interior-designer-pro-plan`, PR #213, not on `main` yet).

## 1. Goal and acceptance

The interior designer's unit of work is the client project. Today homes and designs belong directly to the user; a
project groups them per client without moving them.

Acceptance (ClickUp): a Pro user opens and manages two separate projects for two clients; another user cannot reach
them. Covered by `apps/api/test/projects.e2e.ts` ("acceptance: …").

## 2. Assumptions (decisions the team has not confirmed)

Task 0 (strategy/02 §6.2 "project ↔ home ↔ design relation") is open and the owner said the epic will change. Each
assumption below is cheap to change.

| #   | Assumption                                                                                                                                                                                                                                    | Why                                                                                                                                                    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A1  | A project is a **grouping layer over existing rows**: homes and designs keep their `userId` and every existing endpoint is unchanged. No column is added to `homes`, `designs` or `home_designs`.                                             | "Mevcut ev ve tasarımları kırmadan"; the P3 home model is still moving, so the link lives in its own table (`project_homes`), like buildings (P3-8a). |
| A2  | A project links **homes**; its designs are **derived**: every live home design set and every live standalone design of a linked home. There is no per-design pick.                                                                           | One source of truth; a design created later in a linked home shows up without a second write. Pinning a subset can be added if designers ask.         |
| A3  | A home belongs to **at most one project** (unique `project_homes.home_id`); linking a home that is in another project answers 409 `HOME_IN_OTHER_PROJECT`. A project holds at most 10 homes.                                                | A surveyed flat is one client's job. Prevents the same home showing in two client views.                                                              |
| A4  | **Client** is its own owner-scoped record (`clients`: name, optional e-mail, phone, note) so one client can have several projects. A project has at most one client (nullable). A client with projects cannot be deleted (409 `CLIENT_IN_USE`). | strategy/02 §5.1 #2 "a client record". A client is not a Renoda account.                                                                                |
| A5  | KVKK minimum for client data: name (≤120), e-mail (≤254), phone (≤40), note (≤1000). No address, ID number or birth date. Client data is never in a public share and is hard-deleted with the project owner's account (content step).         | The designer is the data controller for their clients; store the least. A legal retention rule is open.                                               |
| A6  | Status: `ACTIVE` (default), `ON_HOLD`, `COMPLETED`, `ARCHIVED`. Free moves between them; no workflow rules.                                                                                                                                    | Enough to filter a list; the real workflow (approval, quotes) comes with v1-5/v1-6.                                                                     |
| A7  | **Pro gate on create only**: creating a project or a client needs `entitlements.proTools` (403 `FEATURE_NOT_IN_PLAN`, action `project.create` / `client.create`). After a downgrade existing projects stay readable, editable and shareable. | Same rule as buildings after a downgrade (P3-8a §8): data is never locked away.                                                                       |
| A8  | **Tenant isolation**: owner only, END_USER only (`@CustomerOnly`). A foreign or unknown id answers 404 alike (never 403), and a foreign home or client id in a write answers 404 too.                                                         | Same rule as homes and designs.                                                                                                                        |
| A9  | **"Shared client: read-only"** = a revocable, optionally expiring **read-only link** (token, like design shares; at most 5 active per project). The page shows project name, status, designer's name, the homes and design names with thumbnails. No client contact data, no editing, no 3D. | The client has no Renoda account. The full presentation (renders, plan, item list, approvals) is v1-5 and will extend this link.                         |
| A10 | Deleting a project hard-deletes the project, its home links and share links; homes and designs are **not** touched.                                                                                                                            | A project only groups.                                                                                                                                  |
| A11 | Caps: 100 projects and 200 clients per user (409 `PROJECT_LIMIT` / `CLIENT_LIMIT`).                                                                                                                                                          | Abuse guard, not a plan quota.                                                                                                                          |

## 3. Model

Migration `20261212130000_pro_v1_2_client_projects` (expand only: three enums/tables, no change to existing tables;
reviewed rollback in `prisma/rollbacks/`).

- `clients` (id, user_id → users CASCADE, name, email?, phone?, note?, timestamps) — CHECK lengths.
- `projects` (id, user_id → users CASCADE, client_id?, name, status, note?, timestamps), index (user_id, updated_at).
  `(client_id, user_id)` references `clients (id, user_id)` ON DELETE NO ACTION, so a project's client is always its
  owner's (enforced by the DB, not only the service) and the user cascade still removes both.
- `project_homes` (project_id → projects CASCADE, home_id → homes CASCADE, created_at), PK (project_id, home_id),
  UNIQUE (home_id). The home's owner is checked by the service in the same transaction (home row `FOR SHARE`).
- `project_shares` (id, project_id → projects CASCADE, token_hash UNIQUE, created_by_id, created_at, expires_at?,
  revoked_at?).

## 4. API (all `@CustomerOnly`, owner only; 404 for a foreign id)

| Method   | Path                                 | Notes                                                                    |
| -------- | ------------------------------------ | ------------------------------------------------------------------------ |
| `GET`    | `/clients`                           | my clients with their project count                                      |
| `POST`   | `/clients`                           | Pro gate                                                                 |
| `PATCH`  | `/clients/:id`                       |                                                                          |
| `DELETE` | `/clients/:id`                       | 409 `CLIENT_IN_USE` while a project uses it                               |
| `GET`    | `/projects`                          | optional `status`; newest first                                          |
| `POST`   | `/projects`                          | Pro gate; `clientId` **or** inline `client` (creates the client too)     |
| `GET`    | `/projects/:id`                      | client, homes (live only) with design sets and standalone designs        |
| `PATCH`  | `/projects/:id`                      | name, status, note, clientId (null unlinks)                              |
| `DELETE` | `/projects/:id`                      | A10                                                                      |
| `PUT`    | `/projects/:id/homes/:homeId`        | link (idempotent); 409 `HOME_IN_OTHER_PROJECT`, `PROJECT_HOME_LIMIT`     |
| `DELETE` | `/projects/:id/homes/:homeId`        | unlink (idempotent)                                                      |
| `POST`   | `/projects/:id/shares`               | read-only link; `expiresInDays` 1..90 optional; 409 `SHARE_LIMIT`        |
| `GET`    | `/projects/:id/shares`               | metadata, no tokens                                                      |
| `DELETE` | `/project-shares/:id`                | revoke (idempotent)                                                      |
| `GET`    | `/public/project-shares/:token`      | `@Public`, throttled; invalid/revoked/expired → 404                       |

## 5. Web

- `/projects` — list with status filter, create form (name, existing client or new client name/e-mail/phone). Without
  Pro the form is replaced by a notice with a link to `/plans`. Entries (Pro only): "Projelerim" next to "Binalarım"
  on `/rooms` (hidden while `/rooms` shows the new-user onboarding) and a "Projelerim" row on `/profile`.
- `/projects/:id` — name/status/note, client card (edit), linked homes with their design sets and designs (links into
  the existing home, home-design and editor pages), add/unlink a home, read-only links (create, copy, revoke), delete.
- `/share/project/:token` — the public read-only page.

## 6. Tests

- e2e `apps/api/test/projects.e2e.ts`: acceptance (two clients, two projects, a second user gets 404 on every read and
  write and cannot link the first user's home), Pro gate, home links (409 other project, deleted home hidden),
  derived designs, share link (public read, no contact data, revoke → 404), client in use, account deletion purge.
- `apps/api/src/users/account-deletion.service.spec.ts`: projects are purged in the content step and again after the
  user row is anonymised (a project created in between is not left behind).
- web: `apps/web/src/pages/ProjectsPage.test.tsx` (list, filter, Pro gate notice, create with a new client, detail
  page links/unlink/link refusal, status save, share create, not-found, public page without contact data); route baseline updated.

### Review fixes (independent API review, no high findings)

- `client: []`, `client: {}` and `null` for a required field answered 500 → now 400 (`IsObject`/`IsNotEmptyObject`,
  `ValidateIf(v !== undefined)`).
- Deleting a client while a project write links it could hit the FK (500) → project writes take the client row
  `FOR KEY SHARE`, client delete takes it `FOR UPDATE` and answers 409 `CLIENT_IN_USE`.
- Account deletion: a project created between the content step and the anonymisation is purged in step 5 as well.
- Public token format aligned with design shares (43-char base64url).
- Accepted, open: the per-user caps (A11, 5 shares) are count-then-insert, so two concurrent creates can exceed a cap
  by one. Same pattern as the existing caps.

## 7. Not in this slice / open

- Task 0: project ↔ home ↔ design relation (A1–A3), client data retention (A5), whether a client gets an account.
- Mobile app.
- v1-5 presentation link will replace/extend the public page (A9); v1-6 bulk quote works from a project's item list.
