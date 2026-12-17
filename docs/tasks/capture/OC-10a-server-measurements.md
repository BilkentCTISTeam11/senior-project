# OC-10a: measurements on the live server

Status: first measurement, 2026-11-15. Spec: [OC-10a-photo-model-job.md](OC-10a-photo-model-job.md) (parts 3b, 3c, "Open points
for part 3c").

## Six-view render of the Corta chair (part 3b)

Run by hand in a temporary container from the live Blender image (`renoda/blender:534f7591fb9f`, Blender 5.2.2 LTS), with
the runner's limits: `--network none --cpus 2 --memory 4g`, `--threads 2`, `render.py` in its production form, six views at
768 px and 48 samples, the model `corta-frame-6/round-0/model.glb` (289 964 bytes, 6 680 triangles). The live application,
its containers and its database were not touched; the container and the files under `/tmp` were removed afterwards.

| What | Value |
| --- | --- |
| Wall time, six views | 141 s (about 24 s a view) |
| Peak memory of the container (`memory.peak`) | 975 MB |
| PNG sizes | 579 to 603 kB each (cap 1.5 MiB) |
| Exit code | 0 |
| Studio lights in the image | present: `studiolights/world/studio.exr`, `interior.exr` |

Consequences:

- The old 180 s limit would have left 39 s of margin on this light model; the per-job limit of 480 s stays. The worker
  deadline rule "2 x measured, not below 480 s + 120 s" gives 600 s.
- Local, held to two threads: 146 s. The server is no slower than the development machine at two threads.
- The lighting is the same as in local renders, so no fallback light is used on the server.

Still to measure: a product with large textured surfaces (PNG size against the cap, memory), the build's time and memory in
a container from the api image at 1 GB, and both images building with the `@keyif/photo-model` package.
