# Demo deployment on the ai-server (Cloudflare Tunnel)

The investor/advisor demo runs on the team's ai-server (Ulaş's Ubuntu PC on Tailscale) instead of
the Hetzner VPS in [deploy.md](deploy.md). Nothing is exposed from the machine: Cloudflare
terminates TLS, a Cloudflare Tunnel carries the traffic in, and Cloudflare Access lets only invited
e-mail addresses reach the web app. External services are the same as on the VPS: R2, Resend,
MapTiler.

```
browser ──https──> renoda.app ────┐ Cloudflare Access (invited e-mails only)
phone ───https──> m.renoda.app ───┤
                                  └─> Cloudflare Tunnel ──> ai-server: cloudflared → web (Caddy :80)
                                                                         ├─ /api/*  → api → postgres, valkey
                                                                         └─ else    → SPA
                                                             worker ← valkey queue → R2 (assets.renoda.app)
```

| Hostname            | Who uses it                                 | Protection                                           |
| ------------------- | ------------------------------------------- | ---------------------------------------------------- |
| `renoda.app`        | browsers (team, advisor, invited investors) | Cloudflare Access + app login                        |
| `m.renoda.app`      | the mobile app (API and the editor WebView) | app login only; sign-up and `/docs` return 404 there |
| `assets.renoda.app` | product photos and GLBs (R2 public bucket)  | none (random object keys)                            |
| `www.renoda.app`    | the public landing pages (LP-01, §1b)       | none (static pages only; no app, no API)             |

Access cannot sit in front of `m.renoda.app` because the native app cannot complete its browser
login. The app has no "close registration" setting, so `infra/Caddyfile.tunnel` blocks
`/api/v1/auth/register*` on that hostname instead; accounts are created on `renoda.app` (only
invited people get past Access) or by the admin.

Files: `infra/docker-compose.tunnel.yml` (layered on `infra/docker-compose.prod.yml`),
`infra/Caddyfile.tunnel`, `infra/deploy.sh`, `infra/.env.production.example`.

## 1. Cloudflare (once, in the dashboard)

The domain `renoda.app` is registered with Cloudflare Registrar, so its DNS is already there.

1. **SSL/TLS** → Overview → mode **Full (strict)**. Edge Certificates → **Always Use HTTPS** on.
   The Universal SSL certificate is issued automatically; nothing to install on the server.
2. **Email → Email Routing**: enable it (Cloudflare adds the MX/SPF records), add each person's real
   inbox under _Destination addresses_ (each one confirms a verification mail), then create the
   `utku@`, `ulas.cete@`, `arda@`, `dilara@`, `kagan@`, `leyla@` and `info@` rules. Routing only
   forwards; there are no mailboxes to sign in to.
3. **R2**: create the bucket `renoda-demo`. Settings → _Custom Domains_ → `assets.renoda.app`.
   _Manage API tokens_ → create a token for this bucket and note the access key, secret and the
   S3 endpoint. The API applies the bucket's CORS rule from `ASSET_CORS_ORIGINS` (unset = `CORS_ORIGINS`) on every start (the
   editor loads GLBs with XHR); that needs an **Admin Read & Write** token. With an _Object Read &
   Write_ token, add the rule by hand instead: origins `https://renoda.app` and
   `https://m.renoda.app`, methods `GET`, `HEAD` (with the partner and admin hosts also `https://partner.renoda.app` and
   `https://admin.renoda.app`; keep the same list in `ASSET_CORS_ORIGINS`).
   Create a second bucket `renoda-backups` for database dumps: no custom domain, public access
   (r2.dev) left disabled, a lifecycle rule that deletes objects after 30 days and a bucket lock
   rule that keeps them for 7 days (an Admin token used by the API covers every bucket, so the
   lock is what stops a compromised API from deleting backups). Create its own _Object Read &
   Write_ token for that bucket only and put it in `infra/.env.backup` (from
   `infra/.env.backup.example`, `chmod 640`, group `renoda-team`); only the `backup` service loads that
   file. `renoda-demo` is public through `assets.renoda.app`, so a dump there could be downloaded
   by anyone who guesses its name; the `backup` service refuses to use it or its token.
   Create a third bucket `renoda-private` for the on-device detector models (M9-1a), user crops, proof documents of professionals and vendor documents (GENEL-04): no custom domain,
   public access (r2.dev) left disabled, **no** CORS rule and no lifecycle rule. Create its own _Object Read & Write_ token
   for that bucket only and put it in `infra/.env.production` as `S3_PRIVATE_BUCKET`, `S3_PRIVATE_ACCESS_KEY_ID` and
   `S3_PRIVATE_SECRET_ACCESS_KEY` (see the example file). The API refuses to start in production with the asset token
   there, never creates or opens up this bucket itself, and serves its objects only as 300 s presigned links. Compose blanks
   the three values for the `worker`, `migrate` and `backup` services; that is defence in depth, **not** a boundary (the
   worker mounts the Docker socket and could read the api container's environment). Without them the API still starts,
   `GET /api/v1/health` reports `privateStorage: off`, the detector download answers `DETECTOR_NONE` and vendor documents
   and appeal files answer 503 `PRIVATE_STORAGE_OFF`.
   Create the bucket `renoda-review` for private review files: the before/after previews of a scan repair, the renders the
   AI judge reads and the files of photo-model runs. No custom domain, public access (r2.dev) left disabled, **no** CORS rule.
   Set `S3_REVIEW_BUCKET=renoda-review` in `infra/.env.production`; the `api` and `worker` services both load that file.
   They reach it with the asset token, so scope that token to this bucket too. Without the setting, or with the public
   bucket's name in it, analysis and repair still run but no preview is stored (the worker logs a warning at start-up).
   **Mandatory before `renoda-private` holds anything:** the asset token must be _Object Read & Write_ scoped to
   `renoda-demo` and `renoda-review` only, never an _Admin_ token (an Admin token reads and writes every bucket of the account, and the api,
   worker, importer, migrate and backup containers all hold it). With that token the API cannot apply the CORS rule, so add
   it by hand as described above. The proof is step 3 of "Detector model" in section 5.
   **Capture evidence (OC-05, optional)**: a fourth private bucket for the vendors' scan photos, with no custom domain,
   public access (r2.dev) left disabled, a lifecycle rule that deletes objects under `evidence/` after 31 days and no
   lock rule. Create its own _Object Read & Write_ token for that bucket only and put the bucket and key pair in
   `infra/.env.evidence` (from `infra/.env.evidence.example`, `chmod 640`, group `renoda-team`) as
   `S3_EVIDENCE_BUCKET`, `S3_EVIDENCE_ACCESS_KEY_ID`, `S3_EVIDENCE_SECRET_ACCESS_KEY` and, optionally,
   `S3_EVIDENCE_PROBE_URLS`. Only the `api` service loads that file (`env_file` entry with `required: false`, like
   the `backup` service's `.env.backup`); the worker, which runs Blender on vendor files, never gets the key. Without
   the file the stack starts and evidence is off.
4. **Resend**: add the domain `renoda.app` and let it create its DKIM/SPF records in Cloudflare
   (they live on a `send.` subdomain, so they do not clash with Email Routing). Create a
   sending-only API key. Until the domain shows _Verified_, run with `MAIL_PROVIDER=noop`.
5. **Zero Trust → Networks → Tunnels** → _Create a tunnel_ (Cloudflared) named `renoda-demo`.
   Copy the token from the install command (`--token …`); do **not** run the installer on the host,
   the `cloudflared` container uses the token. Add two _Public hostnames_:
   `renoda.app` → `HTTP` `web:80`, and `m.renoda.app` → `HTTP` `web:80`.
6. **Zero Trust → Access → Applications** → _Self-hosted_, domain `renoda.app` (leave the path
   empty, do not add `m.` or `assets.`). Identity: _One-time PIN_. Policy _Allow_ → _Emails_: the
   six invited addresses (the five of us with the addresses we actually read, plus the advisor).
   Add an investor's e-mail here before a demo and remove it afterwards. Free up to 50 users.

## 1a. partner.renoda.app and admin.renoda.app (Cloudflare steps for the founder)

Plan: [subdomains-partner-admin.md](../architecture/subdomains-partner-admin.md) (sections 4.2 to 4.7). The same server and the
same `web:80` serve every host; Caddy (`infra/Caddyfile.tunnel`) decides from the host name what each one may show. Which host
is which is set in `infra/.env.production` (`ADMIN_HOST`, `PARTNER_HOST`, the "Compose / Cloudflare" block of the example
file). With those lines empty every host shows everything, as before. `admin.renoda.app` is already live behind Access
(since 2026-12-01). The steps below are written for the founder, in Turkish.

**partner.renoda.app (satıcı sitesi) — sıra önemli: önce kapı (Access), sonra yol (tunnel).** Ters sırada yaparsan site
arada birkaç dakika herkese açık kalır.

1. **Zero Trust → Access → Applications → Add an application → Self-hosted.**
   - Ad: `Renoda Partner`. Domain: `partner.renoda.app`. Path boş kalsın.
   - Giriş yöntemi: _One-time PIN_ (e-postaya gelen kod), `renoda.app` ile aynı.
   - Policy: _Allow_ → _Emails_: davet ettiğin satıcıların ve ekibin adresleri. Burası **davet listesi**: listede olmayan
     kimse sayfayı göremez. Lansmana kadar böyle kalacak (karar D2).
   - Kaydet.
2. **Zero Trust → Networks → Tunnels → `renoda-demo` → Public hostnames → Add a public hostname.**
   - Subdomain `partner`, domain `renoda.app`, service `HTTP`, URL `web:80` (diğer iki adresle aynı).
   - Kaydet. Gizli pencerede `https://partner.renoda.app` aç: önce Cloudflare'in kod ekranı gelmeli. Gelmiyorsa tunnel
     satırını hemen sil ve 1. adımı kontrol et.
3. **R2 → `renoda-demo` → Settings → CORS policy:** izinli adreslere `https://partner.renoda.app` ve
   `https://admin.renoda.app` ekle (yöntemler `GET`, `HEAD`), mevcut iki adresin yanına. Satıcı ve yönetici panelleri 3D
   modelleri buradan yüklüyor; eklenmezse modeller o adreslerde açılmaz.
4. **Sunucuda** (deploy eden kişi yapar): `infra/.env.production` içinde `PARTNER_HOST=partner.renoda.app` yaz ve normal
   deploy'u çalıştır. **Bu satır yazılıp deploy edilmeden listeye ekipten olmayan kimseyi ekleme:** o zamana kadar
   partner adresi de her şeyi gösterir (yönetim sayfaları dahil, yine de giriş ister).
5. **Kontrol:** gizli pencerede `https://partner.renoda.app/admin` açılmamalı ("bulunamadı"), `https://partner.renoda.app/vendor`
   satıcı girişine gitmeli.

Davet listesine yeni bir satıcı eklemek: _Access → Applications → Renoda Partner → Policies → Emails_ satırına adresi ekle.
Çıkarmak için sil. Satıcı kaydı herkese açıldığında (lansman) bu Access uygulaması kaldırılır; bu ayrı bir karar.

**admin.renoda.app (yönetim) — zaten açık.** Tek kontrol: tunnel'daki `admin.renoda.app` satırında _Protect with Access_
açık olsun (Access uygulamasının adı yanlış yazılsa bile kapı kapalı kalır). Yeni bir yönetici eklemeden önce adresini
"Renoda Admin" Access listesine ekle.

What each host shows once its line is set (checked by `infra/test/surface-matrix.sh`, which needs only Docker and no secrets):

| Host | Answers 404 there | Notes |
| --- | --- | --- |
| `partner.renoda.app` (`PARTNER_HOST`) | admin API, `/admin/**`, `/admin-invite`, consumer sign-up API, admin invites, `/docs`, `/p/*`, `/v/*`, sitemap | robots.txt allows only the landing page |
| `admin.renoda.app` (`ADMIN_HOST`) | vendor API and `/vendor/**`, vendor and consumer sign-up (pages and API), vendor invites, `/verify-email`, `/p/*`, `/v/*`, sitemap | `/` goes to `/admin`; `X-Frame-Options: DENY`; HTML `Cache-Control: no-store`; robots `Disallow: /`; the only host with `/docs` once the split is on |
| `m.renoda.app` with `MOBILE_SURFACE=app` | sign-up and `/docs` (as before), admin invites (API and page) | admin and vendor panels stay (D1); `APP_ADMIN=off` removes admin there at once; never a redirect |
| `renoda.app` with `SURFACE_DEFAULT=consumer` (stage 2 only) | admin and vendor API, vendor sign-up and invites, admin invites, `/docs`, the panels | with `LEGACY_PANEL_REDIRECTS=on` the old panel addresses redirect (302) to the partner or admin host instead |

Every path not in that table is not filtered by host; the API's own role checks decide. Rollback: empty the lines and
redeploy (`VITE_SURFACE_HOSTS` is baked into the web image, so the deploy rebuilds it). The Cloudflare host names may stay.

## 1b. www.renoda.app — public landing pages (LP-01; Cloudflare steps for the founder)

Spec: [LP-01-spec.md](../tasks/landing/LP-01-spec.md) §4. The landing (`apps/landing`) is built into the same web image and
served by the same Caddy, but only on `LANDING_HOST`: a separate site in `infra/Caddyfile.tunnel` that serves nothing but
`/srv/landing` (the app, `/api`, `/docs`, `/admin`, `/vendor`, `/p/*`, `/v/*` answer the landing 404 page there). Every
other host is unchanged (`infra/test/surface-matrix.sh`, profiles `landing` and `landing-index`). This host has **no Access**
on purpose, so the order matters.

**Sıra önemli: önce sunucu, sonra yol (tunnel).** Tunnel satırı `LANDING_HOST` canlıya çıkmadan eklenirse
`www.renoda.app` tüm uygulamayı (API ve `/docs` dahil) Access olmadan herkese açar.

1. **Sunucuda** (deploy eden kişi): `infra/.env.production` içinde `LANDING_HOST=www.renoda.app` yaz ve normal deploy'u
   çalıştır. Diğer `LANDING_*` satırları boş kalsın (fiyat yok, butonlar `mailto:info@renoda.app`, arama motorlarına kapalı).
   Kontrol, sunucuda: `docker compose … exec web wget -qSO- --header 'Host: www.renoda.app' http://localhost/` landing
   sayfasını, aynı komut `/api/v1/health` için 404 döndürmeli.
   Ayrıca DNS ve tunnel'da `www`'yu şimdiden `web:80`'e gönderen bir kayıt olmadığından emin ol (ör. `*.renoda.app` joker
   public hostname); varsa `www` 1. adım canlıya çıkmadan açık kalır. Var olan bir `www` DNS kaydı ya da www→apex
   yönlendirme kuralı yeni hostname ile çakışır: önce onları kaldır.
2. **Zero Trust → Access → Applications:** `www.renoda.app`'i kapsayan bir uygulama olmasın. `*.renoda.app` gibi bir
   joker uygulama varsa `www.renoda.app` için ayrı bir uygulama ekle, policy: _Bypass_ → _Everyone_.
3. **Zero Trust → Networks → Tunnels → `renoda-demo` → Public hostnames → Add a public hostname:** subdomain `www`,
   domain `renoda.app`, service `HTTP`, URL `web:80`. _Protect with Access_ kapalı.
4. **Bu alan adı için Cloudflare özellikleri kapalı olsun:** Web Analytics otomatik ekleme (lansmana kadar analitik yok,
   D10), _Email Address Obfuscation_ (`mailto:` bağlantılarını değiştirip sayfaya script ekler) ve _Rocket Loader_. Açık
   kalırlarsa sayfanın güvenlik politikası (CSP) bunları engeller ya da kararlar bozulur. Bunlar alan adı geneli
   ayarlarsa, yalnızca `www.renoda.app` için bir _Configuration Rule_ ile kapat.
5. **Kontrol:** gizli pencerede `https://www.renoda.app` kod sormadan açılmalı; `https://www.renoda.app/api/v1/health` ve
   `https://www.renoda.app/admin` "Sayfa bulunamadı" göstermeli; `https://renoda.app` hâlâ Access kodu istemeli.
   Sondaki noktalı ad da aynı kalmalı: `https://www.renoda.app./api/v1/health` → 404. _Always Use HTTPS_ `www` için açık
   olsun (Caddy yalnızca http konuşur, HSTS göndermez).

**Geri alma, ters sırada:** önce tunnel'daki `www` satırını sil, sonra `LANDING_HOST=` satırını boşalt ve deploy et.
`www` için açılan Bypass Access uygulamasını ve DNS kaydını ancak tunnel satırı silindikten sonra kaldır.

`SEO_INDEXING` (the app) stays off; the landing has its own `LANDING_INDEXING` (build arg and Caddy `X-Robots-Tag`). Pricing
(`LANDING_SHOW_PRICING`) and the CTA switch to the app (`LANDING_CTA_MODE=app`, `LANDING_APP_URL`, `LANDING_PARTNER_URL`) are
launch decisions; each is a rebuild of the web image through the normal deploy.

## 2. The server (once)

Docker group membership is root-equivalent; everybody who deploys already has sudo.

```bash
sudo usermod -aG docker "$USER"            # log out and in again
sudo mkdir -p /srv/renoda && sudo chown "$USER":renoda-team /srv/renoda && sudo chmod 2775 /srv/renoda
```

Give the server read access to the repository with a **deploy key** (GitHub → repo → Settings →
Deploy keys, read-only), then:

```bash
git clone git@github.com:BilkentCTISTeam11/senior-project.git /srv/renoda/app
cd /srv/renoda/app
cp infra/.env.production.example infra/.env.production
chmod 640 infra/.env.production            # group renoda-team; it holds every secret
```

Fill in every `<…>` in `infra/.env.production` (`openssl rand -base64 48` for secrets).
`POSTGRES_PASSWORD` appears twice, once on its own and once inside `DATABASE_URL`.

Keep the machine awake and on: disable suspend (`sudo systemctl mask sleep.target suspend.target
hibernate.target hybrid-sleep.target`) and enable _restore on AC power loss_ in the BIOS if it has
one. Containers restart on their own (`restart: unless-stopped`, Docker starts at boot).

## 3. Deploy

```bash
cd /srv/renoda/app
infra/deploy.sh v0.2.0          # tag (preferred), origin/main or a commit
```

The script refuses a checkout with local edits, checks out the ref, builds the images on the host
(tagged with the commit, nothing is pulled from GHCR), runs `prisma migrate deploy` through the
`migrate` service, restarts the stack, waits for the API health check and keeps the last three
builds. Release tags go on `main` after the PR is merged: `git tag v0.2.0 && git push origin v0.2.0`.

**Rollback**: `infra/deploy.sh <previous tag>`. Migrations only move forward; rolling back across
a migration that dropped or renamed something needs a database restore (section 5). Do not roll back past the
release that contains GENEL-04: older code cannot open vendor documents that were moved or uploaded since
([vendor-documents-private.md](vendor-documents-private.md)).

**Release record (R-001)**: after every deploy run `infra/release-inventory.sh --reviewed <last reviewed commit>` and
keep its output with the release: running revision of each service, migration state, settings (secrets only as set or
empty) and the gap from the reviewed commit. See [release-record.md](release-record.md).

**Capture budgets (OC-10a part 5, from the release that carries commit `4dfe6906` on)**:

- **Set `AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD` explicitly** in `infra/.env.production` (P0 merge review): the owner's
  value is 50 (as `infra/.env.production.example` has it). Do not rely on the code default, which has moved before
  (5, 20, 50) and moves the judge's, the pre-check's, the refine layer's and the photo model's per-vendor ceiling with it.

- The default of `AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD` moved from 5 to 20 (owner decision, 2026-11-14). Check
  `infra/.env.production` before the deploy:
  - a file that **omits** the key gets 20 with the deploy: the judge's and the pre-check's ceiling per vendor
    quadruples without anyone setting it. Write the value you want into the file.
  - a file that **sets 5** keeps 5. Judge and pre-check are as before, but a vendor's photo-model builds stop once the
    vendor has spent about 3.96 USD in the month: every build call must fit its worst case of 1.04 USD under the
    ceiling, and a product's own cap is 6 USD (`PHOTO_MODEL_PRODUCT_BUDGET_USD`) and one vendor's
    rounds of a UTC day 10 USD (`PHOTO_MODEL_VENDOR_DAILY_BUDGET_USD`, 0 = none). Set 20 when builds are to run.
- New, off by default: `AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD` (0 = no build call is sent; it must not exceed
  `AI_CAPTURE_MONTHLY_BUDGET_USD` or the API refuses to start), `PHOTO_MODEL_ENABLED`, `PHOTO_MODEL_MAX_ROUNDS`,
  `PHOTO_MODEL_PRODUCT_BUDGET_USD`. The job that reads them is described below ("The photo model job").
- `AI_LEASE_TTL_SECONDS` is not to be raised for builds: they take a lease of their own that lives 400 s.
- OC-10a part 7 (the runner) logs a warning at start when the job is enabled and the vendor ceiling is below the
  product budget plus 1.04 USD (a product could then never reach its cap), the build ceiling is 0 (the switch is on
  and no build can run), or `PHOTO_MODEL_VENDOR_IDS` is empty.

**The photo model job (OC-10a part 7: runner, purge, "build my model")**:

It runs inside the API (`PhotoModelRunner`, a 15 s timer; `PhotoModelPurgeSweep`, a 60 s timer) and uses the worker for
two jobs on a queue of their own, `photo-model` (`photo-model-scan`, `photo-model-render`; before the split they shared
the asset queue `asset-pipeline` and its one slot with scan conversions). Nothing new is stored outside the review bucket
(`review/photo-model/<runId>/…`) and no migration ships with this part.

1. **Order of the deploy.** The worker with the two jobs and the Blender runner image go out **before** the switch is
   turned on. A worker from before OC-10a part 3c takes a photo-model job for an asset job and fails it; the run then
   waits out its deadline and its round ends as `WORKER_TIMEOUT`. `infra/deploy.sh` deploys API and worker together, so
   this only matters when one of them is rolled back alone.
   **The photo-model queue (the split).** The API produces the two jobs to `photo-model` only; the worker consumes
   `photo-model` and, as before, `asset-pipeline`, where it still runs any photo-model job an older API left there (job
   ids are unchanged: `pm-scan-<runId>-<wait>-<try>`, `pm-render-<versionId>-<try>`).
   - **Deploy: the worker first, or both together** (`infra/deploy.sh` does both together). A worker from before the
     split does not know the `photo-model` queue: jobs the new API puts there would wait unread until their deadline.
     A render's round then ends `WORKER_TIMEOUT` after its re-enqueue (the vendor sees `COULD_NOT_RENDER`); a scan's run
     goes on unmeasured (its size and frame are not checked against the scan). Jobs already waiting in `asset-pipeline`
     at deploy time are consumed by the new worker as before.
   - **Rollback: the API first, then the worker** (or both together). A rolled-back worker never reads `photo-model`;
     the old API puts the jobs back on `asset-pipeline`, which both workers read. A try enqueued once on each side of
     the deploy is not deduplicated across the two queues; the second delivery finds the try answered and does nothing
     (`STALE`, the row's `worker_tries` guard).
   - **Check after the deploy**: `c logs worker` shows `worker ready` twice, `queue: "asset-pipeline"` and
     `queue: "photo-model"`, each with its concurrency. With `redis-cli` (Valkey) `LLEN bull:photo-model:wait` is 0 a
     minute after a run has rendered.
   - **One Blender, shared.** The worker has one Blender line (one run at a time, whatever the two concurrencies say;
     the runner refuses a second call). So that the queues do not delay each other inside a job's clock, a photo-model
     job starts only while no asset job is in flight (it waits at most `REPAIR_TASK_TIMEOUT_MS`, 900 s, then goes
     anyway and logs `photo-model job starts beside an asset job in flight`), and an asset job that arrives while a
     photo-model job runs waits for that one job only (at most 660 s: one render at Blender's limit plus the link's
     margin) before its own clocks start. Six views take about 141 s at 2 cores (`OC-10a-server-measurements.md`), so
     a scan conversion arriving mid-render starts up to about 141 s later, and a render waits behind at most the asset
     jobs in flight.
   - **Setting** (worker only): `PHOTO_MODEL_WORKER_CONCURRENCY` (default 1, at most 2), apart from `WORKER_CONCURRENCY`.
     Keep 1 at 2 cores. At 2, a second render waits behind the first in the Blender line and can pass its 1500 s
     deadline (the runner then sends it once more); 2 only helps a GLB scan be measured while a render runs. The API has
     no new setting: the queue name is a constant of `@keyif/jobs/photo-model`. The queue keys use BullMQ's default
     prefix `bull` (neither the API nor the worker sets one).
   - **When the drain can go**: once `asset-pipeline` holds no `pm-*` job (waiting, delayed or active) and no API from
     before the split can be rolled back to, the photo-model branch of the asset queue's processor can be removed
     (`apps/worker/src/photo-model-queue.ts`).
2. **Settings** (`infra/.env.production`; all read by the API only):
   - `PHOTO_MODEL_ENABLED=true`: the switch. While false nothing is enrolled or claimed, the photo-set routes and the
     photo-model routes answer 503, and rows wait. The purge keeps running whatever it says.
   - `PHOTO_MODEL_VENDOR_IDS=<VendorProfile id>[,<id>…]`, or `all` (OC-36; the live setting, with the runbook in
     `docs/tasks/capture/OC-36-go-live.md`): the vendors the routes are open for. **Empty (the default)
     opens them for nobody**; every other vendor gets 403 `PHOTO_MODEL_NOT_OPEN`, on the photo-set routes
     (`vendor/products/:id/photo-set`: upload, add, read) as on the photo-model routes. The first opening is the owner's own
     vendor (owner decision, 2026-11-14). A value that is not a list of ids refuses the start of the API. A vendor taken
     off the list keeps its runs, held, until its photo set expires.
   - `AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD` above 0 (proposed 160 of a capture budget of 200), `AI_CAPTURE_MONTHLY_BUDGET_USD`
     and `AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD` above 0 (the vendor's at least `PHOTO_MODEL_PRODUCT_BUDGET_USD` + 1.04).
   - `S3_REVIEW_BUCKET` (API and worker) and the capture-evidence bucket, as for the judge.
   - `ANTHROPIC_API_KEY` set: without it the start answers 503 `PHOTO_MODEL_UNAVAILABLE` (no run is enrolled, so none
     of the product's three runs of the day is used) and the runner claims nothing (`Photo model enabled but idle:
     AI_NOT_CONFIGURED`).
   - `AI_LEASE_TTL_SECONDS` is not raised.
3. **The consent text.** Version 3 (tr and en) is released, so this lock is open. Were it withdrawn (`packages/legal`), the start answers 503 `PHOTO_MODEL_CONSENT_TEXT_UNRELEASED` and the runner claims
   nothing (`c logs api`: `Photo model enabled but idle: CONSENT_TEXT_UNRELEASED`). The switch is a second lock, not a
   substitute.

   **Which grants count after a release (OC-08d consent review).** Every capture use counts an `OBJECT_CAPTURE` grant
   only when its version, locale and text sha256 all equal a text that can be granted on this server now. That covers
   scan photos, the pre-check, the leave check, the judge, photo sets, photo-model runs, accepts and admin approval. When
   the lawyer releases a text, its TODO lines are filled, so its wording and sha256 differ from the draft. From that
   deploy on, grants made to the draft on any non-production database (development, a test server, the owner's local
   data) stop counting:
   - the person gets 400 `OBJECT_CAPTURE_CONSENT_OUTDATED` and is asked to grant again;
   - sets kept under such a grant are no longer judged (`SKIPPED/EVIDENCE_GONE`) and can no longer be built from.

   On production there are no such rows: production never grants a draft. A grant in a locale whose text is not
   released here does not count either.
4. **After switching on**: `c logs api` shows no `Photo model enabled but idle: …` line (the reasons are `OFF`,
   `AI_NOT_CONFIGURED`, `CAPTURE_BUDGET_ZERO`, `BUILD_BUDGET_ZERO`, `NO_REVIEW_STORAGE`, `NO_EVIDENCE_STORAGE`, `CONSENT_TEXT_UNRELEASED`)
   and none of the three warnings above. Start one run from the owner's vendor: `c logs worker` shows the
   `photo-model-render` job, and `GET vendor/products/:id/photo-model` goes from `WORKING` to `READY`.
5. **What the log says while it runs** (never a key, a prompt or an answer): `Photo model paused for 30 min after
   BLENDER_UNAVAILABLE` (new runs are refused with 503 `PHOTO_MODEL_PAUSED`; runs in flight go on), `… after AI_…` for a
   configuration fault of the provider (claims pause too), `a photo-model-render job could not be enqueued` (Valkey; the
   run's deadline counts the try and the job is sent once more), `Photo model purge: the files of run … could not be
   deleted` (tried again on a later pass). The pauses live in the API's memory: a restart clears them, and with more
   than one API process each process pauses on its own. Start and cancel are limited to 10 a minute per address and
   per signed-in account (429 with `Retry-After`); the file routes to 240 renders / 60 models per address and 120 / 30
   per account.
6. **Money.** Every call of a run is booked under the operation `pm-<runId>` (`ai_calls.operation_id`); a product's
   spend is the sum over its runs. A deploy aborts a call in flight; the client books it at its worst case (1.04 USD)
   and the run sends that task once more after the restart (also when it was the task's second start: an abort by a
   deploy never fails a round, and the resent start is refused once the product's booked spend reaches its cap). A
   process that is **killed** (OOM, `docker kill`) books nothing for the call it had in flight: the start is on the
   run's row, but the ledger has no row for it. Watch `ai_calls` against the provider's console after such a crash. A run at a ceiling waits (`WAITING_BUDGET`): the vendor's
   own month until the first of the next UTC month, any other ceiling for six hours at a time, so a raised budget is
   picked up within six hours without a restart.
7. **Files and deletion.** A run's renders and models hold photo pixels and follow the photo set: when the set ends
   (30 days, withdrawal, a withdrawn consent, approval), the run is cancelled or replaced, or the product is deleted,
   the run is ended and its prefix is deleted 30 minutes later (a render job may still be writing until then). To see
   what waits: `SELECT id, status, finished_at FROM photo_model_runs WHERE purged_at IS NULL AND purge_due_at < now()
   - interval '1 day';` should be empty. Without `S3_REVIEW_BUCKET` nothing can be deleted and such rows stay.
8. **Memory.** A build and the checks of a version each run in a thread of the API (one at a time, 30 s, 256 MB of
   V8 heap each, decoded photos on top: up to 12 photos of 2048 px). Watch `docker stats` during the first runs; the
   API has 1 GB.
9. **Switching off**: `PHOTO_MODEL_ENABLED=false` and a deploy. Runs in flight stop where they are and wait; their
   files are still purged with their sets. Rollback of this release alone needs nothing else: no migration, no bucket
   change.
10. **Accept (OC-10a part 10): the enum migration `20261214160400_asset_tier_photo_model`.** `AssetTier` gains
    `TIER3_PHOTO_MODEL` (one `ALTER TYPE … ADD VALUE`, nothing else; it takes a brief lock on the type only).
    - **Order.** `infra/deploy.sh` runs `prisma migrate deploy` before the new API takes traffic, which is the order
      needed: the API that writes the value must never run against a database without it (an accept would answer 500).
      The worker must know the value too (`live-mirror-input.ts`): it ships in the same deploy; a worker rolled back
      alone to before part 10 refuses a live-mirror snapshot that holds such an asset. `process-asset` itself needs no new
      worker: it already treats every tier other than `TIER3_VENDOR_SCAN` as "no scan analysis, no repair".
    - **What it does.** A vendor on the list accepts a version (`POST vendor/products/:id/photo-model/versions/:versionId/accept`);
      the version's GLB is copied to the product's raw prefix and becomes an asset of the new tier, checked by
      `process-asset` against the declared size and sent to the admin review queue. Approving it expires the photo set
      it was built from and ends the run in the same transaction (EXPIRED, reason MODEL_APPROVED; the run's files go 30
      minutes later, with the purge); rejecting it makes the run READY again. The admin detail shows the run, the checks, the vendor's confirmations and rounds, and proxies the six
      renders and the GLB (catalog roles that may decide on models).
    - **Second migration `20261214160500_photo_model_accepts`** (one table, backfilled; foreign keys take a brief lock on
      products, runs, versions, assets and users; off-peak) ships in the same deploy. Its sweep (`PhotoModelAcceptSweep`,
      60 s) re-sends an accepted model's job left unconfirmed, fails it after 3 re-sends or 30 minutes, turns down a model
      in review whose photos or consents were withdrawn, and deletes the raw copy and the processed files of models that do
      not stand. The log says `Photo model … was turned down automatically …` and `… its files could not be deleted now …`.
      What waits: `SELECT state, count(*) FROM photo_model_accepts WHERE files_deleted_at IS NULL GROUP BY state;`.
    - **Rollback: an older API cannot read such an asset.** The Prisma 7 client maps every enum column it reads through
      the enum table its own build was generated with (`@prisma/client/runtime/client.js`, the query plan's `dataMap`
      step): an unknown value throws `Value 'TIER3_PHOTO_MODEL' not found in enum 'AssetTier'` and the whole query fails.
      So with the previous build, every typed query that loads such an asset (a product's assets, the admin queue, the
      listing's current model) answers 500, not just the photo-model routes. Raw SQL and the worker (plain `pg`) are not
      affected; the worker's live-mirror input would refuse the row. Read from the code, not run against a database:
      high confidence. The order:
      1. **No asset of the tier yet** (`SELECT count(*) FROM assets_3d WHERE tier::text = 'TIER3_PHOTO_MODEL'` is 0, and
         `PHOTO_MODEL_ENABLED=false` keeps it so): a code rollback to before part 10 is safe; the enum value may stay.
      2. **Once one exists:** roll the code back only to a build whose generated client knows `TIER3_PHOTO_MODEL` (part 10
         or later).
      3. **To go back further**, in this order (the same order is written in both rollback files). The accept sweep, which
         deletes the files the accepts table names, runs only in a part-10 build, so the files are cleared before the old
         build is deployed, and the table is dropped only after:
         1. switch the job off (`PHOTO_MODEL_ENABLED=false`, deploy);
         2. end every live run that holds an accepted model: the vendor cancels it, or (owner's go) move its purge date
            to now so the purge sweep ends it on its next pass (no route ends a run for an admin):
            `UPDATE photo_model_runs SET purge_due_at = now() WHERE id = '<run id>' AND status IN ('PENDING', 'RUNNING', 'WAITING_WORKER', 'WAITING_VENDOR', 'WAITING_BUDGET', 'READY', 'ACCEPTED');`
            (while such a run lives, a FAILED asset it still names keeps its files on purpose, for an admin's retry, and
            the accepts rollback refuses);
         3. decide on every asset of the tier (each is an owner decision: VALIDATED ones are published models; deleting
            them deletes the product's model) and remove them;
         4. wait until the accept sweep has deleted their files (30 minutes after each delete): the query in
            `apps/api/prisma/rollbacks/20261214160500_photo_model_accepts.sql` returns nothing;
         5. deploy the old build (no asset of the tier is left, so it reads every asset);
         6. run `apps/api/prisma/rollbacks/20261214160500_photo_model_accepts.sql` (it refuses while a row still names
            files to delete; the guard is not to be weakened);
         7. run `…/20261214160400_asset_tier_photo_model.sql` (it refuses while any asset of the tier exists and rebuilds
            the enum, rewriting `assets_3d` under an exclusive lock: off-peak), then restart API and worker.

**Render build (S1-04)**: the editor's Render action (the WebGPU path tracer, LV-8i) is a web build flag,
`VITE_RENDER`. Only `true` turns it on; empty (the default in `infra/.env.production.example`, the tunnel compose
`web.build.args` and `infra/docker/web.Dockerfile`) builds a bundle with no render code and no denoiser weights.
**renoda.app stays off: leave `VITE_RENDER` empty in `infra/.env.production`.** Never `export VITE_RENDER` (or any
`VITE_*` build variable) in the server shell: Compose interpolation prefers shell variables over `--env-file`, so
`deploy.sh` would bake it into renoda.app. Switching it on there is a later owner
decision with its own conditions (`docs/tasks/S1-04-render-build-flag.md` §2.1: S1-03 live, a real-GPU test, the bundle
cost measured, the product decision, then the owner's go). Until then a render-enabled build runs only in one of these ways:

- (a) Local dev: `VITE_RENDER=true` in the repo-root `.env`, then `pnpm dev`.
- (b) A local production-like build: `VITE_RENDER=true pnpm --filter @keyif/web build`, then
  `pnpm --filter @keyif/web preview`. Set it in the command's environment: it wins over the repo-root `.env`
  (`envDir: '../..'`), which would otherwise leak in.
- (c) An image: `docker build -f infra/docker/web.Dockerfile --build-arg VITE_RENDER=true -t <own-name>:<tag> .`
  under its **own repository name**, never `renoda/web:*`. `deploy.sh` keeps only the three newest `renoda/web` tags for
  rollback and removes the rest, so a stray render tag there could push a real rollback build out (and a `local` tag
  could be picked up by the compose files). Remove it with `docker image rm <own-name>:<tag>` (the exact tag, no prune).

Serving such a build on an Access-protected host is a later owner decision; this release adds no service or host for it.

**Light lines and draped bedding (CV3-11, 66-E)**: both ship off; the switch is `infra/.env.production`, never the examples.
One `deploy.sh` run is enough for either: it recreates `api`, waits for its health check, then starts the new `web`, which is the
"API first, then web" order draped bedding asks for.

| Setting | Read by | What it opens |
| --- | --- | --- |
| `LIGHT_LINES_ENABLED=true` | API | The light lines themselves; alone it shows only a note in the stair editor. |
| `DESIGN_ZONES_ENABLED=true` | API | With the line above: cove, ceiling slots, stair lights. The zone editor stays hidden (its build flag is not wired). |
| `DESIGN_WALLS_ENABLED=true`, `WALL_TREATMENTS_ENABLED=true` | API | With both lines above: shadow gaps, wall washers, niche lights. **Also** the CV3-10 wall panel and niche tool, in the custom design hub (niche lights and panels need `CUSTOM_FURNITURE_ENABLED=true` too). |
| `VITE_AREA_LISTS=1`, `VITE_FRAME_PROFILE=1` | web build | The ceiling area lists and the frame profile editor, the only UI that adds the frame lip a cove needs. Without them the cove switch stays disabled in every room that has no lip yet. |
| `BEDDING_DRAPE_ENABLED=true` **and** `VITE_DECLARE_BEDDING_DRAPE=1` | API and web build | Draped and folded bedding. No product changes on its own: only a bedding asset that carries drape metadata is drawn draped. |

The light line and wall panel prices are placeholders (`TODO(owner)` in `packages/scene-engine/src/lightLines.ts` and
`wallTreatments.ts`). With `CUSTOM_FURNITURE_ENABLED=true` the design's owner sees them in the cost summary, marked as an estimate and
left out of the grand total; with it off the cost summary shows no light line at all.

To switch one off, set it back to `false` (the `VITE_*` ones to empty) and run `deploy.sh` with the same commit. Stored light
lines still load and save; only new or changed ones are refused. Draped bedding does not switch off as cleanly: a design with a
folded duvet (`fold`) opens read-only in a web build without `VITE_DECLARE_BEDDING_DRAPE`, and one with a draped duvet that hangs
over its bed cannot be saved until the duvet is removed (`ANCHOR_SURFACE`, reason `footprint`). Fix that before the first draped
product goes live; until then no design can hold one. Change both bedding lines in the same edit: a web build that declares
draping against an API with the flag off places duvets the API refuses (422). Once a design holds a light line, never deploy a
commit older than the CV3-11 merge (`b0a13cdef`, #227): an older API strips it on the next save. Switch the flags off instead.

**The sculpt sidecar (OC-17 part B2, from the release that carries it on)**: the DETAILED engine runs forma and the
agent's model-written Python only in the `sculpt` service (`infra/docker/sculpt.Dockerfile`, `infra/docker/sculpt-runner.py`).

0. Once, before the first deploy of that release: add `SCULPT_RUNNER_TOKEN=<value>` to `infra/.env.production`
   (`openssl rand -hex 32`, not the Blender value). `infra/deploy.sh` checks it first, before it fetches, migrates or
   replaces anything (P0 merge review): missing, still the example's placeholder `<openssl rand -hex 32>`, or not 32 to
   256 characters without spaces stops the deploy with `SCULPT_RUNNER_TOKEN is missing, …`. Without it
   `infra/catalog-import.sh` and every `c …` command stop at once with `set SCULPT_RUNNER_TOKEN`.
1. `infra/deploy.sh <ref>` builds `renoda/sculpt:<commit>` (Debian base by digest, its `python3`, and the vendored forma
   0.4.6 from `infra/vendor/forma/`, checked by sha256; nothing of forma is downloaded).
2. After the deploy: `c ps sculpt` up and not restarting; `c logs sculpt` shows `listening (forma 0.4.6, python 3.11.x)`;
   `c logs worker` shows `sculpt boot check passed`. A restart loop with `could not clean up` or `the forma binary is not the
   pinned one` stops DETAILED builds (`SCULPT_UNAVAILABLE`); FAST is not affected.
3. The same rules as for `blender`: no healthcheck, no `init: true`, and never `docker exec` into `sculpt` while the worker is
   up (an exec'd process carries the token). The integration check is `infra/docker/sculpt-it.sh` (local Docker only).
4. Host hardening, recommended before DETAILED goes live: run Docker with `userns-remap` (or rootless), so that the
   sidecar's root-at-start and uids 10003/10031 are unprivileged on the host as well; and keep uid 10031 unused by any
   other container on the host (RLIMIT_NPROC counts per uid, host-wide). A seccomp profile tighter than Docker's default
   (no `ptrace`, `unshare`, `keyctl`, `bpf`, `userfaultfd`, `io_uring_*`, `perf_event_open`) is a planned follow-up.

**Blender on the server (OC-02, from this release on)**:

0. Once, before the first deploy of this release: add `BLENDER_RUNNER_TOKEN=<value>` to `infra/.env.production`, with a
   value from `openssl rand -hex 32` (32 to 256 characters). It is the secret the Blender container presents to the
   worker on every connection, so that a process left behind by a hostile upload cannot pose as it. Without it
   `infra/deploy.sh`, `infra/catalog-import.sh` and every `c …` command stop at once with `set BLENDER_RUNNER_TOKEN`
   (nothing is changed). To change it later: edit the file and deploy again; both containers are recreated.
1. Once: `uname -m` on the server says `x86_64` (Blender publishes Linux builds for x86-64 only).
2. `infra/deploy.sh <ref>` builds the Blender image too (`renoda/blender:<commit>`; the first build downloads about
   380 MB, the Blender 5.2.2 tarball, and checks it against the published SHA-256). It keeps the last three builds
   like the others.
3. After the deploy: `c ps blender` shows the container up and not restarting, `c logs worker` shows
   `Blender runner connected` (written only after the runner presented the token) and `c logs blender` shows
   `connected` and no protocol errors. Upload one FBX and one phone scan (USDZ); `c logs worker` shows the conversions
   (`KEYIF_USDZ_SOURCE …` for the scan). The `blender` service has no Docker healthcheck, on purpose (below).
4. `SCAN_REPAIR_VERSION` stays `v1` until the owner switches it.
   `CAPTURE_JUDGE_ENABLED` stays `false` until the owner switches it (OC-08). The judge runs inside the API; it does
   nothing without `S3_REVIEW_BUCKET` (for the API and the worker), capture evidence on, both capture budgets above 0 and
   an approved `OBJECT_CAPTURE` text. `c logs api` shows why it is idle; the admin status page shows rows waiting longer
   than 10 minutes. Migration `20261214160000_capture_judgements` (one table) ships with it; its rollback is in
   `apps/api/prisma/rollbacks/`.
   `CAPTURE_PRECHECK_ENABLED` stays `false` until the owner switches it (OC-08c). It needs both capture budgets above 0
   and an approved `OBJECT_CAPTURE` text; it stores no photo. Migration `20261214160100_capture_prechecks` (one table)
   ships with it; its rollback is in `apps/api/prisma/rollbacks/`.
   `CAPTURE_LEAVE_CHECK_ENABLED` stays `false` until the owner switches it (OC-08d). It needs what the pre-check needs
   plus the evidence bucket, shares the pre-check's budget line and daily count, stores nothing and has no migration.
   The migration must be applied before any client calls `GET vendor/products/:id/capture-precheck`: that read is not
   behind the switch (it calls no model) and answers 500 while the table is missing. `infra/deploy.sh` runs
   `prisma migrate deploy` before the new API takes traffic; do not ship a client that reads it against an older API.
5. Rollback: the previous tag brings back `BLENDER_MODE: 'off'` and removes the `blender` service
   (`up --remove-orphans`).
6. **The GPU switch (P0 merge).** `infra/docker-compose.prod.yml` gives the `blender` service the host GPU through CDI
   (`BLENDER_GPU_DEVICE`, default `/dev/null`, i.e. no GPU) and the worker `BLENDER_GPU` (compose default `off`; owner 2026-12-17). To use the GPU set `BLENDER_GPU=auto` and `BLENDER_GPU_DEVICE=nvidia.com/gpu=all` on a host with the NVIDIA toolkit.
   **First deploy of the P0 merge: `BLENDER_GPU=off`** (as `infra/.env.production.example` has it), so the first release
   renders on the CPU exactly as before; check the host (`nvidia-smi`, the CDI spec under `/etc/cdi` or `/var/run/cdi`),
   then switch to `auto` in a later deploy. Check `infra/.env.production` before the deploy:
   - host **with** the NVIDIA Container Toolkit (CDI): nothing to set; `c logs worker` shows `KEYIF_BLENDER_DEVICE …` lines.
   - host **without** it, or to switch the GPU off: `BLENDER_GPU=off` and `BLENDER_GPU_DEVICE=/dev/null` (an inert device).
     Without these two lines on such a host the `blender` service does not start, and with it scan conversion, repair
     renders and photo-model renders stop. Both need a deploy. The photo-model render job (`photo-model/render.py`) is sent
     without the GPU prelude and renders on the CPU either way.

How it works: the worker listens on a Unix socket in the small tmpfs volume `blender-socket`; the `blender` container
connects to it and runs one job at a time as uid 10002, with no network, no credentials, no Docker socket, a read-only
root and no capabilities. After each job it kills every other process in the container, removes what they left in the
kernel (System V IPC objects, files in `/dev/shm` and `/dev/mqueue`) and empties its `/tmp`; if it cannot, it exits and
Docker starts the container again (a restart loop in `c ps blender` with `could not reclaim` or `could not be emptied`
in `c logs blender` means exactly that). The worker treats a connection as the runner only after it presented
`BLENDER_RUNNER_TOKEN`; `c logs worker` shows `Blender runner connection refused: …` (at most every ten seconds) when
something else connects, or when the two containers were started with different values. A dead runner fails the job as an
infrastructure error, which is retried (the asset ends `FAILED`, not `REJECTED`). The USDZ backfill cannot run in the
worker container in this mode (the worker owns the socket). Limits to measure on the server and adjust in
`infra/docker-compose.prod.yml`: `blender` `mem_limit`/`memswap_limit` 4 GB (its `/tmp` job tmpfs, 1 GB, counts
against it), `cpus` 2 (keep `BLENDER_THREADS` of the worker equal), `pids_limit` 512. Do not add `init: true` to the
`blender` service: the runner must be PID 1. **Never run `docker exec` (or `c exec`) in the `blender` container while
the worker is up, and do not give the service a healthcheck:** Docker starts such a process with the container's
environment, token included, under the uid Blender runs as, and a job running at that moment could read the token from
`/proc` and then pose as the runner. (The runner itself is closed to that.) If it happened during a job of unknown
origin, change the token and deploy again. The integration check, on any machine with Docker:
`infra/docker/blender-runner-it.sh`.

**API memory limit**: the `api` service has `mem_limit`/`memswap_limit` 1 GB (it decodes vendor images). That is a
starting value: watch `docker stats` during a few photo uploads and raise it if the API is OOM-killed
(`c ps api` restarting, `dmesg` shows the kill).

**Scene capabilities and wall ids (CV3-01a, from this release on)**: deploy the API before the web
app, always (one `deploy.sh` run builds both from the same commit). Once any design uses a scene
capability key (`custom-furniture-v1`: kitchen runs, configured modules) or any room has wall ids
(`walls`), never roll back below CV3-01a: an older API strips the unknown scene fields and the room
`walls` on its next write, and a later re-deploy would mint new wall ids that detach every run and
reference. `CUSTOM_FURNITURE_ENABLED` stays `false` until the owner enables it; turning it off
again is safe (unchanged stored content stays saveable). Before a rollback, check by hand that the target ref is not
below the floor (`deploy.sh` does not check it yet), and take the section 5 backup first:

```bash
git merge-base --is-ancestor <CV3-01a merge commit> <ref> && echo ok || echo "below the CV3-01a floor: do not deploy"
```

## 4. First data on a fresh server

A deploy only runs migrations. They create the categories, placement rules and policies, but **no plan definitions**: until
they exist, sign-up answers 500 `No default END_USER plan seeded` and the catalogue importer refuses to run.

### 4.1 Bootstrap (required, safe for the live database)

Right after `infra/deploy.sh` reports a healthy api, on the server in the deployment checkout:

```bash
c exec -T api node /app/api/dist/bootstrap/cli.js --expect-database keyif
```

It upserts the plan definitions (create-only) and the room templates (database rows only). The admin is created only
with `--create-admin`, and then `ADMIN_EMAIL` and `ADMIN_PASSWORD` must both be set in the environment the running
container was created with (`exec` does not see later edits of `infra/.env.production`); without the flag they are
ignored. The bootstrap refuses the former dev admin default, a placeholder or fewer than 12 characters. No catalogue, vendors, products or
demo users, no R2. Safe to re-run. Details, expected output and checks:
[CV2-05h-ops-runbook.md](../tasks/catalog/CV2-05h-ops-runbook.md) step 2.1. From a development machine the same code is
`pnpm --filter @keyif/api seed:bootstrap --expect-database <name>` with `DATABASE_URL` pointing at the target.

### 4.2 Legacy demo seed (**wrong for the live database; do not run**)

`pnpm seed` is the development seed. Against `renoda.app` it would create (and re-set the password of) the admin and
the legacy demo vendors `lal-ev`, `mera-form` and `odak-nesne` with development passwords
(`seed/catalog.json`; `m.renoda.app` is reachable without Access) and the legacy demo products, and upload their files to
R2. The owner has decided those vendors and products go away, so live gets the real catalogue only through the importer
(runbook sections 3 to 5), after 4.1. The earlier instructions here (SSH tunnel to `127.0.0.1:5433` plus `pnpm seed` and
`mobile:backfill`) are withdrawn for live; keep `pnpm seed` for local and throwaway databases.

## 5. Running it

```bash
cd /srv/renoda/app
c() { docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml --env-file infra/.env.production "$@"; }
c ps                     # all services up, api healthy
c logs -f --tail 100 api worker
c restart api
```

- **Backups**: the `backup` service writes `backups/keyif-YYYYMMDD-HHMM.sql.gz` to the private
  `renoda-backups` bucket when it starts and every 24 hours after; `c logs backup` shows
  `backup: uploaded …` or `backup: FAILED`. The dump is plain SQL without `DROP` statements, so
  restore into an empty database (with the `BACKUP_S3_*` key in
  `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` and `AWS_DEFAULT_REGION=auto`):
  ```bash
  c stop api worker
  c exec -T postgres psql -U keyif -d postgres -c 'DROP DATABASE keyif WITH (FORCE)' -c 'CREATE DATABASE keyif'
  aws --endpoint-url "$S3_ENDPOINT" s3 cp s3://renoda-backups/backups/<file> - | gunzip | \
    c exec -T postgres psql -U keyif -d keyif -v ON_ERROR_STOP=1 --single-transaction
  # PRO-V1-25, before the API starts (skip it when the restored dump is older than that table)
  c exec -T postgres psql -U keyif -d keyif -c 'DELETE FROM sample_request_addresses'
  c start api worker
  ```
  Before `c start`, check that the restore filled the tables. A running API deletes private vendor files that have
  had no row for 24 hours, so correct a wrong restore within that time or stop the API, see [vendor-documents-private.md](vendor-documents-private.md).
  Try it on a scratch database first. The `DELETE` is part of the restore: a dump brings back the delivery addresses of sample
  requests that were closed after it was taken, and nothing in it says which ones. An open request then shows the vendor
  "Adres şu anda görüntülenemiyor." without a reason, and the designer sees nothing unusual. So after `c start` list the open
  requests without an address, and ask each designer to cancel the request on the project page and send it again:
  ```bash
  c exec -T postgres psql -U keyif -d keyif -c "SELECT t.number, r.created_by_id, p.vendor_id FROM sample_request_parts p
    JOIN sample_requests r ON r.id = p.request_id JOIN inquiry_threads t ON t.id = p.thread_id
    LEFT JOIN sample_request_addresses a ON a.part_id = p.id WHERE p.closed_at IS NULL AND a.part_id IS NULL ORDER BY t.number"
  ```
- **Sample requests (PRO-V1-25)**: `SAMPLE_REQUESTS_ENABLED` stays `false` until the conditions of section 9 of
  [PRO-V1-25-sample-requests.md](../tasks/pro/PRO-V1-25-sample-requests.md) are met. The API deletes delivery addresses itself, also
  with the flag off. **Rollback:** flag off first. An API from before migration `20261224110000_pro_v1_25_sample_requests` does not
  delete addresses, so right after going back to one run
  `apps/api/prisma/rollbacks/20261224110000_pro_v1_25_sample_requests.sql`, or at least `DELETE FROM sample_request_addresses`.
- **Manual backup and the catalogue importer**: before a deploy that migrates data, or a catalogue import, take a custom-format dump
  (`pg_dump -Fc`, checked with `pg_restore --list` and a restore into a scratch database) and run the one-off importer through
  `infra/catalog-import.sh`, never by typing `docker compose run` by hand. The exact commands, the surface-integrity precheck SQL and the
  R2 steps are in [CV2-05h-ops-runbook.md](../tasks/catalog/CV2-05h-ops-runbook.md).
- **Detector model (M9-1a)**: the phone downloads the active model from `renoda-private` through
  `GET /api/v1/capture/detector-model`, only for accounts with the `ROOM_DETECTOR` flag (set by a super admin with
  `PUT /api/v1/admin/users/:id/features`) and capture in their plan. A model is registered only with
  `infra/detector-register.sh`, never with `docker compose run` by hand, after a manual backup and with the owner's go:
  1. On the Mac, package the Core ML export (the folder export_coreml.py wrote, copied out with the owner's permission;
     never anything from `~/renoda-veri` on the Mac) with
     `python3 ml/detector-train/tools/make_model_bundle.py <dir>/RenodaDetector.mlpackage --version <version> --training-export <id> --out-dir <out>`.
     It reads the labels, class order digest, run id and epoch from the model's own metadata, checks them against
     `labels.json` and `parity.json`, and writes `<out>/<version>.aar` (`aa archive`, top-level `RenodaDetector.mlpackage`)
     and `<out>/model.json` (the sidecar `apps/api/src/scripts/detector-register.ts` reads).
  2. Copy both to the server through the owner's SSH session (scp), into a directory readable by your user.
  3. Gates, every time:
     - the api has the private bucket **configured** (this says nothing about reachability; step 4 proves that):
       `c exec -T api node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||3000)+'/api/v1/health').then(r=>r.json()).then(j=>console.log(j.privateStorage))"`
       prints `on`;
     - the asset token **cannot** reach `renoda-private`; this must fail with 403 (record the output in the deploy notes):
       ```bash
       c run --rm --no-deps -T --entrypoint sh backup -c '
         apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq --no-install-recommends ca-certificates awscli >/dev/null 2>&1 || { echo "awscli install failed" >&2; exit 1; }
         export AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" AWS_DEFAULT_REGION="${S3_REGION:-auto}"
         aws --endpoint-url "$S3_ENDPOINT" s3api head-bucket --bucket renoda-private'
       ```
       Anything but a 403 (Forbidden) error stops the registration: fix the asset token first (section 1, step 3).
  4. Dry run (writes nothing): `infra/detector-register.sh /abs/<version>.aar /abs/model.json --activate`. It prints the
     database, the bucket, the currently active model, whether the object already exists (a read-only HeadObject with the
     private token, so a wrong token or bucket shows here) and the plan.
  5. Apply: the same command with `--yes`. The CLI checks the archive against the sidecar's `archiveSha256` and `bytes`, the
     label digest, the version (`^[a-z0-9][a-z0-9.-]{0,63}$`, immutable), the database name `keyif` and the bucket and token
     rules; it uploads `models/detector/<version>.aar` with `If-None-Match: *`, reads it back and inserts the row,
     deactivating the previous model. If it fails after the upload it says so; rerunning the same command is safe.
  6. Kill switch: `infra/detector-register.sh --deactivate <version> --yes` (the endpoint then answers `DETECTOR_NONE` and
     the phones drop their cached model). Rollback: `infra/detector-register.sh --activate-version <version> --yes` (M9-1g;
     no archive needed), or run step 5 with the earlier model's archive and sidecar; nothing is uploaded again, and the CLI
     refuses when the stored object is missing or differs. A sidecar may carry `computeUnits` (the Core ML compute units the
     phone must use for that model; `make_model_bundle.py --compute-units`); it is stored with the row and is immutable.
- **Detector training** shares the machine. Training uses the GPU and the app does not, but do not
  start a training run or a large build during a demo.
- **Before a demo**: `c ps`, open `renoda.app` in a private window (Access code arrives by mail),
  open the app on a phone, and make sure the PC is plugged in and online.

## 6. Mobile app against the demo

In `apps/mobile/.env.local` (see [mobile.md](mobile.md)):

```
EXPO_PUBLIC_API_URL=https://m.renoda.app/api/v1
EXPO_PUBLIC_WEB_URL=https://m.renoda.app
```

Android: build an APK and share the file. iOS: free provisioning expires after 7 days; TestFlight
needs the paid Apple Developer Program. The editor runs in a WebView on `m.renoda.app`, which is
why both hostnames are in `CORS_ORIGINS`.

## Known limitations

- **Blender runs one job at a time.** FBX and USDZ conversions, scan analysis, repairs, previews and USDZ
  derivatives share one Blender container (section 3, "Blender on the server"); a long queue waits. The `blender`
  image is x86-64 only.
- **One machine.** A power cut, a reboot for updates or a home internet outage takes the demo down;
  Cloudflare then shows a 502/1033 page.
- **Assets are public by URL.** Everything in the asset bucket, including raw model uploads and reference photos, can be
  fetched from `assets.renoda.app` by anyone who knows its random key. Use only demo data. Vendor documents and appeal files
  are in the private bucket (GENEL-04); those uploaded before it stay public until they are moved
  ([vendor-documents-private.md](vendor-documents-private.md)).

## Troubleshooting

| Symptom                                               | Look at                                                                                                                                   |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare error 1033 / 502                           | `c ps cloudflared web`; the tunnel shows _Healthy_ in Zero Trust                                                                          |
| The Access code never arrives                         | the address is not in the Access policy (Cloudflare does not say so, it just sends nothing), or the mail is in spam                       |
| `infra/deploy.sh` stops at "did not become healthy"   | the printed `migrate`/`api` logs; most often a missing or invalid value in `infra/.env.production` (the API lists every invalid variable) |
| 3D models do not load, photos do                      | bucket CORS (section 1, step 3)                                                                                                           |
| Everybody gets "too many requests" at once            | the API sees one address for everyone: check that `c exec web cat /etc/caddy/Caddyfile` shows `client_ip_headers Cf-Connecting-Ip`        |
| Sign-up answers 500 `No default END_USER plan seeded` | the bootstrap (4.1) was not run on this database                                                                                          |
| FBX/USDZ uploads end `FAILED`, worker logs `No Blender runner connected` or `connection lost` | `c logs worker` (`Blender runner connected`, or `connection refused: wrong token`: the two containers have different `BLENDER_RUNNER_TOKEN` values, deploy again), `c ps blender`, `c logs blender`; a restart loop there means the memory limit was hit or a job left something the runner could not remove |
| `pnpm seed` prints "bucket policies unsupported"      | expected on R2; the custom domain makes the bucket public (development only; never run `pnpm seed` on live, see 4.2)                      |
