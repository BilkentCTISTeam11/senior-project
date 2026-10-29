# Codex task — M8-01b on-device detector (dev only)

Worktree: `~/projects/keyif-mobile-m8` (branch `feature/mobile-m8`). Check `pwd` and `git branch --show-current`
before editing. Do not use any other worktree.

## Read first
1. `docs/tasks/mobile/M8-01b-on-device-detector.md`: the spec. Implement all of it, including any "Architect
   review" section, which overrides earlier text.
2. Prior art that this task extends:
   - `M8-02-frame-tap-probe.md` (frame tap, probe, DEBUG patterns);
   - `M8-08-colour-sampling.md` (a frame consumer);
   - `M8-19-scan-mark-items.md` (marks, placement, reseat);
   - the matching `-verification.md` files, which explain how the Swift tests and simulator builds run.

## Restrictions
- No npm or CocoaPods dependencies.
- No physical-device build, install or signing. Prebuild and simulator-only builds are fine.
- Never start Metro on port 8081. No Metro is needed.
- No API, worker, dev-DB, migration, e2e or storage commands.
- Never save, print, log or serialize camera pixels or buffers (see the spec's privacy section).
- **Model file:**
  - copy it only from `/tmp/keyif-m8-01b-model/RenodaDetector.mlmodelc` into
    `apps/mobile/modules/capabilities/ios/Detector/` for the "with model" build;
  - it must be gitignored and must never be staged.
  - It is the 48-class pilot dry-run model. The final 61-class model replaces it later, and nothing may hard-code the
    class count.
- Scratch files go under `/tmp/keyif-m8-01b-*`.
- Do not commit. Do not touch unrelated files. Preserve existing behaviour when the detector is off.

## Done means
- **Checks:**
  - mobile `eslint`, `typecheck` and `jest` pass;
  - the new Swift tests pass;
  - `expo prebuild --platform ios` and the simulator pod `xcodebuild` succeed, both without the model and with it;
  - a Release simulator build, if feasible, shows no detector symbols.
- `docs/tasks/mobile/M8-01b-verification.md` lists the commands, results and any deviation from the spec, with the
  reason.
- `git status` shows only the intended files. The model folder is ignored.
- Use independent reviewer sub-agents if available: Swift/mobile, and privacy for the no-pixels rule. Fix their
  findings before finishing.
- **Final message (in Turkish, short):**
  - changed files;
  - test and build results;
  - open risks;
  - anything the owner must do on the device.
