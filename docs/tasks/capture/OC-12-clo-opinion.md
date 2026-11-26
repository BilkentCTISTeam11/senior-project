# OC-12: legal opinion (CLO consultation, 2026-11-26) and the "Onaya gönder" design

The owner asked for the CLO's opinion before "Onaya gönder" storage is built. The opinion came from a Compliance Auditor
sub-agent acting as the CLO. It is not a licensed lawyer's opinion. Its legal points are stated from memory and are
marked "to verify". A lawyer must release the texts before anything leaves the test stack.

## 1. What the documents say (checked against the files)

**All texts are drafts.** Every OBJECT_CAPTURE and PRIVACY entry in `packages/legal/index.json` is a draft
(`draft: true`, `effectiveAt: null`). Open placeholders remain:
- `object_capture/tr/v1.md:18` and `v2.md:27`: Anthropic retention, country and transfer basis;
- `privacy/tr/v1.md:3`, `:50`, `:56`: `[AKTARIM DAYANAĞI]`.

**(a) Depth and poses processed without storage: not covered.**
- The route takes per-frame poses, intrinsics, light and timestamps, and the depth and confidence files.
- The check it makes (`SCAN_FRAMES`) is about keeping photos: "fotoğraflardan birkaçı saklanır" (`v1.md:3`).
- No text names depth, LiDAR or poses.
- The privacy notice says "kamera konumları yalnızca telefonunda kalır" (`privacy/tr/v1.md:20`) and "Görüntü telefonunda
  işlenir" (`:77`). These are in the consumer section; the CLO reads them as applying to vendors too.

**(b) Storing the guided capture: partly covered.**
- Retention and withdrawal match the owner's rule (`v2.md:29`, `:37`: 30 days; deleted within a day after approval or
  withdrawal).
- The data list does not match: "en fazla 12 tanesi … küçültülmüş olarak" (`v2.md:6`) says nothing of full-size stills,
  depth, masks or poses.
- `privacy/tr/v1.md:23` ("Tam kamera görüntüsü hiçbir zaman saklanmaz ve gönderilmez") needs scoping.
- The storage provider (`v2.md:21`) has no location or transfer basis.

**(c) Sending keyframes to Claude: not covered for this purpose.**
- Model building is tied to uploaded product photos (`v2.md:7`, `:12`, `:24`).
- Photos taken during a scan may only be used for checks and shot advice (`v2.md:13`, `:25`, `:26`).

**(d) Sending photos to fal.ai: excluded.**
- "Başka hiç kimseyle paylaşılmaz" (`v2.md:23`).
- "Fotoğraftan doğrudan 3B model üreten bir hizmet kullanılmaz" (`v2.md:24`).
- fal.ai is limited to "Renoda ekibinin test hesapları" (`privacy/tr/v1.md:9-10`, `:49`).

## 2. Legal assumptions (to verify with a lawyer)

**Legal basis per processing.**
- (a) Processing in memory for a measurement the vendor asks for: performance of the contract (KVKK 5/2-c), with a notice
  under art. 10. The consent check stays as a product control, not as the legal basis.
- (b) Storage on explicit consent is valid only if refusing leaves a real alternative (listing without "Onaya gönder").
  Otherwise the basis is 5/2-c or 5/2-f.
- (c) Explicit consent, plus a cross-border mechanism.

**Special categories.** Depth maps are not biometric unless used to identify someone. Room stills can show third parties
or sensitive details. Mitigation: crop to the product and blur faces.

**Cross-border (KVKK art. 9 as amended in 2024).**
- There is no US adequacy decision.
- Anthropic, fal.ai and the storage provider each need the Board's standard contract (controller to processor),
  notified to the Board within 5 business days.
- A one-off incidental transfer may rest on explicit consent that states the risks.

**GDPR** applies only if EU vendors are targeted.

## 3. Changes the texts need (not made: legal text is the lawyer's)

**A new OBJECT_CAPTURE purpose `GUIDED_CAPTURE`, text version 3.** Clauses proposed by the CLO:
- **Data:** "Rehberli çekimde: tam çözünürlüklü ürün fotoğrafları, derinlik ve güven haritaları, ürün maskeleri, kamera
  konumları, ışık bilgisi. Oda haritası telefonundan çıkmaz."
- **Processing:** "Ölçüm için derinlik haritaları ve kamera konumları sunucuda bellekte işlenir, saklanmaz."
- **Storage:** "Onaya gönderirsen çekim, inceleme için Renoda'nın özel deposunda en fazla 30 gün saklanır."
- **Claude:** "Kalıp ve malzeme seçimi için ürüne kırpılmış birkaç fotoğraf Anthropic'e (ABD) gönderilir; [süre]
  saklanır, eğitimde kullanılmaz; dayanak: KVKK standart sözleşmesi."

**The privacy notice.**
- A section on the vendor's guided capture.
- `:20`, `:23` and `:77` scoped to the consumer flow.
- `:50`, `:56` and the duration placeholders filled.

**Re-asking.** v1/v2 test grants do not cover (b) or (c). Under v3 they are asked again (`GUIDED_CAPTURE` answers
OUTDATED). Trap: making a draft v3 the `latest` blocks all production grants (`apps/api/src/users/consent.ts:56-58`).

## 4. Go / no-go

| Item | Decision | Conditions |
| --- | --- | --- |
| (a) Processing without storage on the test stack | GO | Behind the flag, team and test accounts. The notice is updated before any external pilot. |
| (b) "Onaya gönder" storage | NO-GO | Until all of: a lawyer-released v3 and privacy notice; the full purge tested; backup and log rules; the storage provider's standard contract; a route to publication without consent. |
| (c) D4b to Claude | GO, owner's own captures only | Cropped to the product, no people, as an incidental transfer. The S5b-2 feature for vendors is NO-GO until the Anthropic standard contract is notified, the placeholders are filled and v3 is in place. |
| (d) D5 to fal.ai | GO, owner's or team's photos only | Never under a vendor grant. Only `fal-ai/sam-3/3d-objects`; outputs deleted. |

**How the experiment scripts follow this:**
- `d4b-structure.ts` refuses a paid run without `--own-captures` and crops each still to its product mask (box + 10 %).
- `d5-sam3d.ts` refuses without `--own-photos`.

## 5. "Onaya gönder": design only (no code, nothing stored until the NO-GO above is lifted)

### 5.1 Schema draft

A table `product_capture_submission`, one row per submitted guided capture:

| Field | Content |
| --- | --- |
| id | — |
| vendorId, productId | — |
| uploadedById | — |
| consentVersion, consentSha | The GUIDED_CAPTURE grant it rests on |
| templateId | — |
| result | The `SkeletonResult` JSON |
| fittedSizes | — |
| createdAt | — |
| expiresAt | createdAt + 30 days, from the database clock |
| state | SUBMITTED / APPROVED / REJECTED / EXPIRED / WITHDRAWN |
| objectKeys | The stored files: stills, depth, confidence, masks and the manifest without the world map |

- The files sit in the private evidence bucket (no public link) under `capture-submissions/<id>/`.
- Bucket versioning is off.
- The admin reads them through the API only, as the existing evidence reader does.

### 5.2 Deletion flow, reusing the evidence sweep (`capture-evidence.sweep.ts`)

1. **Expiry.** Approval, rejection, 30 days, or withdrawal of the consent sets `expiresAt = now`. One statement, under
   the uploader's consent lock, as the evidence upload does.
2. **Removal.** The sweep removes the objects of every expired row within a day.
   - It is idempotent and retried.
   - An orphan sweep finds keys under `capture-submissions/` that have no live row.
   - It writes a content-free audit record: id, count, time.
3. **Withdrawal.** It stops any running job of the user, and the phone deletes its own captures and world maps.
4. **Nothing logs a body or a manifest** (error tracking included).
5. **Backups.**
   - The backup period is stated in the privacy notice.
   - A restore re-applies the tombstones (the expired ids) before the bucket is used again.
6. **Derived data.** The fitted sizes of an approved model stay as product data. An unapproved model's derived files go
   with the evidence.

### 5.3 Tests the implementation will need

- Every path that ends a submission sets `expiresAt` once.
- The sweep removes all objects and is safe to run twice.
- A withdrawn consent expires every submission of the user in one transaction.
- No body or manifest appears in logs.
- Without a current GUIDED_CAPTURE grant the route answers 400 before reading the body.
