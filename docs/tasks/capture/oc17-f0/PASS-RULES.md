# F0 pass rules (declared 2026-12-13, before any run)

Harness: f0.py. Model claude-opus-5-5, effort high, max 6 turns per product, per-product cap 2.00 USD, total F0 cap
6.00 USD (owner approved F0, 2026-12-13). The prompt holds no product fixture and none of the spike's scripts.

A product PASSES when all hold:
1. The final script parses and `forma eval --strict` succeeds (watertight) within 4 turns.
2. The built size is within 2% (or 10 mm, whichever is larger) of the declared W x D x H on every axis.
3. The owner, looking at the quad render next to the photos, says the defining feature is present
   (sehpa: scalloped apron, flared top, pedestal + tapered foot) and no part is invented.
4. Cost of that product's run is at most 2.00 USD.

F0 PASSES when the sehpa and at least one of the two unseen products (a box/cabinet, a curved/turned piece) pass.
The sehpa is contaminated (the orchestrator solved it in the spike); it counts only together with an unseen one.
Go/no-go date: 15 Dec 2026.
