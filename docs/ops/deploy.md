# Deployment (single VPS, Docker Compose)

> **The running demo is not on a VPS.** It is on the team's ai-server behind a Cloudflare Tunnel at
> `renoda.app`: follow [deploy-ai-server.md](deploy-ai-server.md). This page describes the planned
> VPS setup; the environment variables, backup/restore and sizing sections apply to both.
> The VPS Caddyfile (`infra/Caddyfile`) serves one host as the single `all` surface: the partner and admin host rules
> (`PARTNER_HOST`, `ADMIN_HOST`, ...; [subdomains-partner-admin.md](../architecture/subdomains-partner-admin.md) 4.2) exist only in
> `infra/Caddyfile.tunnel` and are not ported until a VPS deployment becomes real.

Target: one Hetzner Cloud VPS, x86-64 (≥ 8 GB RAM because the Blender container is limited to 4 GB and needs
~1.5 GB per conversion), Ubuntu 24.04, Docker Engine + Compose v2. Everything else is external SaaS:
Cloudflare R2 (assets + backups), Resend (mail), MapTiler (map tiles + geocoding).

## One-time VPS setup

```bash
# as root
apt-get update && apt-get install -y docker.io docker-compose-v2 ufw
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw enable
useradd -m -G docker deploy && mkdir -p /opt/keyif && chown deploy:deploy /opt/keyif
# add the CI deploy public key to /home/deploy/.ssh/authorized_keys
```

Create `/opt/keyif/.env.production` from `infra/.env.production.example` (the annotated list of
every variable; drop the tunnel-only `PUBLIC_HOST`, `MOBILE_HOST`, `CLOUDFLARE_TUNNEL_TOKEN` and
`POSTGRES_HOST_PORT`) with production values:

- `DATABASE_URL=postgresql://keyif:<POSTGRES_PASSWORD>@postgres:5432/keyif?schema=public`
- `REDIS_URL=redis://valkey:6379`
- `S3_*` → R2 bucket (S3 API endpoint of the account, `S3_FORCE_PATH_STYLE=true`), `ASSET_PUBLIC_URL` → the bucket's public/custom domain
- optional `S3_PRIVATE_BUCKET` / `S3_PRIVATE_ACCESS_KEY_ID` / `S3_PRIVATE_SECRET_ACCESS_KEY` → a second, private R2 bucket
  (`renoda-private`: no custom domain, r2.dev off, no CORS) with its own Object Read & Write token, required in production
  and refused when it is the asset token; unset keeps the detector download off (deploy-ai-server.md §1 step 3). The asset
  token must then be Object Read & Write on the asset bucket only, never an Admin token (it would reach the private bucket)
- `MAIL_PROVIDER=resend`, `RESEND_API_KEY`, `MAIL_FROM` on a verified domain
- `MAPTILER_API_KEY`, `WEB_PUBLIC_URL=https://<domain>`, `API_PUBLIC_URL=https://<domain>`, `CORS_ORIGINS=https://<domain>`
- fresh 32+ char `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`, `ADMIN_EMAIL` / `ADMIN_PASSWORD`
- `RATE_LIMIT_ENABLED=true`
- plus compose-level: `DOMAIN=<domain>`, `POSTGRES_PASSWORD=<same as in DATABASE_URL>`

Point the domain's A/AAAA records at the VPS; Caddy obtains the TLS certificate on first start.

## Images and release

**There is no `Deploy` workflow yet.** `.github/workflows/ci.yml` only verifies pull requests and
`main`; nothing builds or publishes the images to GHCR, so `docker-compose.prod.yml` cannot pull
them. Until a workflow exists, build on the host the way `infra/deploy.sh` does for the ai-server
(`docker compose … build`, images tagged with the commit).

The intended workflow, for when it is written: on a `v*` tag, build and push
`ghcr.io/<owner>/<repo>/{api,web,postgres,blender}`, copy the compose file to the VPS, run
`prisma migrate deploy` (the `migrate` service) and restart the stack, with the environment
`production` holding `VPS_HOST`, `VPS_USER` (`deploy`), `VPS_SSH_KEY` and the repository secret
`VITE_MAPTILER_KEY`.

First deploy only: a fresh database has no plan definitions, so sign-up fails with 500 until you run the production
bootstrap in the api container: `docker compose ... exec -T api node /app/api/dist/bootstrap/cli.js` (plans, room
templates and, only with `--create-admin`, the admin from `ADMIN_EMAIL`/`ADMIN_PASSWORD`; see deploy-ai-server.md §4.1). Do **not** run
`pnpm seed` against a live database: it creates (and on every run re-sets) the admin and the legacy demo vendors with
development passwords (from `ADMIN_PASSWORD` / `SEED_VENDOR_PASSWORD`, or random and printed) (deploy-ai-server.md §4.2).

Blender runs in the `blender` service (OC-02): the worker listens on a Unix socket and the locked-down Blender container
connects to it; no service mounts the Docker socket. See "Blender on the server" in deploy-ai-server.md, section 3.

## Backups and restore (NFR-REL-05)

The `backup` service writes `backups/keyif-YYYYMMDD-HHMM.sql.gz` daily to `BACKUP_S3_BUCKET`, a
private bucket with its own token (`BACKUP_S3_ACCESS_KEY_ID`/`BACKUP_S3_SECRET_ACCESS_KEY`) in
`infra/.env.backup` (from `infra/.env.backup.example`), which only the `backup` service loads. It
refuses to run without them, with the asset bucket (public on R2) or with the asset token.
The dump has no `DROP` statements, so restore into an empty database (with the backup key as
`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`):

```bash
c() { docker compose -f infra/docker-compose.prod.yml "$@"; }
c stop api worker
c exec -T postgres psql -U keyif -d postgres -c 'DROP DATABASE keyif WITH (FORCE)' -c 'CREATE DATABASE keyif'
aws --endpoint-url "$S3_ENDPOINT" s3 cp s3://$BACKUP_S3_BUCKET/backups/<file> - | gunzip | \
  c exec -T postgres psql -U keyif -d keyif -v ON_ERROR_STOP=1 --single-transaction
c start api worker
```
Before `c start`, check that the restore filled the tables. A running API deletes private vendor files that have
had no row for 24 hours, so correct a wrong restore within that time or stop the API, see [vendor-documents-private.md](vendor-documents-private.md).

Test the restore on a scratch database before relying on it.

## Sizing note

Postgres ~1 GB, Valkey ~0.3, API ~0.5 (limited to 1 GB), worker ~0.5, Blender ~1.5 during a conversion (limited to
4 GB), Caddy negligible → 8 GB is comfortable; 4 GB is not (Tech Stack §2).
