# PRO-V1-6: Bulk quote request from a project (one request per vendor, professional label, vendor request meter)

ClickUp: [v1-6. Toplu teklif talebi](https://app.clickup.com/t/z8tj1j61xa), parent "İç mimar Pro paketi" (z8tj1j61x2). Branch
`claude/v1-6-bulk-quote-request`, from `main` 3f097e3b (v1-5 merged).

Status: implemented, **not reviewed by the team**. D1–D10 are defaults the owner has not confirmed; each is cheap to change.

## 1. Goal and acceptance (from ClickUp)

"Proje ürün listesinden 'teklif iste': ürünler satıcıya göre gruplanır, satıcı başına bir talep (oda, ürün, varyant, miktar
ekli). Gönderen doğrulanmış profesyonelse 'profesyonel talep' etiketi. Proje sayfasında teklif durumu: gönderildi / cevaplandı.
Satıcı tarafında talep sayacı (ileride faturalama için ölçüm)."

- **Acceptance:** one click on a project with 3 vendors and 10 products sends 3 requests; each vendor sees only its own
  products. Covered by `apps/api/test/project-quote-requests.e2e.ts` ("acceptance: …").

## 2. Decisions (owner has not confirmed)

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Why                                                                                                                                                                          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **A quote request is a batch of ordinary inquiry threads.** One click creates a `project_quote_requests` row and, for every vendor that can take it, one `inquiry_threads` row with a first message. From then on it is a normal conversation: the same inbox, replies, mail, report and restrict rules.                                                                                                                                                                                                                                                                                                                     | Vendors already answer inquiries in one place (V08/V12). A second inbox would split their work.                                                                              |
| D2  | **Source of the product list: one design set of a home linked to the project.** The designer picks the set (like the v1-5 presentation); the list comes from the same cost code as `GET /home-designs/:id/cost`.                                                                                                                                                                                                                                                                                                                                                                                                             | A project holds homes, a home holds sets; the set is the unit the designer prices and presents.                                                                              |
| D3  | **Grouping and items.** Per vendor, per room: one item per (product, variant, unit price) with a quantity; one item per finish (floor / wall / ceiling product, variant, unit) with the summed area or volume. Configured modules and run lines are not sent (they have no single vendor product yet). Display-only products (Açık Katalog / ABO) and products that are no longer public are left out.                                                                                                                                                                                                                       | Same item rules as the v1-5 presentation, so the designer sees the same list. Display products are never for sale (S5).                                                      |
| D4  | **Each vendor sees only its own items.** The thread's first message carries a frozen snapshot (`kind: "projectQuote"`) with that vendor's rooms and items only, never other vendors' products, totals or count.                                                                                                                                                                                                                                                                                                                                                                                                              | Acceptance criterion; also what the existing design attachment already does for other vendors' lines.                                                                        |
| D5  | **What the vendor sees about the sender:** the designer's account name (as on every inquiry), room names, products, variants, quantities, the optional note (≤ 1000 characters, sent to every vendor of the batch). Never the project name, the client's name or contact, or the home name. The message text lists items and quantities **without prices** ("Merhaba, bir projem için aşağıdaki ürünlere fiyat teklifi rica ediyorum."); the snapshot keeps the list prices for reference. A list longer than the 4000-character message limit is cut with "+N kalem daha ekteki listede."                                   | The client is the designer's business, not the vendor's. Asking for a quote without stating the price leaves room to negotiate; the vendor can still see its own list price. |
| D6  | **Who gets a request, and limits.** A vendor is skipped (and listed with the reason) when it is not public (`VENDOR_UNAVAILABLE`), display-only (`DISPLAY_ONLY`), has no quotable item left (`NO_QUOTABLE_ITEMS`), switched inquiries off (`INQUIRY_DISABLED`), already got a request from **the same project in the last 24 hours** (`RECENTLY_REQUESTED`), or the batch already holds 30 vendors (`TOO_MANY_VENDORS`). No vendor left → 409 `NOTHING_TO_REQUEST`. At most 50 batches per project (409 `QUOTE_REQUEST_LIMIT`). Sending is throttled to 10 per minute. A preview endpoint shows exactly this before sending. | Protects vendors from repeat clicks and spam, while a changed design can be re-sent the next day.                                                                            |
| D7  | **Status on the project page:** per vendor thread, "Gönderildi" until anyone on the vendor side writes in the thread, then "Cevaplandı" (with the time). Each row links to the conversation.                                                                                                                                                                                                                                                                                                                                                                                                                                 | ClickUp asks for exactly two states. "Read" would need vendor-side read receipts we don't show elsewhere.                                                                    |
| D8  | **"Profesyonel talep" label** is set when the thread is opened, by the same rule as the verified-professional badge (`ProfessionalService.isVerified`), and frozen on the thread (`inquiry_threads.professional`). It applies to every new inquiry (product, store, design, quote), not only quote requests. The live badge on the customer stays as it was.                                                                                                                                                                                                                                                                 | The label is what a vendor may later be billed by, so it must not change when the badge is later revoked or granted.                                                         |
| D9  | **Request meter:** every new inquiry thread writes one `vendor_request_events` row (vendor, thread, source `INQUIRY` / `PROJECT_QUOTE`, professional flag, time). The vendor inbox metrics show this calendar month, of which professional, last month and total (months in Europe/Istanbul). Measured only; nothing is billed. Rows are kept when a thread is deleted (thread link set to null).                                                                                                                                                                                                                            | An append-only event table is what billing will need later and cannot be rebuilt from threads after deletions.                                                               |
| D10 | **No extra Pro gate on sending.** Projects themselves are Pro-only (PRO-V1-2); a downgraded designer keeps reading their requests. Mail to vendors uses the existing new-inquiry mail. The AI tool `draft_inquiry` (AI-18 agent) and the mobile app are out of scope.                                                                                                                                                                                                                                                                                                                                                        | Same "data is never locked away" rule as v1-2 and v1-5.                                                                                                                      |

## 3. Model

Migration `20261214150000_pro_v1_6_quote_requests` (expand only, reviewed rollback in `prisma/rollbacks/`):

- `project_quote_requests` (id, project_id → projects CASCADE, home_design_id (no FK), created_by_id → users CASCADE, note ≤ 1000,
  skipped JSON array, created_at).
- `inquiry_threads` gains `professional boolean default false` and `quote_request_id` → project_quote_requests SET NULL.
- enum `VendorRequestSource` (`INQUIRY`, `PROJECT_QUOTE`); `vendor_request_events` (id, vendor_id → vendor_profiles CASCADE,
  thread_id → inquiry_threads SET NULL, source, professional, created_at).

## 4. API

| Method | Path                                                     | What                                                                                                               |
| ------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| GET    | `/projects/:id/quote-requests/preview?homeDesignId=`     | Vendors that would get a request (rooms, items, totals) and the skipped ones with reasons. Changes nothing.        |
| POST   | `/projects/:id/quote-requests` `{ homeDesignId, note? }` | Sends the batch. 201 with the batch; 404 foreign project or set; 409 `NOTHING_TO_REQUEST` / `QUOTE_REQUEST_LIMIT`. |
| GET    | `/projects/:id/quote-requests`                           | Batches newest first, each thread with vendor, item count, total, professional label, `SENT` / `ANSWERED`.         |

Messaging: `ThreadSummary` gains `professionalRequest`, `quoteRequest`; `MessageView` gains `quote` (the snapshot);
vendor inbox items and context gain `professionalRequest` and source `QUOTE`; inbox metrics gain `requestsThisMonth`,
`requestsThisMonthProfessional`, `requestsLastMonth`, `requestsTotal`.

## 5. Web

- Project page: "Teklif iste" card. Pick a design set, see the preview (one row per vendor, skipped vendors with reasons), add an
  optional note, send; below, the earlier requests with "Gönderildi" / "Cevaplandı" per vendor and a link to the conversation.
- Conversation page (customer and vendor): the quote list card (rooms, items, quantities, list prices) and the professional label.
- Vendor inbox: "Profesyonel talep" and "Teklif talebi" labels on the row; a request meter tile.

## 6. Tests

- Unit: `src/projects/quote-request.snapshot.spec.ts` (split per vendor, grouping, message text and cut, status).
- e2e: `test/project-quote-requests.e2e.ts` (acceptance, skips and 24-hour rule, 409, owner-only, meter on an ordinary inquiry).

## 7. Out of scope

AI-18 quote/alternative agent and `draft_inquiry` changes; billing; vendor price answers as structured data; mobile app.
