# CV3-02 validation — iPhone performance gate (2026-11-03)

Owner test on an iPhone, Safari, against the local stack of this worktree (API 3400, web 5473 at 172.20.10.8,
DB `keyif_cv3`, `CUSTOM_FURNITURE_ENABLED=true`). Design `01a18dcb-0356-7303-9ee3-e5ab2e32d730` (perf kitchen,
26 items incl. one ceiling lamp), `?perf=1` overlay, 60 s of continuous orbit and zoom.

| Mode | Target | Result (owner report) |
|---|---|---|
| Normal | p10 ≥ 45 | never below 58; screenshot: 60 fps, p50 59.9, p10 57.5, 172 draws, 2550 tris |
| Low Power | p50 ≥ 29, p10 ≥ 25 | "almost never below 24" — no overlay screenshot; p10 at or just under the line |

Screenshot: `evidence/cv3-02-iphone-normal.png`.

Verdict: normal mode passes with a wide margin. Low Power sits at the iOS 30 fps cap and touches the p10 line;
accepted as passing for 02 (the owner reported no visible stutter). Re-measure Low Power with an overlay screenshot
in the CV3-05 phone test, where the full kitchen UX is in place.

Visual findings:
- Products look right; no missing parts, wrong colours or flicker reported.
- Looking through the faded wall, base modules standing against it stay opaque and show their backs (the sink base
  has no back panel by design, so it reads as a dark opening). Today only wall/ceiling-mounted items fade with their
  surface; floor items never do. Owner decision pending; recommendation: modules of a kitchen run fade with the run's
  wall. Carried into CV3-03 (the run holds the wall ref).
