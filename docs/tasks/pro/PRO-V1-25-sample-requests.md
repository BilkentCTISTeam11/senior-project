# PRO-V1-25: Sample requests (one flow, one request per vendor, address that deletes itself, sample counter)

ClickUp: v1-25, parent "İç mimar Pro paketi" (z8tj1j61x2). Branch `feat/pro-v1-25-sample-requests`, from `main` 858bc075f. File and line
references are to that commit. PRO-V1-8 (`feat/pro-v1-8-external-products`) merges first; this branch is then updated from `main`.

Status: **spec reviewed independently (approve with changes, all written in below); first half (API, database, privacy) written
and reviewed, web half written**. Decisions marked **[plan]**
come from the approved plan. They are not quotes from the owner. The answers in section 12 are the lead's defaults under the owner's
delegation; the owner has been told and may change them.

## 1. Goal and acceptance (from ClickUp)

An interior designer still needs physical samples. The designer collects products of several vendors and asks for samples in one
flow. Each vendor gets its own request through the existing messaging, with the delivery address. Ordering and shipping stay outside
Renoda. Renoda passes the request on and counts it, because a sample is the second event a vendor may later pay for.

- **Acceptance 1:** 4 samples from 3 vendors are requested in one flow.
- **Acceptance 2:** each vendor sees only its own requests.
- **Never:** the delivery address in a message, e-mail, push, log, analytics event, admin view or CSV.

The moodboard entry point is v1-25b. Section 7 describes the function it will call.

## 2. What exists today

- **One flow already creates several vendor threads.** v1-6 opens one `inquiry_threads` row and one message per vendor in one
  transaction, and sends the usual mail after the commit (`projects/quote-requests.service.ts:92-176`). A project
  lock and a 24-hour rule per vendor stop a second click (`:94`, `:317-324`).
- **The mail quotes the message.** `sendInquiryNotification` sends the first 300 characters of the text (`mail/mail.service.ts:320-329`), so
  anything in the message leaves through Resend. There is no push notification for messages today.
- **Who reads a thread:** the customer, and every member of the vendor's team, looked up live (`messaging.service.ts:380-400`). The team
  has two roles, OWNER and MEMBER (`schema.prisma:920`), and both use the inbox.
- **Admins read conversations** only through a report. That view returns message texts (`admin/admin-message-reports.controller.ts:128-192`).
- **The meter** `vendor_request_events` has one row per new thread and no customer id (`schema.prisma:3269-3285`). Its query counts every
  row, whatever the source (`vendor-inbox.service.ts:150-155`).
- **A surface material is a product** with `kind = SURFACE`. It has no page of its own: `/p/:slug` shows both kinds
  (`routes/consumer.tsx:57`, `pages/ProductPage.tsx:94,195-209`). One button therefore covers both entry points of the task.
- **Installed mobile apps** translate the thread's `source` directly (`mobile/src/vendor/VendorConversationContext.tsx:35`) and know only
  DESIGN, PRODUCT and STORE, so a new value would have no label there.
- **Account deletion** blanks messages and calls `ProjectsService.purgeForAccount` twice, in the content step and with the
  anonymisation (`users/account-deletion.service.ts:176,201,249`; `projects/projects.service.ts:428-433`).
- **Request bodies are redacted in the logs** (`app.module.ts:61`). Section 6 says what this feature adds for its address.
- **The two legal texts do not cover this yet.** The privacy text says a store sees messages and design summaries
  (`packages/legal/documents/privacy/tr/v1.md`, section 3). The seller agreement, 8.2, says the vendor sees "only" the name, the
  conversation and the design summary, and that Renoda does not share the phone number. Both need a new version in force before the flag
  is turned on (section 9).

## 3. Decisions

| #   | Decision | Why |
| --- | -------- | --- |
| D1  | **A sample request is a set of ordinary inquiry threads**, one per vendor, plus sample tables beside them. The conversation then works like any other. | Same as v1-6 D1. Vendors keep one inbox. |
| D2  | **Who may ask [plan]:** an END_USER with Pro tools and a project. A verified professional's threads carry the frozen "Profesyonel talep" label (`inquiry_threads.professional`). | The label already exists. |
| D3  | **All or nothing.** If any chosen sample cannot be requested, nothing is sent. The answer is 409 `SAMPLES_CHANGED` with each refused line and its reason; the form marks the lines and offers "Bunları çıkar". | The designer picked each item by hand, so a silent skip would surprise. v1-6 may skip because its list is derived. No address reaches anyone in a half-sent request. |
| D4  | **No free-text note** in the form. More can be written in the conversation afterwards. | The note is where an address or a client's name would end up, and from there in the mail. |
| D5  | **The vendor never sees the project's name**, the client or the home. The project is stored on the request for the designer's own overview. | v1-6 D5: a project name often is the client's name. This departs from the ClickUp wording "with the project attached" (section 12, 1). |
| D6  | **The address is copied per vendor**, into its own table, one row per vendor part. | Each copy is deleted when that vendor's part closes. A vendor can only reach the row of its own part. |
| D7  | **Each sample counts once**, in its own table. After the send no row is added or deleted; only `outcome` is set, once. Sample threads are **not** counted in the v1-6 meter. | Billing would be per sample. One table for both would charge the vendor twice for one contact. |
| D8  | **No billing [plan].** | Only counting. |
| D9  | **Flag `SAMPLE_REQUESTS_ENABLED`, default false [plan].** | Repo flag rule. |
| D10 | **The marker is per product**, not per variant: `products.offers_samples`, default false. | ClickUp: "per product". The chosen variant is sent with the item. |

## 4. Data model

Migration `20261224110000_pro_v1_25_sample_requests`, expand-only, with a reviewed rollback in `apps/api/prisma/rollbacks/`. It adds one
column with a constant default to `products` (no table rewrite), one enum and five tables. No existing table is changed otherwise.
`products_content_touch` does not watch the new column, so ticking the marker does not send a product back to moderation.

| Table | Columns |
| ----- | ------- |
| `sample_requests` | `id`, `project_id` null → `projects` **SET NULL**, `created_by_id` → `users` CASCADE, `request_key` uuid, `notice_version` int, `created_at`. UNIQUE `(created_by_id, request_key)`; indexes `(project_id, created_at)`, `(created_by_id, created_at)`. |
| `sample_request_parts` (one per vendor) | `id`, `request_id` CASCADE, `vendor_id` → `vendor_profiles` CASCADE, `thread_id` UNIQUE → `inquiry_threads` CASCADE, `expires_at`, `closed_at` null, `outcome` null. UNIQUE `(request_id, vendor_id)`; indexes `(vendor_id)`, `(closed_at, expires_at)`. CHECK: `closed_at` and `outcome` are both set or both null. |
| `sample_request_items` | `id`, `part_id` CASCADE, `product_id` null → `products` SET NULL, `variant_id` null (no FK), `product_name`, `variant_name` null, `sku` null, `kind`. Indexes `(part_id)`, `(product_id)`. |
| `sample_request_addresses` | `part_id` PK → parts CASCADE, `recipient_name`, `phone` null, `address_line`, `district`, `city`. |
| `vendor_sample_events` | `id`, `vendor_id` → `vendor_profiles` CASCADE, `item_id` UNIQUE (no FK), `professional`, `created_at`, `outcome` null. Index `(vendor_id, created_at)`. |

Enum `SampleOutcome`: `SENT`, `DECLINED`, `VENDOR_CLOSED`, `CANCELLED`, `RESTRICTED`, `EXPIRED`. An open part has no outcome. The deadline is on
the part, not on the address, so a part still expires when its address row is missing (section 11, restore).

- **Frozen at request time:** product name, variant name, SKU, kind, the professional label and the version of the notice. Later
  edits of the product change nothing. No price is stored; a sample has none in this flow.
- **Deleting a project** keeps the request rows without their project, so the limits of section 5 still see them. They
  hold product names and ids only; the address is gone (section 6). They go with the account.
- **The address columns are `VARCHAR(n)` without CHECK constraints.** A failed CHECK prints the whole row into the Postgres log; a
  value that is too long does not. The DTO holds the real limits.
- `sample_request_addresses` is read in exactly one service function. The Prisma `include`s of threads and parts never name it.

## 5. One flow

1. **Collect.** "Numune iste" on a product page puts the product and the chosen variant on the list of one project. With one project
   that needs no question. With several, a small picker asks once and remembers the choice for the session. Without a project it
   links to "Projelerim".
2. **The list lives in the browser** (`localStorage`, keyed by user and project). It holds product and variant ids and names, never an
   address. A full or blocked storage is no error: the list then lives in memory for the session, as in `editor/pendingPlacements.ts:79-97`.
   It is cleared at the three places that already clear such records: logout (`auth/auth.api.ts:246`), a revoked session
   (`api/client.ts:36`, and `assistant/chat.api.ts` when the chat notices it) and account deletion (`DeleteAccountPage.tsx:35`), and for
   one project when that project is deleted. An ordinary expired sign-in keeps the list for the same person, like the room draft
   (`rooms/roomDraft.ts`).
3. **Check and send** on the project page: the list grouped by vendor, the address form, the notice, one button.

**Rules at send, in one transaction.** Order: flag, Pro gate (existing action `project.create`, as v1-8 D12), lock the user row, lock the
project row, look up `requestKey`, notice version, limits, eligibility of every line, inserts. The user row comes first because the limits are per
person, not per project. The anonymising step of account deletion takes the two rows in the same order, so a send either commits
before it and is purged by it, or finds the account deleted and is refused. A project in any status may send, also an archived one, as
in v1-6.

A line is refused with one of these reasons. The preview uses the same function.

| Reason | When |
| ------ | ---- |
| `PRODUCT_UNAVAILABLE` | Unknown, not public, taken down, or the vendor is no longer approved (`PUBLIC_PRODUCT_INPUT`). One answer for all of these. |
| `NO_SAMPLES` | The marker is off, the product is a bundle, or it is display-only (S5). |
| `VARIANT_UNAVAILABLE` | The variant is gone or switched off. No variant means "Standart". |
| `INQUIRY_DISABLED` | The vendor takes no inquiries (`publicContactPrefs`). |
| `ALREADY_REQUESTED` | The same person has an open request for the same product and variant, in any project, or one closed as `SENT` in the last 30 days. After every other outcome they may ask again. |
| `VENDOR_LIMIT` | The same person already sent this vendor 3 requests in the last 24 hours, cancelled ones included. |

A sample is for the listed product and variant only. A piece made in the configurator (`/configure/:slug`) cannot be described in a
request; the button on such a product page asks for the listed product.

**Limits:** 1–20 samples per request, no duplicates in the body (400); 40 samples per person in 24 hours, cancelled ones included (409
`SAMPLE_DAILY_LIMIT`); 10 sends per minute. These guard against abuse; they are not plan quotas.

**Idempotency.** The form creates a UUID `requestKey`. The key belongs to one content: the same samples to the same
address go out with the same key, a changed list **or address** with a new one, and after a success the key is gone.

- A repeated key returns the stored request in its present state with `replayed: true`: no new rows, no second mail, no second count.
- The server compares the products and variants of the body with the stored items. If they differ, or the project does, the answer is
  409 `REQUEST_KEY_REUSED`.
- **The server cannot see that the address changed on a replay.** Comparing it would need the stored address, which may already be
  deleted, or a hash of it, which is itself personal data. The client rule above carries this case and has its own test.
- After a timeout the form reloads the project's requests. `GET` returns the `requestKey` to its owner, so a request that did arrive is
  recognised: the list is emptied and the request is shown below.
- **Timed out, cancelled on the page, sent again with the same key:** cancelling renews the key in the form. If the old key is sent
  anyway (a second tab), the replay shows the cancelled request. The form then says that nothing was sent and offers to send again
  with a new key.
- A changed address after a send that did arrive meets `ALREADY_REQUESTED`. The designer cancels and sends again.

**Per vendor** the transaction writes the thread, a first message, the part, its items, the address row, one `INQUIRY` interaction event
per product (as v1-6: the basis for a review; its metadata holds the thread and vendor id, not the request id), and one counter row per item. After the commit each vendor gets the usual new-inquiry
mail.

- The message is built by the server: "Merhaba, aşağıdaki ürünlerden numune rica ediyorum:", the item list, and "Teslimat adresi, Renoda
  satıcı panelinde bu talebin içinde görünür." A list over 4000 characters is cut as in v1-6. It has no `attached_summary`.
- The conversation is always a new one, and it stays the request's own: a general question to the same store (GENEL-03 joins those into one
  conversation) never continues it, open or finished, as with quote requests.
- **Changes in between.** The check runs again inside the transaction. A marker switched off in the same instant can still slip
  through; the vendor then declines. After sending, a product that stops offering samples or is deleted changes nothing. A vendor
  that is suspended can no longer read the address; the designer can cancel.

## 6. The address

**Fields:** recipient name (≤ 120), address line (≤ 300), district (≤ 80), city (≤ 80), all required; phone (≤ 20) optional. Control
characters are refused, and each given field needs at least one letter or digit. No postcode, e-mail, country, delivery note or company. The address is typed for each request; it is not saved
on the account or on the client record (PRO-V1-2 A5 keeps no client address).

**Who can read it.** Only `GET /vendor/inquiries/:id/sample/address`. It requires a member of the vendor of that part, with vendor status
APPROVED (`VendorScoped` `approved` also stops reads, `tenancy/tenant.guard.ts`), an open part, a conversation that is neither restricted
by the team nor blocked by the customer, `expires_at` in the future, and a designer whose account is not suspended. Every current team member can read it, because staff pack
the parcel. A removed member loses access at once.

- `hasAddress` in the conversation follows the same rule, from one shared function, so the panel never offers an address the endpoint refuses.
- **A suspension only hides.** While the designer or the store is suspended the address cannot be read. When the suspension ends and the
  request is still open, it can be read again. The vendor is not told why.
- It is a separate endpoint so that the thread, which clients poll every 8 seconds, never carries it. The response is `no-store`, and
  the web asks for it with `gcTime: 0`. In the send form the mutation also has `gcTime: 0`, so it leaves the memory with the page, and it is
  reset after a success, because its variables hold the address. The send is bound to the signed-in account (`principalScope`).
- The designer sees it while typing and in the check before sending, not afterwards. A wrong address is fixed by cancelling and
  sending again.

**What "closes" means.** A part closes once and is never reopened. Closing deletes the address row in the same transaction and sets
the outcome on the part and on its counter rows. The other vendors' parts stay as they are.

| Who or what | How | Outcome |
| ----------- | --- | ------- |
| Vendor | "Numune gönderildi" / "Gönderemiyoruz" in the conversation | `SENT` / `DECLINED` |
| Vendor | Closes the conversation (`POST /vendor/inquiries/:id/close`), also from an older app | `VENDOR_CLOSED` |
| Designer | "İptal et" for that vendor on the project page | `CANCELLED` |
| Designer | Blocks the store in the conversation (`messaging.service.ts:340`) | `CANCELLED` |
| Designer | Deletes the project or the account | `CANCELLED` |
| Renoda team | Restricts the conversation; the hourly job closes the part | `RESTRICTED` |
| Renoda | 90 days after sending | `EXPIRED` |

- Reopening the conversation or unblocking the store does not bring the request or the address back.
- `SENT` and `DECLINED` do not close the conversation. Answering in it does not close the request.
- **409 `SAMPLE_REQUEST_CLOSED` is only for the explicit sample actions** (sent, declined, cancel) on a part that is already closed.
  Closing or blocking a conversation always succeeds; it closes an open part if there is one.
- **One transaction.** The change of the conversation and the closing of the part commit together. `setStatus` and `setBlocked`
  (`vendor-inbox.service.ts:407`, `messaging.service.ts:340-347`) get a transaction for it.
- A restricted conversation hides the address at once through the read rule. The job closes the part within the hour, so
  the restriction itself is not changed.
- **A suspended vendor** cannot read the address. The request stays open, because the suspension may end. The designer's card says "Mağaza
  şu anda kullanılamıyor" and offers "İptal et".

**The other side is told.** `SENT`, `DECLINED` and "İptal et" (also through a deleted project) add a short message written by the server: "Numuneler
gönderildi.", "Bu numuneleri gönderemiyoruz.", "Numune talebini iptal ettim." It never holds the address and goes out with the usual message
mail. Its sender is the person who acted. No message is added after a block, a restriction or an account deletion, or when the vendor
is not approved, because nobody may write there (`messaging.service.ts:240-247`).

**A closed request no longer waits for the vendor.** The inbox marks a thread as awaiting when the customer wrote last. Without a change,
a cancel message, or the request itself after an expiry, would keep a finished request "awaiting" and then "priority" for ever. New
rule: a thread whose part is closed counts as awaiting only when its last message is from the customer **and later than `closed_at`**.
The server's message has exactly `closed_at` as its time. A sample conversation the team restricted never counts as awaiting, and an account
deletion closes its sample conversations. Other conversations keep today's rule. The rule goes into the shared SQL (`vendor-inbox.service.ts:86-96`, used by the
filters and metrics), the list item (`:188-195`) and the context (`:344-353`). `fromCustomer` of the last message and the unread count stay as
they are, so the vendor still notices a cancel.

**Admin user list.** The server's cancel message has the designer as its sender, but the designer did not write it, so
`admin/admin-users.controller.ts` does not count it as theirs. It is recognised by the closed part and the exact time of the close, not by its text.

**Effect on the vendor's response time** (`admin/admin-vendor-insights.service.ts:173-184`): a vendor's
"sent" or "declined" is a message and therefore counts as the first reply when the vendor wrote nothing before. A vendor who packs for
three days without a word raises its average. A request that ends without a vendor message is not counted, as today. This
statistic is not changed; it is a known limit.

**Lock order:** user, project, conversation, part, address, counter. One existing path differs; see below the table.

| Path | Locks |
| ---- | ----- |
| Send | user, project; then new rows only |
| Vendor or designer closes, block, conversation close, job | conversation, part, address, counter |
| Project deletion | project, conversations of its open parts (by id), parts, addresses, counter |

One pair can still meet: account deletion already locks the person's conversations before the projects
(`account-deletion.service.ts:178,201`), the reverse of a project deletion. Both come from the same person. Postgres then aborts one,
which rolls back completely: a project deletion can be repeated, and the daily job resumes an unfinished account deletion.

**The hourly job [plan: 90 days].** `sample-requests.sweep.ts`, in the shape of `auth/events/auth-events.sweep.ts`: not under `NODE_ENV=test`, no
overlapping runs, a log with counts only, and **running whatever the flag says**. It closes open parts whose `expires_at` has passed
(`EXPIRED`) and open parts of restricted conversations (`RESTRICTED`), each part in its own transaction, and deletes any address row whose
part is already closed. The read rule checks `expires_at` itself, so a stopped job exposes nothing. Daily backups keep a deleted
address for up to 30 more days, as the privacy text already says for all data.

**Project and account deletion.** One function, `closeSampleParts(tx, where, outcome, now)`, does every close.

- `ProjectsService.remove` (`projects.service.ts:271-275`) becomes one transaction: `lockProject`, close the open
  parts, delete the project. The send takes the same project lock, so it either commits first and is closed, or finds no project and answers 404. The
  files are still deleted after the commit.
- `purgeForAccount` locks the person's projects, closes the person's open parts and deletes their `sample_requests`, before the projects. Both existing calls of that
  function cover it, so `apps/api/src/users` does not change.

**What the vendor sees afterwards:** the items, the dates, the outcome and "Adres silindi". After an account deletion the structured items
are gone and the message is blank, as for every conversation. What the vendor wrote down elsewhere is outside Renoda's control.

**Keeping it out of the logs.** Bodies are redacted. The address is never in a URL. The address row is written with a parameterised raw
statement, and a database error in the send transaction is replaced by an error without the original text, so no error text can carry the
values. Our own logs carry ids and codes. The test reads the whole output of the process, not only our logger.

**Notice in the form** (not a consent box: sending on the designer's request is performance of a contract, KVKK 5/2-c). Draft,
**[LEGAL REVIEW]** for the legal basis, the wording and the third-person sentence:

> TR: "Alıcı adı, adres ve telefon yalnızca bu talebi alan satıcılara gösterilir. Satıcı talebi kapatınca, sen iptal edince ya da en geç
> 90 gün sonra Renoda'dan silinir. Satıcı, gönderi için aldığı bilgilerden kendisi de sorumludur. Başka birinin adresini yazıyorsan önce
> ona haber ver. Ayrıntılar: KVKK Aydınlatma Metni."
>
> EN: "The recipient's name, address and phone are shown only to the vendors who receive this request. They are deleted from Renoda
> when the vendor closes the request, when you cancel it, or after 90 days at the latest. The vendor is also responsible for the details
> it receives for shipping. If this is someone else's address, tell them first. Details: privacy notice."

`notice_version` stores which text was shown. **The server accepts only the current version**; an older one is 409 `NOTICE_OUTDATED`. The text is
part of the web build, so a stale tab gets the new text by reloading: the form says so and offers "Sayfayı yenile". The list survives
the reload, the address does not. A guard test keeps the version in the API and in the web equal.

## 7. API

| Method | Path | Notes |
| ------ | ---- | ----- |
| POST | `/projects/:id/sample-requests/preview` `{ items }` | Vendors with their items, refused lines with reasons, professional label. Changes nothing; takes no address. |
| POST | `/projects/:id/sample-requests` `{ requestKey, items, address, noticeVersion }` | 201 with the request and `replayed`; 404 foreign project; 409 `SAMPLES_CHANGED`, `SAMPLE_DAILY_LIMIT`, `REQUEST_KEY_REUSED`, `NOTICE_OUTDATED`; 422 `FEATURE_DISABLED`; 403 `FEATURE_NOT_IN_PLAN`. |
| GET | `/projects/:id/sample-requests` | The newest 50 and every older one with an open part: `requestKey`; per vendor the name, items, thread id, dates, outcome, `expiresAt` and `vendorAvailable`. Never the address. |
| POST | `/projects/:id/sample-requests/:partId/cancel` | 409 `SAMPLE_REQUEST_CLOSED` when closed. Works with the flag off and after a downgrade. |
| GET | `/vendor/inquiries/:id/sample/address` | Section 6. 404 `SAMPLE_ADDRESS_GONE` once closed or deleted. |
| POST | `/vendor/inquiries/:id/sample/close` `{ outcome: SENT or DECLINED }` | Vendor access `approved`. 409 `SAMPLE_REQUEST_CLOSED` when closed. |

Additions to existing responses, all optional for clients:

- Thread summary, vendor inbox item and the thread of the inbox context: `sampleRequest: boolean`. Thread detail: `sample` with the vendor's own items, dates, outcome and
  `hasAddress`, or null; the stock code only for the vendor. Neither holds the request id or the number of vendors asked.
- Inbox metrics: section 8. `GET /projects/:id`: `features.sampleRequests` (v1-8 introduces `features`).
- Product detail: `offersSamples`, true only when the flag is on and the product passes the same rules as at send.
- Vendor product create and update accept `offersSamples`; `GET /vendor/products` gains `features.sampleRequests`, which the form already loads
  (`VendorProductEditPage.tsx:356`). Turning the marker on with the flag off is 422; turning it off always works.

**Isolation.** Vendor reads start from the caller's `vendorId` and the thread, checked with `TenantService.assertOwned`. A foreign, unknown
or non-sample thread answers the same 404. Designer reads are scoped by the owner. The mail, the message and the counter hold only the
vendor's own items.

**For v1-25b.** The product button calls `addToSampleList(userId, projectId, items)` from `projects/sampleList.store.ts` and links to
`/projects/:id#numune`. The moodboard will call the same function with several items. It needs no new endpoint.

**Older clients.** A sample thread is sent with the existing source `STORE`, not a new value, so installed apps show "Mağaza sorusu" and the
plain message instead of a raw key. New web code reads `sampleRequest` first and shows "Numune talebi". An older vendor app cannot show the
address; the message says where it is. Its "close" also closes the request.

**Flag off with stored requests:** no button, no new list or send, no form field. Reading, the address, cancelling, closing and the job
keep working. The project card shows only when there are requests. **After a downgrade** the same is true for the designer.

## 8. Counter

One row in `vendor_sample_events` per requested sample, written in the send transaction. The time of the request is the counting moment.
**After the send no row is added or deleted. Only `outcome` is set, once, when the part closes.** (Only
deleting the vendor itself removes its rows, as with the v1-6 meter.)

- **Duplicates:** `item_id` is unique, a repeated `requestKey` writes nothing, and D3 leaves no half-sent request.
- **Deleted projects and accounts** do not lower the count. The row holds no customer, project, product or address.
- **The vendor sees** below the existing meter in the inbox: "Bu ay 4 numune talebi · 1 iptal", with last month and the total in the hint. New
  metrics, only over the vendor's own rows, absent while the flag is off and there are none:
  - `samplesThisMonth`, `samplesLastMonth`, `samplesTotal`: rows by `created_at`, **whatever their outcome**.
  - `samplesThisMonthCancelled`: the rows **requested this month** that have the outcome `CANCELLED` now. It is a part of
    `samplesThisMonth`, not subtracted from it. A cancel in January of a December request changes no January number.
- **Months** are calendar months in Europe/Istanbul. The month is subtracted in local time **before** the conversion back:
  `(m - interval '1 month') at time zone 'Europe/Istanbul'` with `m = date_trunc('month', now() at time zone 'Europe/Istanbul')`.
- The existing meter stays "leads": a sample thread writes no `vendor_request_events` row. Vendor and admin statistics that count
  threads or `INQUIRY` events do include sample requests, so those numbers can be higher than the meter.

**Consequences for later billing** (decided with the billing task; every outcome is recorded until then):

- A designer can cancel after the vendor has posted the parcel but before it pressed "sent". The row says `CANCELLED`.
- A vendor can press "Gönderemiyoruz", or just close the conversation, and still send. A price only for `SENT` would reward that. A price
  for every request would charge a vendor for requests it cannot serve.
- After `DECLINED`, `VENDOR_CLOSED`, `CANCELLED`, `RESTRICTED` or `EXPIRED` the same person may ask again, which is a new row. Only an open or
  sent request blocks a second one.
- Whether a vendor opened the address is not recorded. It would be new tracking of a person's use. It is an option for the
  billing task, not part of this one.

## 9. Before the flag may be turned on

Approval of the texts is not enough. All of the following must be true:

1. A new privacy text is **in force** (`effectiveAt` reached): recipient's name, address and phone; the vendor as receiver; 90 days.
2. A new seller agreement is **in force**. 8.2 must allow the delivery details of a sample request, for that parcel only and to be deleted
   afterwards. Today it says that Renoda shares no phone number.
3. **The vendors' notice period of 15.1 is over:** at least 15 days after the notice, at least 30 if the change is to the vendor's
   disadvantage. 15.2 also asks vendors to accept a material change. Which of these applies is a question for the lawyer.

This task does not edit `packages/legal`. The same condition is written beside the flag in `env.schema.ts`, `.env.example` and
`infra/.env.production.example`: "Keep false until the new privacy text and seller agreement are in force and the vendor notice period of
seller agreement 15.1 is over (PRO-V1-25 section 9)."

## 10. Web

| Screen | What | States |
| ------ | ---- | ------ |
| Product page, both kinds | "Numune iste" under the main actions, only for Pro users when `offersSamples` is true. After adding: a short toast, and "Listeyi aç" stays next to the button (a toast is gone after two seconds, too short for a link). With several projects the chosen one is named there and can be changed. | Already on the list; list full (20); no project; several projects. |
| Project page, card "Numune talepleri" | The list grouped by vendor with "Çıkar", the address form, notice, check, "3 satıcıdan 4 numune iste". Below it the sent requests per vendor with state, "İptal et" (asks first) and the conversation link. | Empty: how to add samples. Refused lines marked with the reason. Load error with "Tekrar dene". A failed send keeps the list and the typed address. Replay of a cancelled request. Notice outdated. Store unavailable. Flag off. |
| Vendor inbox and conversation | Label "Numune talebi"; a panel above the messages with the items, "Adresi göster", the deletion date, "Numune gönderildi" and "Gönderemiyoruz". Both ask first, because they delete the address. Closing a conversation with an open request asks first and says the address will be deleted. The usual line "contact details are not shared" names the panel instead. | Address loading, gone, or not allowed (account not approved); closed with outcome. |
| Vendor request list and detail | Source column, detail page and CSV say "Numune talebi". The CSV gets no new column. | – |
| Vendor product form | Checkbox "Bu ürün için numune gönderiyoruz" with a one-line hint. Hidden for bundles and with the flag off. | – |

- Look and components come from `QuoteRequestCard.tsx`, `components/ui` and the vendor inbox. No new route.
- On a phone the product button sits in the page, not in the sticky action bar, which already has two buttons. The address form is one
  column at 390 px. The panel is inside the conversation because the context column is below it on small screens.
- The address form is never written to `localStorage`. Fields have `autocomplete` names. Every text is in `tr.json` and `en.json`.
- States on the project page: "Satıcıda", "Gönderildi", "Satıcı gönderemiyor", "Satıcı kapattı", "İptal edildi", "Yazışma
  kısıtlandı", "Süresi doldu"; an open part of a suspended vendor shows "Mağaza şu anda kullanılamıyor".

**Files.** API: `projects/sample-requests.{controller,service,dto,rules,close,sweep}.ts`, registered in the existing `QuoteRequestsModule`, which
already imports what is needed; `projects/projects.{service,dto}.ts`; `messaging/*` (vendor endpoints, thread fields, meter, block and close);
`catalog/{products.service,vendor-products.controller}.ts` and their DTOs; `config/env.schema.ts`; both env examples; the flag guard spec. Web:
`projects/{SampleRequestCard,SampleButton}.tsx`, `projects/{sampleList.store,sampleRequests.api}.ts`, `vendor/components/SampleRequestPanel.tsx`,
`projects/SampleStatePill.tsx`, `assistant/chat.api.ts` (one line, section 5), `vendor/{inbox,products}.api.ts`, `vendor/components/{VendorConversation,InquiryContextPanel}.tsx`, `messaging/messaging.api.ts`, `catalog/catalog.api.ts`.

**Outside the folders of the brief**, because the screen or the hook lives there: `apps/web/src/catalog/catalog.api.ts` (type of the product detail),
`apps/web/src/pages/{ProjectPage,ProductPage}.tsx`, `pages/messages/ThreadPage.tsx`, `pages/vendor/{VendorProductEditPage,VendorInboxPage,VendorInquiriesPage,VendorInquiryDetailPage}.tsx`,
`auth/auth.api.ts`, `api/client.ts` and `pages/auth/DeleteAccountPage.tsx` (one line each: clear the list), `apps/api/test` for the e2e suite, and
`docs/ops/deploy-ai-server.md` (restore and rollback steps, section 11). `apps/api/src/admin/admin-users.controller.ts` (the server's cancel message, section 6). Not needed: `apps/api/src/{users,entitlements,mail}`, the rest of `admin`, `app.module.ts`, `apps/mobile`, `packages/legal`.

## 11. Tests, rollback, limits

**API e2e** (`test/project-sample-requests.e2e.ts`: sending, isolation, limits, counter; `…-closing.e2e.ts`: closing, messages, job, deletions,
races; `…-logs.e2e.ts`: the output of a real API process and the mail sink)

- **Acceptance:** one designer, one project, 4 samples (one of them a SURFACE) of 3 vendors, one POST: 3 threads, 4 items, 3 mails, 4
  counter rows. Each vendor's overview, thread, context, address and metrics show only its own items; no response holds another vendor's
  product, name or number of vendors. A vendor asking for another vendor's thread, address or close gets 404.
- **Address:** a marker string in every address field is absent from the messages, mails, the process's stdout and stderr, thread detail, inbox, context,
  metrics, the designer's list, the admin report view and interaction events, also after a forced database error (every table is searched for
  it). A unit test does the same for a Prisma validation error, and a source guard allows one reader and one writer of the table. A MEMBER reads it; a
  removed member, a suspended vendor, another vendor, the designer and an admin do not.
- **Closing:** every row of the table in section 6 deletes that vendor's address only, and sets the outcome on the part and the counter;
  reopen and unblock restore nothing; two explicit closes at once (one 409); closing and blocking a conversation after the part is
  closed succeeds; an error in the part close leaves the conversation unchanged; day 89 and day 90 with `runOnce(now)`; a restricted
  conversation; a part without an address row still expires; the job with the flag off; a suspended vendor's part can be cancelled.
- **Messages and inbox:** the text of each of the three messages, and none after a block, restriction or account deletion; a closed
  part is not awaiting or priority in list, filter, metrics and context, also after 24 hours; a later customer message makes it so again.
- **Repeats:** after each outcome one test: `SENT` blocks for 30 days and not on day 31, an open part blocks, the other five do not.
- **Flow:** each refusal reason; one bad line sends nothing; the same key twice, also in parallel, gives one request, one set of
  mails and `replayed`; same key with other items or another project; same key after a cancel; an old notice version; each limit, also over two projects and after deleting a project; cancel and ask again; strict DTO.
- **Life cycle:** Pro gate, downgrade, flag off for every method; project and account deletion, a send that races the account
  deletion and **a send that races the project deletion** (no open part without a project); no counter row added or removed by either;
  v1-6 meter unchanged by a sample request.
- **Counter:** a fixed clock on both sides of midnight Istanbul on 1 December and 1 March for this month, last month and cancelled.

**Unit:** rules, message text and cut, close function, sweep; `offersSamples` per rule; env guard. **Web unit:** button visibility, list store, card
states, refused lines, key kept on retry and renewed when the list or the address changes, after a cancel and after success; timeout then recognised by
`requestKey`; list cleared on logout, revoked session, account and project deletion; full `localStorage`; mutation reset; panel states, product form, CSV label. **Browser** (desktop and 390 px,
screenshots in the PR): the acceptance flow, then one vendor's view, the empty and error states and the product form.

`pnpm lint`, `typecheck`, `test`, API e2e, `api-client check`, `test:migration-chain`.

**After a database restore** the addresses of closed requests come back. The restore step in `docs/ops/deploy-ai-server.md` gets one line, before
the API starts: `DELETE FROM sample_request_addresses`. All rows go, because the restored data cannot say which requests were closed since. An open
request then shows "Adres şu anda görüntülenemiyor." to the vendor, without a reason, and stays "Satıcıda" for the designer. Neither side
can tell what happened, so the operator lists the affected requests and asks the designers to cancel and send again; the query is in the same document.

**Rollback.** First step: flag off. Going back to the previous API image also stops the 90-day job, so the reviewed script must run right
after it, or at least `DELETE FROM sample_request_addresses`. The script drops the five tables, the enum and `products.offers_samples`; the
threads and messages stay as ordinary inquiries. It destroys the sample counter and the vendors' marks.

**Known limits**

- The list does not follow the user to another device. The marker is set product by product; there is no bulk edit and no CSV column.
- Vendors that answer a sample request only by pressing "sent" look slower in the admin's response time (section 6).
- A user can still type an address into the conversation. That text follows the message rules, not the 90 days.
- A vendor cannot share a tracking number as a field; it can write it.
- Deleting the account removes the history the repeat rule reads. A new account can ask again.
- The API does not record whether or by whom an address was opened.

**Left out:** moodboard entry (v1-25b), mobile screens, billing, quantity per sample, shipping status, saved addresses, a "samples available"
filter or badge in lists, reminders to the vendor.

**Delivery: one PR, two reviewed halves on the branch.** Neither half is useful alone: without the vendor's panel nobody can read the
address.

1. **API, database and privacy:** migration, services, job, counter, e2e, env and ops texts, generated client. Reviewed before any web
   work starts.
2. **Web:** product button, project card, vendor panel, form, locale files, browser checks.

The shared files with v1-8 are `schema.prisma`, `projects.{service,dto}.ts`, `ProjectPage.tsx`, the env files, the locale files and the generated
client; the client is regenerated after the update from `main`, not merged by hand.

## 12. Decisions for the owner

The defaults below apply now. They were set by the lead under the owner's delegation; the owner has been told and may change them.

| #   | Question | Applies now |
| --- | -------- | ----------- |
| 1   | Does the vendor see the project's name? | No. This departs from the ClickUp wording "with the project attached" (D5). |
| 2   | Who in the vendor's team may read the address? | Every member. |
| 3   | Phone number | Optional, with the hint that carriers often ask for it. |
| 4   | Which outcomes are billable? | Every outcome is recorded; decided with the billing task (section 8). |
| 5   | Do users without Pro see the button? | No, like "Projelerim". |

Still open: who has the two legal texts of section 9 updated, and when. The flag stays off until then; the merge does not wait for it.
