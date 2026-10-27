# CV2-05a7d — validation record

## Step P (proposal pass) — ai-server, 2026-10-27 (orchestrator via owner SSH pane %31)

Prepared by a Claude Sonnet agent (`run-P.sh` sha `a30af238…8463`, inputs tarball `e405730b…6207`,
inputs list `cf089f04…f069`); script read in full by the orchestrator before running. Run in the
`catalog-inspect` tmux session, hardened image `sha256:84202a62…7ac`, `--network none`, read-only mounts;
K9 bundle `catalog-inspector-97861069c2161d38.cjs`, sha
`97861069c2161d3884cd7c8baf2023c43bc19357a924f41aa1bee1e919a03828` (commit
`9244e347f23f33927e2c61ee398b10104d866e5c`). `A09_RUN=20261027T131243Z`, output
`~/catalog-inspect/a09-20261027T131243Z/`.

Full supplement digests (computed from scp'd copies, prefix/suffix equal to the recorded values; verified
again by `a09-parse` pins): manifest `d9395105692e775d785671fd2a57dd9c60773100041810987cdd8ff675a81f6f`,
COMPLETED `4484829456ba153dbe70f625d0f70fe31b85f43e7262560e83791d7992eae6d9`.

| step | result |
|---|---|
| 6.1 parse | matches spec 2.4: 285 (216/36/33), 268/13/4, pins 5079, references 4799, supplement 15 replaced (14/1) |
| 6.2 pre-checks | clean: no link/multilink, no credential-like names, every find exit 0 |
| 6.3 descriptors | references 4799, failed 0; same counts; 15 replaced |
| 6.5 dry-run (r2 selection, no facts, no K1) | exit 2 as expected; selectedCount 267; `unrecognisedReasons` {}; `categoryRolesMatchesA` true; `mobileDerivationPending` 3 |
| selection diff | aOnly = abo:B073P1RDKL, abo:B0754K96NT, abo:B075HXBCKQ, abo:B075YLTF7Q, renoda-fixture:range-hood-island-steel-900 (the 5 r3 adds); bOnly = abo:B0754KHKCX, abo:B07B4Z9BS4, abo:B07WBYQQ8F; missingFromA [] |
| accepted | 268 (abo 213, fixture 27, sam3d 28); 263 selected under r2, 5 not selected |
| selected rows with blockers other than `category_override_unreviewed` | only abo:B0754KHKCX, abo:B07WBYQQ8F (mobile_not_produced, mount_anchor_missing), abo:B07B4Z9BS4 (owner_drop), renoda-sam3d:toaster-oven — all four are r3 drops |
| `category_override_unreviewed` | 30 rows, 27 selected under r2 → K1 overrides derived in F |
| gross-deviant selected rows | 0 → `proposeDeviationDrops` empty; Q1 stays FYI (no owner question) |

Output digests: `a09-parse.log` db62f514…bfd6, `descriptors/a09-verification.json` 01104472…aec,
`dry-run/report.json` fbb2d03c…dd1e (local copy under the session scratchpad `05a7d-P/back/`),
`manifests.json` fe083245…57e, `registry.json` 4fbb758c…3ad. P is informational, never acceptance.
