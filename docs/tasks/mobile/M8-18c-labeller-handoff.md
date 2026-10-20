# M8-18c — Labeller handoff (for the teammate's Claude)

Written 2026-10-13 by the orchestrating Claude (M7 worktree). Read it fully before touching anything on `ai-server`.
It contains no tokens, passwords or keys. Review URLs carry a token (`?t=...`) that the owner or the orchestrator
hands out; never write one into a file.

Owner-orchestrator resumption after Codex: start with
[2026-10-17 handoff](M8-18c-codex-to-claude-handoff-20261017.md). This guide's
teammate-only restrictions are not a blanket restriction on the owner's
orchestrator. New M21–M60 preparation completed (40 records,2730 frames) in the
last successful server check. The server was unreachable during the 2026-10-17
handoff; reconnect and refresh before treating historical service state as live.

## 1. Who is who, and the goal

| Role | Who | Notes |
|---|---|---|
| Owner | Ulaş. Turkish speaker. Decides everything. | Asks to be told decisions in Turkish. Unlocks the encrypted container. |
| Orchestrator | The Claude Code session in `~/projects/keyif-mobile` (M7 worktree, branch `feature/mobile-m7`) | Owns `ml/detector-data` and `classes.json`. Starts and restarts review servers. Writes specs, runs Codex. |
| Teammate | Human with Unix user `utku` on `ai-server` (admin, key-only SSH, through a Tailscale share) | Labels videos M11–M20. |
| Teammate's Claude | You | Helps the teammate label and work. Follow sections 2 and 7. |

**Goal.** Train our own licence-clean object detector (YOLOX-S, Apache-2.0, random init) that recognises home objects
RoomPlan cannot (hob, range hood, chandelier, rug, spotlights, TV unit parts, and so on). Training data are consented
store and home videos that live only on `ai-server`, plus a commercial-OK public pool of 120,416 images already on disk.
Teacher models (Grounding DINO and OWLv2; Florence-2 was dropped on 2026-10-14 because it proposed too many wrong boxes) pre-label frames; a human corrects them. Teachers never ship. A box only one teacher proposed must score at least 0.4 (`singleton_min_score`), so frames carry about 8 candidate boxes instead of about 48.

- Decision 17 (2026-10-12): training videos stay on `ai-server`, never cloud, repo or Claude. Each home is train or
  test, never both. Stores are train only. Written consent, deletion on request, no people filmed.
- Decision 18: grey-licence teachers may pre-label, with every box carrying provenance (`teacher`,
  `teacher-corrected`, `owner`). If a legal review says no, models are retrained without teacher-originated boxes.
- Read: `docs/tasks/mobile/M8-00-plan.md` (decisions 17–21), `M8-18a-clean-detector-audit.md`, `M8-18a-results.md`,
  `M8-18b-training-box.md`, `M8-18c-labelling-pipeline.md`, `M8-18c-review-fixes.md`.

## 2. Hard privacy rules for agents (you included)

1. **Never open, print, copy, download, screenshot or upload pixels** from `~/renoda-veri` (videos, `frames/`,
   thumbnails). Agents see only counts, label JSON, logs and metrics.
2. **Never send frames to any cloud service or to Claude.** No image reading tools on those files.
3. **Never run `renoda-data forget`, delete files under `~/renoda-veri`, or edit its contents** without the owner's
   explicit say-so. `forget` writes a tombstone and is irreversible.
4. **Agents do not use `sudo`.** The teammate as a human has `sudo`, but you must not use it for data tasks.
5. **Only the owner unlocks the container** (`sudo renoda-veri-ac`; `sudo renoda-veri-kapat` locks it). Nobody records
   or types the passphrase for the owner. When the machine reboots the container is locked and the tools exit with
   code 3 until the owner unlocks it.
6. **Stores are train only.** Do not give a store a `test` or `calibration` role.
7. **People and personal items** (faces, documents, screens, addresses) are removed with the review page's
   **Drop frame** (reason `Person` or `Private item`, key `X`). It permanently deletes that frame. When unsure,
   label and ask the owner.
8. No frames or label contents in chat, tickets, commits or artifacts. Counts and class names are fine.

## 3. Server layout (`ai-server`, Ubuntu, RTX 4070 Ti 12 GB)

Reach it by Tailscale: `ssh utku@100.124.194.94`. The short name `ai-server` only resolves in the owner's tailnet; the
teammate can alias it in `~/.ssh/config` (`Host ai-server` / `HostName 100.124.194.94`).

| Path (all under `/home/ulas`) | What |
|---|---|
| `renoda/` | Code and tooling: `YOLOX/` (commit 6ddff48, used through `sys.path`), `models/` (teacher weights), `data/public/` (manifest + images), `tools/`, `spike-tools/`, `bench_yolox.py` |
| `renoda/detector-data/` | The `renoda-data` tool (uv project, Python 3.12). Binary: `renoda/detector-data/.venv/bin/renoda-data`. Sources in `src/renoda_data/` (`classes.json`, `review.html`, `review_server.py`, `pipeline.py`, `data.py`, `privacy.py`, `cli.py`) |
| `renoda-veri/` | The **encrypted** LUKS root (ext4, mode 700). Holds all consented data |
| `renoda-veri/inbox/` | Where videos and consent-reference files are placed before `ingest` |
| `renoda-veri/homes/<CODE>/` | One folder per video: `videos/`, `frames/`, `frames.json`, `prelabels.json`, `teacher-{dino,owl,florence}.json`, `labels.json` (+ `backups/`), `meta.json`, `.review.lock`, `.review-token` |
| `renoda-veri/ledger/forgotten.jsonl` | Tombstones for deleted codes (no content) |
| `renoda-veri/.tmp/` | Caches and logs: `review-<CODE>.log`, `batch*.log`. The review log's first line carries a URL with the token: treat it as a secret |
| `renoda-veri/.pipeline.lock` | The pipeline lock file (section 4) |
| `renoda-setup/` | Setup, hardening and account scripts (run by the owner with sudo) |

**Teammate access, updated 2026-10-15.** The owner explicitly authorized `utku`
to read the entire encrypted `/home/ulas/renoda-veri` root, including every M
folder and review token. Named-user ACLs grant directory read/traverse and file
read, with traverse-only access to `/home/ulas`; no file write permission or
group/ownership change. See `M8-18c-utku-read-access.md` for deployment evidence.

- The teammate labels through review pages and can obtain existing review tokens
  directly from each `homes/<CODE>/.review-token`, without sudo. Tokens still
  permit normal page editing; filesystem read-only is not an application role.
- Server-side steps (ingest, extract, prelabel, restarting a review server, status) are run by the owner or the
  orchestrator as user `ulas`. Ask for them.
- The teammate's `sudo` is for administering the machine (updates, accounts, network). It must not be used to read
  or copy data from `/home/ulas/renoda-veri`.

## 4. The pipeline

`init` → `ingest` → `extract` → `prelabel` → `review` → (later) export. All through `renoda-data`:

| Command | What it does |
|---|---|
| `init <CODE> --site <id> --kind home\|store --role train\|test\|calibration --consent-uses ... --consent-date ... [--consent-ref-file <root>/inbox/<name>.txt]` | Registers a code. The consent reference is read from a file inside `inbox` and stored in `meta.json`; it never appears on the command line |
| `ingest <CODE> <file in inbox>` | Moves a video into `homes/<CODE>/videos/` after a SHA-256 duplicate check. Refused once labels exist |
| `extract <CODE> [--keyframes N]` | Keyframes: 60 by default, 90 for long or multi-set videos |
| `prelabel <CODE> [--teachers dino,owl]` | Teacher boxes, fused into `prelabels.json` (numbers only) |
| `refuse <CODE> [--teachers dino,owl]` | Rebuilds `prelabels.json` from the teacher files already on disk (no GPU). Refused once `labels.json` exists |
| `review <CODE> --port N` | The labelling web server, bound to `127.0.0.1` only |
| `status [--json]` | Per-class counts and reviewed frames; origin shares |
| `forget <CODE> --confirm <CODE>` | Deletes a code and writes a tombstone. Owner decision only |
| `models fetch` | The only command that may use the network |

**Codes today.** `M01`–`M20`: Erkanlar showroom videos, one code per room video, store, `role=train`. `E01`: the
owner's own home, `role=train`. A code freezes once labelling starts (ingest and extract are refused), so every new
video gets its own new code. All 21 have 60 or 90 keyframes and teacher pre-labels (about 70,000 candidate boxes).
Test and calibration homes are not collected yet.

**New batch, 2026-10-16:** M21–M60 are 40 additional Erkanlar store/train clips.
All2730 selected frames were prelabelled by DINO+OWLv2 and review services were
verified ready in the last successful check. M47 has120 and M49 has180 keyframes;
the other38 have60 or90. See `M8-18c-new-store-batch-20261016.md`. No new human
assignment was made for these codes.

Pre-labels were made with the class list of the moment: M01–M12 and E01 have no teacher suggestions for the newer
classes (`decoration`, `tv_upper_module`, `skirting_board`, `surface_spotlight`, `track_light`, `security_camera`,
`cushion`, `room_divider`), so draw those boxes by hand there; later codes have some suggestions.

**Locks.**
- One **pipeline lock** (`.pipeline.lock`, `flock`, non-blocking). `init`, `ingest`, `extract`, `prelabel` and
  `forget` hold it for the whole run. `status` does not take it.
- `review` takes the pipeline lock **only while starting** (to write the per-home `.review.lock` holding its PID),
  then releases it and serves. So a running review server does not block anything; starting a review server fails
  with `PipelineBusy` while extract/prelabel runs, and the reverse.
- `PipelineBusy` is just "wait and retry". `ReviewLocked` means a live review server already holds that home.
- A review server stopped with SIGHUP/SIGTERM (for example `tmux kill-session`) removes its token and lock. A stale
  lock with a dead PID is cleared automatically on the next start.
- Never run two review servers on the same code, and never edit `labels.json` by hand while one is running.

## 5. The review page

Every review server serves the page built from `review.html` (class search and
rename included). The committed build has 61 classes (server rollout is a separate owner operation); the original Auto ID UI is retained. Old
server counts/start times from the initial rollout are historical.

**Current training flow (2026-10-15).** Auto ID is enabled by default. The object list can start empty. Select a
box, confirm its class and Main set/Background (`B`), then Accept (`A`); missing IDs are assigned automatically.
Existing IDs and human edits are preserved. Complete each frame, then Finish all review. Test homes require
consistent physical-object IDs: disable Auto ID and use the manual workflow below. The owner requested the
original Auto ID UI only: no added action messages, automatic scrolling, or changed save flow. Keep a tab open
if saving fails and check the existing status message at the top.

**Manual-ID flow (Auto ID disabled).** 1) Skim all keyframes with `N` without labelling. 2) In the object list at the top add one **object ID**
per physical product (`ID`, `Class`, *Add object*). 3) *Save object list and start labelling*. 4) For each frame:
delete wrong teacher boxes, select a box, check its class, choose its **Object ID**, press `A` (Accept); draw missing
boxes with `D`; fix coordinates in the side panel. 5) *Frame fully labelled*. 6) *Finish all review* at the end.

- **Object IDs:** `product_class_no`, for example `nora_sofa_1`. Letters first; letters, digits, `_`, `-`; up to 80
  characters. The same physical product keeps the same ID in every frame; a different colour or size is a different
  product. A box cannot be accepted without an ID unless it is ignored. IDs exist to count distinct instances.
- **Rename / Delete** (next to each object): Rename updates every box that uses the ID and keeps frames "fully
  labelled". Delete only works for unused IDs.
- **Search box** above both class selects: type English or Turkish (`kanepe`, `yastik`, `paravan`, `ray`); case and
  Turkish letters are ignored; Enter picks the first match. Typing `heater` matches both
  `heater` and `water_heater`; check the selected class before accepting.
- **Ignore:** `I` ignores a box (reflections in mirrors, cut-off or doubtful things). `R` draws an **ignore region**
  (crowded small clutter, far background). Ignored areas are excluded from training instead of counting as empty.
- **Drop frame:** `X`, with a reason; asks for confirmation and deletes the frame permanently.
- **Shortcuts:** `N`/`P` next/previous, `D` draw, `A` accept, `I` ignore, `R` ignore region, `X` drop frame,
  `Ctrl+S` save. They do not fire while typing in a field.
- **"Frame fully labelled"** asserts that every instance of every class in the frame is labelled or covered by an
  ignore region. A clear object left unlabelled is learned as "not an object" and hurts the model. If you will not
  label something, cover it with an ignore region.
- **Saving:** every change autosaves to `labels.json` with a timestamped copy in `backups/`. **Provenance is
  computed on the server**: the page cannot set or change `origin`/`provenance`. The page shows "Save failed" and
  keeps edits in the tab if the connection drops; keep the tab open and press *Save now* after reconnecting.
- Tokens: every review server start creates a new token, so every URL stops working after a restart. Old tabs with
  unsaved edits cannot save after a restart.

**Classes (61, committed source; deploy separately).** refrigerator, oven, hob, range_hood, dishwasher, microwave, washing_machine, dryer,
air_conditioner, chandelier, pendant_light, spotlight, floor_lamp, table_lamp, painting_frame, mirror, curtain, rug,
potted_plant, tv_unit, television, glass_door, radiator, water_dispenser, sofa, armchair, chair, table, bed,
wardrobe, shelf, cabinet, kitchen_units, toilet, sink, bathtub, shower, combi_boiler, water_heater, ceiling_fan,
decoration, tv_upper_module, skirting_board, surface_spotlight, track_light, security_camera, cushion, room_divider, trash_can, box, vacuum_cleaner, fan, air_cooler, stool, led_panel, robot_vacuum,
small_appliance, smoke_detector, freezer, heater, coat_rack.

**Labelling guide (artifact, owner-private; Turkish):** https://claude.ai/artifact/3hUie7jgiwFWSVGxyvHshz. It has
the Turkish name of every class and a search box. Its rules, in short:

- `tv_unit` = floor-standing lower body; `tv_upper_module` = wall-hung cabinet, shelf or panel above or around the
  TV; `shelf` = free-standing shelf or bookcase; if upper and lower are one piece label all of it `tv_unit`.
- `decoration` = vase, figurine, candle holder, decorative bowl or tray, artificial flowers, clock, throw. Box the
  prominent ones; cover small clutter with an ignore region. `cushion` is separate (each decorative cushion on a
  sofa, chair or bed gets its own box).
- `skirting_board` = the continuous visible run along one wall as one thin long box, one ID per wall; only the
  visible part.
- Spots: `spotlight` = recessed ring or glass in the ceiling; `surface_spotlight` = single body protruding from
  the ceiling; `track_light` = adjustable head on a rail (one box per head, not the rail). If unsure use
  `spotlight` and report it.
- `security_camera` = ceiling or wall CCTV (dome or box); photo cameras are not this class.
- `room_divider` = standing partition panel, metal mesh divider or screen; glass walls or glass doors are
  `glass_door`.
- Mirror: label the mirror, ignore reflections. `glass_door`: the whole door.
- **Background showroom items** behind the room: label them if clearly recognisable and about a tenth of the frame
  height or larger (ID such as `arka_sofa_1`); otherwise draw one ignore region over the background. Never leave a
  clear object unlabelled.
- **There is no column class.** Columns come from RoomPlan geometry (M8-10) and manual marking (M8-19). Do not
  label or ignore columns.
- `fan` = standing or desk fan; ceiling fans remain `ceiling_fan`.
- `small_appliance` = countertop kitchen appliance (blender, toaster, kettle, coffee machine);
  excludes microwave, oven, hob, fridge, vacuum cleaner and robot vacuum.
- `robot_vacuum` includes its charging dock in one box.
- `stool` = backless seating, including bar stools.
- `freezer` = standalone chest or upright freezer only; a fridge-freezer is one `refrigerator` box.
- `heater` = portable electric, fan or oil-filled heater only; `radiator`, `combi_boiler` and
  `water_heater` remain separate classes.
- `coat_rack` = free-standing or wall-mounted coat/clothes rack; `wardrobe` remains separate.

| New key | Turkish UI name |
|---|---|
| trash_can | çöp kovası |
| box | kutu |
| vacuum_cleaner | elektrikli süpürge |
| fan | vantilatör |
| air_cooler | hava soğutucusu |
| stool | tabure |
| led_panel | led panel |
| robot_vacuum | robot süpürge |
| small_appliance | küçük ev aleti |
| smoke_detector | yangın alarmı |
| freezer | dondurucu |
| heater | ısıtıcı |
| coat_rack | askılık |

The latest three additions have no teacher suggestions in existing records. Do not
re-label or re-prelabel old frames for this addition. The era-4 snapshot freezes reviewed
frames at their era-3 scope (40, 48 or 58 classes) and preserves every frame already
frozen below 58, even if currently unreviewed. Other frames cover all 61 classes. Editing,
unreviewing or re-reviewing a frozen frame does not expand its recorded scope.

For the owner-managed rollout: save and close pages, stop every review service, install
the package with era-4 `served_from=None`, take the era-4 snapshot for every home with
`--config configs/full.yaml`, restart, verify every port serves 61 classes, then record
and install the verified `served_from` timestamp. Check launchers/services do not set
`RENODA_CLASSES_CONFIG`. Tokens change; exports remain blocked until the timestamp is
recorded. This document does not claim that the server rollout has happened.

## 6. Who labels what, and how to connect

| Who | Codes | Ports on `ai-server` (loopback) |
|---|---|---|
| Owner | M01, M02, E01, M09, M10 (and M03–M08 later) | M01 8765, M02 8766, E01 8767, M09 8768, M10 8769 |
| **Teammate** | **M11–M20** | M11 8770, M12 8771, M13 8772, M14 8773, M15 8774, M16 8775, M17 8776, M18 8777, M19 8778, M20 8779 |
| Kağan (assigned 2026-10-18) | M21–M30 | 8780–8789, port = 8780 + (M number −21); sessions `batch-20261016-<CODE>` |
| Dilara (assigned 2026-10-18) | M31–M40 | 8790–8799, same formula and sessions |
| Arda (assigned 2026-10-18) | M41–M50 | 8800–8809, same formula and sessions |
| Not assigned yet | M51–M60 | 8810–8819, same formula and sessions |

**Never two people on the same code.** Review servers run as user `ulas`; the owner or orchestrator manages them.
On 2026-10-15, M01, M02, M09, M10 and M11–M20 were moved to the original Auto ID UI in tmux sessions
`restored-<CODE>`, with logs at `~/renoda-veri/.tmp/review-<CODE>-updated.log`. The additional action-feedback,
automatic-scrolling and save-flow changes were rolled back at the owner's request. E01 remains in its
existing Auto ID service. M03–M08 are not running; future starts read the updated UI. Links for restarted
services changed: obtain the current link from the orchestrator, never put real tokens in documents.
The public launcher `~/renoda/tools/review-preserve-backups.py` preserves all historical backups for these
services through a process-local retention override; no existing backups were pruned. Deployment verification
records and label baselines stay encrypted at `~/renoda-veri/.tmp/review-ui-20261015/<CODE>/` and
`~/renoda-veri/.tmp/review-ui-rollback-20261015/<CODE>/`.

Tunnel from the teammate's laptop (Tailscale share accepted; their SSH key; add `-i` if needed):

```sh
ssh -N \
  -L 8770:127.0.0.1:8770 -L 8771:127.0.0.1:8771 -L 8772:127.0.0.1:8772 -L 8773:127.0.0.1:8773 \
  -L 8774:127.0.0.1:8774 -L 8775:127.0.0.1:8775 -L 8776:127.0.0.1:8776 -L 8777:127.0.0.1:8777 \
  -L 8778:127.0.0.1:8778 -L 8779:127.0.0.1:8779 utku@100.124.194.94
```

Then open `http://127.0.0.1:87xx/?t=<token>`, using the URL the owner or orchestrator gives. The tunnel must stay
open while labelling. A review server can be reached from the same machine only through this tunnel; there is no
public exposure.

## 7. How the teammate's Claude should work

- **Same loop as the rest of the project:** write a short spec, get a review, implement, verify; surface decisions to
  the human instead of choosing silently. Use the teammate's language, and keep answers short.
- **Do not change `ml/detector-data` code or `classes.json` on the server by yourself.** All review pages must
  restart together after such a change and every token changes. Send proposed changes (new classes, page tweaks) to
  the owner, who passes them to the orchestrator.
- **Ask before** anything that restarts a service, kills a tmux session, takes the pipeline lock, or touches
  `~/renoda-veri`. Read-only commands on non-private paths are fine (`tmux ls`, `ps`, `nvidia-smi`, `df`).
- **Never hand-edit `labels.json`** (or anything in `homes/<CODE>/`) while a review server runs. Never delete
  `backups/`.
- Help the teammate with the page and the class rules, with tunnel problems, and with time tracking.
- **Report numbers, not frames:** time per frame, number of frames done per code, and class confusions (for example
  "armchair vs sofa unclear in M14"), never screenshots or frame content.
- Keep the owner's consent scope in mind: this data is for training the company's detector only.

## 8. What is next

- **M8-18c Part 2** (not built yet): `export`/`export-test` into a YOLOX/COCO set with ignore masks and
  exhaustive-class metadata; the licence-tracked public pool selection (Open Images CC BY 2.0, LVIS/COCO licence
  ids 4/5/7), `ATTRIBUTION.csv`, Flickr union-find grouping, held-out test export.
- **M8-18d:** training on the RTX 4070 Ti (12 GB) with a YOLOX ignore-mask loss patch, a stop cap on GPU hours; the
  working estimate is 15–26 h for 150 epochs on 40,000 images and 30–52 h for 300 epochs, to be measured on the first
  real run.
- **Test homes** (held-out, at least 20 physical instances per class across at least 3 homes) are **still to be
  collected**; stores cannot serve as test data.
- Do not promise dates. The owner decides priorities.
