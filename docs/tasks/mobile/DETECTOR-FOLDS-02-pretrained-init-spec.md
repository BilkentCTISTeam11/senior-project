# DETECTOR-FOLDS-02 — Pretrained-init A/B on fold 1

Owner approval: 2026-11-08 ("bu önerini de plana ekleyelim") and 2026-11-09 ("önerini uygulayalım fold 5
bitince"). This is the follow-up from `DETECTOR-FOLDS-01-spec.md` section 16.

## 1. Goal

Measure whether starting YOLOX-S from the official COCO-pretrained weights beats from-scratch training on
store videos. Only the init changes: same export `folds-2026-11-f1`, 65 classes, `full` profile (150
epochs), seed 20261017 and final EMA.

The baseline is `yolox-folds-2026-11-f1-full-v1`.

The comparison uses val only: store-val, plus public-val with the shared-61 figure. The A/B run never
evaluates test (FOLDS-01 section 13: test is never used to choose).

## 2. Current code (verified)

- `ml/detector-train/src/renoda_train/exp.py`
  - Docstring: "no downloader or pretrained-weight path".
  - `get_model()` builds `YOLOPAFPN` and the custom `make_head_class(YOLOXHead)` with
    `bg_cls_weight`, then calls `initialize_biases(1e-2)`.
- `train.py` `_fit`
  - `options = dict(PROFILES[profile], input_size, seed)`.
  - `contract = dict(export_sha256, classes_sha256, categories, settings=options)` and
    `config_sha = digest(contract)`.
  - The run id comes from export, profile and the optional `--run-suffix`.
  - The ledger row in `runs.jsonl` records `config_sha256`.
  - On resume, the model is loaded from the private checkpoint.
- `cli.py fit`: `--export`, `--profile`, `--resume`, `--allow-tainted-val`, `--run-suffix`.
- Training runs inside `offline()`, with no network access.

## 3. Changes

### 3.1 Pinned weight registry (`exp.py`)

```python
PRETRAINED = {
    "yolox_s_coco": dict(file="yolox_s.pth", sha256="<filled after the verified download>",
                         source="<official release URL>", licence="Apache-2.0 (YOLOX); see section 5"),
}
```

- **Root.** The weight root is `RENODA_WEIGHTS_ROOT`, default `~/renoda/weights`. It sits outside the
  encrypted data container: these are public weights, not training data. Directory mode 700, file mode
  600.
- **No downloader in code.** The file is placed once by the orchestrator (section 6).
- **`load_pretrained(model, name)`:**
  1. **Look up.** Unknown name → `UnknownPretrained`. Missing file → `PretrainedUnavailable`.
  2. **Hash.** Compute sha256 of the file; a mismatch raises `PretrainedDigestMismatch`. Hashing
     happens before any `torch.load`.
  3. **Load.** `torch.load(path, map_location='cpu', weights_only=True)`. Take `ckpt['model']` if
     present, else the dict itself. Anything that is not a mapping of names to tensors raises
     `PretrainedFormat`.
  4. **Copy matching weights.** Copy every key whose name and shape both match `model.state_dict()`.
  5. **Allowed misses.** A model key may be skipped only when it is one of `head.cls_preds.{0,1,2}.weight`
     or `.bias` (80 vs 65 classes), or a key the custom head adds. Any other missing or mismatched key
     raises `PretrainedIncompatible`, with key names only (no values).
  6. **Remaining keys.** Keys in the checkpoint but not in the model, or of another shape, are ignored and
     counted.
  7. **Keep the bias init.** Skipped `cls_preds` keep the `initialize_biases(1e-2)` init, because loading
     happens after `get_model()`.
  8. **Return** `dict(loaded=n, skipped=[...names], unused=n, sha256=...)`.

### 3.2 Trainer (`train.py`)

- **New argument.** `fit(..., init=None)`; `init` is a key of `PRETRAINED` or `None`.
- **Contract.** When `init` is set, `options['init'] = dict(name=init, sha256=PRETRAINED[init]['sha256'])`
  goes into `settings`. This changes `config_sha`, so a pretrained run can never be confused with or
  resumed as a scratch run.
- **Run id.** `init` requires `--run-suffix` (else `InitRequiresRunSuffix`), so the baseline run id
  cannot be reused.
- **Fresh runs.** After `model = experiment.get_model().to(device)` and before the optimizer and EMA are
  created, call `load_pretrained(model, init)`. Then create the EMA from the loaded model (the current
  order is: model, then optimizer, then EMA, so `load_pretrained` goes right after `get_model()`).
- **Resume.** Do not call `load_pretrained`; the checkpoint already holds the weights. The contract check
  guarantees the same init.
- **Recording.** Write the load summary (counts and skipped key names only) to `status.json` as
  `init_report` and to `model.json`.
- **Scratch runs are unchanged.** With `init=None`, `options` has no `init` key, so the `config_sha` of
  existing runs stays the same. Test: digest of the scratch contract before and after the change.

### 3.3 CLI (`cli.py`)

`fit --init {yolox_s_coco}` (choices from `PRETRAINED`). Validation lives in the trainer, so programmatic
use is covered too.

### 3.4 `exp.py` docstring

Update it to: "no downloader; optional pinned pretrained init (sha256-verified local file)".

## 4. Tests (synthetic, no real data, no GPU)

1. **Load path.** A fake checkpoint saved with `torch.save` from a model built with 80 classes:
   - it loads into a 65-class model;
   - only the `cls_preds` keys are skipped;
   - the `cls_preds` bias equals the `initialize_biases` value;
   - a backbone tensor equals the source tensor.
2. **Digest mismatch.** Raises `PretrainedDigestMismatch`, and `torch.load` is not called (monkeypatch).
3. **Incompatible checkpoint.** A checkpoint missing a backbone key, or with a wrong backbone shape,
   raises `PretrainedIncompatible`.
4. **Bad format.** A non-tensor payload raises `PretrainedFormat` (`weights_only=True` path).
5. **Contract.**
   - The scratch contract digest is unchanged (golden value computed from the current code).
   - The init contract digest differs.
   - `init` without `run_suffix` raises.
6. **Resume.** A resume of an init run does not call `load_pretrained`, and the contract mismatch path
   still raises `CheckpointContractMismatch`.
7. **CLI.** `--init` parses, and an unknown name exits non-zero.

Tests patch `PRETRAINED` to a temporary file and hash; the real sha is never needed in tests.

## 5. Licence and provenance (before download)

- **What to record.** Write the result in `docs/tasks/mobile/DETECTOR-FOLDS-02-licence.md`:
  - the licence of the YOLOX repository and of the weights;
  - the COCO annotation and image licence notes;
  - the official URL and release tag;
  - the file size;
  - sha256 computed on the server after download;
  - whether an official checksum exists.
- **Shipping.** A model fine-tuned from COCO weights is shipped only after the owner has read that note.
  The A/B itself is an internal experiment.

## 6. Run procedure (orchestrator, after deploy)

1. **Download.** Download `yolox_s.pth` from the official GitHub release only, on the server, into
   `~/renoda/weights/` (mode 600). Record its size and sha256, then put the sha into `PRETRAINED` in a
   follow-up commit. The file never enters git.
2. **Deploy.** `deploy_detector.sh --commit <c>` (with `COPYFILE_DISABLE=1`). Verify the tree sha and
   the server pytest.
3. **Fit.** Make sure no other GPU job is running (coordinate with M9 / renoda-m9-23). Then, in tmux:
   `renoda-train fit --export folds-2026-11-f1 --profile full --run-suffix pretrained-v1 --init yolox_s_coco`.
   Expected time: about 5 h.
4. **Evaluate.** `renoda-train evaluate --run yolox-folds-2026-11-f1-full-pretrained-v1 --split val --classes-subset 61`.
   No test evaluation.
5. **Report.** Counts only: the init report, epoch times, and val metrics against the baseline.

## 7. Decision rule

Adopt pretrained for the final 60-video model if both hold:

- store-val ok-class mAP50 is above the baseline's (0.302) by more than the width of noise. Concretely: an
  improvement of at least 0.05 absolute and outside the baseline's store-val 95% CI upper bound for
  ok-class mAP50 when that CI is defined; otherwise use the 0.05 threshold alone;
- public-val shared-61 mAP50 does not drop by more than 0.01 (baseline f1: 0.330).

Otherwise keep from-scratch training. The owner makes the final call.

## 8. Out of scope

- Larger models or input sizes.
- Hyper-parameter changes (learning rate, warmup) for fine-tuning. Same settings as the baseline keep the
  comparison clean; if pretrained wins, a fine-tune learning-rate sweep can follow as its own spec.
- Folds 2–5 with pretrained.
- The final 60-video model.

## 9. Architect review 2026-11-09 (APPROVE WITH CHANGES): binding amendments

These override sections 3–7 where they differ.

1. **Allowed misses.** Exactly `head.cls_preds.{0,1,2}.{weight,bias}`, and only when they are present
   with a mismatched shape. The custom head adds no keys. Every other model key, BN buffers included,
   must be present with an identical shape. A missing `cls_preds` key, or one whose shape matches, raises
   `PretrainedIncompatible`.
2. **Format.**
   - Read the file bytes once, compute sha256 on them, then `torch.load(io.BytesIO(data),
     map_location='cpu', weights_only=True)`.
   - Use `ckpt['model']` if present, else the dict itself. It must map `str` to finite tensors.
   - Ignore other entries (`optimizer`, `start_epoch`); never load them.
   - Any load error, including `UnpicklingError`, becomes `PretrainedFormat`. Never fall back to
     `weights_only=False`.
3. **Registry.**
   - `PRETRAINED` lives in a torch-free module (`renoda_train/pretrained_registry.py`), so the CLI can
     read the choices without importing torch.
   - A sha that is not 64 lowercase hex characters raises `PretrainedUnpinned` inside `fit`, before the
     run directory or the ledger row is written.
   - The real sha is committed after the server download, before the deploy that runs the A/B.
4. **Provenance and resume.**
   - Write `init` (name and sha256) into the `runs.jsonl` row.
   - Write `init_report` into `model.json` (preserved across resume) and copy it into `status.json`.
   - Resume requires the same `--init`. Without it the result is `RunProvenanceMismatch`; test this.
   - Check that the evaluate and report code tolerate the new `model.json` key.
5. **Tests (additions to section 4).**
   - Add an injectable `pretrained_loader` to `fit`/`_fit`. A fit-level test checks that it is called
     exactly once, after `get_model` and before `ema_factory`, and never on resume.
   - After the load, the optimizer parameter ids are unchanged and the EMA equals the loaded weights.
   - BN buffers load.
   - A checkpoint with extra `optimizer` and `start_epoch` entries loads, and a bare state dict loads.
   - A non-finite tensor raises.
   - The loader does not consume RNG: the torch, NumPy and Python RNG state is equal before and after.
   - The golden scratch digest is computed on the unmodified HEAD.
6. **CLI.** `--init` is passed through to `fit`.
7. **Paired comparison.** New read-only command
   `renoda-train ab-compare --run A --baseline B --split val`. It runs inference for both checkpoints
   (EMA) on the same store-val images, then draws the same video resamples for both (1000 draws, the
   existing `_bootstrap` machinery and seed). Its output:
   - the ok-class mAP50 delta, with its paired 95% CI and the number of undefined draws;
   - public-val mAP50 for both runs (all 65 classes and the shared 61);
   - counts only.
8. **Decision rule (replaces section 7).**
   - **Adopt pretrained** if the store-val ok-class mAP50 delta is ≥ 0.05 and the paired CI lower bound
     is > 0, and public-val shared-61 does not drop by more than 0.02 (non-inferiority).
   - **Inconclusive, keep scratch, owner decides** if the paired bootstrap is undefined.
   - **Report caveats:**
     - Single seed for each arm, so seed variance is unknown.
     - Learning rate and warmup were tuned for scratch, so "no win" only means "no win at the baseline
       settings".
     - The final-EMA number is the decision metric. Also report the eval-interval curves (every 5 epochs)
       for both runs.
9. **Normalisation check.** Before the run, confirm that the input normalisation recorded in
   `model.json` (BGR, 0–255, no mean/std) matches YOLOX 0.1.1rc0, which the official checkpoint was
   trained with. A mismatch blocks the run.

## 10. Result (2026-11-10, `ab-compare --split val`)

- **Run.** `yolox-folds-2026-11-f1-full-pretrained-v1` against the baseline `yolox-folds-2026-11-f1-full-v1`.
  - Fit time: 5.3 h. Some epochs were slower while a concurrent Blender job loaded the CPU.
  - Init report: 456 tensors loaded. The only skipped tensors were the 6 `head.cls_preds` tensors.
- **Store-val** (12 videos, 26 ok classes, 1000 paired draws, 0 undefined, 76 partial):
  - ok-class mAP50: 0.361 for the run and 0.302 for the baseline;
  - delta +0.059, paired 95% CI [0.041, 0.071].
- **Public-val** mAP50, all 65 classes and the shared 61 alike: 0.414 for the run and 0.330 for the baseline
  (+0.085).
- **Verdict: `adopt`.** The delta is ≥ 0.05, the CI lower bound is > 0, and public-val did not drop.
- **Caveats.**
  - Each arm used a single seed.
  - The learning rate and warmup were tuned for scratch training.
  - The CI lower bound (0.041) is below the 0.05 threshold, so the size of the gain is less certain than
    its sign.
- **Shipping.** A COCO-initialised model is shipped only after the owner has read
  `DETECTOR-FOLDS-02-licence.md` and decided.
