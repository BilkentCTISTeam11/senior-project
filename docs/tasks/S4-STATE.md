# S4 — state after S5 rebase

Session: S4 demo vendor (`~/projects/handoffs/04-satici-demo/HANDOFF.md`), ClickUp z8tj1j71zt. Worktree
`.claude/worktrees/s4`, branch `feature/s4-vendor-host`, PR #221 (last observed open). Spec `docs/tasks/S4-01-demo-vendor.md`,
evidence `docs/tasks/S4-01-validation.md`.

## Done

- S4-01 implemented, reviewed (architect, 2 code/security reviews, late review) and committed: partner-only sign-in
  for `renoda-ornek-magaza` in production, hidden from every public surface, `planHidden`, `.invalid` mail drop,
  guarded idempotent `seed:panel-demo` (18 CC0 products with rendered images, 3 "Örnek" customers/designs/threads).
- Production-mode smoke, CI-env e2e, panel screenshots: see the validation doc.
- Pushed (owner ran the push), PR #221 opened. Rebased once onto S3/S2 main (`32e3458b9`), force-pushed by the owner
  (`282a944f4`).
- Partner cut-over (owner approved; owner deploys later, NOT run): `/srv/renoda/app/infra/.env.production` edited:
  `SURFACE_ENFORCEMENT=enforce`, `SURFACE_DEFAULT=consumer`, `PARTNER_PUBLIC_URL=https://partner.renoda.app`,
  `LEGACY_PANEL_REDIRECTS=on`, `VITE_SURFACE_HOSTS …;default=consumer`. Backup:
  `/srv/renoda/app/infra/.env.production.bak-2026-12-08-s4`. Takes effect on the next `infra/deploy.sh` by anyone.
- Owner answers: wrong-surface warnings since 2026-12-03 = 0; add `SURFACE_DEFAULT=consumer` = yes; deploy = owner at
  the end; merge PR #221 when CI is green.

## S5 follow-up completed locally

- Rebased S4 onto main `b47b96c47` (PR #220). Preserved both the public test-vendor predicates and the
  display-only snapshot checks on item and surface lines.
- Applied and verified the S5 migration on `keyif_s4` and `keyif_s4_e2e`. Two consecutive demo seeds proved
  idempotence. The demo vendor is a test vendor and all 18 products are outside the display-only predicate.
- Corrected the nine backwards-facing Kenney demo GLBs, verified the studio render parity and reseeded locally.
- Passed the local partner panel browser check with `isTest: true` and verified three design-attachment replies.
- Passed the independent reviews and final checks. See `S4-01-validation.md` for counts and screenshots.

## Pending

- The owner runs the force-with-lease push. The last recorded remote tip is
  `282a944f4f6cb83bd6c819067cfa9551bec956bc`.
- PR #221 CI needs to run on the rebased branch before merge.
- Staging/live seed remains a separate task requiring a spec, the owner's go and a backup. The seed targets
  local environments.
- Landing (S3) `LANDING_HOST` is still part of the owner's live deployment step.
