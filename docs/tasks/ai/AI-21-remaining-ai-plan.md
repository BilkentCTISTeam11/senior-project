# AI-21: remaining AI work, prioritised against main (56dc1129, 2026-11-09)

Source: the open AI tasks in ClickUp (Gantt copy 4.11-4.16 and the Senior-Project list) compared with what main already has.
Done and closed in ClickUp on 2026-11-09: 4.3 foundation, 4.6 editor assistant (PR #78), 4.7 room from a description
(API + mobile `AiRoomDraftCard`), 5.2 eval set, "AI altyapısı".

## What main already has that the rest builds on
- `apps/api/src/ai`: `AiClient` (one entry point, Haiku `claude-haiku-5-5`, per-feature token caps `AI_TOKEN_CAPS`, monthly USD
  ceiling over `ai_calls`, image input supported), `provider-schema.ts` (zod output schemas), `room-draft/` (a complete
  single-call feature: controller, DTO, prompt, schema, normaliser, tests).
- Vendor AI quota without a feature: `vendor_ai_usage` table, `quotaUsage()` counts it against `plan.aiAllowance`, the
  vendor plan page and the admin vendor detail show it. The vendor product editor has an "AI Yardımcısı" tab that renders
  a placeholder (`vendorProducts.ai.soon`).
- Admin costs page reads the month's AI spend from `ai_calls` against `AI_MONTHLY_BUDGET_USD` (total only).
- Vocabularies for tags: `COLOUR_VOCABULARY`, `DEFAULT_STYLE_VOCABULARY` (`apps/api/src/ai/propose/vocabulary.ts`).

## Order

| # | Item | ClickUp | Why this place | Size |
|---|------|---------|----------------|------|
| 1 | **AI-22 Vendor listing assistant**: description + tag draft from the product's photos and fields, vendor reviews and applies | 4.14, "Vendor araçları" | Quota, table, tab and client exist; only the feature is missing. Self-contained. | S-M |
| 2 | **AI-23 AI usage and cost panel**: admin view by feature/day/user/vendor, budget threshold notice | "Gözlemlenebilirlik", 4.15 (AI operations part) | `ai_calls` has every field; admin costs page has the total. Needed before more AI features go live. | S |
| 3 | **AI-24 Photos in the design brief** (owner decision 6, AI-00): up to 10 images, not stored, KVKK consent | – (AI-11 in AI-00) | Decided by the owner; touches only the brief stage and the AI form. | M |
| 4 | **AI-25 Shopping assistant chat** with tools (catalogue search, product detail, read own room/design, hand off to the existing propose pipeline to place furniture) | 4.16, "AI asistanı", 3 chatbot tasks | Highest value, largest; needs its own spec and an architect review (tool calling, streaming, prompt injection, quota). | L |
| 5 | **AI-26 Admin catalogue QC**: Haiku vision check of product images (wrong category, photo of a box, missing product) into a review queue | 4.15 | 4,306 of 4,582 object models are `not_reviewed`. | M |
| 6 | **AI-09 Scan completion review** (B2/B4 in AI-00): Haiku view of a vendor scan, before/after UI | 4.11 | Depends on AI-08 (on main). Owned by Dilara. | M-L |
| 7 | 4.13 AI-enhanced elevation images | 4.13 | Needs an image-generation provider; Claude does not generate images. Owner decision first. | ? |
| 8 | 4.12 Reflective products (NeRF) | 4.12 | Stretch; the owner's pipeline. | ? |
| – | Mobile M8 AI entry | "Mobil M8" | Ulaş's mobile track; not dispatched from here. | S |

## Workflow
One branch and one PR per item, from current `origin/main`. Spec in `docs/tasks/ai/`, implementation by Codex, review and
checks by the orchestrator (lint, typecheck, the touched packages' unit tests), commits with the Claude trailer. No push or
PR without the owner's go. Live Haiku calls only with a per-run USD cap and approval.
