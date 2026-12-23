# GENEL-07: The server chooses the content type of every uploaded file

Branch `fix/genel-ham-dosya-turu`, from `main` 0280d0af5. Status: implemented, waiting for review.

## Goal

A file that a vendor, user or admin uploads is never stored with a content type the client chose, so the asset host does not
serve an uploaded file as a web page or script (NFR-SEC-04).

## Cause

- `POST /vendor/products/:id/assets/upload` stored the raw 3D file with the `Content-Type` of the multipart part.
- `detectFormat` took any text with one OBJ-looking line as OBJ, and otherwise trusted the file name.
- The asset bucket is public on live and serves an object with its stored type.

## Decision

1. **The type follows the detected format**, from a fixed list in `asset-intake.ts`. The helpers take the format, not a type, so
   no caller can pass the client's value.

   | Format                       | Stored type                |
   | ---------------------------- | -------------------------- |
   | GLB                          | `model/gltf-binary`        |
   | GLTF                         | `model/gltf+json`          |
   | OBJ                          | `model/obj`                |
   | USDZ                         | `model/vnd.usdz+zip`       |
   | FBX, and anything not listed | `application/octet-stream` |

2. **Detection is stricter only where no real export is lost.** The type above is the protection; this is a second line.
   - Text whose first line that is neither blank nor a comment (`#` for OBJ, `;` for ASCII FBX) starts with `<` is markup, not a
     model. No glTF, OBJ or FBX statement starts with `<`.
   - The name alone no longer makes a GLB (the format requires its `glTF` signature) or a glTF (it must start with `{`).
   - The name still decides for `.obj` and `.fbx`: a long comment header or an ASCII FBX without its comment line is a real
     export. Unknown OBJ statements are not refused, because applications write their own.
3. **No `Content-Disposition`.** Browsers already download all five types, and the header needs a new option in
   `StorageService.put`, a file the vendor-documents branch is changing. It can be added later without touching stored files.

## Where each write to the public asset bucket gets its type

| Write                                                                         | Type comes from                                      |
| ----------------------------------------------------------------------------- | ---------------------------------------------------- |
| Vendor raw 3D upload (`vendor-assets.controller`)                             | **was the client; now the detected format**          |
| Photo model accept (`photo-model-accept.service`)                             | our own GLB, signature checked; now the same list    |
| Team model delivery (`admin-model-requests.controller`)                       | constant GLB, signature checked                      |
| Proxy mesh create, replace and import (`admin-proxy-meshes`, `proxy-import`)  | constant GLB, file parsed                            |
| Product photo, store logo and cover, model request photos                     | constant JPEG, re-encoded                            |
| Surface textures (`vendor-surface-textures.controller`)                       | constant JPEG or PNG by slot, re-encoded             |
| Light bake maps (`design-bakes.service`)                                      | constant WebP, signature and header checked          |
| Presentation renders (`presentations.service`)                                | constant WebP, re-encoded                            |
| Presentation plan sheets (`presentations.service`)                            | constant SVG after `svgRefusal`; see "Not touched"   |
| IES light files, vendor, admin and seed (`light-spec`, `seed-light-profiles`) | constant `text/plain; charset=utf-8`                 |
| Vendor documents and appeals, professional documents                          | PDF, JPEG or PNG by signature (`sniffDocument`)      |
| Material library load (`library-load`)                                        | JPEG or PNG from a validated pack, signature checked |
| Worker: converted GLB, mobile GLB, USDZ, refine, repair, backfills            | constant per output                                  |
| Worker: catalogue import (`catalog-import/upload`)                            | the plan, computed from the file's format            |
| Seeds and development scripts                                                 | constants, files from the repository                 |

`StorageService.presignPut` signs a type given by its caller; nothing calls it. Capture evidence, object crops, detector models,
claim evidence and photo-model files go to private buckets with constant types.

## Files

- `apps/api/src/assets/asset-intake.ts`, `detect-format.ts`, `vendor-assets.controller.ts`
- `apps/api/src/photo-model/photo-model-accept.service.ts`
- Tests: `apps/api/src/assets/asset-intake.spec.ts`, `vendor-assets.controller.spec.ts`, `apps/api/test/assets.e2e.ts`

## Acceptance criteria

1. Whatever type the client declares, the stored object has the type of the table above.
2. Markup is refused with 400 `ASSET_FORMAT`, whatever its name or declared type, and nothing is stored.
3. Every file the existing tests and fixtures upload is accepted as before, and so are typical headers of modelling and scanning
   applications.
4. No migration, Prisma schema, OpenAPI, api-client or web change.

## Not touched

- Who can read raw files, and which bucket they are in.
- Objects already stored keep their type. Correcting them on live is Ulaş's decision.
- `svgRefusal` (Pro presentations): its type is constant, but SVG is an active format, so that check is what keeps a stored sheet
  harmless. It needs a separate review in the Pro work.
