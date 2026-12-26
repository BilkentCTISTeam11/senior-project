# Task 73: budget target and overrun warning

ClickUp z8tj1jbe9g. Web only; no API, schema or scene change.

## Goal and acceptance

- When the budget is exceeded, the difference is shown in TL.
- Removing a product clears the warning.

## Behaviour

- The editor's cost sheet has a "Budget target (TRY)" field under the grand total, only for the owner-editor (never on a shared or
  read-only view). Whole lira; thousands may be grouped. It is saved on Enter or when the field loses focus; "Clear" or an empty field
  removes it; anything else shows an error and keeps the saved figure.
- It is compared with the figure shown as the grand total (vendor total plus off-platform products). Under or exactly equal: what is left.
  Over: the difference with a warning icon and warning colour, inside `role="status"`. Kuruş are shown when the difference has any.
- Estimates (kitchen, storage, walls), quote-only parts and unpriced products are not in the grand total, so not in the budget; a short note
  says so when the sheet has them.
- Over budget, the price pill carries a warning mark hung on its corner (no layout change) and the price button's accessible name ends
  with the overrun sentence.

## Decisions

- Stored in `localStorage` per design id (`renoda.budget.v1.<designId>`), kept in memory when storage is blocked. Deliberately not in the
  scene document, so a share link never reveals the owner's budget.
- The editor always has a design id once a design is loaded, so there is no "design without id" case.

## Files

`apps/web/src/editor/budget/` (store, sheet section, pill mark, hook, tests); `editor/sheets/CostSheet.tsx`, `editor/EditorShell.tsx`.

## Open questions (owner)

- The budget therefore stays on that device and browser; it does not follow the account. Should it be saved on the server (owner-only
  field) later?

Browser: `e2e/share-budget-excel.spec.ts`, desktop and phone size.
