# Orchestrator resources — catalog-v2 window

Single writer: the catalog-v2 orchestrator (Claude Opus 5.5, `renoda:catalog %29`). Policy:
`/Users/ulasctmac/agent-workflow/ORCHESTRATOR.md` (extra model budget 0; Qwen disabled). No credentials here.

## Providers and quota (observed 2026-10-27 10:51 +03)

| Provider / alias | Access / billing | Models seen | Quota pool | Remaining / reset | Source | State | Suitable tasks |
|---|---|---|---|---|---|---|---|
| Claude (Code, this account) | subscription-included | Opus 5.5 (orchestrator), Sonnet 5.5 / Haiku 5.5 via Agent `model` | shared account session pool | unknown; session limits hit 2026-10-26 21:00, 2026-10-27 00:40, 05:40, 10:50 (+03) while many Opus sub-agents ran | 429 messages in agent notifications | conserve | Opus: decisions, specs, final checks. Sonnet: reviews and bounded implementation. |
| Codex (CLI, `%30`) | subscription-included | GPT-6.1-Sol medium | Codex 5h + weekly | unknown now; 5h limit hit 2026-10-26 (reset 19:20); no limit shown at 10:51 | pane footer/messages | available | Main implementer (05a7a, 05a7a2 delivered) |
| Codex (CLI, `catalog-codex %80/%81`) | subscription-included | GPT-6.1-Sol | same Codex pool | — | AGENTS.md | idle (%80 no dispatch; %81 holds 08a2 context) | — |
| AGY | unknown (no pane in this window) | unknown | unknown | unknown | not verified | unknown | — |
| DeepSeek | user-added; free path not verified | unknown | API is paid | — | ORCHESTRATOR.md | unavailable until a free path is verified | — |
| Qwen | disabled-user-request | — | — | — | ORCHESTRATOR.md | disabled | never |

## Panes (renoda session, verified 2026-10-27 10:51)

| Pane | Window | Role / tool | Task | Owner | State |
|---|---|---|---|---|---|
| %29 | 1 catalog | orchestrator / Claude Opus | catalog-v2 orchestration | this workflow | working |
| %30 | 1 catalog | worker / Codex Sol | CV2-05a7a/a2 review fixes (F1–F10, K1–K9) | this workflow | working |
| %31 | 1 catalog | owner SSH to ai-server | server steps; scp from local Bash to `ulas@ai-server` allowed (owner 2026-10-27); K9 parse done | owner | idle |
| %86 | 1 catalog | service / vite | web dev 5273 (proxy API 3100), started 2026-10-27 | this workflow | running service — keep |
| %87 | 1 catalog | worker2 / Codex Sol | CV2-09a/09b specs (docs only) | this workflow | working |
| %80, %81, %82 | 3 catalog-codex | former orchestrator / 08a2 implementer / dev API 3100 watch | — | this workflow (owner allowed) | idle / idle / running service — keep |
| %72–%74 | 2 etiketleme-mağaza | other work | — | not this workflow | do not touch |

Notes: the old node window is gone (owner layout change); web dev restarted in %86; API 3100 returns 200. Claude sub-agents (Agent tool) are short-lived tool calls, recorded per task in
the handoff, not panes.
