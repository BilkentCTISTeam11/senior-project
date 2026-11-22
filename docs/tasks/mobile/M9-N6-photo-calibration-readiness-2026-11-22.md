# M9 N6: PHOTO pass and calibration readiness (local demo, 2026-11-22)

Plan: `M9-NEXT-plan-2026-11-21.md` N6. Spec: `M9-4-P1d-calibration-spec.md`. Demo DB `keyif_m9` read with SELECT only;
the only writes were the demo API `.env` (below) and service restarts.

## 1. State found

| item | state |
|---|---|
| Catalogue vectors (`product_image_vectors`, siglip2-base rev 75de2d55) | 17,760 of 18,049 images. The 289 without a vector belong to 200 products, almost all surface finishes (paint 62, parquet 21, tile 18, stone 14, wallpaper 11, …), which photo matching does not use; 3 sofa, 3 curtain, 3 door, 3 window, 2 bookcase products are the only object products missing. |
| Crops (`room_object_crops`) | 122 crops in 17 rooms |
| Matcher runs | PHOTO READY 3 (Salon 1, salon 2, ulas oda 1), SIZE READY 49; all p1b.6 |
| Matcher service | was running code from 2026-11-16; restarted 2026-11-21 (p1b.6, crops on, ONNX embedder on, size AUTO `fits`) |
| Calibration labels / threshold configs | 0 / 0 |
| Calibration page | was off in the demo (`ROOM_MATCH_CALIBRATION_*` unset). Now on for the owner only (§3). |

## 2. Labelling population (AUTO gate: rank 1, basis photo, appearance scored, fits, not approximate, CHOOSE/AUTO)

| family | Salon 1 | salon 2 | ulas oda 1 | total |
|---|---|---|---|---|
| seating | 8 | 9 | 1 | 18 |
| tables | 4 | 4 | 0 | 8 |
| storage | 1 | 0 | 1 | 2 |

- Calibration needs `MIN_N` = 5 per family plus leave-one-out, so only **seating** and **tables** can be calibrated from
  today's data. The plan's 6–8 families × ≥ 6 objects needs new PHOTO scans with crops: bedroom (beds, storage),
  kitchen (appliances), a second salon or a study (lighting, decor, electronics). These are the owner's validation scans
  (owner list item 4).
- Salon 1 and salon 2 are two scans of the same room, so the 18 seating samples are about 9 physical objects. That is
  enough for the gate's arithmetic but the threshold will be optimistic; a second room before "Onayla" is better.
- Estimated session: about 30 objects with candidates (population plus the other PHOTO entries), 10–15 minutes.

## 3. Demo config change

`renoda-demo5/apps/api/.env` (backup `~/m9-backups/api.env.pre-calibration`, chmod 600):
`ROOM_MATCH_CALIBRATION_ENABLED=true`, `ROOM_MATCH_CALIBRATION_ADMIN_IDS` = the demo admin account,
`ROOM_MATCH_CALIBRATION_USER_IDS` = the M9 test account. Other admins get 404; signed-out requests 401 (checked).
API restarted with `~/m9-backups/api-run.sh`; matcher `~/m9-backups/matcher-run.sh`; web `~/m9-backups/web-run.sh`.
Page: `http://ulass-macbook-pro.local:5573/admin/match-calibration`, signed in as the demo admin.

## 4. Next

1. Owner: optional short labelling session now (seating, tables); full session after the validation scans.
2. After "Onayla" for a family, PHOTO AUTO turns on for that family on the test account only (approved table with
   `sourceUserIds`); size AUTO `fits` stays for the rest.
3. Not needed now: the 289-image backfill (surfaces). If wanted, it is a demo DB write with the owner's command
   (`vectors-cli run --embedder siglip2-onnx --yes --expect-database keyif_m9`, a role that can read the catalogue
   source tables; the matcher role cannot).
