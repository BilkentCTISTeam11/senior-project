# Postgres 16 + pgvector (base image, multi-arch) + PostGIS from the PGDG apt repo.
# Both extensions live on the single instance the SRS allows (CON-10).
# (postgis/postgis is amd64-only, hence the inverted layering.)
#
# Pinned (ClickUp z8tj1htge7): `infra/deploy.sh` runs `compose build`, and with a floating base tag and an unpinned apt
# install a rebuild pulled a newer base and PostGIS and recreated the live postgres container (CV2-05f3 G-D1, 2026-11-01).
# The base digest and package versions below are what the live image was built from on 2026-11-01. To upgrade, change
# them on purpose in a PR (a build fails loudly if PGDG drops the pinned version), then run
# `ALTER EXTENSION postgis UPDATE` deliberately.
FROM pgvector/pgvector:pg16@sha256:0dd3149a06e4579a0d70d8fef9945636cd514005e7237deb27f9b67886f8dc4f

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      postgresql-16-postgis-3=3.7.0+dfsg-1.pgdg12+1 \
      postgresql-16-postgis-3-scripts=3.7.0+dfsg-1.pgdg12+1; \
    rm -rf /var/lib/apt/lists/*
