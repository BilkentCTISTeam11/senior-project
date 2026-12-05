# Renoda S2.1 action plan foundation

## Reused architecture

- Chat resolves names to scene item IDs and issues a versioned rearrangement card (`design-tools.ts`). The current DTO supports multiple targets with one shared canonical destination. It also supports mixed move/add through the existing placement path. The S1 direct executor handles supported targeted moves without additions.
- The proposal service checks `baseVersion`. `ArrangeIntent` supplies the trusted scene, movement scope and locks. `AuthoritativeIntent`, `DestinationSchema` and the S1 prohibition checks supply the existing intent vocabulary. S2.1 reuses the S1 measurement tolerance and support-descendant traversal.
- The relationship graph and hierarchical optimizer remain available for coordinated search. The editor can already apply one proposal as one undoable operation. Its stale-card and final application checks still apply to the current proposal paths.

## Contract and validation

`validateActionPlan` in `apps/api/src/ai/propose/action-plan.ts` accepts a strict plan and a separate server-owned context. Each move has a stable action ID, a resolved target ID and references to mandatory requirements. The validator obtains canonical destinations and reference item IDs from the trusted requirement entries. The plan cannot substitute a new predicate or use a preference to satisfy a required clause. Validation returns scoped moves, a topologically ordered group schedule, exact authorized movement IDs, protected IDs and the authoritative requirements. It makes no writes.

Example for a table moving toward a cabinet while a chair remains near the table. A requirement such as keeping the bookshelf is attached to the server-owned intent as a `keep` requirement.

```json
{
  "designId": "design-1",
  "baseVersion": 7,
  "actions": [
    {"id":"table-move","kind":"move","targetId":"table-1","requirements":[{"intentId":"table-intent","requirementId":"destination:1"}]},
    {"id":"chair-move","kind":"move","targetId":"chair-1","dependsOn":["table-move"],"requirements":[{"intentId":"chair-intent","requirementId":"destination:1"}]}
  ]
}
```

Independent moves have no edges. `dependsOn` means the prerequisite group must be scheduled first. `jointWith` joins actions into one component, so mutual reference constraints can be evaluated together. The validator rejects strict edges inside a joint component and cycles between components. A moved reference, including one named only by a prohibition, requires a dependency or joint membership.

Other rejected cases include stale revisions or the wrong design, missing IDs, explicit ambiguous candidates, unauthorized or protected movement (including carried children), self-references, contradictory canonical clauses or scoped prohibitions, unresolved or unsupported operations, and dropped requirements or wrong-target bindings. Multiple compatible clauses share one move entry per target. The output authorizes only the planned moves and their scoped carried descendants. Other scene items are protected.

## Focused evidence

- **38 placement tests passed** across three files. This includes 23 scripted TR/EN action-plan cases and 15 targeted S1 regressions. The S1 regressions include the missed-distance repair and retained safety refusals. The planning cases check the unchanged input scene and the two support and moving-reference concerns raised in integration review.
- **251 focused API tests passed** across the existing canonical destination, intent safety, prohibition and chat tools files. The scene-engine build and API typecheck passed.
- Commands used `pnpm --filter @keyif/scene-engine build`, `pnpm --filter @keyif/api typecheck` and one-worker Vitest. For the placement run, from `apps/api`, use `pnpm exec vitest run -c test/placement-bench/vitest.config.ts test/placement-bench/renoda-bench/{action-plan,authoritative-regression,adaptive-targeted-search}.spec.ts --maxWorkers=1`. Logs are in `/tmp/renoda-s2-1-*.log`.
- No live-model call, browser run, full suite, production activation, or push occurred for S2.1.

## Limits and S2.2 strategy

The contract accepts existing-item moves with supported S1 destinations. Unsupported or unresolved actions block the plan. There is no chat producer, route activation, new model call or multi-action execution in S2.1. The trusted requirement ledger and referent resolution must come from the server. Coverage checks protect requirements already represented in that ledger. They cannot discover an unparsed clause from raw text. Plan validity certifies the schedule and declared intent at one scene revision. The actual feasibility and layout quality require execution against the scene.

S2.2 can add one explicit plan proposal path at the versioned card boundary. Generate bounded candidate sets using the targeted executor, resolve dependencies against final candidate poses, and use joint search or backtracking when a later action constrains an earlier choice. Even independent actions can compete for space. Score complete scenes with the existing graph and optimizer, then verify every authoritative requirement, lock and geometric constraint. Preserve the existing revision checks, explicit partial approval and one editor undo transaction. Additions and unsupported relationship types need explicit handling before they join the plan.

## Git state

Branch `feat/ai-design-rules`. S1 checkpoint `4a19308eb`. S2.1 starts from browser-gate commit `6995a4472`. The local checkpoint includes the validator, its bench tests, this report, and the exports for the existing tolerance and prohibition helper. The pre-existing untracked `apps/mobile/modules/capabilities/android/.gradle/` directory is excluded.
