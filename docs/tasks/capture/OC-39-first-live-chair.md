# OC-39 What the first live product taught

The owner's gaming chair, live, 2026-12-22: one round, READY after OC-38, "gayet iyi". 2.54 USD, 17.5 minutes, 87,531 output tokens (69 % of the cost).
Owner's remarks: yellow stripes came out brown and two corrections did not change them; the leather does not look like leather up close; "version 1" seemed not to open; far
too dear. All rules below are general and in `sc-5g` / `f4`; earlier prompt versions keep their bytes.

## Causes and rules

| # | Cause, measured | Rule |
|---|---|---|
| D1 | No region of the yellow stripes could be read (`REGION_SMALL`), so the picked brown hide kept its own brown. A correction kept the same pick. | A dyed material (now leathers too), or any whose row is over 25 dE from the colour the agent declared, takes the declared colour (`NO_REGION_DECLARED`). A correction mends kept picks the same way. |
| D2 | The leather took a mottled hide (Leather026) without any reading of mottling, at 2.8 to 4.4 times its lightness: stone, not leather. | A mottled hide needs a photo that shows mottling. Without a reading, or with an even one, the even leather. |
| D3 | Where the photos show no grain near the boxes (`NO_WINDOW`, `COARSE`, ...), the row's creases stayed. | An even leather gets the drawn grain whatever the reason. The drawn grain is now pebbles of about 2.4 mm with fine creases between them (it was filtered noise, which read as hammered metal). |
| D4 | No reviewer looked at the model: at the end the round had no money left for one. | The first review of a first round is owed: it keeps back only the finish, and may pass the budget by 0.25 USD. From 45 % of the budget a passing build is asked to be checked, once. |
| D5 | Each rebuild sent the whole program again (1.08 USD of builds), three did not pass (0.68), one answer was cut off (0.45). | `build` takes `edits` (find/replace on the last program, all or none). The prompt says thinking counts towards the length limit, and that repeated parts go in a loop. |
| D6 | The version list stands under the model; choosing one changed the model above, out of sight. "Gösteriliyor" read as "loading". | The page scrolls to the version; the label is "Şu an bu sürüm açık". |

Independent review (one blocker, four to fix), all applied: the agent's calls after an owed review may pass the budget by the same 0.25 USD, so the verdict is acted on and the
round finishes itself; edits apply to the last program *sent*, read from the conversation, so also to one a gate refused, and never to a calculation; a correction also gives a kept
hide the drawn grain, and a declared colour at any distance; small and fourth leathers get the grain too; choosing a version moves the keyboard focus with the page.

## Limits

- The close-up photo itself is not used for the grain: it carries no scale (OC-35, C3). The pebble size is a common furniture leather's, not this chair's.
- The saving of D5 is an estimate (2.5 to 1.5 to 2 USD) until a paid round runs.
- Live library v1 has no even leather to pick. The two hides stay the row (roughness, fallback), and the drawn grain replaces their colour map and relief, so no mottling is left.
