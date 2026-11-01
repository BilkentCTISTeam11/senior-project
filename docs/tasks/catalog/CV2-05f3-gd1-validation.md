# CV2-05f3 G-D1 validation: bulk importer image on live

Evidence for gate G-D1 of `CV2-05f3-gd1-deploy-plan.md`. Run on 2026-11-01 in the owner's SSH pane on the ai-server, deployment checkout
`/srv/renoda/app`, evidence directory `~/cv2-05f3-gd1-20261101T101951Z/` (0700). Helper scripts: `cv2-05f3-gd1-helpers/gd1-pre.sh.txt` (rev 3,
sha256 `645e0200…9d5f`) and `gd1-post.sh.txt` (rev 3 ran, sha256 `abe18326…6979`; rev 4 in this PR, sha256 `85000b09…5874`, fixes the m.renoda.app expectation, section 3).

**Result: G-D1 done.** Live runs `8323225227c2` (main after PR #48). No migration, no data change, importer `self-check` and `smoke` as expected.
The owner's phone check passed (catalogue, product page, editor). One finding: postgres and backup were recreated (section 4, ClickUp z8tj1htge7).

## 1. Before the deploy (`gd1-pre.sh`, verdict GO)

| check | result |
|---|---|
| `origin/main` | `8323225227c2` |
| checkout HEAD at start | `3aee643d859f`, clean |
| running api / worker revision | `3aee643d859f` / `3aee643d859f` |
| web image | `renoda/web:3aee643d859f` |
| live precheck | `precheck=ok` (NOTICE: 0 ACTIVE surface products outside yuzey-malzemeleri) |
| migration fingerprint | `46:2026-10-30 18:53:47.173916+00` |
| counts | `products=267 products_live=267 batches=1 families=0 placement_rules=93` |
| database size | 25,213,975 bytes; disk 78 GB free |
| active jobs | asset-pipeline 0, room-capture 0 |
| newest daily backup | `backups/keyif-20261031-1223.sql.gz` (2026-10-31 12:23 UTC) |

Container baseline (`ps-before.txt`):

```
keyif-prod-api-1 507861e77f62 renoda/api:3aee643d859f
keyif-prod-backup-1 20f34845dca3 sha256:1cd4b4c98f30…
keyif-prod-cloudflared-1 5dbd8cd2dff5 cloudflare/cloudflared:2026.9.3
keyif-prod-postgres-1 d2c8af5e84dd sha256:63857b8c929074c7e4672f17d3003344de084f88168198efba7eb2a37d479230
keyif-prod-valkey-1 95883d79c7b7 valkey/valkey:8-alpine
keyif-prod-web-1 8effbcebba02 renoda/web:3aee643d859f
keyif-prod-worker-1 d300686d9cb0 renoda/api:3aee643d859f
```

Pre-deploy dump: `/home/ulas/backups/pre-deploy-20261101T101951Z.dump`, 586,150 bytes, sha256
`572141bf86ab0fcc28df12a1f7f8ba6f45401d6e9c7576e611f19da4930fc46c`, 64 TABLE DATA entries.

Restore rehearsal into `keyif_restore_rehearsal`: `products keyif=267 scratch=267`, extensions `pg_trgm plpgsql postgis unaccent vector`.

`migrate deploy` rehearsal (no-migration variant): image `renoda/api:8323225227c2` built; prisma reported
`Datasource "db": PostgreSQL database "keyif_restore_rehearsal"`, `46 migrations found`, `No pending migrations to apply.`; scratch fingerprint before
and after `46:2026-10-30 18:53:47.173916+00`; scratch precheck ok; live fingerprint unchanged (`pre.txt`: `scratch_fp_before`/`scratch_fp_after`, `PRE_OK live_fp=46:…`). Verdict line printed by the script in the pane: `G-D1 GO/NO-GO: GO.`

Cleanup: scratch database dropped, checkout restored to `3aee643d859f`.

## 2. Deploy

Right before (re-checked by hand in the pane, output not kept in a file): long transactions 0, active jobs 0 / 0, checkout HEAD `3aee643d859f`, clean. `infra/deploy.sh origin/main` printed
`deployed origin/main (8323225227c2)`, exit 0 (`deploy.txt`); migrate exited, api reported healthy, web started.

## 3. After the deploy

`gd1-post.sh` rev 3 stopped at its HTTP check with `FAIL: https://m.renoda.app/ answered 200 (302 expected, Cloudflare Access)`. That expectation
was wrong: only `renoda.app` and the API sit behind Cloudflare Access (the 05f3a baseline records 302 for those two); `m.renoda.app` serves 200. The
remaining checks were then run by hand, read only, in the same pane. Files are kept only for the self-check and smoke outputs (`post-manual/`); the other rows were read from the terminal:

| check | result |
|---|---|
| api / worker image revision | `8323225227c2` / `8323225227c2` |
| web image | `renoda/web:8323225227c2` |
| api health | `healthy`; in-container `/api/v1/health` 200 |
| `https://renoda.app/` / `https://m.renoda.app/` | 302 / 200 |
| migrate | `Exited (0)` |
| valkey, cloudflared container ids | unchanged |
| postgres, backup | **recreated** (section 4) |
| live precheck | `BEGIN DO DO ROLLBACK`, ok |
| unfinished migration rows | 0 |
| migration fingerprint | `46:2026-10-30 18:53:47.173916+00` (equal) |
| counts | `products=267 products_live=267 batches=1 families=0 placement_rules=93` (equal) |
| `infra/catalog-import.sh self-check` | exactly the expected line of the plan (gitSha `8323225227c2`, records 267, objects 1068, bytes 711783057, `uploadPlanSha256` `8381f047…`, the six seed pins); file sha256 `9145018b…` |
| `infra/catalog-import.sh smoke` | `"ok":true`, all 13 checks true, no false |
| owner phone check | catalogue, product page and editor open |

Importer image: `renoda/api:8323225227c2` id `sha256:9473a40c351b…`, revision `8323225227c2`.

Rev 4 of `gd1-post.sh` (this PR) expects 302 for `renoda.app` and 200 for `m.renoda.app`; plan 3.6.1 is corrected the same way.

## 4. Finding: postgres and backup recreated

`deploy.sh` runs `compose build`, which also rebuilt `infra/postgres.Dockerfile`. It installs PostGIS from apt without a version pin, so a newer
package produced a new image (`sha256:46f2661e…`, before `63857b8c…`) and compose recreated postgres and backup. The database was briefly down during the deploy (users were already affected by the api/web restart).

- Data is intact: the volume persisted; fingerprint, counts, precheck and self-check above are equal; PostgreSQL 16.15 ready.
- PostGIS shared library is now 3.7.0, the installed extension is 3.6.4. No error seen; no geometry code path changed.
- ClickUp: [Infra: pin the postgres image](https://app.clickup.com/t/z8tj1htge7) — pin the image (or skip rebuilding it in `deploy.sh`) and decide on
  `ALTER EXTENSION postgis UPDATE`. Both need a separate owner decision. Until then every `deploy.sh` can recreate postgres again; the later gates
  (G-A1 to G-A2: no deploy) are not affected.

## 5. 05f3a section 7.0 check on r4

Done before the gate, locally on the Mac, on `origin/main` 8323225 (no live access; output in the session, not in the server evidence directory): `node apps/api/test/run-mount-widening-bulk.cjs anchors-check final-manifest-v1.jsonl
packages/catalog-manifest/data/selection-r4-bulk.json`, input `6a3f7b82…8958`: **4,306 checked, 0 outside**. Widened mounts used: klima FLOOR 8,
dolap WALL 2, vantilator SURFACE 3, vazo-obje WALL 3. This closes the open item of `CV2-05f3a-validation.md`.

## 6. Next

Each with its own owner go: server export/verify/stage, G-P plan, G-R1 upload, G-B1 rehearsal (read-only R2 token to be confirmed), G-A1 canary,
G-A2. No `deploy.sh` and no api/worker restart from G-A1 until G-A2 ends.
