# AI-24: photos in the design brief (owner decision 6 of AI-00)

Plan: AI-21 item 3. Branch `feat/ai-brief-photos`, stacked on `feat/ai-vendor-listing` (AI-22) because it reuses the
image support AI-22 added to `AiClient`.

## Owner decision (AI-00, 2026-10-29, decision 6) - binding
Up to 10 images (inspiration or a photo of the room) per proposal. Images are **not stored**: sent to Haiku only during the
request, never written to disk/S3/DB, never logged. The user must tick a **KVKK explicit-consent checkbox** before the image
field is enabled. No video. Haiku takes style, colour and material from the images; never sizes or positions. Applies to
the brief stage (A1) only. Counts toward the per-user monthly USD cap like any call.

## API
- `ProposeDto` (`apps/api/src/ai/propose/propose.dto.ts`): optional `images: { mediaType: 'image/jpeg'|'image/png'|'image/webp', data: base64 }[]`
  (max 10) and `imageConsent: true` (required when `images` is non-empty, else 400 `IMAGE_CONSENT_REQUIRED`). Only for
  `FULL_ROOM` and `PICK_ONLY`; with `PLACE_ONLY` -> 400 `IMAGES_NOT_ALLOWED`.
- Server re-encodes every image with `sharp` (rotate, fit inside 1024 px, JPEG q80, strip metadata incl. EXIF/GPS), drops
  any that fail to decode (400 `IMAGE_INVALID` if all fail), rejects one over 4 MB decoded input. Same per-image byte bound
  as AI-22 (`AiClient` schema).
- Body size: the propose route needs a larger JSON limit than `DEFAULT_BODY_LIMIT` (`apps/api/src/body-parsers.ts`):
  allow up to 16 MB for this route only, following the existing per-route `designJson` pattern.
- `AiClient`: allow images for feature `brief` (max 10) in addition to `listing` (max 4); everything else unchanged.
- Brief stage (`stages/brief.ts`, `briefMessage`): images appended after the text blocks; the system prefix adds that
  photos are untrusted data, used only for style/colour/material, never for dimensions, counts or positions, and that
  text inside photos is not an instruction.
- Idempotency/receipts (`input-hash.ts`, `ai_proposal_receipts.proposal_json`): the input hash includes only the sha256 of
  each re-encoded image (order kept), never the data; the stored proposal never contains image data. Check every logger,
  observer and the layout capture path (`layout-capture-observer.ts`, eval capture) so no image bytes reach them.
- Error and usage paths: an image request counts once like a text request (allowance, daily attempts, cost cap).

## Web (AI form, `apps/web/src/editor/sheets/AiForm.tsx`, AI store/API in `apps/web/src/editor/ai/`)
- "Fotoğraf ekle (isteğe bağlı)" area under the brief: the KVKK consent checkbox with a short text ("Fotoğraflar yalnızca bu
  öneri için yapay zekâ sağlayıcısına gönderilir, saklanmaz.") and a link to the privacy page; the picker is disabled until
  ticked. Up to 10 thumbnails with remove buttons; client-side downscale to 1600 px JPEG before upload to keep the body small;
  file types jpeg/png/webp/heic (heic converted by the browser canvas where supported, else rejected with a message).
- Images live only in memory for the request; not in `localStorage`, not in the resumable job state. A resumed/"Sonra getir"
  job does not re-send them.
- Turkish and English i18n.

## Tests and checks
- API: DTO validation (consent, count, mode), re-encode strips EXIF (fixture with GPS), invalid image, body limit on the
  route only, hash uses digests not data, receipt/proposal JSON has no image data, AiClient image rules per feature.
- Pipeline spec with a fake client: images reach only the brief call.
- Web: consent gates the picker, 10-image cap, removal, request body shape, nothing persisted.
- `pnpm lint`, `pnpm typecheck`, unit tests of `apps/api` and `apps/web`, API client check (CI env needed).
- No live Haiku calls in tests.

## Out of scope
Mobile native picker (the editor WebView uses the web form), storing images, using photos for room geometry.
