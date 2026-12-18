# Sculta `forma` 0.4.6 (vendored, OC-17 part B2)

Sculta is by wrong-nebula, licensed GPL-3.0-or-later (`LICENSE` here; `Cargo.toml` of the source says
`license = "GPL-3.0-or-later"`). We run the unmodified upstream binary as a separate process in the `sculpt` sidecar
(`infra/docker/sculpt.Dockerfile`); it is never linked into our code and never shipped to devices or browsers. The source
of exactly this release is kept here so the corresponding source travels with the binary.

| File | What | sha256 |
|---|---|---|
| `forma-linux-x86_64-musl-0.4.6.tar.gz` | release asset, https://github.com/wrong-nebula/sculta/releases/download/v0.4.6/forma-linux-x86_64-musl.tar.gz (GitHub's recorded asset digest is the same) | `28716daf052b2cbb61773b75af420fb7f5ccf04e3617fb230baa583d2966fcd4` |
| member `forma` of that tarball | the binary installed at `/opt/forma/forma` (static-pie, x86-64, stripped; 3 162 984 bytes) | `e6d845b1abe43d9f451cdbc8d310b336783b13895e4e7dd2a5cb284b6d88067b` |
| `sculta-0.4.6-source.tar.gz` | source of tag v0.4.6, https://github.com/wrong-nebula/sculta/archive/refs/tags/v0.4.6.tar.gz (commit `48d3a9879a6b3662c47b7647edee0e91d1ef3d6c`, from `git get-tar-commit-id`) | `66a0a325c7e7391ad8e2dfd92cc96bfec973f6e72e68e56cc74ff317089afb79` |
| `LICENSE` | `sculta-0.4.6/LICENSE` from the source tarball (GNU GPL v3 text) | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` |
| `spec-0.4.6.txt` | one header line, then the output of `forma spec` of the pinned binary, byte for byte | body (after the first line) `490c058375d8074cabb1f0fe84a030d2c796797bcc57c0a78d8a71063ec6036e` |

- Release published 2026-12-07T06:24:26Z. Binary tarball fetched 2026-12-13 (F0); source tarball fetched once on 2026-12-14
  (owner-approved build-prep fetch). The LICENSE was taken from that source tarball, not fetched separately.
- GitHub's tag archives are not promised to be byte-stable; the copy here is the reference. Do not re-download it to
  "refresh" it: a different sha is a different file.
- Updating forma means: new release asset and source tarball here, new shas in this file, in
  `infra/docker/sculpt.Dockerfile`, `infra/docker/sculpt-runner.py`, `apps/worker/src/photo-model/sculpt-local.ts`
  (`FORMA_*`), `apps/worker/src/config.ts` (`FORMA_PINNED_SHA256`) and `THIRD_PARTY_NOTICES.md`.
