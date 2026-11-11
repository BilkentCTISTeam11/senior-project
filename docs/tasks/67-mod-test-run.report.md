# 67 — MOD test run report

Date: 2026-11-10. **Incomplete verification; not an acceptance pass.** No product implementation changes or commits were made. The daemon interrupted this run. Concurrent suites experienced extreme delays; do not treat timeout failures as established product defects.

## Environment and evidence

Read HANDOFF-MOD-dilara §5 and MOD-manual-test-2026-11-10 first. Verified local DATABASE_URL database `keyif_mod_e2e`, Redis `/13`, bucket `keyif-mod`; API 3301 and web 5474 initially returned 200. No server was restarted. Only namespaced e2e-bagley fixture records were installed through pg after checking current_database(); psql was unavailable. Manual design was not opened or written. No new editor design could be created in the browser run. Scripts/logs are in `../_scratch/67/` because `tmp/67` was not ignored.

## Automated suites

### build

`pnpm --filter @keyif/scene-schema --filter @keyif/scene-engine --filter @keyif/catalog-manifest --filter @keyif/jobs --filter @keyif/api-client build`

Scene-engine DTS completed (642513 ms). Full command success is not certified: inspect build.log for all package results.

### typecheck

`pnpm -r typecheck`

Failed; worker reports missing catalog-manifest declarations (TS7016) and implicit-any errors. Typecheck was started while build was still running, so build-order contamination is possible.

Failures / first available diagnostic lines (runner sometimes did not reach detailed error reporting):

```text
apps/worker typecheck: src/catalog-import/apply.ts(4,41): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/opening-delta'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/opening-delta.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(5,51): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(13,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(371,34): error TS7006: Parameter 's' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(406,49): error TS7006: Parameter 's' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(416,6): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(416,61): error TS2345: Argument of type '{}' is not assignable to parameter of type 'string'.
apps/worker typecheck: src/catalog-import/apply.ts(420,42): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(443,8): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(443,63): error TS2345: Argument of type '{}' is not assignable to parameter of type 'string'.
apps/worker typecheck: src/catalog-import/apply.ts(469,31): error TS7006: Parameter 'x' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(483,8): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(483,52): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(491,43): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(495,42): error TS7006: Parameter 's' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(522,8): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(522,52): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(608,31): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/apply.ts(611,28): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-cv216.ts(7,43): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/cv216-overlays'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/cv216-overlays.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-cv216.ts(8,59): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/family-attach'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/family-attach.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-cv216.ts(9,34): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-cv216.ts(31,45): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-cv216.ts(37,65): error TS2339: Property 'categorySlug' does not exist on type '{}'.
apps/worker typecheck: src/catalog-import/attach-cv216.ts(48,33): error TS2345: Argument of type 'AttachPlanBase' is not assignable to parameter of type 'Pick<AttachPlanBase, "inputs">'.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(12,41): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(13,33): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(14,41): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(22,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/family-attach'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/family-attach.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(105,14): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(106,15): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(106,39): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(136,64): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(139,27): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(139,56): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(181,50): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(187,65): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/attach-inputs.ts(187,82): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/attach-report.ts(13,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(19,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/family-attach'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/family-attach.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(46,21): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(58,24): error TS7006: Parameter 'image' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(58,31): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(80,45): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(81,41): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(81,63): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(82,41): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(83,37): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(84,23): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(84,54): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(86,36): error TS7006: Parameter 'a' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(87,34): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(87,67): error TS7006: Parameter 'id' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(88,34): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(88,60): error TS7006: Parameter 'id' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(130,41): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(189,38): error TS2339: Property 'primary' does not exist on type '{}'.
apps/worker typecheck: src/catalog-import/attach-report.ts(254,32): error TS7006: Parameter 'n' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-report.ts(254,35): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-snapshot.ts(8,24): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach-snapshot.ts(15,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/family-attach'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/family-attach.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(18,36): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(19,57): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(28,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/family-attach'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/family-attach.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(54,29): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(70,36): error TS7006: Parameter 'n' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(70,39): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(71,30): error TS7006: Parameter 'c' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(80,16): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(81,17): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(83,20): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(84,17): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(198,51): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(199,48): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(203,40): error TS7006: Parameter 'c' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(204,48): error TS2345: Argument of type 'unknown' is not assignable to parameter of type 'string'.
apps/worker typecheck: src/catalog-import/attach.ts(218,47): error TS2339: Property 'members' does not exist on type '{}'.
apps/worker typecheck: src/catalog-import/attach.ts(228,15): error TS2339: Property 'mobile' does not exist on type '{}'.
apps/worker typecheck: src/catalog-import/attach.ts(237,42): error TS7006: Parameter 'key' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(238,39): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(238,63): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(257,49): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(271,9): error TS2345: Argument of type 'Map<unknown, unknown>' is not assignable to parameter of type 'ReadonlyMap<string, AttachMemberSource>'.
apps/worker typecheck: src/catalog-import/attach.ts(304,23): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/attach.ts(304,56): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk-bundle.ts(15,33): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk-bundle.ts(16,62): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/bulk-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/bulk-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk-bundle.ts(17,24): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk-cli.ts(18,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/bulk-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/bulk-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk-set.ts(17,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/bulk-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/bulk-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk-set.ts(18,24): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk-set.ts(82,52): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk-stage.ts(15,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/bulk-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/bulk-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk-stage.ts(41,27): error TS7006: Parameter 'a' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(18,36): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(19,57): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(30,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/bulk-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/bulk-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(85,54): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(112,16): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(114,13): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(124,46): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(152,35): error TS7006: Parameter 'c' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(227,35): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(242,46): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(306,11): error TS7006: Parameter 'c' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(307,14): error TS7006: Parameter 'k' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(313,18): error TS7006: Parameter 'k' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(336,48): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(336,78): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(341,77): error TS2322: Type 'Set<unknown>' is not assignable to type 'ReadonlySet<string>'.
apps/worker typecheck: src/catalog-import/bulk.ts(365,40): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(366,35): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(386,30): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(391,29): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(570,11): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(571,14): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(572,54): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(578,29): error TS7006: Parameter 'record' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bulk.ts(582,36): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bundle.ts(14,33): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/bundle.ts(15,41): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/cli.ts(15,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/cli.ts(22,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/opening-delta'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/opening-delta.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/cli.ts(262,34): error TS7006: Parameter 'n' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/cli.ts(262,37): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/cli.ts(264,14): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/cli.ts(265,11): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/derive-mobile.ts(14,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/derive-mobile.ts(15,41): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/local-seed.ts(12,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/local-seed.ts(75,18): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/local-seed.ts(76,19): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/local-seed.ts(80,40): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/measure.ts(16,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/measure.ts(17,48): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/measure.ts(151,28): error TS7006: Parameter 's' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/mirror.ts(10,33): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object-cli.ts(23,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/object-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/object-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(28,36): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(29,30): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/cv216-overlays'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/cv216-overlays.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(72,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/object-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/object-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(73,40): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(74,39): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/surface-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/surface-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(297,52): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(297,55): error TS7006: Parameter 'k' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(400,40): error TS18048: 'waveFiles' is possibly 'undefined'.
apps/worker typecheck: src/catalog-import/object.ts(402,62): error TS18048: 'waveFiles' is possibly 'undefined'.
apps/worker typecheck: src/catalog-import/object.ts(437,38): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(475,34): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(501,39): error TS7006: Parameter 's' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(522,41): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(624,28): error TS7006: Parameter 'n' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(624,31): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(633,34): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(702,46): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(725,29): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(730,28): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(733,15): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(733,44): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(738,15): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(740,35): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(742,58): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(751,16): error TS2538: Type 'unknown' cannot be used as an index type.
apps/worker typecheck: src/catalog-import/object.ts(774,16): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(791,51): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(794,39): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(794,78): error TS2339: Property 'productKey' does not exist on type '{}'.
apps/worker typecheck: src/catalog-import/object.ts(799,17): error TS2339: Property 'source' does not exist on type '{}'.
apps/worker typecheck: src/catalog-import/object.ts(799,32): error TS2339: Property 'productKey' does not exist on type '{}'.
apps/worker typecheck: src/catalog-import/object.ts(862,34): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(870,16): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(871,13): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(888,38): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(940,35): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(941,37): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(945,48): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(980,61): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(981,51): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(996,21): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(1003,48): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(1003,78): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(1009,9): error TS2322: Type 'Set<unknown>' is not assignable to type 'ReadonlySet<string>'.
apps/worker typecheck: src/catalog-import/object.ts(1030,40): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(1031,35): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(1049,55): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(1050,29): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(1051,33): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(1066,7): error TS2322: Type 'string | null' is not assignable to type 'string'.
apps/worker typecheck: src/catalog-import/object.ts(1075,51): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(1083,46): error TS2339: Property 'categorySlug' does not exist on type '{}'.
apps/worker typecheck: src/catalog-import/object.ts(1103,31): error TS7006: Parameter 'f' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/object.ts(1369,26): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/report.ts(7,33): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/rollback.ts(4,36): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/rollback.ts(5,34): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/surface-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/surface-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/rollback.ts(6,33): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/slug-refold.ts(22,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/slug-refold'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/slug-refold.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/slug-refold.ts(42,23): error TS7006: Parameter 'p' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/slug-refold.ts(144,39): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/smoke.ts(7,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/smoke.ts(40,36): error TS7006: Parameter 'n' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/smoke.ts(40,39): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/snapshot.ts(7,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/snapshot.ts(23,49): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/snapshot.ts(24,50): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/snapshot.ts(25,40): error TS7006: Parameter 's' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/snapshot.ts(26,42): error TS7006: Parameter 's' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/snapshot.ts(32,38): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/snapshot.ts(33,39): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/snapshot.ts(34,37): error TS7006: Parameter 's' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/snapshot.ts(35,39): error TS7006: Parameter 's' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/stage.ts(8,53): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/stage.ts(20,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/stage.ts(101,29): error TS7006: Parameter 's' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/stage.ts(106,45): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/stage.ts(110,26): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/stage.ts(110,55): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/stage.ts(112,33): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/stage.ts(112,56): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/stage.ts(119,65): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/stage.ts(119,82): error TS18046: 'd' is of type 'unknown'.
apps/worker typecheck: src/catalog-import/surface-cli.ts(19,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/surface-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/surface-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive-cli.ts(17,36): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive-cli.ts(27,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/surface-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/surface-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive-cli.ts(62,59): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive-cli.ts(73,37): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive-cli.ts(84,27): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive-cli.ts(111,18): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive-cli.ts(112,15): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive-cli.ts(208,44): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive.ts(15,28): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive.ts(27,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/surface-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/surface-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive.ts(1101,11): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive.ts(1103,55): error TS7006: Parameter 't' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive.ts(1110,12): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface-derive.ts(1110,15): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(25,36): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(26,40): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(31,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/surface-spec'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/surface-spec.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(71,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/surface-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/surface-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(236,28): error TS7006: Parameter 'n' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(236,31): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(260,46): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(277,44): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(329,28): error TS7006: Parameter 'n' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(329,31): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(386,35): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(410,28): error TS7006: Parameter 'n' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(410,31): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(434,29): error TS7006: Parameter 't' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(436,67): error TS7006: Parameter 'v' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(437,43): error TS7006: Parameter 't' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(438,43): error TS7006: Parameter 't' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(525,46): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(549,29): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(554,28): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(557,15): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(557,44): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(562,15): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(564,35): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(566,58): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(575,16): error TS2538: Type 'unknown' cannot be used as an index type.
apps/worker typecheck: src/catalog-import/surface.ts(637,16): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(638,13): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(710,67): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(742,56): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(760,19): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(761,15): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(763,28): error TS2345: Argument of type 'unknown[]' is not assignable to parameter of type 'readonly Pick<SeedObject, "key" | "bytes">[]'.
apps/worker typecheck: src/catalog-import/surface.ts(764,48): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(764,78): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(770,9): error TS2322: Type 'Set<unknown>' is not assignable to type 'ReadonlySet<string>'.
apps/worker typecheck: src/catalog-import/surface.ts(792,40): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(793,35): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(812,29): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(813,33): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(819,10): error TS7006: Parameter 'n' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(819,13): error TS7006: Parameter 'row' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(821,37): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(835,7): error TS2322: Type 'string | null' is not assignable to type 'string'.
apps/worker typecheck: src/catalog-import/surface.ts(844,51): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(851,68): error TS2339: Property 'categorySlug' does not exist on type '{}'.
apps/worker typecheck: src/catalog-import/surface.ts(861,80): error TS2339: Property 'categorySlug' does not exist on type '{}'.
apps/worker typecheck: src/catalog-import/surface.ts(864,21): error TS2339: Property 'price' does not exist on type '{}'.
apps/worker typecheck: src/catalog-import/surface.ts(871,42): error TS7006: Parameter 'row' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(1019,49): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(1064,63): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(1080,27): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(1114,26): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/surface.ts(1122,62): error TS2345: Argument of type 'unknown' is not assignable to parameter of type 'Pick<SeedObject, "sha256" | "key" | "contentType" | "bytes">'.
apps/worker typecheck: src/catalog-import/testing/object-fixtures.ts(11,58): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/object-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/object-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/testing/object-fixtures.ts(228,65): error TS7006: Parameter 'row' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/testing/object-fixtures.ts(238,73): error TS7006: Parameter 'row' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/testing/smoke-fixture.ts(12,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-import/upload.ts(10,33): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/seed-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/seed-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-tools/surface-fetch.ts(12,28): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-tools/surface-fetch.ts(13,30): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/cv216-overlays'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/cv216-overlays.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog-tools/surface-fetch.ts(518,36): error TS7006: Parameter 's' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/a09-cli.ts(37,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/a09-io.ts(29,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/a09-io.ts(236,38): error TS7006: Parameter 'input' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/a09-io.ts(249,38): error TS7006: Parameter 'input' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/a09-io.ts(275,29): error TS7006: Parameter 'image' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/cli.ts(24,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/cli.ts(254,12): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptor-input.ts(3,51): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptor-io.ts(4,49): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptor-provenance.ts(2,43): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptor.ts(9,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptors.ts(21,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptors.ts(135,28): error TS2345: Argument of type '{ [x: string]: any; dims_m: [number, number, number]; target_m?: any; }[]' is not assignable to parameter of type '{ name: string; }[]'.
apps/worker typecheck: src/catalog/descriptors.ts(161,16): error TS7006: Parameter 'row' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptors.ts(162,13): error TS7006: Parameter 'row' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptors.ts(177,53): error TS2339: Property 'mount' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(177,86): error TS2339: Property 'mount' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(185,36): error TS2339: Property 'dims_m' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(188,19): error TS2339: Property 'target_m' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(188,64): error TS2339: Property 'target_m' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(189,22): error TS2339: Property 'mount' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(302,29): error TS2345: Argument of type '{ directory: string; kind: string; params: Record<string, JSONType>; dims_m: [number, number, number]; mount: "floor" | "ceiling" | "wall" | "opening" | "surface"; licence: string; }[]' is not assignable to parameter of type '{ name: string; }[]'.
apps/worker typecheck: src/catalog/descriptors.ts(303,33): error TS2345: Argument of type '{ directory: string; kind: string; params: Record<string, JSONType>; dims_m: [number, number, number]; mount: "floor" | "ceiling" | "wall" | "opening" | "surface"; licence: string; }[]' is not assignable to parameter of type '{ name: string; }[]'.
apps/worker typecheck: src/catalog/descriptors.ts(305,51): error TS2339: Property 'kind' does not exist on type '{ name: string; } | { directory: string; kind: string; params: Record<string, JSONType>; dims_m: [number, number, number]; mount: "floor" | "ceiling" | "wall" | "opening" | "surface"; licence: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(308,28): error TS2339: Property 'params' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(309,36): error TS2339: Property 'licence' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(310,48): error TS2339: Property 'kind' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(314,17): error TS2339: Property 'kind' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(317,17): error TS2339: Property 'mount' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(326,34): error TS2339: Property 'params' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(332,42): error TS2339: Property 'mount' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(333,18): error TS2339: Property 'mount' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(337,59): error TS2339: Property 'params' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(339,21): error TS2339: Property 'params' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(350,44): error TS2339: Property 'kind' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(357,17): error TS2339: Property 'kind' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(361,19): error TS2339: Property 'params' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(362,42): error TS2339: Property 'dims_m' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(363,26): error TS2339: Property 'mount' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(364,20): error TS2339: Property 'licence' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(365,22): error TS2339: Property 'directory' does not exist on type '{ name: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(398,55): error TS7006: Parameter 'row' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptors.ts(400,27): error TS7006: Parameter 'row' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptors.ts(401,51): error TS7006: Parameter 'group' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptors.ts(423,43): error TS2339: Property 'length' does not exist on type '{}'.
apps/worker typecheck: src/catalog/descriptors.ts(448,51): error TS2339: Property 'name' does not exist on type '{ directory: string; kind: string; params: Record<string, JSONType>; dims_m: [number, number, number]; mount: "floor" | "ceiling" | "wall" | "opening" | "surface"; licence: string; }'.
apps/worker typecheck: src/catalog/descriptors.ts(452,27): error TS2345: Argument of type '(row: { name: string; }) => { params: any; declaredDimensions: Dimensions; originalMount: any; licence: any; directory: any; exclusion?: any; name: string; kind: any; category: any; mount: any; }' is not assignable to parameter of type '(value: { directory: string; kind: string; params: Record<string, JSONType>; dims_m: [number, number, number]; mount: "floor" | "ceiling" | "wall" | "opening" | "surface"; licence: string; }, index: number, array: { ...; }[]) => { ...; }'.
apps/worker typecheck: src/catalog/descriptors.ts(456,55): error TS7006: Parameter 'row' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptors.ts(457,27): error TS7006: Parameter 'group' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptors.ts(459,57): error TS7006: Parameter 'row' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/descriptors.ts(460,27): error TS7006: Parameter 'group' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/freeze-r3.ts(33,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/freeze-r3.ts(159,48): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/freeze-r3.ts(173,28): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/freeze-r3.ts(197,35): error TS7006: Parameter 'o' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/freeze-r3.ts(199,42): error TS7006: Parameter 'k' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/freeze-r4.ts(18,36): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/freeze-r4.ts(25,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/r4-freeze'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/r4-freeze.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/freeze-r4.ts(26,55): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/bulk-import'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/bulk-import.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/glb-budget.ts(1,32): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/inspect-child.ts(8,33): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/inspect-core.ts(17,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/inspect.ts(4,68): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-cli.ts(16,57): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-cli.ts(17,30): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/opening-sets'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/opening-sets.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-cli.ts(135,48): error TS7006: Parameter 'm' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-descriptors.ts(37,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-descriptors.ts(42,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/opening-sets'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/opening-sets.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-descriptors.ts(144,28): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-descriptors.ts(356,38): error TS7006: Parameter 'a' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-descriptors.ts(367,6): error TS7006: Parameter 'sum' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-descriptors.ts(367,11): error TS7006: Parameter 'r' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-descriptors.ts(371,24): error TS7006: Parameter 'n' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-descriptors.ts(371,27): error TS7006: Parameter 'i' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-mobile.ts(18,52): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-mobile.ts(22,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/opening-sets'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/opening-sets.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/opening-record.ts(20,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/testing/opening-fixtures.ts(16,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/index.js' implicitly has an 'any' type.
apps/worker typecheck: src/catalog/testing/opening-fixtures.ts(32,8): error TS7016: Could not find a declaration file for module '@keyif/catalog-manifest/opening-delta'. '/Users/dilara/Desktop/Senior Project-worktrees/mod/packages/catalog-manifest/dist/opening-delta.js' implicitly has an 'any' type.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL
× "pnpm recursive run" failed in /Users/dilara/Desktop/Senior Project-
```

### engine

`pnpm --filter @keyif/scene-engine exec vitest run`

No final aggregate available in retained log; pass/fail totals unknown.

Failures / first available diagnostic lines (runner sometimes did not reach detailed error reporting):

```text
× restores the entire host/guest group when a requested guest cannot fit 85298ms
× random kitchens (L, plain 80–135°, blind, U): finite, no overlap within a group, zones covered once, deterministic 123822ms
× 8×8: the layout incl. the merge simulation takes < 50 ms (median of 5) 2179ms
× 12×12: the layout incl. the merge simulation takes < 50 ms (median of 5) 2292ms
× holds for 795 rooms from 1 m to 120 m 185388ms
× a 200 × 200 m room computes its layout and cap in < 50 ms 1088ms
× a 1000 × 1000 m room computes its layout and cap in < 50 ms 1198ms
× a 0.8 × 1000 m room computes its layout and cap in < 50 ms 485ms
× is deterministic, integer, even-sized, keyed uniquely in the order carcass → fronts → hardware, for every configuration 99530ms
× security 1: 400 members at offset 0 give linear issue lists, quickly 57891ms
× everything places; the seat faces the TV wall (south) and the TV stands on its axis, inside its view (live: seat faced east) 146786ms
× c16 solves deterministically, valid and reachable, within its quality bounds 76933ms
× c19 solves deterministically, valid and reachable, within its quality bounds 74200ms
× c01 solves deterministically, valid and reachable, within its quality bounds 44331ms
× c15 solves deterministically, valid and reachable, within its quality bounds 208403ms
× c34|3 (e10e-hs capture, every request essential): square re-seated chairs no longer cost the wardrobe 198100ms
× review 2: a fallback that drops a re-seated chair is still vetoed (only its relative drift is exempt) 228727ms
× findCompositionSpot refuses a full room, ignores items of unknown size, and stays fast in a cluttered large room 23926ms
× releases a soft member that fits in no pose of the anchor: it fails alone, never the anchor 35790ms
× c16 keeps or improves its group cohesion, deterministically and order-independently 46972ms
× c35 keeps or improves its group cohesion, deterministically and order-independently 71760ms
× c19 keeps or improves its group cohesion, deterministically and order-independently 245196ms
× c01 keeps or improves its group cohesion, deterministically and order-independently 103411ms
× c15 keeps or improves its group cohesion, deterministically and order-independently 123634ms
× property (M4): Σ(joints + cornerJoints) equals an independent count of shared edges between slabs 42465ms
× never yields STRUCTURE_COLLISION over random structures, rooms and drags 33283ms
× is fast with the maximum 20 structures 290167ms
× ust-dolap: every size × declared value × run × handle ≤ 600 triangles in ≤ 4 slot meshes 76578ms
× a model point relation outranks the use zones: a nightstand beside the bed keeps its side 55758ms
× in a group transaction a soft member that can only stand in another item's use zone is placed, not shed 35843ms
× the hard switch admits no candidate below 0.8 m where the soft key keeps a named zone; the validator gate stays 0.6 m 32457ms
× a corpus room where the use zones alone lose two items keeps every item (the plain solve wins) 92622ms
× review R1: neither key moves a model point-relation item off its point (corpus cell e5eba6431705) 77511ms
× c16: no use-zone intrusion, a 0.8 m walkway or better, and order-independent 51431ms
× c35: no use-zone intrusion, a 0.8 m walkway or better, and order-independent 56094ms
× c19: no use-zone intrusion, a 0.8 m walkway or better, and order-independent 86820ms
× c01: no use-zone intrusion, a 0.7 m walkway or better, and order-independent 91934ms
× c15: no use-zone intrusion, a 0.8 m walkway or better, and order-independent 157349ms
× c16 48329ms
× c01 43522ms
```

### api-unit

`(cd apps/api && npx --no-install vitest run)`

No final aggregate available in retained log; pass/fail totals unknown.

Failures / first available diagnostic lines (runner sometimes did not reach detailed error reporting):

```text
× 400 members of one run (the reviewer probe) are a 422 RUN_ITEM_LIMIT on save and check, before normalise 1817ms
× --render-arms renders each run's own capture into one blind inbox; --count and --slice render nothing; never overwrites 135423ms
× rect, polygon (clockwise input) and template 24087ms
× above the threshold: parallel chunk requests with disjoint items and the shared prefix, merged and solved once 36223ms
× a failed chunk leaves its items forgotten and placed bare while the usable share over all items holds 66431ms
× 285 -> 200 is refused while another design has the wardrobe; the error names that design 23930ms
× over the World the pipeline records the same candidate calls as a normal run, and the selection call throws EvalStop through StageRunner 54676ms
× runCell in candidates mode: EvalStop propagates through StageRunner as STOPPED_AT_SELECTION and the recording equals a normal run 31988ms
× produces a scored, gated, costed cell with a deterministic cellKey 81245ms
× M1: refuses a repeated run, a manifest of another run and a corpus that differs from its manifest; missing captures fail the gate 46512ms
× M5: replay arms report validity and band overrun; a pair with an arm the pipeline would reject is left out of the judge 36702ms
× AI-07 E10a1: reads version 1 corpora as importance none and never mixes a version 1 run with a version 2 run 67105ms
× the replay reproduces every captured result, is deterministic, and --render writes both arms into one blind inbox 95941ms
× metaOf + fillImportance rebuild exactly the fields the pipeline sent; moved items are 5/true, a headboard beside a bed 0/false 30501ms
× --importance fills a none corpus (coverage, metrics, still byte-identical), is refused on a captured corpus; --strip-importance 42207ms
× --capacity g1 raw|emulated: guard rows are reported and left out of the placed-drop gate; refused on a captured corpus 58723ms
err: Error: mail down
× is a deterministic snapshot of a World proposal, within 2 500 characters, with no ids or emails 41097ms
× review S2: a 128-gon (round room) is fast (box edges + 1/12 grid above 24 vertices) and its zones stay inside 2291ms
err: Error: boom
```

### web-unit

`pnpm --filter @keyif/web exec vitest run`

No final aggregate available in retained log; pass/fail totals unknown.

Failures / first available diagnostic lines (runner sometimes did not reach detailed error reporting):

```text
× desktop: a press over the opening selects the recessed guest, the intact rim selects the host 6203ms
× restores the first visible card at its offset and the loaded pages after a remount (60-D) 9142ms
× refills pages dropped from the cache, at most ten, before restoring (60-D, raised for infinite scroll) 23429ms
× a user scroll before the pages arrived cancels the restore 318ms
× never records placeholder pages under the new key, and a chip change scrolls to the top (S9) 507ms
× replace opens on equivalents of the category, ranked by size, and the tab switches to the full list (60-E) 53ms
× loads a second page of 60 before ranking; beyond 120 there is no cap, only "Daha fazla göster" (S7, 2026-11-03) 360ms
× breadcrumb resolves thin categories from the sparse tree; only public ones navigate (S8) 32ms
× without a reference category, replace opens on the full catalogue with no tabs 788ms
× a failed page 2 settles the equivalents with page 1 instead of retrying forever 60ms
× a failed first page shows an error with the full catalogue, which takes focus to its tab 20ms
× a failed page during a scroll restore falls back to the saved scrollTop and stops loading 308ms
× replace: the full list restores its own scroll the first time its tab opens, without overwriting it with the top 41ms
× a breadcrumb ancestor moves focus to the full-list tab; the status announces the result 34ms
× equivalents search: debounced, keeps the previous ranking dimmed while loading, and says when nothing matches 300ms
× the sentinel in the scroll box loads the next page once, never twice while it is fetching 22ms
× auto-loading stops at the last page and after an error, which offers a retry 50ms
× does not auto-load while a placeholder list is shown 281ms
× scroll memory records pages loaded by scrolling and restores them after a remount 73ms
× equivalents: pages loaded by scrolling are appended after everything shown, ranked among themselves 19ms
× equivalents: a page 2 retried after a failure is appended, the first ranking does not move 324ms
× a button load moves focus to the first new card and announces it; a restore refill is not announced 31ms
× the button waits (aria-disabled) while a background refetch runs, so the click is not swallowed 281ms
× a card repeated on a later page is shown once 18ms
× no auto-load while the phone sheet is at small (content hidden) 44ms
× equivalents: the dimmed list during a new search keeps the shown order (placeholder pages are not re-ranked) 40ms
× the seeded 25-module U kitchen mounts as carcass geometry with at most 100 slot meshes 11564ms
× CV3-04 §9: modules shed their zones to the run parts; draws ≤ 03 baseline + 14, tris ≤ baseline + 400 9246ms
× D10: run parts fade with their wall (applyItemFade), stay ≥ 0.5 while a member is selected, and a partition run never fades 8273ms
× run parts take no pointer, shadows: the worktop casts, plinth and cornice only receive; materials are per run 9706ms
× the layer rebuilds geometry on a part change and disposes what it replaces, and everything on unmount 10367ms
× 04c review 1: an in-run module has an invisible pick box over its envelope (the dishwasher, whose zones went to the run) 6813ms
× inRun comes from the engine: a proxy member is not in the run and keeps its own zones 8516ms
× falls back to the proxy box: no template, no pinned revision, unknown line carcass, a rejected config 1737ms
× uses a NEW key with an unchanged form, while resume, retry and the unknown-outcome resend keep the key 8258ms
× a catalogue of hinged doors only shows no facet chips (the live doors look as before) 10549ms
× with a sliding product loaded the facets Tümü / Menteşeli / Sürgülü show, Tümü pressed, every card listed 3450ms
× Menteşeli keeps the hinged doors, Sürgülü the sliding ones; the sub-modes narrow Sürgülü 3222ms
× a facet with nothing loaded says so instead of the "no product fits" text 2058ms
× the facets show while more pages could still bring a sliding door, even before one is loaded 2256ms
× sliding cards name their mode and the free wall they need; a hinged card says neither 2341ms
× NO_STACK_SPACE: a barn with no free wall on either side is disabled with its reason 2871ms
× TOO_TALL: a barn whose rail would reach the ceiling is disabled with its reason 2090ms
× WALL_TOO_THIN: a pocket door in a 10 cm interior wall is disabled with its reason (and offers the thickening, below) 2953ms
× the action shows only for a WALL_TOO_THIN pocket card in an interior wall, never in an outer wall or for another block 2030ms
× no action for a pocket door that already fits (12.5 cm wall) 2037ms
× one tap: PATCHes only the structures (that wall to 12.5 cm), then picks with the patch judged on the new depth 2105ms
× the pick carries the patch the new depth allows (a resize and a side flip are kept) 2438ms
× a pick the server refuses puts the wall back (two PATCHes: 12.5 then the old depth) and says nothing was thickened 2017ms
× a refused wall PATCH (409/422) picks nothing and shows the reason 2077ms
× the structure validation is respected: a wall flush with the outer wall is not thickened through it (no PATCH, no pick) 2011ms
× the thickening is never applied to an outer wall: the room PATCH carries no wall list and no opening list of the outer wall 2084ms
× undo: one Ctrl+Z takes the pick back (the editor history is the scene; the room is not in it), the wall stays 12.5 cm until "Eski kalınlığa dön" restores it 2593ms
× restore without undo is refused even if called: the hook never thins a wall that holds a pocket door 2223ms
× the restore button disappears when the wall is no longer the depth the action set 3763ms
× an item flush to the wall refuses the thickening (STRUCTURE_COLLISION would block every later save): no PATCH, no pick, the cause is named 3918ms
× the same room with the item clear of the wall (or no items) thickens as usual 3406ms
× an item the wall already collides with does not block the action (only NEW blocking issues do) 2218ms
× with other designs on the room the one-tap action is not offered (the depth is room-level and only this design can be checked): the card stays blocked and says where to change it 3098ms
× the same text in English, counting this design too 2590ms
× with no other design (otherDesigns 0) the action is offered, with the pre-check, and no shared-wall text 2033ms
× the shared-wall text shows only for a WALL_TOO_THIN interior wall card, not for an outer-wall opening or a card that fits 2009ms
× a failed rollback is not silent: the wall stays 12.5 cm, the message says so and the restore button appears 2214ms
× autosave is held across the wall PATCH and the pick, and released after success, refusal and a refused wall 2026ms
× the card keeps its layout: the wrapper is a flex column and the button grows, so hinged and window cards are as tall as before 2092ms
× numbers follow the locale: "12,5" in tr, "12.5" in en 2399ms
× hides the AI card when the plan has no AI 9255ms
× pre-fills the quick mode from a rectangle draft, sends text/locale/units, and saves with structures 11059ms
× pre-fills the freeform mode from a polygon draft 8891ms
× carries structures along when the size changes and drops the ones that no longer fit 48ms
× drops every structure that no longer fits and sends none 17ms
× asks before overwriting edits and does not call the API until confirmed 18ms
× maps the AI_BUSY error to friendly Turkish (retry offered: true) 642ms
× maps the AI_RATE_LIMITED error to friendly Turkish (retry offered: true) 50ms
× maps the AI_UNAVAILABLE error to friendly Turkish (retry offered: true) 463ms
× maps the AI_NOT_CONFIGURED error to friendly Turkish (retry offered: false) 53ms
× maps the AI_BUDGET_EXCEEDED error to friendly Turkish (retry offered: false) 43ms
× maps the AI_DAILY_LIMIT error to friendly Turkish (retry offered: false) 755ms
× maps the AI_DRAFT_LIMIT error to friendly Turkish (retry offered: false) 10ms
× maps the AI_USER_BUDGET_EXCEEDED error to friendly Turkish (retry offered: false) 17ms
× maps the AI_REFUSAL error to friendly Turkish (retry offered: false) 6ms
× maps the AI_OUTPUT_FAILED error to friendly Turkish (retry offered: true) 358ms
× maps the AI_TIMEOUT error to friendly Turkish (retry offered: true) 4ms
× maps the AI_INPUT_TOO_LARGE error to friendly Turkish (retry offered: false) 407ms
× maps the QUOTA_EXCEEDED error to friendly Turkish (retry offered: false) 51ms
× maps the SOMETHING_NEW error to friendly Turkish (retry offered: false) 338ms
× lists the reasons of an invalid draft and retries a busy request with the same body 283ms
× shows a generic message with retry when the network fails 273ms
× renders the English strings 41ms
× W1: retry re-asks before overwriting edits and sends the current text 7ms
× W1: retry with an untouched form and an edited text goes straight out with the new text; invalid text disables it 9ms
× W2: the form is locked while a draft is pending, so the answer cannot overwrite later edits 12ms
× W2: the form unlocks again when the request fails 7ms
× W3: switching mode marks the draft structures as not applied and says so; switching back restores them 10ms
× W4: editing one edge length keeps AI openings that still fit and drops the one that no longer does 8ms
× W4: "Pencereyi kaldır" removes one window at a time and each window card can be removed alone 15ms
× W4: the toggle drops only the last of several windows 4ms
× keeps at most one selection through every selection writer 7905ms
× keeps the shell selection through undo/redo and while a sheet opens and closes 7374ms
× an on fixture glows with its own map; the toggle changes only the uniforms, never the clone or the program 9655ms
× a ceiling fan glows less than a flush shade of the same type 5341ms
× lets the brief take 2000 characters (AI-12 F6) 18037ms
× shows progress text; "Paneli kapat" closes the panel only; "Sonra getir" is there from the first send (S8) 7150ms
× shows "Getir" next to the upsell, and fetching works without any allowance 16014ms
× a plan without AI shows the upsell alone 1852ms
× "Öner" with a changed body says to fetch or dismiss first, and "Yoksay" lifts the block 662ms
× lists the groups, updates the total per toggle and shows the preview banner with text only 8646ms
× AI-14 F11: a floor finish row shows its area total and rate; the layer header equals that total; off gives 0 8736ms
× a "Başka öner" swap on a sofa moves the layer header to the swapped price 9069ms
× AI-14 F8: a proposal without a band shows the total only (no budget bar, no over-budget line) 10387ms
× with a band the budget bar shows 10915ms
× lists an unplaced slot with its old reason and the new cause, and without a cause when the proposal has none 11798ms
× AI-19 E: category slugs show their display name in the interface language (slug when unknown); NO_MATCH is neutral 15542ms
× an unplaced slot from before the cause existed shows the reason alone 10292ms
× AI-07 E9e: a ROOM_FULL instance shows its own reason; both locales carry the text 8367ms
× AI-16 A: TV_RETARGETED shows one neutral line in both locales; without it none renders 1132ms
× AI-07 E9g: a BED_HAS_HEADBOARD instance shows its own reason; both locales carry the text 551ms
× AI-07 E6d: shows the ROOM_TYPE cause 862ms
× AI-07 E6d: a met colour wish is a chip 607ms
× AI-07 E6d: an unmet colour wish is a warning line, hidden after a "başka öner" swap 496ms
× AI-07 E6e: lists unmet wishes above the unplaced group as plain text, and shows nothing without them 889ms
× AI-07 E6e: a receipt without unmet shows no unmet section 898ms
× AI-15/16: "Tasarımcı notları" sits under the title after the alerts, open, with kind labels and plain-text bullets; it collapses 575ms
× AI-15: no notes, no block 772ms
× AI-15: a "Başka öner" swap keeps the notes and hides the downgrade of the swapped slot 537ms
× AI-15: the request carries the UI language as locale; both locales carry the block texts 403ms
× renders a rationale note as plain text 573ms
× PICKED rows have no "Ekle" during review, but in the applied state "Ekle" adds a MANUAL item 490ms
× "Yeniden öner" asks for confirmation and then sends a NEW key with the unchanged form (M3) 86ms
× while the products load or failed there is always "Vazgeç" and "Sonra getir" (M1) 633ms
× Uygula applies once and then calls accept with the applied counts 607ms
× Uygula is disabled on a BLOCK and on the item quota, and a saved design (version bump) does not block it 927ms
× "Başka öner" shows trial-swapped cards, a non-fitting card is disabled, choosing one changes the total 603ms
× "Bütçeyi X TL aşıyor" shows whenever the added total is above the band 652ms
× rows render off with the note as plain text; turning one on adds the signed "existing items" line to the footer 495ms
× architect review 4: a suggestion that makes an unsafe overlap disables "Uygula" 442ms
× the review shows the suggestion in the NO_FIT row, joined by slotId: name, price, the change and the after-apply hint 568ms
× a malformed list is dropped, the NO_FIT row stays a plain line 627ms
× the applied card waits for the room query, then states the room-plan change; one design: no other-designs line 861ms
× a room in several designs warns that the others are not checked and asks again; a scanned room shows the re-check note 431ms
× a non-owner (room query 404) sees no card 740ms
× "Pencereyi değiştir ve tak" resizes through the room PATCH and fits the product; "Geri al" of the apply is gone, the card says it stays 1098ms
× security L2: the card shows the current product price, not the receipt price 530ms
× "Şimdi değil" hides the card and leaves the room untouched 1039ms
× renders the copy and the action for 0 931ms
× renders the copy and the action for 1 62ms
× renders the copy and the action for 2 683ms
× renders the copy and the action for 3 478ms
× renders the copy and the action for 4 83ms
× renders the copy and the action for 5 581ms
× renders the copy and the action for 6 30ms
× always has a way back to the form (S2) for 0 629ms
× always has a way back to the form (S2) for 1 518ms
× always has a way back to the form (S2) for 2 936ms
× always has a way back to the form (S2) for 3 584ms
× the reload error offers to close the panel 1298ms
× an unknown outcome offers "Sonra getir" and the editor is unlocked 405ms
× opens the form at full and pending at small 1620ms
× the review footer measures peek and clears the home indicator 8402ms
× derives run poses, is not dirty and not undoable; the stored kitchen validates without a BLOCK 7868ms
× re-derives scene, past and future for the new room; guests move exactly once; a raised slot guest keeps its height 10460ms
× 285 -> 200: adaptations are named, the wardrobe and the door block the save with their reasons 5358ms
× without the wardrobe and the door the same edit saves in one click; adaptations are applied 570ms
× A-S2: the live node is updated only once the draft has held still for ~800 ms 19ms
× a press inside the debounce window shows the errors at once and focuses them 15ms
× A-N2: Enter in the field submits the form: blocked it points at the errors, clean it saves 442ms
× owner Q3: a 2.10 m wardrobe on a 15 cm raised area under a 220 cm ceiling blocks 53ms
× owner Q3: a wall item lowered into the door frame zone blocks with its reason 21ms
× owner Q3: an item left outside a shrunk room blocks with its reason 283ms
× owner Q2: a scanned object above the new ceiling blocks 187ms
× lists at most five offenders, then "+N" 9ms
× an unchanged or out-of-range draft shows no preview 249ms
× an interior-wall door taller than the new ceiling is one line of the error block (B3, A-S1, A-S3) 25ms
× saves a dirty open design first; a design that cannot be saved (and the edit does not fix) refuses the room save (architect 4) 386ms
× review 2: a legacy too-tall design that cannot be saved still lets the ceiling be raised (the edit fixes it) 313ms
× review 4/5: a second press during the design save does nothing; autosave is held while the room saves 7ms
× maps the server errors: STRUCTURE_OPENING_INVALID, ROOM_ITEMS_ABOVE_CEILING (names the designs), ROOM_DESIGNS_CHANGED, OPENING_ABOVE_CEILING 380ms
× sets a full branch path after asynchronous tree arrival, and Tümü leaves it after refetch 8673ms
× a new catalog session restores navigation per entry key; another rail branch starts from its own memory 7080ms
× 60-B: a pointer pick of a door lowers the phone openings sheet to small 6646ms
× shows a labelled map button and deep-links to the coordinate store in the chosen city 6582ms
× shows for a floor/wall product in every editing mode, but not in the walkthrough 7898ms
× lists every member, hidden and deleted ones too, with status chips, the default and this product marked 6767ms
× opens a labelled form with the label focused, the rename note, and closes with Escape returning focus 6000ms
× shows a server FAMILY_LABEL_TAKEN as words in an alert and keeps the form open 5682ms
× unmounts the Viewport while the sheet is open and mounts it again on close 19324ms
× five open/close cycles leave exactly one Viewport mounted at the end 16949ms
× asks first when the draft is dirty; Escape in the dialog keeps editing, the confirm discards 6571ms
× keeps the sheet open and says why when the group cannot be placed 9246ms
× Uygula applies the edited draft; guests on a removed module need a confirmation first 8351ms
× cancelling the guests confirmation changes nothing 7638ms
× a barn on an interior wall shows the face choice under the stack side; face 0 is pressed for INWARD 14749ms
× INWARD_RIGHT presses Bu yüz and Sağa topla (the face matrix, viewer-relative on face 1) 455ms
× OUTWARD_LEFT presses Diğer yüz and Sağa topla (the face matrix, viewer-relative on face 1) 280ms
× OUTWARD_RIGHT presses Diğer yüz and Sola topla (the face matrix, viewer-relative on face 1) 237ms
× Diğer yüz keeps the side and saves OUTWARD_<side> on the structure opening; Bu yüz brings it back 352ms
× a side chip keeps the face; the face already set saves nothing; on face 1 "Sola topla" saves the stored RIGHT 308ms
× from NONE no face is pressed; either press saves (INWARD_ or OUTWARD_<effective side>) 352ms
× one rule: a face chip is pressed exactly when pressing it saves nothing 614ms
× a short hint under the face chips says the far face is the other side of the wall and left/right follow it (tr and en) 259ms
× a blocked side stays blocked on the far face, under the viewer-relative name, with the reason 191ms
× no face choice for a barn on an outer wall, POCKET, IN_FRAME, a hinged door, a NULL-mode door or a window-less card 412ms
× labels filters and derives stable city and vendor counts from the unfiltered list 9406ms
× writes city, vendor and category filters with replace while only category reaches the server hook 5546ms
× shows the presets, swatches, module strip, total, size and a text alternative for the view 9066ms
× changes the preset directly while clean and asks first once edited 7884ms
× adds a module at the open right end through the picker, and traps focus in it 5980ms
× reads the public system by slug without credentials and renders the configurator 8676ms
× the embedded route posts ready once the canvas exists 1652ms
× embedded, "Odaya yerleştir" asks the host to navigate instead 2374ms
× ?from= with a product of another ACTIVE system redirects to that system’s slug, keeping the query 1363ms
× a guest who places is sent to sign in with place= and compose= kept for the way back 1013ms
× a kitchen-only design does not say "no products placed" next to its configured modules (review C1) 7653ms
× one rule for the face buttons: a button is pressed exactly when pressing it saves nothing 6350ms
× "Diğer yüz" keeps the side: INWARD_RIGHT -> OUTWARD_RIGHT, INWARD_LEFT -> OUTWARD_LEFT, saved through the room PATCH on the structure opening 5512ms
× "Bu yüz" brings an OUTWARD door back to INWARD_<same side>; the face already set saves nothing 5753ms
× a side button keeps the face (OUTWARD_LEFT -> OUTWARD_RIGHT, INWARD_LEFT -> INWARD_RIGHT); the side already set saves nothing 4953ms
× the open / close button stays for a door with a side, on either face 5383ms
× no face choice for POCKET, IN_FRAME, a barn on an OUTER wall, a hinged door or a NULL-mode sliding door 8800ms
× a sliding door shows Sola topla / Sağa topla instead of the hinge chips; the title and the aç/kapat button follow 8214ms
× with swing NONE the effective side (stackHint LEFT) shows pressed; an OUTWARD door is pressed on its side and pressing it saves nothing 121ms
× a hinged door keeps the five hinge chips exactly 149ms
× a door with no product, and a SLIDING product with no slide mode, keep the hinge chips 119ms
× an interior-wall pocket door blocked for wall depth offers "Duvarı 12,5 cm yap" in the sheet picker; the action PATCHes that wall only 117ms
× the aç/kapat button stays for a sliding door and toggles the open flag that drives the slide animation 6399ms
× shows the picker above the options, and choosing a sibling replaces the URL and resets the gallery 5901ms
× openings sends the cached revision and keeps typed values on conflict for retry 6950ms
× structures sends the cached revision and keeps typed values on conflict for retry 297ms
× draft Confirm 409: kept draft and finish cleanup 730ms
× draft Confirm 409: shrunk draft and finish cleanup 337ms
× draft Confirm 409: overlap draft and finish cleanup 330ms
× draft Confirm 409: removed draft and finish cleanup 145ms
× openings reload hint on refresh failure preserves entered values 7ms
× structures reload hint on refresh failure preserves entered values 48ms
× structure validation details use the specific localized issue 74ms
× keyboard focus selects an opening card; leaving the tab clears it 37ms
× lists live canonical keys, shows the saved keys, edits with an array and resets from refreshed mesh data 5263ms
× shows the localized capture key error for create and edit (en) 21ms
× shows the localized capture key error for create and edit (tr) 17ms
```

### api-e2e

`(cd apps/api && RATE_LIMIT_ENABLED=false npx --no-install vitest run -c vitest.e2e.config.ts test/modular-systems.e2e.ts test/modular-guard.e2e.ts)`

Test Files  2 failed (2)
Tests  1 failed | 13 passed | 36 skipped (50)

Failures / first available diagnostic lines (runner sometimes did not reach detailed error reporting):

```text
Error: failed with status code 500
× GET and save report features.modular from MODULAR_ENABLED (false by default) 30697ms
FAIL  test/modular-systems.e2e.ts > MOD-1b modular systems
Error: Hook timed out in 60000ms.
FAIL  test/modular-guard.e2e.ts > MOD-1a modular flag, composition refusals and share filter > GET and save report features.modular from MODULAR_ENABLED (false by default)
Error: Test timed out in 30000ms.
```

### playwright

`E2E_BASE_URL=http://localhost:5474 E2E_REQUIRE_MODULAR=1 pnpm exec playwright test --config ../../../_scratch/67/playwright.config.ts --workers=1`

4 failed
2 skipped
4 did not run

Failures / first available diagnostic lines (runner sometimes did not reach detailed error reporting):

```text
Error: browserType.launch: Target page, context or browser has been closed
- [pid=53166] exception while trying to kill process: Error: kill EPERM
Error: browserType.launch: Target page, context or browser has been closed
- [pid=53306] exception while trying to kill process: Error: kill EPERM
Error: browserType.launch: Target page, context or browser has been closed
- [pid=53621] exception while trying to kill process: Error: kill EPERM
Error: browserType.launch: Target page, context or browser has been closed
- [pid=53679] exception while trying to kill process: Error: kill EPERM
```

Playwright used unchanged assertion bodies copied into scratch with an automatic context route guard allowing only localhost/127.0.0.1 ports 3301/5474. Both mobile and desktop projects: admin authoring and configurator scenario failed at browser launch (`Target page, context or browser has been closed`, EPERM); 0 passed, 4 failed, 2 skipped, 4 did not run. The two flag-off cases were intentionally skipped. Analyst/remaining serial scenarios did not run. No visual product verdict is possible.

## Independent manual re-check

`recheck.cjs` attempts the real Bagley configurator with the same network guard. Sandbox launch failed; an approved escalated retry reached `page.goto` but timed out after 20000 ms loading localhost:5474/configure/bagley. No DOM assertion completed. The script does not cover the remaining steps: they are explicitly unverified, not inherited passes from Claude.

| Step | Result | Evidence / limitation |
|---|---|---|
| A1 | Atlandı | Not reached; no independent evidence. |
| A2 | Atlandı | Not reached; no independent evidence. |
| A3 | Atlandı | Not reached; no independent evidence. |
| A4 | Atlandı | Browser launch/navigation blocked; no independent assertion. 3D appearance not checked. |
| A5 | Atlandı | Not reached; no independent evidence. |
| P1 | Atlandı | Not reached; no independent evidence. |
| P2 | Atlandı | Not reached; no independent evidence. |
| C1 | Atlandı | Bagley navigation timed out; price/DOM not asserted. |
| C2 | Atlandı | Not reached; no independent evidence. |
| C3 | Atlandı | Not reached; no independent evidence. |
| C4 | Atlandı | Not reached; no independent evidence. |
| C5 | Atlandı | Not reached; no independent evidence. |
| C6 | Atlandı | Not reached; no independent evidence. |
| E1 | Atlandı | Not reached; no independent evidence. |
| E2 | Atlandı | Not reached; no independent evidence. |
| E3 | Atlandı | Not reached; no independent evidence. |
| E4 | Atlandı | Not reached; no independent evidence. |
| E5 | Atlandı | Not reached; no independent evidence. |
| E6 | Atlandı | Not reached; no independent evidence. |
| E7 | Atlandı | Not reached; no independent evidence. |
| E8 | Atlandı | Not reached; no independent evidence. |
| E9 | Atlandı | Not reached; no independent evidence. |
| E10 | Atlandı | Not reached; no independent evidence. |
| N1 | Atlandı | Native dev build not run. |
| N2 | Atlandı | Native dev build not run. |

## Root-cause investigation (independent read-only reviewer)

| Finding | Code / mechanism | Classification and spec |
|---|---|---|
| A4 top view | `apps/web/src/admin/modular/ModularPresetCanvas.tsx:81` TopCamera looks at cx/cz; lines 104–117 replace Stage lighting and keep OrbitControls without matching target. Controls can overwrite the intended camera target. | MOD preview defect reported previously; camera/lighting suspects, exact cause **unproven** here. MOD-2-admin-authoring.md:138: “Top-view toggle: an orthographic camera, used to check gaps against the 1 cm rule”. |
| E2 group outline | `apps/web/src/editor/three/Viewport.tsx:179` uses selected={item.id === selectedId}; PlacedItemMesh.tsx:218–222 draws per-item outline. editor.store.ts:5771–5780 also sets selectedCompositionId, unused by outline. | MOD affordance gap from existing item rendering. MOD-3-configurator.md:160: “selectedId stays on the tapped member.” This specifies identity, **not** an intentional absence of group outline. |
| E3 rotation drift | editor.store.ts:5733 → transformGroup → modularEditing.ts:130 relayoutGroup → compositions.ts:1346–1353 clampComposition snaps/clamps bounds on each turn. Opposite rotation does not undo prior translation. Pure rotateComposition at :1281 is invertible. | General wall-clamp behavior applied to MOD. MOD-3-configurator.md:185–186 specifies snapFootprintToWalls / clampFootprintToPolygon on the bounding rectangle. Exact 50 cm not reproduced. |
| E6 removal drift | compositions.ts:680 removeModule preserves surviving neighbour transform at :710–714; editor.store.ts:5717 then relayouts and wall-snaps. Snap threshold 0.12 m is consistent with reported 0.1075 m, not proof. | Likely MOD integration contract conflict. MOD-00-modular-configurator.md:256: “moves the anchor to a surviving neighbour **without moving it**”. Re-anchoring itself is not the culprit; exact geometry unverified. |
| C6 module banner | ConfiguratorPage.tsx:72–76 passes place=productId and compose; RoomsPage.tsx:61–68 fetches product name, :150 uses it in placement.choose. | Existing room-picker copy reused by MOD; handoff is not thereby broken. MOD-3-configurator.md:99–100: “navigate to the existing /rooms?place= flow, with ?compose= carried along”. Composition-specific copy is unspecified. |

Paths without a prefix above are under apps/web/src/editor, packages/scene-engine/src, or docs/tasks/catalog as appropriate; ConfiguratorPage is under apps/web/src/configurator and RoomsPage under apps/web/src/pages.

## Remaining work / caveats

Run build then typecheck sequentially; re-run suites with bounded workers after host recovery, verify fixture cleanup and perform A1–E10 with a new design in Salon (test). No migrations, seed reset, live access, paid calls, commit, or manual-design edits were performed. Browser network guard deliberately blocks assets outside allowed ports, so any future visual assessment needs suitable local assets.

After daemon recovery, pnpm-lock.yaml contained a 19-line @pnpm/exe package-manager change absent from the initial status. No intentional dependency edit/install was performed; origin of the concurrent/tooling change is uncertain and it was left intact rather than overwriting possible external work. Final aggregate absence does not prove old runner processes have exited.
