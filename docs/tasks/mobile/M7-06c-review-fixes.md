# M7-06c review fixes (Code Reviewer + research report)

Apply these to the uncommitted M7-06c work. Same rules:
- no dependencies, no native changes;
- `/tmp/keyif-m7-06c-*` paths;
- e2e only with the no-server temporary config;
- do not commit.

1. **Verification doc** (`M7-06c-verification.md` ≈ 87). Split the owner step into two scans:
   - curtains closed → WIDE_WINDOW expected;
   - curtains open → the balcony door should be detected and WIDE_WINDOW should not fire.
2. **Plurals** (i18next `count`; add `_one` / `_other` in en.json).
   - `STAIRS`, `POSSIBLE_BULKHEAD` and `LOW_CONFIDENCE_OPENINGS` get `count` params.
   - **EN:** "A thin item touching the ceiling was found…" / "{{count}} thin items touching the ceiling were found.
     They may be bulkheads, not cabinets; you can hide them." "1 door or window was measured poorly…" / "{{count}}
     doors or windows were measured poorly…".
   - **TR**, no plural forms needed, use neutral wording:
     - POSSIBLE_BULKHEAD: "Tavana değen {{count}} ince eşya bulundu. Dolap değil kiriş olabilir; gizleyebilirsin."
     - STAIRS: "Merdiven bulundu. Şimdilik kutu olarak gösteriliyor." (unchanged)
3. **LEVEL_CHANGE copy without the repetition.**
   - EN: "Steps or a level change found ({{heightCm}} cm). Level editing comes in a later update."
   - TR: "Basamak ya da seviye farkı bulundu ({{heightCm}} cm). Seviye düzenleme sonraki güncellemede gelecek."
4. **Tests that would pass with the feature broken:**
   - a bulkhead whose top is at ceiling + gap + 0.01 does not fire;
   - assert the icon wrappers are hidden from accessibility in both cards;
   - the review-screen test asserts a literal OPEN_PLAN string per language (e.g. TR "…(salon, mutfak)…").
5. **More pre-scan tips (research report §8, P1).** Add three rows (8 in total; check the card still fits at 1.6×):
   - **EN:** "Scan in good light; darkness makes measurements worse." / **TR:** "İyi ışıkta tara; karanlık ölçüleri
     bozar."
   - **EN:** "Slow down at corners, and don't scan areas more than 4 m away in one pass." / **TR:** "Köşelerde yavaşla;
     4 m'den uzak yerleri tek seferde tarama."
   - **EN:** "Don't point the phone at mirrors and glass doors for long." / **TR:** "Telefonu aynalara ve cam kapılara
     uzun süre tutma."
6. **Optional nit:** a code-specific lucide icon per hint row (e.g. stairs → `Footprints`, bulkhead → `PanelTop`,
   window → `AppWindow`, light → `Lightbulb`). Use a code-to-icon map; keep the icons decorative.

Then run:
- mobile eslint, typecheck and full jest;
- the i18n parity test;
- full browser e2e (no-server config);
- `expo export`.

Update the verification doc.
