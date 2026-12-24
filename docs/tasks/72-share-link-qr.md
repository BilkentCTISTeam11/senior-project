# Task 72: QR code for the share link

ClickUp z8tj1jbe9n. Web only; no API, schema or data change, no new dependency.

## Goal and acceptance

- Scanning the QR code with a phone opens the right design.
- It does not open once the link has expired.

## Behaviour

- After a share link is created (share dialog, "Link" tab only, not copy invites), the dialog shows a QR code of exactly that URL under the
  URL field, a one-line hint and "Download QR code (PNG)".
- The PNG is for print: black on white, the 4-module quiet zone included, a whole number of pixels per module, at least 1000 px on each
  side. File name `<design name, ASCII folded>-qr.png`.
- The URL exists only in the create response (`share.oneTime`), so rows of the existing list offer no QR.
- The create response carries the row id. When that link is revoked in the list, or the list reports it inactive, the URL field and the QR
  are removed. Creating another link replaces both.

## Expiry

The API already refuses an expired link, with the same 404 body as a revoked one: `apps/api/test/sharing.e2e.ts`, "uses the same 404 body
for revoked, expired, unknown and deleted-design shares". The QR holds only the URL, so it follows that rule. This task did not run the
API suite.

## Files

- `apps/web/src/components/ui/QrCode.tsx`: the one SVG QR drawing (qrcode-generator), also used by the two-step setup (`MfaSteps`) and the
  room-scan handoff (`ScanHandoff`), which had their own copies of it.
- `apps/web/src/editor/share/{ShareDialog.tsx,ShareQr.tsx,qrPng.ts}`, test `ShareDialog.qr.test.tsx`.
- `apps/web/src/lib/fileName.ts`; `downloadBlob` exported from `lib/downloadFile.ts`.

## Open

- A phone can only open the link where the API's web URL is reachable from it (not a local `localhost` stack).
- Browser: `e2e/share-budget-excel.spec.ts`, desktop and phone size; the downloaded PNG decodes to the link. Scanning with a real phone and printing: not checked.
