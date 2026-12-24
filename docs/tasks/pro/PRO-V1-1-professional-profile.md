# PRO-V1-1 — Pro plan + verified professional profile (badge, admin review)

Status: implemented on `feat/pro-v1-1-professional-profile`, **not reviewed by the team**. ClickUp: epic "İç mimar Pro
paketi" (z8tj1j61x2), subtask v1-1 (z8tj1j61x5). Source: `docs/strategy/02-interior-designer-pro-plan.md` §3, §5.1 #1
(branch `docs/interior-designer-pro-plan`, PR #213, not on `main` yet).

## 1. Goal and acceptance

Pro features open for anyone who pays; the professional identity is verified separately by an admin.

Acceptance (ClickUp): a user who has Pro but is not verified gets neither the badge nor the professional label. Covered
by `apps/api/test/professional-profile.e2e.ts` ("acceptance: …").

## 2. Assumptions (decisions the team has not confirmed)

Task 0 (team decisions, strategy/02 §6) is open. Where it was silent, this is what the code assumes. Each one is cheap to
change.

| #   | Assumption                                                                                                                                                                                                                                             | Why                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | No new `Role`. Pro is the existing S6 END_USER plan (`user_pro_monthly`, `user_pro_annual`). No new plan code.                                                                                                                                         | Epic decision; S6 already created the Pro rows and an admin assigns them (`POST /admin/users/:id/plan`) while payments are off.        |
| A2  | "Pro tools" is one plan flag, `plan_definitions.pro_tools`, true for **Pro and Studio** (Studio is the tier above Pro), false for Free and Plus and every vendor plan. Exposed as `entitlements.proTools`.                                             | ClickUp asks for feature flags; no Pro tool exists yet, so one flag is enough until v1-2…v1-8 need finer ones.                         |
| A3  | Verification does **not** require a Pro plan, and a plan change never touches verification.                                                                                                                                                            | strategy/02 §3: plan ≠ profession. A verified designer on the free plan still sends the leads vendors pay for.                         |
| A4  | The public badge says only "verified professional"; it never shows the claimed title (e.g. "İç mimar").                                                                                                                                                | Interior architecture is a regulated title in Türkiye (strategy/02 §3); wording needs the chamber/lawyer check first.                  |
| A5  | KVKK minimum: title, office name, city, optional chamber registration number, optional website. No national ID, address or phone. Up to 3 proof files (PDF/JPG/PNG, 5 MB) in the **private** bucket.                                                   | ClickUp "minimum veri". Accepted proof documents are a team decision (§6.3).                                                           |
| A6  | Retention: proof files are deleted **at the decision** (approve, reject, revoke) and on withdrawal and account deletion. The registration number is kept while APPROVED and cleared on reject/revoke. No time-based retention job yet.                 | The admin needs the files only to decide; deleting at the decision is the shortest retention we can implement. A legal period is open. |
| A7  | Review lives in the admin area `users` (SUPER_ADMIN, MODERATOR write; ANALYST reads the queue but cannot open proof files).                                                                                                                            | It is a customer-account decision, like suspensions.                                                                                   |
| A8  | The badge is shown to vendors in the inquiry inbox (list and context). The professional inquiry **label** and **trade prices** are not built here (v1-6, v2-16); they must use `ProfessionalService.isVerified/verifiedIds`.                           | Keeps v1-1 small; one gate for everything that must follow verification.                                                               |
| A9  | A verified e-mail is required: applying answers 403 `EMAIL_NOT_VERIFIED`, approving 409 `PROFESSIONAL_EMAIL_UNVERIFIED`, and the badge also requires it. The admin queue flags unverified applicants.                                                  | Smoke test 2026-12-12 (B3).                                                                                                            |
| A10 | Proof documents can be added while the profile is not APPROVED (pending, rejected, revoked), so a rejected applicant adds the missing proof and re-applies with one click. Files added after a rejection stay until the next decision or a withdrawal. | Smoke test 2026-12-12 (B2). The retention gap is small but listed for the KVKK decision.                                               |

## 3. Model

`ProfessionalProfile` (1:1 with `User`, PK `user_id`) and `ProfessionalDocument` (n:1). Migration
`20261212120000_pro_v1_1_professional_profile` (expand only; reviewed rollback in `prisma/rollbacks/`).

States: `PENDING → APPROVED | REJECTED` (admin), `APPROVED → REVOKED` (admin), `REJECTED | REVOKED → PENDING` (user
re-applies; decision fields cleared). An APPROVED profile is not edited in place (409 `PROFESSIONAL_APPROVED`): the
user withdraws and re-applies, so what was verified never changes silently. Withdraw deletes the row and files.

Verified = `status = APPROVED` on a live END_USER account with a verified e-mail: not deleted and no suspension in force (same rule as the auth
guard). A decision locks the profile row (`FOR UPDATE`) and checks status and account under the lock, so of two
concurrent decisions exactly one wins (the other gets 409 `PROFESSIONAL_TRANSITION`). Approve and reject carry the
`updatedAt` the admin reviewed; an application edited since answers 409 `PROFESSIONAL_CHANGED`. Withdraw
locks the row before collecting file keys, so a concurrent upload's file is never orphaned. Account deletion clears the
account's whole folder and repeats that until nothing is left (`GENEL-10-professional-documents-purge.md`).

## 4. API

Customer (`@CustomerOnly`, END_USER):

| Method   | Path                                        | Notes                                                  |
| -------- | ------------------------------------------- | ------------------------------------------------------ |
| `GET`    | `/users/me/professional`                    | `{ profile }`, null when none                          |
| `PUT`    | `/users/me/professional`                    | apply / edit pending / re-apply                        |
| `DELETE` | `/users/me/professional`                    | withdraw (row + files)                                 |
| `POST`   | `/users/me/professional/documents`          | multipart `file`; PENDING only; 503 without private S3 |
| `DELETE` | `/users/me/professional/documents/:id`      | PENDING only                                           |
| `GET`    | `/users/me/professional/documents/:id/link` | 5-minute presigned link                                |

Admin (`@AdminAreas('users')`): `GET /admin/professionals` (status filter, default PENDING oldest first; search; paged;
masked e-mail), `GET /admin/professionals/counts`, `GET /admin/professionals/:userId` (with decision history),
`GET …/documents/:documentId/link` (audited `professional.document_view`; refused for read-only roles such as ANALYST),
`POST …/approve` (`updatedAt` + optional internal note), `POST …/reject` (`updatedAt` + reason) and `POST …/revoke`
(reason). Reasons are shown to the user. Every decision writes an audit row in the same
transaction and sends a mail (`sendProfessionalDecision`).

Badge: `GET /users/me` → `verifiedProfessional`; vendor inbox `overview.items[].customer.verifiedProfessional` and
`:id/context.customer.verifiedProfessional`. Pro tools: `entitlements.proTools`.

## 5. Tests

- e2e `apps/api/test/professional-profile.e2e.ts` (7 tests): acceptance, role/area guards, validation, documents
  (type sniffing, limit, ownership, private-storage-off), full reject → re-apply → stale-data refusal → approve (with a decision race) → suspension hides the badge →
  revoke → withdraw flow with badge, inbox, audit, mail and file clean-up.
- unit: `billing/catalogue.spec.ts` (migration code list = catalogue), `users/account-deletion.service.spec.ts`
  (profile purged in the content step), `mail/mail.service.spec.ts` (audience + snapshot).

## 6. Not in this slice / open

- Web UI (profile form + badge, admin queue, inbox badge) and mobile. See the branch summary.
- Accepted documents and wording of the badge (chamber / lawyer), KVKK retention period, and whether a pending
  application without activity should expire.
- `S3_PRIVATE_BUCKET` must be set where uploads should work (otherwise 503 `PRIVATE_STORAGE_OFF`; the profile itself
  works without files).
- Professional inquiry label (v1-6) and trade prices (v2-16) must read `ProfessionalService`, never the plan.
