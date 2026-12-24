# GENEL-09: Three editor bugs on a phone

ClickUp: z8tj1j2w6v (selection bar), z8tj1j2w70 (reset view), z8tj1j2xax (share picture in the app).
Branch `fix/genel-editor-telefon`, from `main` b9e30f1b0. Status: implemented, waiting for a check on real phones.

## Goal

1. The drag handle of the floating selection bar has one fixed place, whatever is selected and however the buttons wrap.
2. "Görünümü sıfırla" shows the whole room in the part of the screen that no button or panel covers.
3. "Paylaş" / "Kaydet" of a picture works in the app, or says why it does not.

## Causes

1. The handle was one of the wrapping, centred items of `FloatingSelectionToolbar`. A door has eight buttons and a label: they need
   two rows on a phone (a product too, at 360 and 390 px), so the handle sat in the first row only, pushed right by the centring.
2. The reset distance was `span * 1.35` whatever the shape of the screen. The field of view is vertical, so a portrait phone sees less
   than half the width a desktop sees. The 2D top view (orthographic) had the same fault.
3. The page sent one `share/image` message with the whole PNG. The app has no such message, and refuses every message over 32 KB. The
   page did not wait for an answer, so nobody noticed.

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | The handle is a column of its own at the left edge, as high as the bar and centred in it. Only the buttons wrap. A bar with one row looks as before.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| D2  | The usual start pose is kept when the room already fits: in the whole canvas from 768 px up, in the free part below that. Otherwise the camera keeps its direction and lens and goes to the nearest place that shows the whole room: farther away, or closer when the usual frame had room to spare on that side, and sideways or up as needed. This is the start pose, so it also applies to the first frame and to every change of view, not only to the reset button. A desktop view that showed the room does not change. A square room did not quite fit on a desktop either (its near corner was cut off by about 20 px); there the camera now moves a little. The pinned default frame in `CameraRig.savedCameras.test.tsx` was such a room, so it now uses a 6 x 4 m room, with the values of the old code. |
| D3  | Free part, phone: under the top row, left of the tool column, above the bottom row, or above an open sheet at its small or half height. A full sheet leaves nothing to frame into and is ignored. From 768 px up: left of the tool column (or the open side panel), 72 px from the top and 16 px from the bottom.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| D4  | The fit uses the lens of the pose it frames. Reset still returns to the 50 degree lens without correction (PRO-V1-7A D7). Focus, the lens panel, saved cameras, inspect and the lighting frame are not changed. The zoom-out limit grows where the fitted distance needs it, and keeps the farthest start pose of this view and room, so closing a sheet after a reset does not pull the camera in. A new canvas size (a turned phone, a keyboard) works the last frame of the 2D top view out again, for the sheet that was open then, and keeps what the user moved.                                                                                                                                                                                                                                              |
| D5  | The wall view (it already follows the aspect) and the 2D plan are not changed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| D6  | The picture travels as `image/begin`, numbered `image/chunk` messages and `image/end`, each under the usual 32 KB. `share/image` and its 16 MB exception are removed. The limit is 16 MB of PNG for the whole picture.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| D7  | The app answers `image/state`: `ready`, `received`, `failed`, or `busy` while the last picture is still being shared. It accepts one transfer at a time (a new one ends an unfinished one with `failed`), checks the id, the order, the length of every part, the total and the PNG signature, and gives up after 15 s of silence. It shares only after the page's `image/end` `share`; a page that gave up sends `cancel`. A plain cancel would arrive behind late parts and so too late. The last part arriving twice does no harm. If the page says `share` for a picture the app has dropped meanwhile, the app tells the user. A page (re)load drops a half-finished transfer.                                                                                                                                 |
| D8  | The app says it can do this with `shareImage: true` in the injected `__KEYIF_HOST__`, like `stepUp`. Without it the page shows "update the app" and sends nothing. An older page in a new app behaves as today.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| D9  | iPhone: the picture is written to a file in the cache folder, the system share sheet opens (it has "Save Image"), and the file is deleted when the sheet closes. One picture is shared at a time, across editors; because iOS does not promise to report a closed sheet, the block ends after a minute (an open sheet covers the editor anyway). A file left behind is deleted when the app starts and before the next picture. Android: React Native's share sheet cannot take a file, so the user chooses a folder and the picture is saved there. Android then keeps the app's access to that folder; the app does not use it again and asks for a folder every time.                                                                                                                                            |
| D10 | No package is added. The file functions come from Expo's `FileSystem` native module, which is part of every build because `expo` depends on it; it is read with `requireOptionalNativeModule`, as the app does for its other modules. Without it `shareImage` is not set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| D11 | The Expo web build (an iframe, QA only) is a real browser, so it shares or downloads like any browser.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

**For Ulaş:** a real share sheet on Android (WhatsApp and so on) needs a new native package, `expo-sharing`. Not done here.

## Release

- A new native build of the app is needed: the iOS text for the photo library (`NSPhotoLibraryAddUsageDescription`) is part of the build.
- Release the web first, then the app. An app of today with the new page says "update the app"; a new app with the old page still does nothing.

## Known limits

- Zooming after a reset with a half-height sheet open works around the middle of the canvas, not of the free part.
- Safari's bottom row is higher on a phone with a safe area at the bottom; the free part does not count that.
- From 768 px up, a room that fits the whole canvas keeps the usual view, also when an open side panel covers part of it.
- Leaving the product configurator restores the camera, not the sheet it was framed under. The 2D top view framed under a
  half-height sheet can then be cut off at the top, and a very high room can come back a little closer, until the next reset.

## Files

- Web: `FloatingSelectionToolbar.tsx`, `three/roomFit.ts` (new), `three/CameraRig.tsx`, `three/orbitLimits.ts`, `share/image.ts`,
  `share/hostImage.ts` (new), `share/ShareDialog.tsx`, `render/RenderView.tsx`, `embed/protocol.ts`, `embed/host.ts`, both locale files.
- Mobile: `editor/protocol.ts`, `editor/imageTransfer.ts` (new), `editor/shareImage.ts` (new), `editor/useEditorBridge.ts`,
  `embed/bridge.ts`, `app/editor/[designId].tsx`, `app/_layout.tsx`, `app.config.ts` and `locales/*.json` (photo library text), both `src/i18n` locale files.
- Tests next to them; `apps/web/e2e/editor-phone.spec.ts`.

## Acceptance criteria

1. At 360, 390 and 430 px, for a door, a window, a wall and a product: the handle is at the bar's left edge and vertically centred
   (1 px), and no button is outside the screen. A one-row bar is unchanged.
2. After reset at 360, 390 and 430 px every corner of the room, floor and ceiling, is inside the free part, for a square, long,
   L-shaped and high room, in 3D, dollhouse, top 3D and 2D top view.
3. At 1280 px a room that was fully visible keeps exactly the same camera.
4. A picture of several MB arrives in the app byte for byte; no message is over 32 KB.
5. A lost, repeated or swapped part, a wrong type, a picture that is too large and silence each end with a message on screen, and the
   next try works.
6. A second picture while the first is still being shared is refused with a message, and the first one's file stays. After the page has said that it
   failed, no share sheet opens.
7. An older app: the page says the app must be updated. An older page in the new app: as before.
8. The temporary file is gone afterwards, also when sharing fails or is cancelled.

## Not touched

`EditorPage.tsx`, `EditorShell.tsx`, `editor.store.ts`, `editor.api.ts`, `CatalogSheet.tsx`, `CostSheet.tsx`, `PlacedItemMesh.tsx`,
`Sheet.tsx`, `sheetSnap.ts`, openings and structures, the API, the database, the api-client.
