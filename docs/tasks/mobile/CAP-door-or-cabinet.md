# CAP — "Kapı mı, dolap mı?": suspicious doors in the scan review

Status: spec rev 1 draft (2026-11-16), not reviewed. Owner request in the kot-plan window after the bedroom scan.
Owner of the code: the RoomPlan window (capture normaliser, scan hints, review screen). The kot-plan window wrote it.

## 1. Problem (evidence)

RoomPlan classifies wall openings itself and the result changes from scan to scan.
- Bedroom scan 2026-11-16: a built-in wardrobe came out as a **door 3.01 × 2.53 m (medium)** and, at the same place,
  as a **storage object 3.23 × 2.41 m (low)**. The real door next to it was 0.83 × 2.04 m. RoomPlan contradicts itself.
- Salon scans L1 / L2 the same day: a stair opening and an adjacent opening were two items in L1 (1.00 m door,
  0.80 m opening) and one **2.73 m open door** in L2.
- A wrong door becomes a hole or a door product in the editor, blocks furniture placement in front of it and confuses
  the M9 matcher (curtains, wardrobes).

## 2. Goal

Never silently accept an implausible door. Ask the user one plain question in the review screen; the answer fixes the
room before upload. Part A works without photos and without AI; Part B adds photo evidence later.

## 3. Part A — geometry rule, no AI (build first)

Pure function in the capture normaliser path (`apps/mobile/src/capture/`, next to `scanHints.ts`):
`suspiciousDoors(raw) -> { doorIndex, reason, storageIndex? }[]` on RoomPlan's raw result (doors, openings, objects).

A door is suspicious when any of these holds (named, provisional constants):
- **OVERLAPS_STORAGE**: a `storage` object's front face overlaps the door's span on the same wall by ≥ 60 % of the door
  width, its depth is ≥ 0.25 m and its height ≥ 1.5 m (a wardrobe or built-in in front of / instead of the "door").
- **TOO_WIDE**: width > 2.0 m (single or double doors in homes are rarely wider; sliding glass doors to a balcony are
  windows/doors of their own kind and are excluded when glazing is reported).
- **TOO_TALL_FULL_HEIGHT**: height within 10 cm of the wall height and width > 1.2 m (full-height panels are usually
  wardrobe fronts).
- **MERGED_OPENINGS** (optional, second step): one door whose span covers the place of two items RoomPlan reported in
  an earlier scan of the same room is out of scope (needs history); only TOO_WIDE catches it now.

Review screen (`apps/mobile/src/app/rooms/...` capture review): one card per suspicious door, plan highlight of the
door, question **"Bu bir kapı mı, gömme dolap mı?"** with answers **Kapı** / **Gömme dolap** / **Duvar (hiçbiri)**;
for TOO_WIDE also **İki ayrı açıklık** (splits at the midpoint by default, then editable in the editor).
- Kapı: unchanged.
- Gömme dolap: the door is removed from openings; a STORAGE object with the RoomPlan storage box (or the door's span
  with depth 0.60 m) is kept so M9/editor can place or match a wardrobe there.
- Duvar: the door is removed.
- No answer: the door stays as RoomPlan reported it, and a note stays on the room ("kontrol edilmedi").
The answer is a user correction (`userCorrected: true`), never overwritten by a later normalisation.

Tests: fixtures built by code (no real scan data): wardrobe door + storage; 2.73 m door; normal 0.83 m door; glazed
balcony door 2.4 m (not flagged); each answer path; upload payload unchanged for unflagged rooms.

## 4. Part B — photo evidence (after the photo decision and the legal steps)

Depends on the owner's decision 2026-11-16 to keep temporary photos for everyone and on the items listed in
`docs/tasks/mobile/LV-PHOTO-AI-research.md` (consent text, privacy policy, lawyer pack; CON-12 update).
- For each suspicious door, select 3–5 frames that see its span (pose + intrinsics, sharpness, angle; M9's frame
  selection is reused), crop the span with a margin and ask a closed question with numbered candidates:
  "Görselde işaretli alan: (1) iç kapı, (2) dış kapı / balkon kapısı, (3) gömme dolap kapağı, (4) açıklık,
  (5) duvar". Multi-view vote; accepted only with ≥ 3 agreeing views; still shown to the user as a pre-selected
  answer, never applied silently.
- **Runtime model** (decision for the owner, recommendation first):
  1. **On-device classifier** (Apple Vision / Core ML image classification or a small fine-tuned head on the detector
     backbone): no data leaves the phone, no cost per scan; needs a labelled set (door vs wardrobe front) — only
     with TRAINING consent or the team's own photos. Recommended as the product path.
  2. **Cloud vision model with a consent and a budget**: a Haiku-class model is the cheapest option in the research
     estimate (≈ $0.01–0.03 per scan for all questions); data leaves the device, so it needs the separate consent and
     the lawyer's OK. Not recommended until (1) is measured.
  Runtime use of a large model (Opus- or Fable-class) is not proposed: cost per scan, and the question is simple.

## 5. Which AI does the work, and why

- **Development (writing and reviewing this feature):** Claude **Fable 5.2 with high effort**, as the owner asked:
  the work crosses three codebases (RoomPlan native output, the capture normaliser and review UI, the M9 matcher) and
  the geometry rules have edge cases that need careful reasoning; reviewers on Sonnet per the sub-agent model policy.
- **At runtime:** Part A uses **no AI at all** (deterministic geometry: cheap, explainable, testable).
  Part B uses an **on-device model first**; a cloud model only behind consent and a budget (§4).

## 6. Not in scope

Editing openings in the editor (exists), M9 matcher changes (M9 reads the corrected room), window misclassification.
