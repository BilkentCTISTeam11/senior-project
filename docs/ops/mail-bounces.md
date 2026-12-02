# Mail bounces and complaints (Resend webhook)

Status: code on `main`, flag `MAIL_BOUNCE_TRACKING=off` (default). Nothing changes until the founder switches it on.

## What it does

When Resend cannot deliver a mail (a **hard bounce**, e.g. `550 5.1.1 Address does not exist`), when a recipient marks a
mail as spam (**complaint**), or when Resend refuses to send because the address is already on its suppression list
(**suppressed**), Resend calls `POST https://<host>/api/v1/webhooks/resend`. With the flag on, the API:

1. checks the Svix signature (`svix-id`, `svix-timestamp`, `svix-signature`, HMAC-SHA256 over the raw body with the
   `whsec_` secret, 5-minute window). No secret set → `503`; wrong, missing or stale signature → `401`; flag off → `404`.
2. applies each delivery once per `svix-id` (`mail_webhook_events`); Resend's retries answer `200 {duplicate: true}`.
3. records the recipient in `mail_suppressions` as the **SHA-256 of the lower-cased address** (never the address, never the
   bounce message, which quotes it), with the reason (`bounce` / `complaint` / `suppressed`) and Resend's coarse type
   (`Permanent/NoEmail`, `OnAccountSuppressionList`). Soft bounces (`Transient`, `Undetermined`) and other events are ignored.
4. skips every later mail to that address and logs `mail skipped: address marked undeliverable` with a 12-digit hash
   reference, without calling Resend.
5. shows **"Bu adrese mail ulaşmıyor"** next to the invitation (and team member) on Yönetim → Kullanıcılar → Yöneticiler.
   A super admin can **"İşareti kaldır"**; the action is in the audit log (`mail.undeliverable_clear`).

Clearing the mark in Renoda is not enough: Resend keeps the address on its own suppression list and keeps refusing it.
Remove it there as well (step 4 below). The webhook path is not filtered by any Caddy host rule
(`infra/test/surface-matrix.sh` checks it on every surface), but `renoda.app` itself sits behind Cloudflare Access, so the
webhook needs an Access bypass for that one path (step 1).

Data protection (KVKK): the table holds no address, only an unkeyed SHA-256 of it, a reason and timestamps. That is
pseudonymous, not anonymous (anyone holding the address can compute the hash and find the row); unlike consent evidence it
uses no server key, because both lookups (the send skip, the team screen) start from the address. The row is not removed
when an account is deleted. The events table holds only Resend's event id and type. A cleared mark is deleted.

Known limits while the flag is on: the mark can be seen and cleared only for admin invitations and team members. A
customer, vendor or the team mailbox (`ADMIN_EMAIL`) that bounces or complains stops getting mail from Renoda (as it does
from Resend's own suppression list anyway); clearing such a mark today needs a database step
(`DELETE FROM mail_suppressions WHERE email_sha256 = encode(sha256(convert_to(lower(trim('<address>')), 'UTF8')), 'hex')`), plus the
removal in Resend.

## Founder steps (Türkçe)

1. **Cloudflare Access istisnası.** Zero Trust → Access → Applications → _Add an application_ → _Self-hosted_. Ad:
   `Resend webhook`. Domain `renoda.app`, Path `api/v1/webhooks/resend`. Policy: Action **Bypass**, Include **Everyone**.
   Kaydet. (Böylece yalnız bu adres Access'e takılmaz; geri kalan site eskisi gibi kapalı kalır. Adres imzasız istekleri
   zaten reddeder.) Bu adımı yapmak istemezsen 2. adımda adres olarak `https://m.renoda.app/api/v1/webhooks/resend`
   kullan: o adres Access arkasında değil ve aynı API'ye gider.
2. **Resend'de webhook.** Resend paneli → Webhooks → _Add Webhook_. URL: `https://renoda.app/api/v1/webhooks/resend`.
   Olaylar: **email.bounced**, **email.complained**, **email.suppressed**. Kaydet. Açılan sayfadaki _Signing secret_
   (`whsec_` ile başlar) değerini kopyalama, sohbete yapıştırma.
3. **Gizli değeri sunucuya gir.** Sunucunun gizli değer girme akışıyla (set-secret) `RESEND_WEBHOOK_SECRET` adıyla
   `infra/.env.production` dosyasına gir;
   aynı akışla `MAIL_BOUNCE_TRACKING=on` yap. Ardından normal deploy. Resend panelinde webhook'un _Send test_ düğmesiyle bir
   deneme gönder; panelde yanıt **200** görünmeli.
4. **Bugünkü geri dönen adres.** Yönlendirmesi kurulduğu için artık mail alabilen adresi Resend paneli → _Suppressions_
   listesinden kaldır. Renoda'da işaret varsa Yöneticiler sayfasında davetin yanındaki **İşareti kaldır** ile kaldır, sonra
   **Yeniden davet et**.

Kapatmak için: `MAIL_BOUNCE_TRACKING=off` (webhook 404 döner, işaretler kullanılmaz ama silinmez).
