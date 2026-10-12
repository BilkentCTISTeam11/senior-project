# M8-18b — Training box setup and GPU benchmark

Status: done 2026-10-12. Context: owner decision 17 in [M8-00-plan.md](M8-00-plan.md) (consented training
videos live only on this machine), [M8-18a-results.md](M8-18a-results.md) (data and licence audit).

## Machine
| Item | Value |
|---|---|
| Host | `ai-server`, headless Ubuntu 26.04.1; LAN `192.168.1.114` (DHCP, may change), Tailscale name `ai-server` |
| Hardware | 16 cores, 29 GiB RAM, RTX 4070 Ti 12 GiB (compute only; display on the AMD iGPU), 1 TB NVMe |
| Driver | NVIDIA 595.99.02 open, Canonical-signed modules, Secure Boot on |
| Access | SSH key-only (password auth already off). ufw: SSH from 192.168.1.0/24 and all of `tailscale0` |
| Python | uv 0.13, Python 3.12 venv at `~/renoda/.venv`, torch 2.11.0+cu128 |
| Detector code | `~/renoda/YOLOX` (Megvii, Apache-2.0, commit 6ddff48), not installed; used through `sys.path` |
| Spike tools | `~/renoda/spike-tools` (code from `/tmp/keyif-spike/scripts`, no data) |

## Data layout and privacy
- `~/renoda-veri`: LUKS2 file container `/srv/renoda-veri.img` (500 GB), ext4, mode 700. It holds the only copies of
  consented videos, frames and private labels.
  - After each reboot the owner unlocks it with `sudo renoda-veri-ac`; `sudo renoda-veri-kapat` locks it.
  - Agents never `sudo` and never know the passphrase.
- `~/renoda`: code, virtualenvs, public datasets (Open Images / LVIS commercial-OK subsets) and model checkpoints.
- **Agent rule:** agents run scripts over SSH but never open, print, copy off the machine or upload pixels from
  `~/renoda-veri`. Only label files, counts and metrics leave it.
- The review server binds `127.0.0.1` only. The owner opens it through
  `ssh -L 8765:127.0.0.1:8765 ulas@ai-server`.
- Setup script: `~/renoda-setup/renoda-setup.sh`. It covers the driver, ffmpeg, Tailscale, ufw, the container and
  the helpers.
- Found 2026-10-12: an unencrypted 8 GB `/swap.img` and apport crash dumps could spill pixels to the plain disk.
  `~/renoda-setup/renoda-harden.sh` (owner, sudo) replaces swap with zram and turns crash dumps off. `/tmp` is
  already tmpfs.
- The Mac spike folder `/tmp/keyif-spike` holds no frames or videos; it was checked for image and video files on
  2026-10-12.

## Public data (2026-10-12)
- `~/renoda/data/public/manifest.jsonl`: 120,416 commercial-OK images selected by the M8-18a filters. Each row
  carries its licence, author and classes.
  - Open Images: 107,433 train, 1,720 validation and 4,979 test, all CC BY 2.0.
  - LVIS/COCO: 5,312 train and 972 val, with licence IDs 4, 5 and 7.
- `images/<source>/<split>/<id>.jpg`: all 120,416 downloaded, 0 failures, 35.1 GB in 60 minutes. Checksums are in
  `images/sha256.tsv`.
- Script: `~/renoda/tools/public_download.py` (manifest + resumable fetch).

## GPU benchmark (2026-10-12)
YOLOX-S, random init, 8 classes, 640×640, fp16 autocast, SGD. Synthetic tensors with 12 boxes per image.
**Measured GPU-only:** no data loading, Mosaic or MixUp.

| Batch | img/s | Peak memory |
|---|---|---|
| 8 | 162.9 | 1.6 GiB |
| 16 | 161.8 | 3.2 GiB |
| 24 | 158.1 | 4.7 GiB |
| 32 | 150.3 | 6.2 GiB |

The card drew ~118 W and reached 45 °C.

**Planning estimate:** real training is assumed at 80–140 img/s once data loading and augmentation run on the
16 CPU cores. That figure is an assumption until the first real-data run.

| Run | Image-visits | Hours (×1.25 overhead) |
|---|---|---|
| 40,000 images × 150 epochs | 6.0 M | 15–26 h |
| 40,000 images × 300 epochs | 12.0 M | 30–52 h |
| Home pilot fine-tune, ~5,000 frames × 100 epochs | 0.5 M | 1.2–2.2 h |

These replace the M8-18a planning ranges for this machine. M8-18a assumed 40–100 img/s on an RTX 4090.

## Next
1. **Owner decision:** whether the grey-licence teacher models (Grounding DINO / OWLv2 / Florence-2 /
   D-FINE-O365) may pre-label training frames for owner correction. The alternatives are clean-only pre-labels or
   manual labels.
2. **Spec M8-18c:** a multi-home labelling pipeline built from the spike tools. It needs per-home folders, a
   train/test flag, the training class list, home-grouped splits, a labels ledger, YOLOX/COCO export with ignore
   masks and a deletion-on-request command.
3. Public data download (commercial-OK OI/LVIS IDs from M8-18a) into `~/renoda/data/public`.

## Labelling pipeline smoke test (2026-10-12)
- `renoda-data` (M8-18c part 1) is deployed at `~/renoda/detector-data`. Teacher weights are in `~/renoda/models`
  (3.0 GB, revisions in `model-revisions.json`).
- A synthetic 10-keyframe training home ran end to end on the encrypted root with DINO, OWLv2 and Florence-2 on CUDA:
  48 s wall time including model loads, 4.6 GiB peak VRAM. It was then forgotten.
- Two dependency fixes were found on the GPU box: torchvision must come from the cu128 index, and OWLv2 needs
  `scipy`. Mocked teachers in the Mac tests could not catch either.
- Self-test tombstones `selftest*` (E95–E99) remain in `ledger/forgotten.jsonl`. They hold no content.
