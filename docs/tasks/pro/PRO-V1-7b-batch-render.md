# PRO-V1-7b: batch render of the saved cameras, saved to the project

ClickUp: [v1-7](https://app.clickup.com/t/z8tj1j61xb), parent "İç mimar Pro paketi" (z8tj1j61x2).
Builds on `PRO-V1-7A-camera-lens.md` (lens and correction), `S1-04` (Render view), `PRO-V1-2` (projects), `PRO-V1-5` (presentation), `PRO-V1-8` (project files),
`PRO-PENDING-FILE-DELETIONS.md` (files a deletion could not remove) and `PRO-PRESENTATION-IMAGE-STEP.md` (one image step for all uploads). The last two were small tasks of their own and are merged (section 8).

Status: **part 1 (server, project page, presentation) is merged (#345); part 2 (the batch in the editor) is on `feat/pro-v1-7b-batch-editor`.** Section 8 has the order of the merges.

## 1. Goal and acceptance

The designer picks several saved cameras, starts them once with one set of settings, and finds the pictures in the client project, ready for a presentation.

- **A1 (ClickUp):** a room with 4 cameras produces 4 renders with one command; verticals are parallel in the corrected ones.
- **A2:** each camera shows its own state and progress. The user can stop, continue, and retry one camera.
- **A3:** every finished picture is stored in the project at once. Closing the tab later loses only what was not finished.
- **A4:** the stored pictures can be put into a client presentation without downloading and uploading them.
- **A5:** deleting the picture, the project or the account removes its files from storage; if storage fails, the daily job goes on until they are gone. Caches may serve a picture for up to one more day. A copy inside a published presentation stays with
  that presentation until the project or the account is deleted; the delete confirmation says so.
- **A6:** with the flag off and no stored pictures, the editor, the project page and the presentation form look and behave as before.
- **A7:** no unfinished picture is stored: not a half-converged one, not one that was not denoised, and not one with an item missing because its model was still loading.

## 2. What the code does today (checked)

| Question | Answer |
| -------- | ------ |
| Where does Render run? | **Only in the browser**, on WebGPU (`editor/render/renderSession.ts`). There is no server render. |
| Tab closed or reloaded? | The session and its picture are gone. Nothing of a render is stored on the server today; the user saves a PNG by hand. |
| Tab in the background? | The session stops sampling, reports `waiting` and goes on when the tab is back; the wait is not part of the time cap (`isHidden`). |
| The computer sleeps with the tab in front? | **Not noticed.** `waiting` is only set for a hidden tab. If the browser's clock ran on during the sleep, the time cap is used up at once and the session ends as `done` with few samples. |
| The GPU device is lost, or a GPU error? | While preparing, building or sampling: `failed` with `DEVICE_LOST` or `GPU_ERROR`. **While denoising: `done` with `denoised: false`**, the same as a denoiser that fails or times out. In every case everything is released, and **every session opens its own device** (`openTracer`). |
| An item whose model has not loaded? | **It is left out of the picture** and only reported (`loading-placeholder`, `buildRenderScene.ts`); the single render shows a note. A model that failed to load is reported as `failed-fixture`. |
| Memory between renders? | The tracer, denoiser, copied geometry and device are released before `done` resolves. What stays is the HDR picture in the handle (16 bytes per pixel: 16 MB at 1280×800, 58 MB at 2400×1500, 120 MB at the 7.5 MP limit), for the brightness slider, until the handle is dropped. Measured in section 7, where the finished session itself also stayed in memory; a fix of its own takes care of that. |
| How is a saved camera rendered? | `restoreForRender(id)` puts the **live** camera on it at once and waits for the rig; `prepareRender` copies the live scene. The live frame loop is paused during a session and runs again after it. So cameras can only be rendered **one after the other**, and never in a view that is not mounted. |
| Which cameras? | `renderableCameras`: 3D ("ORBIT") cameras with the eye inside the room. At most 20 per design (`SAVED_CAMERAS_MAX`). |
| What does a picture show? | `aiPreview ?? scene`, the room, and the lighting of the view mode (day or night, `bake.store.viewMode`). `prepareRender` refuses with `SCENE_CHANGED` when one of them changes **while it waits**; nothing compares two renders. |
| Can the design change meanwhile? | The Render view makes the editor behind it inert. A successful save keeps the scene object. **Autosave can replace it:** when the server refuses a surface product or a matched origin, the editor repairs the scene and saves again (`restoreBuiltinSurfaces`, `demoteMatchItems`). |
| Time? | Sampling at most 60 s ("Hızlı"), or 60 to 240 s by size ("Yüksek kalite"), **plus** denoising of at most 60 s or 120 s, plus the scene build. |
| Phones and the mobile app? | Refused before anything starts (`PHONE`); the editor inside the app too. |
| Leaving the page? | The editor warns in `beforeunload` when the design is not saved. It has no router guard in the browser; the app's own guard (`EmbedHost`) is mounted only inside the app. |
| Project files? | `presentations/<user tag>/<project tag>/…` (`presentationPrefix`). Deleting the project and deleting the account both clear by this prefix, so any new subfolder is covered. PRO-V1-8 keeps `product-photos/` there. |
| Renders in a presentation? | Uploaded files, at most 12, re-encoded to WebP (quality 85, longest side 2400 px). Their addresses are frozen in the version's snapshot. |
| Which project does a design belong to? | `Design.homeId` → `ProjectHome` (a home is in at most one project). `GET /rooms/:id` gives the editor the `homeId`, and **`GET /homes/:id` already returns the `project`**. |
| Pro gate? | `EntitlementsService.assertUser` with `proTools`, on creating only. Reading and deleting stay possible after a downgrade. Render and saved cameras themselves are not gated. |

## 3. Decisions

| #  | Decision | Why |
| -- | -------- | --- |
| D1 | **The batch runs in the open Render view, one camera at a time, with the existing session.** No server render, no second GPU device, no worker. | It is the only place Render can run. The session closes its GPU device between two renders; what still stayed in memory has a fix of its own (section 7). |
| D2 | **A batch needs a project** (the design's home is linked to one of the user's projects) and Pro tools. Without a project the panel says how to get one and links to the projects page. **Without Pro there is no button:** the Render view is as before. | One path, and no finished picture that lives only in a tab. Open question Q1. |
| D3 | **One set of settings for all:** size, time budget, and the brightness and colour the Render view has at the start. Each camera keeps its own lens, correction and saved aspect. Exposure stays automatic per picture. | Brightness needs the HDR picture; keeping one for each camera would take up to 20 × 120 MB. |
| D4 | **Each picture is encoded and uploaded as soon as it is done;** then its HDR handle is dropped. The encoded picture (JPEG, quality 0.95) stays in memory for "İndir" and an upload retry until the view closes. The panel shows a small canvas drawn from it, not the picture itself. | A3. Memory does not grow with the number of cameras, apart from a few MB each. JPEG works in every browser with WebGPU and stays under the 10 MB upload limit; a PNG may not. |
| D5 | **Order = the order of the cameras in the design. Name = the camera's name, frozen when it is stored.** Pictures of one batch are shown together, newest batch first. Two pictures may have the same name. | The designer already ordered and named the cameras. A later rename must not change a stored picture. |
| D6 | **`(project, batch, position)` is unique and is the idempotency key.** The browser makes the batch id; the position is the camera's place in the batch. A repeated upload answers with the stored row. | A retry after a lost answer must not store the picture twice. |
| D7 | **A failed camera does not stop the batch.** Its row shows the reason and "Yeniden dene". After two GPU failures in a row the batch pauses. A lost GPU ends it at once (D19). | One view outside the room must not cost the other pictures; a broken GPU should not be tried 20 times. |
| D8 | **"Durdur" pauses the batch now:** the running camera is dropped, finished ones stay, the rest wait. "Devam et" renders what is not done, in the same batch. | A half-converged picture in a client project looks like a finished one. |
| D9 | **If what the pictures show changes, the rest is not rendered** (section 5, "What is frozen"). The panel says so and offers a new batch, not "Devam et". A finished picture that is not stored yet can still be uploaded. | A set must show one state of the design. In this tab it should not happen; the check is a guard. A change made in another tab or device is not seen: the batch shows the design as this tab has it. |
| D10 | **At most 100 pictures per project,** checked before the start (the panel says how many fit), before a picture is decoded, and again under a lock on the project. | An abuse guard like the others in the project, not a plan quota. See section 7. |
| D11 | **Only the owner sees the pictures.** They reach the client only inside a published presentation. The files are in the public bucket with long random addresses, as presentation renders and product photos are: whoever has an address can open it. | Same rule as the rest of the project. The private bucket gives out links for at most five minutes, which a page with up to 100 pictures cannot use, and a presentation could no longer copy a picture inside one bucket (D12). |
| D12 | **A presentation copies the chosen pictures into its own folder.** Deleting a project render never changes a published version. | Published versions are frozen (PRO-V1-5 D1). |
| D13 | **Offered only on the user's own design (`readOnly` false) and when no AI proposal is open (`aiPhase === 'idle'`).** | The first is not the user's design, the second is not accepted yet; neither belongs in the client project. |
| D14 | **Flag `PROJECT_RENDERS_ENABLED`, API, default `false`,** sent to the web as `features.projectRenders` on the design and on the project. Off: uploads answer 422 `FEATURE_DISABLED`; stored pictures can still be read, deleted and put into a presentation. | The pattern of `EXTERNAL_PRODUCTS_ENABLED`. Section 5a has the other flags. |
| D15 | **A stored picture stays when its design is deleted or its home leaves the project,** until the picture, the project or the account is deleted. The delete confirmation says that published presentations keep their copy and that the picture can still open from a cache for up to a day. | It is a result the designer made, like a presentation. **A default; the owner may change it.** |
| D16 | **A picture that was not denoised counts as failed.** It is not uploaded, its row offers "Yeniden dene", and it counts as a GPU failure for D7. The single render keeps its present behaviour. | In the single render the user sees the note and decides. In a batch nobody looks before it is stored. |
| D17 | **A camera waits for the models it needs,** for at most 20 s. Then it fails with "model yükleniyor" and can be retried. | A picture with a missing sofa looks finished. |
| D18 | **A deleted picture's files use the existing record of pending file deletions** (`PRO-PENDING-FILE-DELETIONS.md`). | One way to delete files for everything in a project. |
| D19 | **When the GPU was lost since the editor page was opened, no batch starts, and a running one ends; the page has to be reloaded.** The page keeps one mark for it (section 5, "Lost GPU"). Finished pictures stay and can still be uploaded. | What was made on the GPU before the loss may be wrong afterwards, while a new session reports `done` and `denoised` (section 7). Nobody looks before a batch picture is stored. The single render keeps its present behaviour. |

## 4. Data and API (part 1)

Migration `20261226130000_pro_v1_7b_project_renders`, expand only: one new table. With a reviewed rollback in `prisma/rollbacks/`, which drops it and removes the migration's own
`_prisma_migrations` row, as the one of PRO-V1-8 does.

```prisma
/// PRO-V1-7b: a render of a design's saved camera, kept in the client project.
model ProjectRender {
  id         String   @id @default(uuid(7))
  projectId  String   @map("project_id")
  /// The design it shows. No foreign key: the picture outlives the design (as ProjectPresentation.homeDesignId).
  designId   String   @map("design_id")
  designName String   @map("design_name")
  /// Made by the browser; with the position it is the idempotency key.
  batchId    String   @map("batch_id")
  position   Int
  /// The camera's name when it was rendered.
  name       String
  /// Size of the stored picture.
  width      Int
  height     Int
  /// Both files together.
  bytes      Int
  imageKey   String   @map("image_key")
  thumbKey   String   @map("thumb_key")
  createdAt  DateTime @default(now()) @map("created_at")
  project    Project  @relation(fields: [projectId], references: [id], onDelete: Cascade)

  @@unique([projectId, batchId, position])
  @@index([projectId, createdAt])
  @@map("project_renders")
}
```

CHECKs: name 1 to 60 characters (`SAVED_CAMERA_NAME_MAX`), position 0 to 19, width, height and bytes above 0.

| Method | Path | Contract |
| ------ | ---- | -------- |
| `GET` | `/projects/:id/renders` | All pictures, newest first: `id, batchId, position, name, designId, designName, width, height, url, thumbUrl, createdAt`. |
| `POST` | `/projects/:id/renders` | multipart: `image` (**JPEG only, by content**, at most 10 MB and 10 megapixels), `designId`, `batchId`, `position`, `name`. Answers 201 with the row, also when it was already stored. 400 `INVALID_IMAGE` (no `PHOTO_TOO_COMPLEX`: that is for PNG); 403 `FEATURE_NOT_IN_PLAN`; 404 for a foreign or unknown project, or a design that is not a live design of a home linked to it; 409 `RENDER_LIMIT`; 413 above 10 MB; 422 `FEATURE_DISABLED`; 429 `PHOTO_BUSY` when the limit for uploads in progress is reached or the image line is full, or without that code above 30 requests per minute. |
| `DELETE` | `/projects/:id/renders/:renderId` | 204; the row and the records of both keys in one transaction, then the files (D18). |
| `POST` | `/projects/:id/presentations` | `meta` gets `renderIds?: string[]`: this project's pictures, unique, in order. They come before the uploaded files. New answers: 400 `VALIDATION_FAILED` for a repeated id, or when files and `renderIds` together are more than 12; 404 with `details.field` = `renderIds` for an unknown or foreign id; 503 `RENDER_COPY_FAILED`. The answers for the uploaded files (`INVALID_IMAGE` and `PHOTO_TOO_COMPLEX` with `index`, `PHOTO_BUSY`) stay; `index` counts the uploaded files only. |

- **Which project?** The editor asks `GET /homes/:id` with the room's `homeId` and reads `project`. No new filter on the projects list.
- **Upload limits:** multer takes one file of at most 10 MB and exactly the four text fields, each at most 1 KB.
- **A limit for uploads in progress:** 2 per user and 6 in all, for each API process, from the first byte of the form to the answer; otherwise 429 `PHOTO_BUSY`. An upload whose connection drops ends as 400 `UPLOAD_ABORTED`.
- **Order of the checks:** flag → plan → project → uploads in progress, **before the body is read** → then the form (one file, in memory) → design → the key's row (found: answer with it) → the limit → decode → store → one
  transaction with the project row locked: key and limit again, then insert. A repeated or refused upload never costs a decode. Two uploads of one key at the same time can both be decoded; the second one's files are deleted and it answers with the row of the first.
- **The camera's name** may hold control characters in a design; they become spaces, so a picture is not refused for them.
- **Image step:** the shared one of `PRO-PRESENTATION-IMAGE-STEP.md`, with JPEG only, 10 megapixels, and two sides: the picture (longest side 2400 px) and a small one (longest side 480 px) for lists, from one decode.
  A 2400×3000 render is therefore stored at 1920×2400; "İndir" in the panel gives the full size.
- **Storing:** `<project prefix>renders/<uuid>.webp` and `<uuid>-s.webp`, cached for one day. No storage call inside a transaction.
- **An upload that fails** follows section 3 of `PRO-PENDING-FILE-DELETIONS.md`: known refusals are project gone, limit and key exists. After a lost answer the browser's retry finds the row, or stores the picture anew. `isNamed` of the allow-list entry gets
  `project_renders.image_key` and `thumb_key`.
- **Project or account deleted:** the project's folder covers `renders/`, so the existing clean-up needs no new step.
- **Pictures in a presentation:** an unknown, foreign or repeated id is refused before anything is stored. Then the pictures are copied with `StorageService.copyPresentationObject` (inside the bucket, both keys checked, content type and a cache of
  one day set explicitly, with a time limit); no second encoding. **After a failed copy the rows are read again: a missing row means the picture was deleted, 404; otherwise 503.** In both cases everything copied or stored so far is deleted, by the same section 3.
  A chosen picture is never left out silently (a product photo is, PRO-V1-8). The flag does not matter here (D14).

## 5. The batch in the editor (part 2)

**`editor/render/batchRender.ts`**, no React and no GPU imports, tested with fake services:

```
item:   waiting -> rendering -> saving -> saved
                       \-> failed (reason)  \-> unsaved (keeps its JPEG)
batch:  running -> finished | paused (user | gpu | server | session) | changed | gpuLost
```

`changed` and `gpuLost` have no "Devam et". After `gpuLost` the panel asks for a reload, and no new batch starts in this page (D19).

**Lost GPU.** One mark for the page, a module-level value and not component state, because `RenderBridge` unmounts with its canvas. Once set, only a reload clears it:

- **`RenderBridge.tsx` listens** for `webglcontextlost` on the live canvas from the moment it is mounted, in the 3D and the 2D view, also while the panel is closed. So a loss before the batch is known.
  The floor plan and the cabinet view have no such canvas. A loss there needs no mark: the next canvas uploads everything anew from main memory, which the canvas fix of section 7 makes true for the drawn surfaces too.
- **The listener goes when that canvas unmounts,** in the clean-up of the component. Changing between the 2D, the 3D and the plan view removes or replaces the canvas (`key` in `Viewport.tsx`), and React Three Fiber ends the context of the old one on purpose 500 ms later
  with the same event. That must not count. (Checked again on `main` after `fix/genel-editor-telefon`, #305: `key` is unchanged.)
- **A session that ends as `DEVICE_LOST` sets it too,** a single render as well as one of a batch.
- The batch looks at the mark before it starts, before each camera, and when a session has ended, before it accepts the picture. A picture that was accepted before the loss is kept.

**Start.** The panel's button first saves the design, with the helper that saves before a design switch (`flushBeforeSwitch`). If it cannot be saved, the batch does not start and the panel shows the save's own
message; when the plan's limit refuses it, with a link to the plans, so that the Render view stays open. A repair by autosave (section 2) therefore happens before the start. Then the single render's session, picture, canvas and snapshot are dropped,
and the frozen values are taken.

**The user's view.** The batch moves the live camera, and gives the view back exactly as it was: at the end, on "Durdur", when the batch pauses or ends by itself, after an error, and on closing. "Devam et" starts from the view the user has then, and that one comes back.
A hidden tab draws no frame, so no camera moves in it: the waits for a camera (2 s) count only the time in which the tab is shown. A batch that ends in a hidden tab gives the view back when the tab is shown again.

- **3D, top 3D, dollhouse and wall views:** the pose the rig reports (position, target, lens, correction, wall) is put back at once, without a flight, by a new store action `restoreView`. If the camera moves at the start, the batch waits up to 2 s for it to rest.
- **Floor plan:** its zoom is in the store and stays there.
- **Walkthrough and 2D top view:** no store holds their camera. `RenderBridge` reads it from the canvas and writes it back until it stands still, because the view's own rig places its camera in its first frames (2 s at most).
- **A product being inspected:** the inspection ends, and the view from before it comes back.
- If another design was opened meanwhile, its view is not touched.

**No reload of the design meanwhile.** A version saved on another device is loaded into an open design without unsaved work (`useDesignSync`). While a run of the batch goes, `autosaveHold` is raised, which holds this back. It is given back exactly once, after the view, and the check for a newer version
runs right then. Nothing can be edited in that time: the Render view makes the rest of the editor inert and its shortcuts are off.

**What is frozen:** the design id, the scene object the view draws (`aiPreview ?? scene`), the room object and the view mode. They are compared before a camera is restored and again after `prepare`. A changed, renamed or
deleted camera is a change of the scene. **A change of product data does not count:** it is loaded with the design, and the user cannot edit it in the editor. `prepareRender` still
refuses when the lights it computes from it change while it waits. If autosave replaces the scene during the batch after all, the batch ends as `changed`.

**One camera:** compare → `restoreCamera` → `prepare` → models loaded? → compare → `start` → `done` → JPEG at the shared brightness and colour → drop the handle → upload. The next camera starts when the
upload has ended, so the two never compete for memory.

- **JPEG:** a new `encodeJpegFromCanvas(picture, 0.95)` beside `encodePngFromCanvas` in `renderDefaults.ts`, fed from the handle's `rgba`. Its canvas is made with `willReadFrequently`, so it stays in main memory and a lost GPU cannot empty it. "İndir" gives this file a `.jpg` name.
- **Models still loading** (`loading-placeholder` in the report): release what was prepared, wait 1 s with the live view running, prepare again, for at most 20 s (D17). The other notes of the report (a lamp whose model
  failed to load, an estimated light, …) do not stop the picture; they are shown on the row with the texts the single render uses.
  **Furniture whose model failed to load** is in the picture as the labelled box the editor shows, and the picture is stored. A note says so ("modeli yüklenemedi, kutu olarak çizildi"), here and under a single render. A product that never had a model is drawn as the same box
  without a note, and the light bake does not change.

| What happens to one camera | Result |
| --- | --- |
| Outside the room, too large for the size, camera not ready, build, readback | Failed with the reason; next camera |
| Models not loaded after 20 s | Failed, "model yükleniyor"; next camera |
| The page's "GPU lost" mark is set at any time during the batch | Failed; not uploaded; the batch ends as `gpuLost` |
| `GPU_ERROR`, **or `done` with `denoised: false`** | Failed; not uploaded; counts as a GPU failure. Two in a row: `paused(gpu)`. A stored picture sets the count back to 0 |
| `unsupported` after the batch has started | `paused(gpu)` at once: the next camera would get the same answer |
| **No sign of life from the session** | Cancelled and failed with its own reason ("bilgisayar uykuya geçmiş olabilir"); not a GPU failure; next camera |

- **No sign of life:** the time since the session's last progress report, by the wall clock (`Date.now`, which also counts a sleep), looked at every 5 s and **before each new report is accepted**. Limits: **120 s until the first report with `samples` above 0** (preparing, building, and the first shader compilation); then 30 s while sampling; the
  denoiser's own limit plus 60 s while denoising. The first and the last are longer because the build and the compilation can block the page, and the session reports nothing during the denoising. Time in
  which the session reports `waiting` does not count.

**Upload** (`api()` with the form and an abort signal; `apiUpload` has neither a signal nor `Retry-After`):

| Answer | Result |
| --- | --- |
| No answer in 120 s, network error, 5xx (also 503 `SERVER_UNREACHABLE`, which the API client gives when a session could not be renewed just now, GENEL-22) | Tried again after 2 s and after 8 s; then `unsaved`, and the batch goes on |
| 429 (`PHOTO_BUSY` or the rate limit) | The same two retries, after `Retry-After` if it is sent (at most 60 s), otherwise after 15 s. The full image line sends none |
| 400, 413 | `unsaved` with the reason, no automatic retry; the batch goes on |
| 401 | `paused(session)`. The API client has already tried to renew it. **When the session has really ended, the editor is replaced by the sign-in prompt and what was not stored is lost**, as with an unsaved design |
| 403, 404, 409, 422 | `paused(server)` with the reason: every following picture would get the same answer |

A retry of an `unsaved` picture only uploads; it is also allowed after `changed` and `gpuLost`. **"Yeniden dene" for a failed camera is off after `changed` and `gpuLost`**, because it would render again. "İndir" always works for a finished picture. **A retry of a failed camera while the batch runs goes to the end of the queue.**

**Leaving.** While the batch runs or a picture is not stored:

- "Kapat" and Escape ask first in the view ("3 resim henüz projeye kaydedilmedi"; after "Durdur" only finished pictures that are not stored count, and without one it closes at once); Escape in the question means "stay".
- **A link or the back button:** the guard for unsaved work (`LeaveGuard.tsx`) asks for the batch too. One guard for both, because the router looks only at the blocker that was registered last. Unsaved work is saved first, as before; then the batch is asked about. If the save fails, one
  question names both. `beforeunload` covers closing the tab. If the batch ends while the question is open, the page is left.
- An upload that is already on its way is not aborted when the view closes.

**Sleep:** the view asks for a screen wake lock while it runs, where the browser has one, and asks again when the tab comes back. If it is refused nothing else changes.

**UI, in `RenderView`:** a "Toplu render" button beside the camera choice, shown when D2 (Pro), D13 and D14 allow it and at least one camera can be rendered. It opens the panel in the place of the picture:

- **Choosing:** a checkbox per camera, all on; the cameras Render cannot use are listed as off with the reason. Below: size, time budget, the brightness and colour that will be
  used, the project's name, and the longest time it can take **with denoising**. The button names the number: "4 kamerayı render al".
- **Running:** the current picture, then one row per camera: small canvas, name, state or percent, notes, "Yeniden dene", "İndir". "2 / 4" and "Durdur" stay visible.
- **Finished:** a summary and a link to the project page.
- **Closing the panel** goes back to the Render view without a picture: it shows "Render al" and the choices. **Nothing starts by itself.**
- **Texts and announcements:** `render.batch.*` in tr and en. The existing throttled live region tells the camera and its state; focus stays on the control that was used. When that control goes, the focus goes to the heading (on opening, on starting, at the end)
  or to the button in its place ("Durdur", "Devam et"). The view's focus trap also
  counts links (`a[href]`), because the panel has some.
- **390 px:** a phone never reaches the panel (`PHONE`): the Render view says that rendering needs a computer. In a narrow desktop window the rows stack, the buttons are 44 px high, and nothing scrolls sideways.

**`projects/RendersCard.tsx`, on the project page (part 1):** the small pictures by batch (design name, date), in camera order, with "Aç" and "Sil" (with the confirmation of D15). Two columns at 390 px.
**Presentation form (part 1):** "Projedeki renderlar", a checkbox list with the small pictures, grouped by design, the designs of the chosen set first; the count runs to 12 together with the files. The pictures go into the presentation in the order of the list, not of the clicks.
Which designs a set holds is read from `GET /home-designs/:id`, only when the project has pictures.

### 5a. Flags

| Flag | Where | Needed for |
| --- | --- | --- |
| `PROJECT_RENDERS_ENABLED` | API, new, default `false` | Storing pictures |
| `SAVED_CAMERAS_ENABLED` | API, existing | Saving cameras; cameras already stored can be rendered without it |
| `VITE_RENDER` | web build, existing | The Render view, and with it the button |

- **API on, web without `VITE_RENDER`:** no button. The project page shows the card only when there are pictures, and no text tells the user to make some.
- **API off, web with `VITE_RENDER`:** no button; stored pictures stay visible, deletable and usable in a presentation.
- **The empty state of the card** ("how to make them") shows only when all three allow a batch; the project therefore also sends `features.savedCameras`.

## 6. Tests

- **Batch machine:** the order; a failed camera; two GPU failures, one of them `denoised: false`; a lost GPU during a camera, between two and **before the panel is opened**, and a single render that ended as `DEVICE_LOST`, each with no new batch afterwards; a stored picture resets the count; a model that loads late, and one that never does; no sign of life in each phase, and none
  reported while `waiting`; a sleep that ends in a `done`; pause and continue; one retry, during and after the run; each row of the upload table with fake time; a changed scene, room, view mode and AI proposal, before and after
  `prepare`; after `changed` and after `gpuLost` an upload retry works and "Yeniden dene" for a failed camera is off; 120 s without a first sample, and a first sample after 100 s; one handle at a time, dropped before the next session starts; no late callback after closing.
- **The user's view:** each kind of view comes back, also after "Durdur" and after an error; the hold on loading is given back exactly once on end, stop, error, close and unmount, and the check for a newer version follows it.
- **Render view:** each state above, a save that fails before the start, the leave question, the router guard, focus with links, tr/en keys, the closed panel starts nothing, and nothing new with the flag off.
- **Lost GPU mark (`RenderBridge`, real `Canvas` life cycle):** the event sets it; after a change from the 2D to the 3D view and from the plan view the old canvas's forced loss does not, also when it comes later than 500 ms; the listener is gone after unmount.
- **The session, through the real API client in the browser:** renewed in the middle of the batch, the same picture is sent again and stored once; not renewable for a while, it is tried again, then waits for "Yeniden dene", and nobody is signed out.
- **Flags:** API on with the web flag off, and the reverse, on the editor, the project page and the presentation form.
- **API unit and e2e:** foreign project, foreign design, design of an unlinked home (404); no Pro (403) while list and delete still work; the limit under two uploads at once; the same key twice stores
  one row and one pair of files and decodes once; PNG, WebP and other content sent as `image/jpeg`; too many pixels, bytes or fields; `PHOTO_BUSY`; the limit for uploads in progress with slow and dropped connections, each place given back once; flag off; delete, project and account deletion leave neither file, also when storage fails first;
  the picture stays after the design is deleted and after the home is unlinked.
- **A lost answer of the insert:** the error comes after the commit; the row keeps both files, also after the daily job, and the retry answers with that row.
- **The keys of both files match the file pattern of the pending deletions,** and the job keeps a key that a render row names.
- **Presentation:** foreign, unknown and repeated ids; 12 pictures, 13 pictures, and 8 pictures with 5 files (400); a picture deleted between the check and the copy (404) and a failed copy with the row still there (503), nothing left behind in both;
  flag off; the copy's content type and cache; a published version survives the deletion of its pictures; a refused uploaded file beside chosen pictures has the right `index`.
- **Migration chain** and the rollback; `api-client check`.
- **Playwright `batch-render.spec.ts`** (own config, API answered in the spec) at 1440×900 and 390×844: a batch of 4, stop, retry, continue, the leave question by back button, then a presentation with the pictures. The stub of the existing
  suite only records a start; here it must behave like a session: pause the frame loop, report progress, return pixels, release, resume the loop and end. The test **asserts four different camera poses**, equal to the four saved ones.
- **Playwright `project-renders.spec.ts` uses the real API** (running dev stack, seeded database): upload over the endpoint, project card, delete, and publishing with the pictures.
- The existing render, saved-cameras, camera-lens and presentation suites.
- **Real GPU (opt-in, not CI):** 4 cameras in one batch, two of them corrected: 4 pictures, straight verticals measured as in v1-7a. The memory loop of section 7 passes, also with the finished batch.
- **Real GPU, a loss without a live canvas (opt-in, part 2):** take a picture in the 3D view, open the floor plan, end the browser's GPU process, go back to 3D and take the picture again. Both pictures and both live views are the same within the noise of the render, and
  no mark is set. If they differ, the rule in section 5 is wrong and the floor plan needs a mark too.
  **Measured 25 December 2026** with five loaded models: the live view was the same (mean difference below 0.001 of 255), the render within its noise (0.1; a batch picture and the single render of its camera differ by 0.4), and no mark was set.

## 7. Memory, storage and time

**Measured before any product code** (23 and 24 December 2026): 12 sessions in a row in the dev render harness, one page, headless Chromium with WebGPU over Vulkan on an RTX 4070 Ti (12 GB). A room with 7 items and one extra mesh of one million triangles,
2400×1500, "Hızlı", four camera poses in turn, denoised, the JPEGs kept in memory, the HDR handle dropped, garbage collected before each reading. Then the browser's GPU process was ended in the middle of a session, and one more session was run.
Once as the code was, and once with the memory fix (`fix/render-session-memory`, merged as #304):

| After | JS heap | Renderer process | GPU process | Driver (whole card) |
| --- | --- | --- | --- | --- |
| Before the first | 90 → 90 MB | 415 → 416 MB | 367 → 365 MB | 275 → 275 MB |
| Session 1 | 106 → 104 MB | 953 → 792 MB | 731 → 729 MB | 302 → 286 MB |
| Session 2 | 109 → 104 MB | 1161 → 801 MB | 730 → 722 MB | 336 → 304 MB |
| Session 6 | 120 → 105 MB | 1961 → 805 MB | 729 → 727 MB | 464 → 368 MB |
| Session 12 | 137 → 106 MB | **3158 → 820 MB** | 750 → 733 MB | 656 → 464 MB |
| Lost device (session failed) | 142 → 109 MB | 3312 → 745 MB | 356 → 354 MB | 443 → 251 MB |
| The session after it | 142 → 107 MB | 3818 → 1081 MB | 704 → 720 MB | 476 → 268 MB |

- **All 12 pictures were finished and denoised,** 63 s each (about 250 samples), JPEGs of 417 to 454 KB. So the way a batch works is sound.
- **The renderer process grew by 200 MB with every session; with the fix it stays flat.** The same at 1280×800, 5 sessions: 847 to 1485 MB before, 717 to 730 MB with the fix. This also holds for single renders one after the other.
- **Cause (heap snapshot):** a three.js renderer registers a `dispose` listener on every texture it uploads, and `Renderer.dispose()` does not take it back. The live editor's textures, and shared textures inside the libraries, therefore kept every
  finished renderer, and through the error handlers each one led to its path tracer with all buffers. The fix detaches the handlers and gives the tracer its own texture objects. **It was a PR of its own (#304, merged);** part 2 needs it, part 1 does not.
- **Known limit: the driver's memory still grows by 16 MB per session at this size** (6 MB at 1280×800; 32 and 12 MB before the fix), about 320 MB for 20 cameras. It goes back when the GPU process ends. The canvas of the renderer and the 2D canvas of the JPEG were
  tried and are not the cause. **This growth is accepted for part 2** (decided 24 December 2026). The JS heap, the renderer process and the GPU process have to stay within 10 % of their value after session 2; the driver has a limit of its own, **25 MB for each further session at 2400×1500**.
  The largest frame (7.5 megapixels, twice as many) may need about twice that; it is not measured.
- **After a lost GPU the picture was wrong, although the session reported `done` and `denoised`.** The browser empties every 2D canvas that lives on the GPU when its GPU process ends (read back: all pixels 0). The floors, walls and boxes that the
  editor draws on such canvases were black afterwards, in the live view and in each later picture, and the automatic exposure brightened the rest.
- **A fix of its own keeps these canvases in main memory** (`fix/canvas-textures-after-gpu-loss`, merged as #308). **What is left for D19:** the measurement covers a room with drawn surfaces and boxes only. Loaded models, environment light and reflections,
  baked light and the sky after a loss are not measured, and a machine that lost its GPU once may lose it again. D19 can be relaxed later, with a measurement of a furnished room.
- To repeat: `RENDER_MEMORY=1 pnpm exec playwright test -c playwright.render-memory.config.ts` in `apps/web` (by hand, needs a GPU).
- **Repeated for part 2** (25 December 2026, 5 sessions at 2400×1500): within the limits above.
- **Not covered:** a furnished room with many textures, "Yüksek kalite", other GPUs, drivers and browsers.

- **Time:** one picture at "Yüksek kalite" takes at most 240 s of sampling and 120 s of denoising, so a batch of 20 can take up to 2 hours, plus building and uploading. The panel shows the longest time before the start.
- **Storage:** the stored WebP is at most 2400 px on its long side. Measured in part 2 (25 December 2026) at 1280×800, "Hızlı", in a room with five models of the demo catalogue: **14 to 31 KB** each
  (sent as JPEGs of 92 to 140 KB). Those models have plain surfaces; a room with detailed textures and the 2400 px size take more and are not measured. If one
  picture took 1 MB, a full project would take 100 MB and a presentation copy up to 12 MB more. `bytes` is stored so the real use can be added up.
- No paid service and no server GPU.

## 8. Files and order

**Four PRs, in this order.** Each one starts from `main` when those before it are merged:

| PR | Branch | Content | Starts after |
| --- | --- | --- | --- |
| 1 | `feat/pending-file-deletions`, **merged (#313)** | `PRO-PENDING-FILE-DELETIONS.md`, migration `20261224115000_pending_file_deletions`, no flag | v1-25 |
| 2 | `chore/presentation-image-step`, **merged (#334)** | `PRO-PRESENTATION-IMAGE-STEP.md`, no migration, no flag | part 2 of PRO-V1-8 |
| 3 | `feat/pro-v1-7b-project-renders` (v1-7b part 1), **merged (#345)** | Table, endpoints, project card, presentation picker, migration `20261226130000_pro_v1_7b_project_renders`; behind the flag | PR 1 and PR 2 |
| 4 | `feat/pro-v1-7b-batch-editor` (v1-7b part 2) | The batch in the editor; behind the flag | PR 3; the memory fix and the canvas fix of section 7 are merged (#304, #308) |

- **Part 1 (server, project page, presentation):** `apps/api/prisma/{schema.prisma,migrations,rollbacks}`, `apps/api/src/projects/` (new `project-renders.*`; `projects.{service,controller,dto}`, `presentations.{service,dto,controller}`,
  and `pending-file-deletions.ts` of PR 1 for `isNamed`), `apps/api/src/rooms/` (one `features` field, sent only when it is on, as the one of PRO-V1-8), `apps/api/src/config/`, `apps/api/test/`, `packages/api-client` (generated), `apps/web/src/projects/`, `apps/web/src/pages/ProjectPage.tsx`,
  `apps/web/e2e/`, both locale files, `.env.example`, `infra/.env.production.example`.
- **Part 2 (editor):** `apps/web/src/editor/render/` (new `batchRender.ts`, `batchView.ts`, `BatchPanel.tsx`, `useThrottled.ts`, moved out of `RenderView.tsx`; `RenderBridge.tsx` and `renderSource.ts` for the lost GPU and the live camera, `RenderView.tsx`, `renderDefaults.ts`, `renderUi.store.ts`, `renderCamera.ts`),
  `editor.store.ts` (the flag and `restoreView`), `EditorPage.tsx` (one line for the flag), `editor.api.ts`, `editor/LeaveGuard.tsx`, `editor/share/image.ts` (file type of a download), `projects/projectRenders.api.ts` (the upload), `apps/web/e2e/`, both locale files.
- `Viewport.tsx` mounts `RenderBridge` with and without `VITE_RENDER` (the light bake uses it too); its comment said only with it and is corrected.
- **The memory fix and the canvas fix (own PRs)** are not part of this task.
- **Not touched by parts 1 and 2:** `renderSession.ts`, `renderTracer.ts`, `renderPrepare.ts`, `CameraRig.tsx`, `WalkthroughRig.tsx`, `Viewport.tsx`, `EditorShell.tsx`, `apps/api/src/storage`, `presentation.snapshot.ts`, `packages/scene-schema`, the mobile app.
- **A few lines in `three/PlacedItemMesh.tsx` and `buildRenderScene.ts`** for the note of a model that failed to load (section 5), and nothing else there.
- The memory loop in the dev-only render harness (section 7) comes with part 2. The `render.colour*` texts of the Render view (#299) and the clean-up of project files at account deletion (#298) are merged; this task uses both.

The flag stays off until parts 1 and 2 are both live.

**Rollout:** migration and API, web, then `PROJECT_RENDERS_ENABLED=true`. **Back:** turn the flag off. The table is dropped only by the rollback script, after a backup and after the API code is rolled back;
the stored pictures then go when their project or account is deleted.

## 9. Risks

- **A long batch depends on one open tab.** Pictures are stored one by one, the browser warns before leaving, and "Devam et" goes on in the same view. A reload ends the batch; the rest is a new one.
- **Many GPU sessions in a row** are new for this code; section 7 has the measurement on one machine. With the memory fix only the driver's memory still grows there, which is accepted; other GPUs and drivers are not covered.
- **Switching cameras needs the live canvas between two sessions.** The existing restore already works this way for one camera; the Playwright test runs it for four.
- **Same image line as product photos and presentation renders:** a batch sends one picture at a time, so it takes one of the user's two places.

## 10. Out of scope

Rendering on a server or with the tab closed; several designs or rooms in one batch; day and night in one run; a brightness per picture; a zip download; renaming or sorting stored pictures; captions in the presentation;
saving a single render to the project; rendering from the mobile app.

## 11. Open questions (with the default used here)

| #  | Question | Default |
| -- | -------- | ------- |
| Q1 | Should a batch also work without a project, with downloads only? | No: a project is required (D2). |
| Q2 | Is batch render a Pro feature? | Yes, because it stores into a Pro project. The single render stays open to all. |
| Q3 | Is 100 pictures per project right? | Yes. It is one constant and can be raised later. |
| Q4 | Should "Durdur" keep the half-finished picture of the running camera? | No (D8). |
| Q5 | Should a single render also get "Projeye kaydet"? | Not in this task. The endpoint would allow it as a batch of one. |
| Q6 | Should stored pictures be renamable? | Not now. The name comes from the camera. |
| Q7 | Do the pictures stay when their design is deleted or the home leaves the project? | Yes, until the picture, the project or the account is deleted (D15). |
