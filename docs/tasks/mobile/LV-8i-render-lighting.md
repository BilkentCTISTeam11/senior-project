# LV-8i — render lighting (a Render action where every light works)

Status: spec rev 1 (2026-11-15), not reviewed; owner decisions in §7 open. Plan: `LV-8ijk-future-parts-plan.md`.
Owner goal: "render yapacak olursam bütün ışıklandırmaların çalışmasını isterim". Decided direction: a separate
render path (a still image with real light transport) plus the live editor view as the fast preview.

## 1. Facts this rests on (surveyed 2026-11-15)

- Editor: three 0.186, react-three-fiber 9.7, WebGLRenderer with R3F defaults; the phone shows the same web app in a
  WKWebView. Live lighting is a fixed budget (6 interior slots, 1–2 shadowing, window fills as shadowless
  RectAreaLights, one sun shadow map) with a non-physical intensity scale. Lamps glow by an emissive cue that lights
  nothing.
- Lamp data: `Product.fixtureType` only. Lumen, colour temperature and beam exist for 18 spot products as static
  maps (`lightSpecs.ts`, `defaultSpotProduct.ts`); every other type uses guessed lumens (`FIXTURE_LUMEN_BY_TYPE`). No
  IES anywhere. Glass transmission/IOR in catalogue GLBs is unverified.
- Image output today: `captureImage()` copies the live canvas (max 2048 px). No full-scene export exists outside the
  React tree.
- A Blender container already runs headless Cycles on the ai-server for catalogue previews and repair (one job at a
  time; GPU unknown). Repo stance: Blender is separate GPL tooling, its output is not derivative; a user-facing render
  job extends that use and needs a legal check.
- Browser path tracing: `three-gpu-pathtracer` (MIT) now targets WebGPU (0.0.25+, needs three r185+; the WebGL2
  tracer is deprecated), calls itself not yet stable, supports spot/point/directional/area/emissive/environment and
  IES on its spot light; denoiser `oidn-webgpu` (MIT code, Apache-2.0 weights). iOS WebGPU exists from iOS 26 with a
  reported reliability bug on some devices (status unknown). No published timing for a clean interior frame.

## 2. Parts

**8i-0 light inventory (renderer-independent, no new dependency).** Pure engine function
`renderLights(scene, room, products) -> RenderLight[]` in physical terms, the single source for any renderer:
- per placed fixture: emitter kind (POINT, SPOT, AREA_RECT, AREA_DISC, LINE, STRIP), position and direction from the
  item pose and its fixture profile, luminous flux in lumens, colour temperature in K, beam full angle for spots,
  emitter size, on/off and the user's `FixtureLight` overrides (intensity as a multiplier, colorTemp, beam, optic);
  `estimated: true` when the lumens come from the type default and not from product data;
- daylight: sun (direction, illuminance in lux from the exterior preset and mode SUN/MOON), sky, and every opening
  that admits daylight as a portal (the polygons `windowFillLights` and the skylight already compute; curtains and
  glass share scale it);
- captured lights and default spots included under the same rules as the live view (`capturedLightsOn`,
  `defaultSpotsOn`);
- conversions as named, tested functions: lumens → candela (point: lm / 4π; spot: uniform cone), area luminance,
  kelvin → linear RGB (existing `kelvinToHex` path), an exposure suggestion from the summed flux and room area.
No renderer consumes it yet; tests pin the numbers. Nothing in the live view changes.

**8i-1 Render in the browser (WebGPU path tracer), flag `VITE_RENDER`, default off.** A **Render** button in the
editor opens a full-screen render view of the current camera:
- the live three scene is cloned into the path tracer's renderer (MeshStandard/Physical materials as they are; glass
  given transmission from the existing glass detection); the live lights are replaced by `renderLights` in physical
  units; lamp emissive meshes become real emitters; the interim skylight sky card is not used (sky + sun + portals
  instead);
- progressive: samples accumulate, a progress line, **Durdur**, then denoise, then **Kaydet** / **Paylaş** through the
  existing share-image path; sizes 1280 and 1920 long side on desktop;
- devices: desktop browsers with WebGPU first. Without WebGPU (and on the phone in v1) the button explains that
  render is not available on this device; nothing else changes. Phone support is decided after measuring on the
  owner's phone (§6).
- everything runs on the user's device: no room data leaves it, no server cost.
- new dependencies (MIT / Apache-2.0 only): `three-gpu-pathtracer`, `three-mesh-bvh`, `oidn-webgpu`, loaded lazily
  only when Render is pressed (no cost to the editor bundle); versions pinned.

**8i-2 Server render (Cycles), not started without the owner's go.** For phones and for the highest quality: a
headless scene builder (design → glTF + a light sidecar from `renderLights`), a queue job to the existing Blender
container, result image to the user's storage. Needs: the legal check on Blender in a user-facing feature, the
ai-server's role and capacity (it is also the training box), the privacy note for a design leaving the device, and
no paid cloud unless the owner says so.

**Katalog (their schema).** Lumen, colour temperature, beam and emitter size per lamp product (and later IES); until
then renders show an "tahmini ışık" note for fixtures with `estimated: true`. Glass transmission/IOR in GLBs.

## 3. Quality rules

- A render never invents light: a fixture that is off is dark; a room with no lit fixture and no daylight is dark,
  with a plain hint.
- Exposure is automatic from the inventory with a simple slider (−2 … +2 EV) in the render view; white balance fixed
  at 6500 K in v1.
- The live preview is not re-tuned in this part (it stays the fast fake).

## 4. Tests

8i-0: conversions; one inventory per fixture type; overrides; off states; daylight portals with and without curtains;
skylight; estimated flags; a golden inventory for a reference scene. 8i-1: scene hand-over (materials kept, lights
replaced, emissive emitters), capability gate, lazy loading, cancel, save; a reference scene rendered at low samples
compared by mean luminance bands (not pixels); no change to the live view (existing tests untouched).

## 5. Not in this spec

Real-time global illumination in the editor view; animation; panoramas; IES files; sloped-roof skylights (8j).

## 6. Measurements before promising anything

On the owner's Mac and phone, three reference rooms (spots only, daylight only, mixed): time to an acceptable image at
1280 and 1920, memory, heat, failures. The numbers decide the default size, the sample cap and whether the phone gets
the browser path or waits for 8i-2.

## 7. Owner decisions

1. Start with the browser render (8i-1, on the device, free, desktop first) — yes/no. It adds three MIT/Apache
   libraries, one of which calls itself not yet stable.
2. Server render (8i-2): later, never, or first. Uses the ai-server's Blender; needs a legal look and capacity.
3. Lamp data: until Katalog adds real lumen/colour/beam fields, renders use estimates with a note — acceptable?

## 8. Owner decisions (2026-11-15, kot-plan window)

1. Browser render first: **yes** — 8i-0 light inventory, then 8i-1 Render button behind the flag; the three
   MIT/Apache libraries are accepted, loaded only when Render is pressed.
2. Server render (8i-2): **later**, after the browser render has been seen and measured. No spec or code now.
3. Lamp data: **estimates with a "tahmini ışık" note** until Katalog adds real lumen / colour temperature / beam
   fields; Katalog is told.

## 9. Rev 2 — architect review (2026-11-15); overrides the sections above where it differs

**Order.** 1) **8i-1a spike with a go/no-go** (below). 2) 8i-0a fixture drafts + photometry, 8i-0b daylight + web
facts (may start in parallel, but unit conventions and golden numbers are frozen only after the spike has calibrated
the library's units). 3) 8i-1b hand-over, tagging, lint, render-mode shell. 4) 8i-1c tracer session. 5) 8i-1d
denoise, save/share, UI, gates.

**8i-1a spike (dev-only route behind the flag, one reference room: 6 spots, 1 window).** A lazy chunk with the WebGPU
renderer, the path tracer and the denoiser; the live R3F frame loop paused; N samples; close. Go only if: the editor
is alive after 10 open/close cycles with no `webglcontextlost` and its frame rate recovers; the WebGPU limits the
tracer needs are requested and checked (not only `navigator.gpu`); the chunk size is recorded and the main chunk
contains no tracer code; denoise works with **self-hosted** weights; and the units are calibrated by an analytic
scene (white Lambertian floor under a 1000 lm point light: E = I·cos/d², pixel radiance = ρ·E/π, within 10 %).
No-go → 8i-1 stops and the owner is told with the measurements (the server path is then the only real render).

**8i-0 resolver split (B1).** `resolveFixtureLights` multiplies non-physical gains and then budgets and merges. It is
split into stage 1, pure fixture **drafts** (item, type, position, aim, beam, optic, CCT, user multiplier, on/off,
captured and default-spot rules) used by BOTH the live view and the inventory, and stage 2, the live-only mapping to
three intensities with budget and merge. The inventory applies physics to stage 1 and never merges. The live output
is pinned by the existing goldens; a drift test asserts every live-lit id is in the inventory.

**Lamp bodies (B2).** A path tracer has no "lit lamps cast no shadow" switch, and emissive meshes are not importance
sampled. Policy per fixture type: an analytic light (point, spot or rect) at the lens plane / shade centre, and the
fixture's own body made non-occluding for the render (v1: the body is rendered but excluded from occlusion of its own
light by placing the emitter just outside the housing along the aim, with a per-type offset table; shades are given
translucency). The proper fix is catalogue data: a product-local emitter pose and a diffuser mesh tag.

**Daylight (B3): one model, no double counting.** v1 = rect emitters in the openings for sky and sun (curtain and
glass share as today's factors), environment lighting zero, a procedural sky used only for the view through the
window and for reflections; the spike compares it once against sky + sun through real openings. Inputs that exist
only in the web layer (glass share, open doors, ceiling exposure, skylight cut state, draft opening) enter the
inventory as a typed `WebFacts` object. Preset table to physical values is part of the spec of 8i-0b (sun lux by
elevation, sky lux, CCT; MOON; DIM; the user's 0–3 sun multiplier is linear), numbers marked as chosen, not measured.

**Hand-over (B4): clone-and-normalise with a tagging contract, not a naive clone and not a second builder.**
- `userData.render = 'exclude' | 'keep'` set at the sources: shadow casters (colorWrite false), the skylight sky
  card, drei Line/Html, edges and outlines, door arcs, hole previews, pick boxes, captured proxy boxes, handles.
- A render mode in the shell fade logic: all walls and the ceiling forced visible and opaque for the hand-over.
- Recess cut-outs made by shader patches (sinks, hobs) and coplanar layers relying on polygonOffset/renderOrder are
  handled explicitly (real cut geometry where it exists, a small physical offset for coplanar finish layers); the
  first version lists what it cannot honour in the render view instead of drawing it wrong.
- Materials restored from the cached GLB originals where the editor mutated instances (metalness, envMapIntensity).
- A scene-lint test: traversing a representative live scene fails on any untagged non-mesh, any material that is not
  Standard/Physical, any `colorWrite = false` mesh and any untagged invisible object.
- The render uses the same scene as the view (`aiPreview ?? scene`) and `effectiveRoom`.

**Environment and cameras (B5).** Procedural sky and a ground plane (albedo 0.2) in the render scene. Render is
offered from the perspective room camera only; top-down ortho and dollhouse views get a plain refusal in v1.

**Photometry corrections.** Area luminance L = lm / (π·A) for one Lambertian face. Colour temperature → linear RGB
normalised to Y = 1 (lumens carry brightness); the default lamp colour gets a stated K (3000). Exposure = automatic
from the accumulated image (key 0.18) with the EV slider, an explicit tone mapper and firefly clamping; no lux
accuracy is claimed. A separate central-estimate lumen table (today's `FIXTURE_LUMEN_BY_TYPE` is deliberately low).
Since almost every lamp is an estimate, the whole render carries the note "Işık değerleri tahminidir".

**Catalogue request (Katalog).** Per lamp product: `luminousFluxLm`, `cctK`, `beamAngleDeg` (full), emitter pose and
shape in product-local coordinates (several for chandeliers), up/down split for sconces, diffuser mesh name; IES later.

**Privacy and licences.** Denoiser weights are self-hosted, never fetched from a CDN, their licence verified before
use; the exact denoiser package is confirmed in the spike (the name in §1 is unverified). `pnpm licenses` audit of the
transitive tree as a gate; entries in the web third-party notice file. A network test: a render makes no third-party
request. To check before claiming "nothing leaves the device": drei's default Draco decoder URL (gstatic) if
catalogue GLBs are Draco-compressed.

**More tests.** Light-tightness (sealed room, sun above → dark); analytic calibration; render independent of the
shell's fade state; open/close leak cycles and WebGL context recovery; denoiser failure falls back to the undenoised
image; device lost mid-render; cancel during BVH build; camera guard; main chunk free of tracer code; network test.
Default size 1280 until memory is measured.
