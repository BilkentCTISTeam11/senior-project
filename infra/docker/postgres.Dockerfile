# Postgres 16 + pgvector (base image, multi-arch) + PostGIS from the PGDG apt repo.
# Both extensions live on the single instance the SRS allows (CON-10).
# (postgis/postgis is amd64-only, hence the inverted layering.)
FROM pgvector/pgvector:pg16

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends postgresql-16-postgis-3 postgresql-16-postgis-3-scripts; \
    rm -rf /var/lib/apt/lists/*
