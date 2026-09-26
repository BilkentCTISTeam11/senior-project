> Superseded by [mobile.md](mobile.md): the team chose Expo + React Native with native Expo modules (Figma “Tech Stack — Capture & Room Twin”).

# iOS development from this repo (Second Increment)

The web MVP is developed on the Linux workstation. The iOS client (RoomPlan capture is
iOS-only, SRS CON-04/5.8) needs Xcode, which only runs on the team's Mac. Two workable setups:

## Option A — run Claude Code / Codex on the Mac (recommended)

1. On the Mac: `git clone git@github.com:ulasct0/keyif.git`, install Xcode 16+, Node 22, pnpm.
2. Keep the backend on the Linux box (`pnpm dev` there) and expose it on the LAN:
   set `API_PORT=3000` and `CORS_ORIGINS=http://<linux-ip>:5173,keyif://` — or run the whole
   stack on the Mac with `pnpm infra:up && pnpm dev` (Docker Desktop required).
3. The iOS app lives at `apps/ios/` (to be created): Swift + SwiftUI, RoomPlan, RealityKit;
   it talks to `/api/v1` with the same OpenAPI contract (`http://localhost:3000/docs/openapi.json`
   → generate a Swift client with `openapi-generator` or Apple's `swift-openapi-generator`).
4. Room/scene documents are the `@keyif/scene-schema` v1 JSON; RoomPlan output must be
   normalised into `RoomDocument` on device (NFR-MNT-02) before `POST /rooms/capture`
   (endpoint to be added; `source: "CAPTURE"`, `originClass: "A"`, `capturedObjects[]`).

## Option B — drive the Mac over SSH from Linux

1. Mac: System Settings → General → Sharing → Remote Login (SSH) on; note the user and IP,
   or install Tailscale on both machines for a stable address.
2. Linux: `ssh <user>@<mac>` works non-interactively with a key
   (`ssh-copy-id`). Then from this repo: `ssh mac 'cd keyif && xcodebuild -scheme Keyif
   -destination "platform=iOS Simulator,name=iPhone 16 Pro" build'` and
   `xcrun simctl` for the simulator; screenshots via `xcrun simctl io booted screenshot`.
3. Code stays in git; the Linux side edits, pushes to a branch, the Mac pulls and builds.
   RoomPlan cannot be exercised in the simulator — a LiDAR iPhone (AD-08) must be plugged into
   the Mac for the capture route.

## Decision still open (Tech Stack §14)

Swift native (best RoomPlan integration, Android dropped — needs the supervisor's written
approval per SRS §3) vs Expo/React Native with a native RoomPlan module (one mobile codebase,
CON-17, Android keeps configurator/templates). Nothing in the MVP depends on this; decide before
the Second Increment starts.
