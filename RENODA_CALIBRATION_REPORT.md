# Renoda Phase 4 calibration

Phase 4 was accepted for development and checkpointed locally at `45faa623`. The calibration is in the working tree. The experimental optimizer remains a development tool.

## Changes and results

- **Work-chair access.** `clearance:workSeat.back` binds a work seat to room clearance within its intended desk group. It uses the existing swept-strip measurement across the chair width, from its seated reference position, against room boundaries, stationary obstacles and other floor furniture. The shared standard sets a 0.60 m functional minimum, 0.75 m preferred minimum and 0.90 m measurement target. The edge contributes to the existing `work.seat` objective family. An unresolved new or worsened graph-only floor can surface through the existing quality warning in experimental proposals.
- **Good-layout preservation.** A safe and acceptable starting layout that ties on the higher-priority constraints can absorb a small comfort improvement. The additional allowance is capped at 0.5 weighted comfort points and 15% of the room's measured family weight. It applies when the total residual comfort penalty is within both bounds. The normal priority for explicit intent and functional floors takes precedence.
- **Measured effects.** The selected layouts in cl-8 and study-guest increased the independently measured rear clearance from 0.48 to 1.20 m and 0.68 to 1.20 m, respectively. The L-shaped reading/work/dining fixture stayed at 0.94 m on the independent centre ray, above the 0.90 m target, while retaining its 1.816 m group separation. The swept strip and the centre ray are separate measures.
- **Preservation.** Maximum movement in the eight-item good start with the group rules off fell from 1.58 m to zero, and its TV viewing error returned from 5.174° to 0°. The comparable 65-inch floor fixture fell from 1.463 m of movement to zero. The original floor-passing eight-item acceptance fixture stayed at zero movement. The cl-9b scoped sofa move retains its previously reported viewing-angle floor.

Implementation references: [graph templates](packages/scene-engine/src/layout/graph/templates.ts), [shared measurement](packages/scene-engine/src/layout/graph/measures.ts), [objective calibration](packages/scene-engine/src/layout/graph/objective.config.ts), [candidate selection](packages/scene-engine/src/layout/graph/select.ts). Before values come from the [Phase 4 checkpoint comparison](docs/tasks/ai/phase4-evidence/comparison.json). After values come from the targeted scripted replay below.

## Remaining a-owner discrepancy

The same seven-item winner, `c:45d16d0d`, reproduces both findings. The independent final-scene evaluator reports sofa-to-coffee at **0.9545 m** and wing chair-to-coffee at **0.9405 m**. Both exceed the **0.55 m** upper floor limit. The fixed reference graph `fd4171a3` binds that coffee table to the loveseat group. Its only coffee-distance edge is loveseat-to-coffee. The two findings therefore have no corresponding scored edge under the reference assignment. The alternate graph `88398dbb` binds the table to the main sofa group and the graph shadow reports both original floors with the same measurements. Ranking still uses one fixed assignment for the entire candidate comparison. This fixture exposes a binding limitation that calibration of clearance and preservation alone cannot resolve.

## Verification

- Engine objective, graph, search and dimension guard: **298 passed**.
- API candidate pool, quality, scoped movement and configuration: **86 passed**.
- Targeted three-arm offline replay: **9 checks passed** across eight fixtures. All eight kept the same inventory counts, passed physical and opening checks, and returned the selected pose ID. The remaining 20 cases were filtered out of this run. Both app and engine builds completed.
- Real solver worker and shadow/observer behavior: **2 passed** with scripted semantic responses. Scene-engine type checking and focused lint also passed.
- Local smoke test: web returned HTTP 200 on port 5182. Docker Compose status and PostgreSQL readiness timed out. The API did not reach its listening port, so a browser rearrangement against the local database remains unverified.

Run the measured replay from the worktree root:

```sh
pnpm --filter @keyif/scene-engine build
cd apps/api
PHASE4_EVIDENCE_DIR=/tmp/renoda-calibration-final OBJECTIVE_COMPARE_DIR=/tmp/renoda-calibration-control pnpm exec vitest run --maxWorkers=1 -c test/placement-bench/vitest.config.ts test/placement-bench/objective-compare.spec.ts -t 'cl-8|study-guest|reading-work-dining|ex7-good-off|ex7-floor-tv65-off|ex7-floor-off|a-owner|cl-9b'
```

## Launch and test in the local Renoda UI

The worktree's ignored `.env` is configured with `AI_HIERARCHICAL_LAYOUT=experimental`, `AI_GLOBAL_LAYOUT_SCORE=off`, `AI_RELATION_GRAPH=shadow`, `AI_RELATIONS_CONTEXT=off` and a `quality.floor:shadow` override. The hierarchy flag enables global selection for its own candidates. Traces go to `/Users/utkukaya/renoda-captures/phase4-calibration`.

1. With Docker Desktop responsive, verify `pg_isready -h localhost -p 5432`. If the local backing services are stopped, run `docker compose -f infra/docker-compose.yml up -d --no-recreate postgres valkey s3` from the worktree. This worktree uses the existing seeded database.
2. In terminal 1, from the worktree root:

   ```sh
   pnpm --filter @keyif/scene-engine build
   pnpm --filter @keyif/api build
   pnpm --filter @keyif/api start
   ```

   Check `curl -fsS http://localhost:3009/api/v1/health/ready` in a separate terminal. In terminal 2, run `pnpm --filter @keyif/web dev` from the worktree root.

3. Open `http://localhost:5182`, sign in with your local account and open an editable saved design. In the editor choose **Renoda AI → Yerleşimi düzenle**. This starts an existing-furniture placement and can consume your configured model allowance. For custom wording, use **Ürün bul / sor**, enter “Bu odadaki mevcut eşyaları mantıklı şekilde düzenle. Yeni ürün ekleme.” and approve the **Yerleşimi düzenle** card.
4. Try a good, well-spaced layout first. Then try a desk and work chair with a bookcase just behind the chair. Check for rear clearance, retained furniture and blocked doors. Use the editor's Undo control to restore the input. A successful no-movement result is expected for the already-good case.
5. In the latest `proposal-*/hard-check.json` in the capture directory, inspect `.data.layoutScore.hierarchical`. The mode should be `experimental`, with `outcome` normally `evaluated`. `seedId`, `winnerId` and `appliedId` show what was compared and what reached the editor. For an A/B control, undo or reopen a copy of the same input and restart the API with `AI_HIERARCHICAL_LAYOUT=off pnpm --filter @keyif/api start`. The regular UI can generate different semantic answers on separate calls. Use the offline replay for identical inputs.
