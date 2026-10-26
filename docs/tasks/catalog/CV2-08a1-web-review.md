# CV2-08a1 — Independent web/admin review

Reviewer: Codex Frontend Developer sub-agent. Date: 2026-10-26.
Base:52a3c82; phase2 source review while implementation is ongoing.
Status: **APPROVE — W1/W2/C1 closed; actual changed-control browser/visual evidence accepted with the framing limit below.**

This reviewer owns only this report and scratch evidence. No application code, database, network,
browser, service, storage or commit action was performed. No runtime/assistive-technology result is
claimed. Source inspection is independent of the implementer/root.

## Reviewed source and scope

Read current AGENTS, CV2-08a1-support-capability.md and architect A1–A7; inspected
AdminPlacementPage::Rules, products.api.ts placement overview/mutation types, AdminWrite, Button,
FilterChips, EditorProduct/dimsOf, the TR/EN capability labels and shared/server placement mapping.
08a2 geometry/validation and 08b host interactions are outside this slice.

The new checkbox has a visible wrapping native label, is inside the existing disabled-fieldset
AdminWrite guard and is disabled while either rule mutation is pending. Both save/delete buttons
also use that combined pending state. The save payload keeps defaultAnchor/defaultFixture/allowed
anchors plus the explicit Boolean and captures the selected category/value at click time. Selecting
another category resolves its own rule rather than reusing the previous category's keyed draft.
TR/EN copy describes category capability without promising a placement interaction. Web ProductDims
maps a missing fetched flag to false; current changes do not relax placement rules.

## Finding W1 — P2: successful deletion leaves an edited capability draft active

**Source-certain sequence, not a claimed browser reproduction:** select a category whose rule is
false; toggle capability true and save; delete that same rule without leaving the page. Any edit
sets `draft.key` to the category. Saving/deleting invokes the mutation hooks but never clears that
draft. After query invalidation removes the rule, `form` still takes `draft` because its key matches
the selected category. The checkbox remains true even though there is now no rule and the resolved
server capability is false; saving the new rule would recreate it with true. This violates spec§5
new-rule defaultfalse/A5 for the newly added capability.

Minimal correction: after a successful rule deletion, clear only the draft belonging to the
submitted/deleted category, using the captured mutation categoryId and a functional state update.
If the operator switches/edits another category while the delete request is pending, that other
draft must survive. Do not reset unrelated old form fields or clear a different category's draft.
Do not clear on a failed deletion.

Required regression: actual rendered Rules flow edits/saves true, resolves deletion/removes the
mocked rule, and observes unchecked defaultfalse/no remove button for the same now-unruled category;
cover another category's draft surviving completion and failed deletion retaining the draft.

**W1 source closure:** the later source uses the delete mutation's submittedCategoryId in a per-call
onSuccess callback and functional setDraft; it clears only the matching draft. The completed UI
tests cover same-category defaultfalse/recreationfalse, another edited category surviving completion
and failed deletion retaining the draft. This reviewer inspected implementation log
phase2-web-tests.log:2files/10passed (7adminUI +3editorinput), not independently rerun here.

**Related code-review C1, still pending:** root reports that the generic delete hook does not await
query invalidation. Clearing the draft before the refetch completes can briefly fall back to the
old cached rule's true flag after pending ends. The final fix/test must cover this response-to-refetch
interval as well; keyed-draft clearing alone is not final acceptance of delete/new-rule behavior.

**C1 source closure, runtime regression pending:** the targeted placement delete hook now awaits
exact placement-query cancellation, removes only the submitted category's rule from that cache,
then awaits catalogue invalidation. usePlacement passes its AbortSignal to the existing API wrapper,
so an older GET is cancelled instead of restoring the deleted row. TanStack's installed mutation
implementation awaits onSuccess before dispatching success; combined pending therefore protects
the new control and both mutations throughout authoritative refresh. If refresh fails, the deleted
rule has already been removed from cache. The page's keyed-draft cleanup remains after this hook
completion. Source behavior is coherent and bounded to placement deletion; the real QueryClient
delayed-GET regression still needs completed execution evidence.

## Finding W2 — P2: browser fixture navigates to an unregistered admin URL

The first browser fixture snapshot uses `page.goto('/admin/placement')`; router.tsx registers this
page at `/admin/products/placement`. The test would leave its owned category/rule setup and enter
the wrong page before looking for the rules tab. Correct the URL before executing the fixture.
This is a test setup blocker, not an observed browser failure; no browser test has run here.

**W2 source closure:** reviewed corrected `/admin/products/placement` navigation and
`fullPage:false` screenshots after scrollIntoViewIfNeeded. The final fixture also tracks successful
initial rule creation and then requires deletion204; only failed setup may accept an absent-rule404.
No new source execution blocker remains in this fixture; actual browser results remain pending.

For useful visual evidence, use a viewport screenshot after scrolling the support control into
view. `fullPage:true` captures the entire existing93-row rules table, making the changed control
too small in an overview image. This evidence adjustment is bounded to the new test.

## Test/fixture source observations (pre-execution)

The first AdminPlacementPage.test.tsx snapshot covers visible label association, false/true/new
defaults, full literaltrue/false payloads preserving WALL/SCONCE, category switches/request arguments,
both pending mutation states and the actual AdminWrite read-only fieldset. The three later W1
completion cases described above are now present and source-accepted.

editor.support.test.ts spies on the real validateScene wrapper while loading the actual editor
store, checks true/false/absent propagation and retains a real successful empty-scene validation;
this verifies the API-to-engine input boundary without enabling guest behavior.

The browser fixture creates its own unique e2e-support leaf and writes only that rule, checks omitted
create=false followed by UI true/false save/reload with old anchor/fixture values preserved, then
removes its own rule/category in nested finally blocks with status assertions. Rule404 is accepted
only for an absent setup rule; category deletion must be204. It does not create products, models or
worker/storage fixtures or edit an existing catalogue rule. Actual runtime cleanup and retained
admin audit/session records still need root evidence. The route/evidence fixes above precede run.

## Pending acceptance

- Read completed admin UI tests, ProductDims propagation tests and actual own-leaf browser fixture.
- Reconfirm W1 keyed-draft fix, C1 delayed-refetch handling and W2 route fix on the final snapshot.
- Verify fixture setup/cleanup touches only its unique e2e-support category/rule and preserves
  existing catalogue rules; execution requires root/API-security review.
- Inspect actual isolated desktop/mobile evidence supplied by root. No browser, real phone,
  English screenshot or assistive-technology pass is inferred from source.

## Final source acceptance after review fixes

Reviewed the complete AdminPlacementPage.query.test.tsx with a real QueryClient, actual placement
hooks and rendered page; only transport/layout/auth boundaries are mocked. Its controlled stale GET
deliberately ignores AbortSignal, resolves after successful DELETE and cannot restore the removed
rule. Assertions cover cancelled signal, exact cache eviction with the other rule preserved,
disabled control/save throughout delayed authoritative GET, no PUT during that interval, and false
on subsequent create after refresh. A switched category's edited anchor draft survives. Separate
500/409 DELETE failures preserve existing cache/draft, retain the error indication and check409
conflict invalidation. These tests exercise the mutation/query timing that the earlier mock-only
UI tests could not.

Inspected review-fix-tests-corrected.log:2files/11passed (7UI +4QueryClient cases). Inspected final
web typecheck log: successful tsc/no reported error. This is implementer execution evidence reviewed
here, not independently rerun. No source, test or browser execution was performed by this reviewer.
The initial new-test run had2failures on reference-identity comparison of the preserved rule;
the corrected test asserts its complete structural value, retaining the intended data-preservation
check through QueryClient structural sharing. A subsequent final log also reports11/11passed.
W1 keyed cleanup, C1 request/cache completion and W2 correct route/viewport capture are accepted on
the following snapshot. There is no remaining web/admin source blocker to root's independently
reviewed isolated browser execution. Runtime/visual acceptance remains separate until evidence.

| Reviewed artifact | SHA-256 |
| --- | --- |
| AdminPlacementPage.tsx | `baafca8caa8bbb636c91f8d0686ae8ace0c1dcbd699f7cd90e60aa0c3752818b` |
| AdminPlacementPage.test.tsx | `f5191d34b491702dd7a15c4b6bb5966a67749be4e2a0f484c00463779525b815` |
| AdminPlacementPage.query.test.tsx | `fe713a5241ca3136bf5c7c84ec0c6d15d2b51c109528a5bd379c148c02188575` |
| products.api.ts | `f36e78954dd21084f3f3c507754f40ed8e118366cc4eeeaa7aa2add61f05d88d` |
| admin-support.spec.ts | `1185622588ffce61cc313b21d5fb7936b6a1bb15cab07f3d7a2c6afd161f5070` |

## Actual isolated browser and visual acceptance

Root executed the independently reviewed isolated runner at
`/private/tmp/catalog-cv2-08a1/browser-78de397b-7877-4da6-a8d4-6bc3b6c1847e`.
This reviewer read its evidence.json and playwright.log: mobile+desktop2/2 passed in9.3seconds;
testExit0/no signal, passedtrue/shutdownCompletetrue, all3owned process groups gone. Before/after
owned category fixtures are both empty, and pre/postflight verify28migrations, closedOBJECTgate,
zero runnable Redis6jobs and zero blocked workers. Those are root-run execution records inspected
here, not browser/DB commands newly executed by this reviewer. Audit/session residuals are not a
whole-database rollback.

This reviewer directly viewed all4 original PNGs with view_image, not only their filenames or a
textual root summary:

- mobile/support-true.png and support-false.png (1082×2202 physical pixels): the checked/unchecked
  states are clear; the complete Turkish label wraps readably inside the rule card, selected
  category/defaultWALL/fixtureSCONCE and both Save/Delete controls are visible above the bottom nav.
- desktop/support-true.png and support-false.png (1280×720): both states and the full label are clear;
  selected category, allowed anchors and WALL/SCONCE are visible. The fixed bottom navigation
  partially covers the lower edges of Save/Delete in these particular viewport captures.

The desktop limitation is **capture framing**, not evidence of a new inaccessible action: the
test scrolls the checkbox into view, which is already visible at this desktop position, rather than
framing both action buttons; the pre-existing AdminLayout retains bottom padding and a long
scrollable rules table, and real click/save/reload assertions passed for both states. An additional
desktop capture after scrolling approximately120px further could show both actions fully; it is
optional supplementary evidence and does not justify rewriting the passed run or changing app
layout in this slice. Do not claim these original desktop captures prove full action visibility or
universal absence of clipping/occlusion.

The changed checkbox/label and persisted states have sufficient direct mobile/desktop evidence.
No remaining web/admin blocker for the local08a1 commit. No real-phone/native/English-browser,
screen-reader or comprehensive keyboard/WCAG pass is claimed; the reviewer did not operate a
browser or write data.
