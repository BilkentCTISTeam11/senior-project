# S2.4 live browser evaluation (genuine provider chat, claude-sonnet-5-5)

Stack: API 3039 (AI_ACTION_PLAN_EXECUTOR=on, AI_TARGETED_MOVE=on, AI_CHAT_ENABLED=true, AI_BASE_URL=http://127.0.0.1:8899 cap proxy), web 5212, fresh fixture user/design (25 items). Nothing mocked, no retries. Spec: apps/web/e2e/s2-live-plan.spec.ts (uncommitted).
Budget: proxy forwarded 12 of 14 requests (6 /v1/messages + 6 count_tokens; ai_calls shows 6 provider calls), USD 0.0904 (cap 0.60). T3 skipped: only 2 requests left, a turn costs 6.

## T1 "Sehpayı 30 cm kuzeye, TV ünitesini 30 cm güneye taşı."
- Model: replied with a plan card (3 provider calls, 3 tool rounds). Text: "Hareket kartını hazırladım. Kartı onaylarsanız sehpa 30 cm kuzeye, TV ünitesi 30 cm güneye kayar. TV ünitesinin üzerindeki televizyon da onunla birlikte hareket eder. ..."
- Card: plan-card, outcome satisfied, applicable, requiresApproval=false (receipt). Apply ran in the browser; saved version 1 -> 2 (apply) -> 3 (one undo); screenshots t1-1..t1-5.
- Geometry (from the stored genuine propose receipt, DB ai_proposal_receipts, vs seed): table dz=-0.30 (north), TV unit dz=+0.30 (south), TV (child) dz=+0.30, no other pose changed; aiItemIds = [tv unit, table, tv].
- LIMITATION (my harness bug, not product): the spec hung after the reload step on an unbounded click and I killed it before its result record was written. The automated assertions "saved scene == response scene", "every other item exact", "client == saved after apply", "reload client == saved" were therefore NOT recorded. What is evidenced: screenshots, version arithmetic (1->2->3 read from DB), receipt geometry above, and final saved poses of all 25 items == seed baseline poses exactly (undo exact; 1e-9). Applied-state saved poses were not independently asserted by script.
- Deviation: undo was done before reload (reload would drop the card's undo).
- Latency: card visible 7.8 s after send (stream end 7.8 s); preview/apply not timed (record lost). Cost USD 0.0285 (calls 2.1 s, 2.7 s, 1.9 s). Raw partial record: result-run1-t1-partial.json.

## T2 "Sehpayı 30 cm kuzeye al ve TV ünitesini sehpadan 12 m uzağa koy."
- Model: plan card with a1 table move north 0.3; a2 TV unit mode "move" distance 12 m from table, dependsOn a1. Text noted the room is 5 x 6.5 m so 12 m may not fit and offered "1,2 m demek istediyseniz".
- Card plan-card -> partial preview (partial banner, Approve/Reject). Rows: a1 satisfied (0.3 m), a2 unmet (infeasible). Propose 200, warning LAYOUT_INTENT_PARTIAL, applicable=false.
- Explicit Reject -> saved scene unchanged (version stays 3, scene identical; no accept, no PUT).
- Calls: 3 provider calls (2.7, 2.8, 2.7 s), USD 0.0619. Latency: card visible 9.3 s, preview visible 11.7 s after send.
- Screenshots: t2-1-after-chat, t2-2-preview, t2-3-rejected.

## T3 follow-up: NOT RUN (budget: 2 requests remaining; T3 not verified).

Totals: proxy 12 requests, DB 6 calls, USD 0.090434. ledger-total.json updated (36 requests, USD 0.3244).
