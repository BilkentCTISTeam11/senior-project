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
   S3 endpoint. The API applies the bucket's CORS rule from `CORS_ORIGINS` on every start (the
   editor loads GLBs with XHR); that needs an **Admin Read & Write** token. With an _Object Read &
   Write_ token, add the rule by hand instead: origins `https://renoda.app` and
   `https://m.renoda.app`, methods `GET`, `HEAD`.
   Create a second bucket `renoda-backups` for database dumps: no custom domain, public access
   (r2.dev) left disabled, a lifecycle rule that deletes objects after 30 days and a bucket lock
   rule that keeps them for 7 days (an Admin token used by the API covers every bucket, so the
   lock is what stops a compromised API from deleting backups). Create its own _Object Read &
   Write_ token for that bucket only and put it in `infra/.env.backup` (from
   `infra/.env.backup.example`, `chmod 640`, group `renoda-team`); only the `backup` service loads that
   file. `renoda-demo` is public through `assets.renoda.app`, so a dump there could be downloaded
   by anyone who guesses its name; the `backup` service refuses to use it or its token.
   Create a third bucket `renoda-private` for the on-device detector models (M9-1a; user crops later): no custom domain,
   public access (r2.dev) left disabled, **no** CORS rule and no lifecycle rule. Create its own _Object Read & Write_ token
   for that bucket only and put it in `infra/.env.production` as `S3_PRIVATE_BUCKET`, `S3_PRIVATE_ACCESS_KEY_ID` and
   `S3_PRIVATE_SECRET_ACCESS_KEY` (see the example file). The API refuses to start in production with the asset token
   there, never creates or opens up this bucket itself, and serves its objects only as 300 s presigned links. Compose blanks
   the three values for the `worker`, `migrate` and `backup` services; that is defence in depth, **not** a boundary (the
   worker mounts the Docker socket and could read the api container's environment). Without them the API still starts,
   `GET /api/v1/health` reports `privateStorage: off` and the detector download answers `DETECTOR_NONE`.
   **Mandatory before `renoda-private` holds anything:** the asset token must be _Object Read & Write_ scoped to
   `renoda-demo` only, never an _Admin_ token (an Admin token reads and writes every bucket of the account, and the api,
   worker, importer, migrate and backup containers all hold it). With that token the API cannot apply the CORS rule, so add
   it by hand as described above. The proof is step 3 of "Detector model" in section 5.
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
a migration that dropped or renamed something needs a database restore (section 5).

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
ignored. The bootstrap refuses `admin12345`, a placeholder or fewer than 12 characters. No catalogue, vendors, products or
demo users, no R2. Safe to re-run. Details, expected output and checks:
[CV2-05h-ops-runbook.md](../tasks/catalog/CV2-05h-ops-runbook.md) step 2.1. From a development machine the same code is
`pnpm --filter @keyif/api seed:bootstrap --expect-database <name>` with `DATABASE_URL` pointing at the target.

### 4.2 Legacy demo seed (**wrong for the live database; do not run**)

`pnpm seed` is the development seed. Against `renoda.app` it would create the admin with the default credentials unless
`ADMIN_*` are set, the legacy demo vendors `lal-ev`, `mera-form` and `odak-nesne` with the public password `vendor12345`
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
  c start api worker
  ```
  Try it on a scratch database first.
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

- **Blender is off.** FBX uploads are rejected with a clear message; GLB, glTF and OBJ work. The
  VPS composition mounts the Docker socket and starts Blender as a sibling container, but the api
  image has no Docker CLI and the worker's temp directory is a named volume the sibling container
  cannot see, so that path does not work as written. Fixing it means installing `docker-ce-cli` in
  `api.Dockerfile`, giving the worker the host's docker group (`group_add`) and bind-mounting the
  same host path for `WORKER_TMP_DIR` in both containers.
- **One machine.** A power cut, a reboot for updates or a home internet outage takes the demo down;
  Cloudflare then shows a 502/1033 page.
- **Assets are public by URL.** Everything in the bucket, including private documents that the
  API normally hands out as presigned links, can be fetched from `assets.renoda.app` by anyone who
  knows its random key. Use only demo data.

## Troubleshooting

| Symptom                                               | Look at                                                                                                                                   |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare error 1033 / 502                           | `c ps cloudflared web`; the tunnel shows _Healthy_ in Zero Trust                                                                          |
| The Access code never arrives                         | the address is not in the Access policy (Cloudflare does not say so, it just sends nothing), or the mail is in spam                       |
| `infra/deploy.sh` stops at "did not become healthy"   | the printed `migrate`/`api` logs; most often a missing or invalid value in `infra/.env.production` (the API lists every invalid variable) |
| 3D models do not load, photos do                      | bucket CORS (section 1, step 3)                                                                                                           |
| Everybody gets "too many requests" at once            | the API sees one address for everyone: check that `c exec web cat /etc/caddy/Caddyfile` shows `client_ip_headers Cf-Connecting-Ip`        |
| Sign-up answers 500 `No default END_USER plan seeded` | the bootstrap (4.1) was not run on this database                                                                                          |
| `pnpm seed` prints "bucket policies unsupported"      | expected on R2; the custom domain makes the bucket public (development only; never run `pnpm seed` on live, see 4.2)                      |
