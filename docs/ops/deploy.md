# Deployment (single VPS, Docker Compose)

Target: one Hetzner Cloud VPS (≥ 8 GB RAM because the Blender container needs ~1.5 GB per
conversion), Ubuntu 24.04, Docker Engine + Compose v2. Everything else is external SaaS:
Cloudflare R2 (assets + backups), Resend (mail), MapTiler (map tiles + geocoding).

## One-time VPS setup

```bash
# as root
apt-get update && apt-get install -y docker.io docker-compose-v2 ufw
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw enable
useradd -m -G docker deploy && mkdir -p /opt/keyif && chown deploy:deploy /opt/keyif
# add the CI deploy public key to /home/deploy/.ssh/authorized_keys
```

Create `/opt/keyif/.env.production` from `.env.example` with production values:

- `DATABASE_URL=postgresql://keyif:<POSTGRES_PASSWORD>@postgres:5432/keyif?schema=public`
- `REDIS_URL=redis://valkey:6379`
- `S3_*` → R2 bucket (S3 API endpoint of the account, `S3_FORCE_PATH_STYLE=true`), `ASSET_PUBLIC_URL` → the bucket's public/custom domain
- `MAIL_PROVIDER=resend`, `RESEND_API_KEY`, `MAIL_FROM` on a verified domain
- `MAPTILER_API_KEY`, `WEB_PUBLIC_URL=https://<domain>`, `API_PUBLIC_URL=https://<domain>`, `CORS_ORIGINS=https://<domain>`
- fresh 32+ char `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`, `ADMIN_EMAIL` / `ADMIN_PASSWORD`
- `RATE_LIMIT_ENABLED=true`
- plus compose-level: `DOMAIN=<domain>`, `POSTGRES_PASSWORD=<same as in DATABASE_URL>`

Point the domain's A/AAAA records at the VPS; Caddy obtains the TLS certificate on first start.

## GitHub configuration

Environment `production` with secrets `VPS_HOST`, `VPS_USER` (`deploy`), `VPS_SSH_KEY`
(private key), and repository secret `VITE_MAPTILER_KEY`. Images are published to GHCR under
the repository (packages: `api`, `web`, `postgres`, `blender`).

## Release

```bash
git tag v0.1.0 && git push origin v0.1.0
```

The `Deploy` workflow builds and pushes the images, copies the compose file, runs
`prisma migrate deploy` (the `migrate` service) and restarts the stack. First deploy only:
`docker compose … run --rm api node /app/api/dist/../prisma/seed.js` is not shipped — seed
production data with `pnpm seed` from a dev machine pointed at the production `DATABASE_URL`,
or create the admin/plans by hand.

## Backups and restore (NFR-REL-05)

The `backup` service writes `backups/keyif-YYYYMMDD-HHMM.sql.gz` to the bucket daily.
Restore:

```bash
aws --endpoint-url "$S3_ENDPOINT" s3 cp s3://$S3_BUCKET/backups/<file> - | gunzip | \
  docker compose -f infra/docker-compose.prod.yml exec -T postgres psql -U keyif -d keyif
```

Test the restore on a scratch database before relying on it.

## Sizing note

Postgres ~1 GB, Valkey ~0.3, API ~0.5, worker ~0.5, Blender ~1.5 during a conversion, Caddy
negligible → 8 GB is comfortable; 4 GB is not (Tech Stack §2).
