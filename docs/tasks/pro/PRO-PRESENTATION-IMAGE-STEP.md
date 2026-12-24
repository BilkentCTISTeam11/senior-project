# Presentation renders use the shared image step

ClickUp: [v1-7](https://app.clickup.com/t/z8tj1j61xb), parent "İç mimar Pro paketi" (z8tj1j61x2). Branch `chore/presentation-image-step`, from current `main` once part 2 of PRO-V1-8 is merged (same publish code).
Builds on `PRO-V1-5` (D4) and the image step of `PRO-V1-8`. Used by `PRO-V1-7b-batch-render.md`.

Status: **built on `chore/presentation-image-step`.** One PR, no migration, no flag.

## 1. Rule

Uploaded renders of a presentation go through the same image step as product photos: the format is read from the content, and one image is decoded at a time per API process.

- **C1:** JPEG, PNG or WebP **by content**, at most 10 MB and 40 megapixels; a 16-bit or interlaced PNG at most 10 megapixels. Output as in PRO-V1-5 D4: WebP, quality 85, longest side at most 2400 px, no metadata.
- **C2:** a publish with renders takes **one place** in the image line and keeps it until its last file is done, so it can be refused only at the start. Its files are decoded one after the other, in turn with the other requests. **At most two publishes prepare
  images at a time** per process. Nothing is stored before all files are ready.
- **C3:** a file that is refused for its content names its place in the request, so the form can name the file.

## 2. The shared step

`preparePhoto` and `photoQueue` (`external-product.rules.ts`) move to `apps/api/src/projects/image-step.ts` with parameters: the allowed formats, the pixel limit and a list of longest sides. One decode gives one WebP for each side, **with its width and height**.
The line can give a place to a request that has several images. It has 8 places, at most two per user; a photo upload takes a place for its one image.
Product photos keep their limits and answers. PRO-V1-7b uses the step with JPEG only, 10 megapixels and two sides.

## 3. Answers of `POST /projects/:id/presentations`

| Status | Code | When |
| --- | --- | --- |
| 400 | `INVALID_IMAGE`, with `index` | Not a JPEG, PNG or WebP by content, above 40 megapixels, or not readable |
| 400 | `PHOTO_TOO_COMPLEX`, with `index` | A 16-bit or interlaced PNG above 10 megapixels |
| 413 | `PAYLOAD_TOO_LARGE`, without `index` | A file above 10 MB |
| 429 | `PHOTO_BUSY` | Before the first image: the line is full, the user has two places already, or two publishes are preparing images. Nothing was stored |

The first refused file in the order of the request decides. The API document and the generated client name the codes.

**The form** keeps its content after each of them, so publishing can be tried again:

- The hint of the render field and `badRender` name both limits, 10 MB and 40 megapixels (tr and en).
- A refused file is shown by its **name**, found through `index`.
- `PHOTO_TOO_COMPLEX` says what to do: save the picture as JPEG and add it again.
- `PHOTO_BUSY` says "try again shortly".

## 4. Tests (first)

- Each format by content; a wrong MIME type on a good file (accepted) and on a bad one (refused); above 40 megapixels; a complex PNG; the right `index` in the middle of several files; above 10 MB (413, no `index`).
- **Places:** 12 files take one place until the last one is done, also when other requests fill the line meanwhile; a second request of the same user gets the second place, a third one 429; a third publish of any user gets 429 before its first image; the place is given
  back after a success, a refusal and an error; a photo upload gets its turn between two files of a publish. **After a 429 and after a refusal nothing is stored and no version exists.**
- Product photos: the existing suite unchanged. Width and height in the snapshot match the stored file, also for a turned photo (EXIF).
- The form: each text above in tr and en, the name of the refused file, the content stays, publishing again works. `api-client check`.
- **Measured before the merge:** time and peak memory of the API process for 12 files near 40 megapixels, alone and together with a second publish of the same size. The numbers go to the lead with the report.

## 5. Files

`apps/api/src/projects/` (new `image-step.*`; `external-product.rules.ts`, `external-products.service.ts`, `presentations.{service,controller,dto}.ts`), `apps/api/test/`, `packages/api-client` (generated), the presentation form in `apps/web/src/projects/`, both locale files.

**Not touched:** `presentation.snapshot.ts`, `apps/api/src/storage`, the database. **Back:** revert the PR; stored files are the same kind either way.
