# M6 — Vendor and admin on mobile: plan

Status: in progress (branch `feature/mobile-m6`, from `main` after PR #14)

## Decisions (made by the product owner on 2026-10-08 — do not change)

1. **Mobile reaches the same functions as the web vendor portal (PR #10, V01–V31) and the web admin panel (PR #12,
   A01–A28).**
2. **Hybrid:**
   - Frequent phone tasks are **native**.
   - Desk-heavy screens open the **web page in an authenticated WebView** ("web panel"), so every function is
     reachable without duplicating it.
3. **Unapproved vendors follow the web V02 rule:**
   - A pending vendor reads its inbox.
   - A rejected or suspended vendor is read-only (`VENDOR_READ_ONLY`).
   - Only an approved vendor writes.
   - This replaces the M5-03 "404 for non-approved vendors" rule. The teammate resolves the API side when merging
     `main` into #10 (see the PR comment).
4. **Vendor and admin accounts have no customer side.** The web returns `403 ROLE_FORBIDDEN` for them on rooms,
   designs, favorites, `GET/POST /inquiries`, plan and onboarding. Mobile gets a role-based shell.
5. **Timing:** start now with work that does not need #10/#12. After they merge, merge `main` into this branch and
   build the API-bound screens.

## Screen map (native vs web panel)

**Vendor:**

| Area | Web screens | Mobile |
|---|---|---|
| Overview, account status, banners, next steps | V01, V02 | native |
| Inbox and inquiries (filters, close/reopen, route, note, canned replies, design context), report, restricted banner | V08, V09, V12, V13, V24 | native |
| Products list (status chips, search, quota warning, taken-down badge), pause/activate | V03, V04 | native list |
| Product editor (5 tabs) | V05–V07 | web panel |
| Stock (badges, inline edit) | V14 | native |
| CSV import | V20 | web panel |
| Reviews, questions, review detail, reply (goes to moderation), report a review, store rating | V15, V21, V22, V29 | native |
| Review analytics | V23 | web panel |
| Analytics, performance | V16, V28 | native summary (KPIs, 7/30/90); full view in web panel |
| Campaigns | V17 | web panel |
| Store profile, locations (map, hours, pin check) | V18, V25 | web panel |
| Plan and quota | V27 | native (read) |
| Team and settings | V19 | web panel; invite acceptance via deep link → web panel |
| Account decision and appeal | V30 | native status; appeal form in web panel (file upload) |
| 3D lifecycle, model request | V26, V31 | web panel |

**Admin:**

| Area | Web screens | Mobile |
|---|---|---|
| Overview (queues, SLA) | A09 | native |
| Vendor applications, approved, rejected; decision modal; application detail | A01–A05 | native |
| Vendor documents and location check (signed link) | A27 | native list; document opens in the system viewer |
| Vendor health | A25 | native |
| Moderation: review reports, report detail (hide/dismiss/restore), vendor reply pre-approval, reports and appeals queue, message reports (masked context, warn/restrict) | A06, A07, A21, A15, A28 | native |
| Audit log | A08 | native list (read); CSV in web panel |
| Product review queue (reviewed / request changes / take down / restore) | A10, A11 | native |
| 3D model review, Tier 1 delivery | A20 | web panel (viewer, GLB upload) |
| Anchors/fixtures, proxy meshes | A22, A23 | web panel |
| Categories, home showcase | A12, A13 | web panel |
| Users (warn, suspend 1/3/7/30/indefinite) | A24 | native |
| Admin team, roles, invites | A14 | web panel |
| Policies, system settings, plans, costs | A17, A18, A19, A26 | web panel |
| Platform analytics | A16 | web panel |

Admin role areas (`SUPER_ADMIN`, moderation, vendor operations, content editor, read-only analyst) decide which tabs
and actions show. The API stays the authority (`403 ADMIN_AREA_FORBIDDEN`).

## Tasks

| Task | Content | Needs #10/#12 on main |
|---|---|---|
| M6-01 | Role-based shell, customer-only route guard, vendor/admin "More" tab, `ACCOUNT_SUSPENDED` handling | no |
| M6-02 | Web panel: authenticated WebView for `/vendor/*` and `/admin/*`; web embed extended from the editor to these prefixes (cross-team, minimal) | yes |
| M6-03a | Suspended-store rule (both sides read-only), vendor API contracts, native vendor overview | yes |
| M6-03b | Vendor inbox workspace, context and actions, canned replies, no endless retries | yes |
| M6-03c | Report a conversation; restricted conversations (customer and vendor) | yes |
| M6-04 | Vendor products list, pause/activate, stock, plan and quota | yes |
| M6-05 | Vendor reviews, questions, store rating, analytics summary | yes |
| M6-06 | Admin shell by role areas, overview, vendor decisions, documents, health | yes |
| M6-07 | Admin moderation queues, message reports, product review, users, audit log | yes |
| M6-08 | Gate: accessibility, evidence, Reality Checker; phone test (iPhone customer/admin, S24 vendor) | — |

Out of scope: AI screens (V10/V11 are not built on the web either), push, payments, the brand rename (Renoda) beyond
what #12 already changes.
