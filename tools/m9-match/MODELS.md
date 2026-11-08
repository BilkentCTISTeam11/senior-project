# Model licence record (M9-1b2)

Filled at the first load. Apache-2.0 models only; DINOv3 and non-commercial weights are excluded.

| Key | Hugging Face id | Licence (model card, 2026-11-08) | Params | Dim (config) | Commit hash (revision) | Date loaded | Dim confirmed on load |
|---|---|---|---|---|---|---|---|
| `siglip2` | https://huggingface.co/google/siglip2-base-patch16-224 | Apache-2.0 | about 0.4 B (with text tower) | 768 | `75de2d55ec2d0b4efc50b3e9ad70dba96a7b2fa2` | 2026-11-08 | yes (768, mps, 26 img/s) |
| `dinov2` | https://huggingface.co/facebook/dinov2-base | Apache-2.0 | 86.6 M | 768 | `f9e44c814b77203eaa57a6bdbbd535f21ede1415` | 2026-11-08 | yes (768, mps, 41 img/s) |

`python -m m9_match embed` writes `model_id`, `revision` (the commit hash read from the loaded config, or `--revision`) and `dim`
into `~/m9-match-data/embeddings/<key>/meta.json` and refuses to mix a different model, revision or dimension into the same
directory. Copy those values here after the first run, and pin `--revision` for later runs.
