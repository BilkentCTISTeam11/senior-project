# Keep the same Postgres base and PostGIS versions as postgres.Dockerfile.
# PGDG's active repository retires old package builds. CI uses its signed archive for these pins.
FROM pgvector/pgvector:pg16@sha256:0dd3149a06e4579a0d70d8fef9945636cd514005e7237deb27f9b67886f8dc4f

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates; \
    printf '%s\n' 'deb [signed-by=/usr/local/share/keyrings/postgres.gpg.asc] https://apt-archive.postgresql.org/pub/repos/apt bookworm-pgdg-archive main' \
      > /etc/apt/sources.list.d/pgdg-archive.list; \
    printf '%s\n' 'Package: *' 'Pin: release n=bookworm-pgdg-archive' 'Pin-Priority: 100' \
      > /etc/apt/preferences.d/pgdg-archive; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      postgresql-16-postgis-3=3.7.0+dfsg-1.pgdg12+1 \
      postgresql-16-postgis-3-scripts=3.7.0+dfsg-1.pgdg12+1; \
    rm -rf /var/lib/apt/lists/*
