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
