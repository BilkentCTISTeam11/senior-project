# AI-28 D1 — rearrange intent trace (HEAD 231ed362)

Scope: static diagnosis; no model calls or new benchmark run. Paths are repository-relative.
The owner-rated a-owner is a benchmark fixture, not evidence that its scripted relations were a live response (apps/api/test/placement-bench/runner.ts:102).

1. Entry: AI panel starts rearrange with no note (apps/web/src/editor/ai-panel/AiPanel.tsx:105-107).
   useChatPlacement maps optional chat note to editable brief, otherwise Turkish default “Yeni ürün eklemeden mevcut eşyalarımın yerleşimini düzenle.”; sets PLACE_ONLY, no pins, moveConsent (apps/web/src/editor/useChatPlacement.tsx:82-87; apps/web/src/i18n/locales/tr.json:6089).
   AiForm permits editing the brief (apps/web/src/editor/sheets/AiForm.tsx:144); ai.api normalizes and sends it plus allowMoveManual (apps/web/src/editor/ai/ai.api.ts:109-114).
   Chat tool accepts optional 200-char note and returns a pending card (apps/api/src/ai/chat/design-tools.ts:18,121-124); no guarantee model extracts intent into that note.
   DTO accepts brief (apps/api/src/ai/propose/propose.dto.ts:21,29); service normalizes and forwards it (apps/api/src/ai/propose/propose.service.ts:67,97,144).
2. Contrary to the premise, a changed brief CAN reach and change A5: PLACE_ONLY skips structured A1 (apps/api/src/ai/propose/pipeline.ts:470-483), but A5 receives input.brief (pipeline.ts:1184-1202).
   Prompt has task, style (empty here), room, zones, fixed, items, optional part, plus untrusted brief (apps/api/src/ai/propose/stages/relations.ts:284-295); room plan has walls, openings and opposite-wall geometry (room-summary.ts:153-184).
   There is no structured intent enum or deterministic downstream intent contract. Same intent may produce different relations; identical relations yield no intent-driven difference in deterministic solve.
3. Moved A5 rows contain alias, slot, category, primary anchor, allowed anchors, rounded sizeM; no product name, semantic role, old pose, or locked flag (pipeline.ts:1065-1071,1168-1170; stages/relations.ts:272-275). Fixed items use a separate row; in zero-pin movable rearrange moved items are excluded from fixed (pipeline.ts:654).
   Slug/anchor taxonomy maps seating and focal (packages/scene-engine/src/layout/kinds.ts:13-14,46-48,88-100); engine group roles coffee, armchair, focal, side, rug, pendant, seat, nightstand (groups.ts:11-13,68-91), not LLM row fields.
4. Relations/edges first, then kind-based assignment, largest compatible anchor and deterministic ties build groups (groups.ts:102-106,148-163,180-196,201-256). Defaults are local pair rules seat/front/ring/focal/flank, not an exhaustive U/L/opposed seating-layout search (effective.ts:13-17,105-114,215-244).
   The trusted A5 instruction explicitly says all seating and TV always face each other, including armchairs (apps/api/src/ai/propose/stages/relations.ts:259), conflicting with conversation-first. It is a prompt instruction, not a guarantee of actual facing.
   livingPair changes a linked seat/TV's relations to improve viewing (livingPair.ts:145-168); pipeline marks every moved request locked (pipeline.ts:1238-1254), restricting this correction for rearrange.
5. Solver generates and ranks many per-item/transaction poses greedily by lexicographic scores (solve.ts:1586-1666,1684-1807; scoring.ts:344-359,484-508). It does not enumerate a general set of complete room layouts.
   Multiple complete solves can occur: preference/no-loss/reseat (solve.ts:318,570), coffeeFront plain versus variant (coffeeFront.ts:96-136), plus retarget/repair (pipeline.ts:1238-1310). Coffee winner uses its own keep predicate, not global intent-quality ranking.
   Capture observer records kept solve input, stage answers and final scene (apps/api/src/ai/propose/layout-capture-observer.ts:11-14,28-29,40-49); losing complete scenes and numerical selection reasons are not generally captured. Instrument each solver/retarget/coffeeFront attempt and keep decision, with score components and rejection reason.
6. Production: livingPair via seat-retarget (apps/api/src/ai/propose/seat-retarget.ts:2,45-82), coffeeFront via engine wrapper (coffeeFront.ts:130-136), groupCohesion for retarget acceptance (seat-retarget.ts:81-82), validateScene and hard 0.6 m walkway in solve (solve.ts:1046-1055,1117-1120); 0.8 m comfort is a soft candidate score (solve.ts:1419-1420; scoring.ts:344-349).
   layoutQuality is eval measurement, not production ranking (apps/api/test/live/eval/run-cell.ts:1,312). Its existence does not establish that all listed quality dimensions are optimized.
7. Same item set: brief can alter A5 relations; categories/anchors determine roles in kinds/groups, and relations can alter edges and effective pairs; changed relations affect generated poses and score. No code maps intent directly to roles, archetype generation, or a whole-layout intent-specific rank.
   Compare actual seat-to-TV distance and angular error, seat-to-seat angles, each seat's table edge access, rug coverage, and minimum doorway/path width. TV-first should improve appropriate viewing; conversation-first should improve mutual facing/access while keeping paths safe. Current path does not assert those trade-offs as a mode-specific outcome.

Capture catalogue: /Users/utkukaya/renoda-captures/layout/proposal-<hash>/; matching flat layout-...-<hash>.json files are kept solver inputs, not extra runs.
- Rearrange PLACE_ONLY/movable/zero pins: f751f5dec45ae84d, 3ee197116a72230d, fd4c3e44b49a3d6a, 22e9f275798f4236; each has stage-0001-relations.json and stage-0002-notes.json.
- From scratch FULL_ROOM: 4fee859b86754225 (brief, selection, relations, notes); a8fadad6206b49b4 (brief, selection, two relations attempts, notes).
- All six folders have stage JSON under data.json, i.e. captured model stage output with capture redaction, not request prompts or unredacted prose (layout-capture-observer.ts:69-76). Check individual stages for errors before treating an attempt as accepted.

Live symptoms: these were FULL_ROOM on an empty 10.4×8.2 m room, not rearrange and not the same inventory; cannot establish a controlled intent comparison (out/placement-live/live-20261111-check/report.md).
- TV run poses show sofa (2.6,4.1) and TV unit (10.1995,4.1): centre distance 7.60 m; sofa rotation 0 versus TV -π/2. Plan footprint overlap is plausible but needs category-aware geometric validation: rug/TV-on-unit overlaps can be intentional (a-tv/poses.json, a-tv/top-down.png).
- Conversation run seats are at x=0.564 and 9.907, table x=5.2,z=3.278; centre distances ~4.71 and 4.78 m. Shoe cabinet at (2.6,8.034); screenshot shows it on the opposite wall from the door (b-chat/poses.json, b-chat/top-down.png). Centre distance is not usable edge clearance.
- HYPOTHESIS: A5 wall/zone relations plus local scoring and weak whole-room cohesion explain the wide scatter; inspect each stage/kept input and trial scores before attributing a specific placement decision.

Ranked causes:
1. PROVEN: main rearrange button provides generic default intent; chat intent survives only if captured in its optional note; A5 sees the actual submitted text.
2. PROVEN: unconditional TV-facing A5 rule conflicts with conversation intent; no explicit structured intent reaches grouping or rank.
3. PROVEN: local sequential pose ranking and conditional retry selection do not compare a diverse set of complete intent-scored living-room layouts.
4. PROVEN: moved items are marked locked for livingPair retarget despite permission to move; its corrective options are constrained.
5. HYPOTHESIS: these mechanisms caused the owner-rated a-owner failure; its exact causal winner needs recorded candidate/decision evidence.

First change: add explicit TV-first/conversation-first intent through UI/DTO to the seating-layout decision and compare complete seating candidates using intent-specific measurements, with safe fallback. Scope: web intent entry, API contract/relations, scene-engine generation and ranking; preserve constraints and product IDs. First establish offline baseline: `pnpm --filter @keyif/api bench:placement --run-id d1-intent-baseline` (new ID; do not run live).
Checks: controlled same-room/same-products paired intents must differ on viewing vs mutual-facing metrics, maintain coffee/rug access and ≥0.6 m hard path, preserve all products, pass validateScene, deterministic replay and existing focused API/engine tests; record candidate scores and rejection reasons.
