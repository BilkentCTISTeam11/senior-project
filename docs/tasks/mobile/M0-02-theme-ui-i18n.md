# M0-02 — Theme tokens, RN UI kit, i18n (tr/en) and the tab shell

Status: done (M0-02 commit)

Goal: the mobile app gets the web's visual language (tokens + primitives), i18next with Turkish default and
English, and a tab shell whose screens use them. Layout/flow follows the mobile wireframes (Figma
`furnitureAppMobileWireframe`, file `FMctAMA9lFsTpxxYcjwdst`: components row `4:5` StatusBar, `4:9` AppBar,
`4:23` TabBar, `4:26`/`4:29` Button, `4:32` Field, `4:35` Chip, `4:38` Box, `4:46` ProductCard, `4:54` ListRow);
colours/typography come from the web hi-fi design, not the grey wireframes.

## Today (verified — read these first)

- Tests live under `apps/mobile/src/__tests__/` or next to the module (`*.test.ts(x)`) but **never inside `src/app/`** — Expo Router turns every file in `src/app` into a route.
- `apps/mobile` exists from M0-01 (Expo SDK 57, Expo Router, 4 tabs, jest-expo). Read `apps/mobile/AGENTS.md`.
- Web tokens: `apps/web/src/styles.css` `@theme` — ink 950 `#1f1b16`, 900 `#2b2620`, 700 `#4f4840`, 500 `#7d746a`,
  300 `#b8afa4`, 200 `#d9d2c8`, 100 `#ece7df`, 50 `#f7f4ef`; emerald 600 `#47664a`, 500 `#5b7f5e`, 100 `#e2ebe1`;
  copper 600 `#a8672f`, 500 `#c17d40`, 100 `#f0ddc8`; success `#2f7a4f`, warning `#b7791f`, danger `#b3261e`.
  Page background ink-50, text ink-950. System font (Inter is never loaded on web). Floating shadow
  `0 6px 18px rgba(26,23,20,0.16)`.
- Web primitives to mirror (read them): `apps/web/src/components/ui/{Button,Field,Chip,Card,ListRow,PageHeader,
  BrandMark,Toast,Alert,Checkbox}.tsx`. Button: variants primary (emerald-500 bg, white text; disabled ink-300),
  secondary (white, ink-200 border), ghost, danger; sizes sm 36 / md 48 (15 px text) / lg 56; radius 12;
  semibold; `loading` spinner; `block`. Field: label above a 48 px input, radius 12, ink-200 border, emerald focus,
  hint/error below. Chip: 36 px pill, 13 px medium, active = emerald-500 fill + white. Card: radius 12, ink-200
  hairline, ink-50 fill (on white page use white fill). ListRow: min 56 px, 36 px emerald-100 icon tile, 15 px
  title, grey meta, chevron. PageHeader/AppBar: 56 px, round back button, 18 px title, actions slot.
  BrandMark: 40 px emerald square with white bold "K". Toast: dark pill at bottom centre.
- Web i18n: `apps/web/src/i18n/index.ts` + `locales/{tr,en}.json` (670 keys each, identical key sets; groups
  `app, nav, auth, login, register, fields, gate, verify, profile, plans, common, discover, catalog, favorites,
  search, map, vendorPublic, rooms, messages, forgot, reset, settings, notifications, …`). Default `tr`,
  fallback `tr`, supported `tr`,`en`; web stores the choice in localStorage `keyif.locale`.

## What to build

1. `apps/mobile/src/theme/`: `colors.ts` (the tokens above, same names), `spacing.ts` (4-pt scale; page
   gutter 16), `radii.ts`, `typography.ts` (sizes 11/12/13/14/15/17/18/20/24 with line heights; weights
   400/500/600/700), `shadows.ts` (iOS shadow + Android elevation for the floating shadow), `index.ts`.
   No hard-coded colours outside `src/theme` (lint-free, reviewers will grep).
2. `apps/mobile/src/ui/`: `Button`, `IconButton` (round, 44 pt min hit area), `Field` (TextInput with label,
   hint, error, `secureTextEntry` toggle for passwords), `Chip` + horizontally scrolling `ChipRow`, `Card`,
   `ListRow` + `ListGroup`, `AppBar` (safe-area aware, back button uses router.back, title, right actions),
   `Screen` (safe-area + background + optional scroll), `BrandMark`, `Toast` (small zustand store +
   `ToastViewport` mounted in the root layout; `toast.show(msg)`), `EmptyState` (icon, title, body, optional
   action), `Spinner`. Every pressable ≥ 44×44 pt hit area (use `hitSlop` where visuals are smaller), has
   `accessibilityRole` and an `accessibilityLabel` when icon-only, and shows a pressed state. `index.ts`
   barrel. Icons: `lucide-react-native` (same names as web).
3. i18n `apps/mobile/src/i18n/`: i18next + react-i18next + expo-localization. `locales/tr.json` and
   `locales/en.json` seeded **by copying from the web files the groups the mobile app will need** (`app, nav,
   auth, login, register, fields, gate, verify, profile, plans, common, discover, catalog, favorites, search,
   map, vendorPublic, rooms, messages, forgot, reset, settings, notifications`) — same key names and values,
   then add a `mobile` group for mobile-only strings (tab labels if not in `nav`, etc.). Keep tr/en key sets
   identical (add a jest test that asserts it). Language detection: persisted choice (AsyncStorage key
   `keyif.locale` via `@react-native-async-storage/async-storage`) → device locale (`expo-localization`) →
   `tr`. Export `setLanguage(lng)`. Check whether Hermes has `Intl.PluralRules`; if not, add the minimal
   polyfill (`@formatjs/intl-pluralrules` for tr/en) — report what you found.
4. Tab shell: tabs use i18n labels (`nav.*` keys where they exist) and theme colours (active emerald-600,
   inactive ink-500, white bar with ink-200 top hairline, 56–64 pt + safe area). Each tab screen is a `Screen`
   with a large title and an `EmptyState` that says the section is coming — **no buttons that do nothing**
   (NFR-USE-08: unimplemented entries are absent, not inert). Discover shows the `BrandMark` + app name.
5. A dev-only gallery route `src/app/dev/ui.tsx` (only registered when `__DEV__`) showing every primitive and
   variant, used for visual QA in Chrome/simulator. Link to it from nowhere in production UI.
6. Unit tests (jest + @testing-library/react-native): Button (variants render, onPress, disabled/loading block
   presses, accessibility role), Field (label, error text, secure toggle), i18n key-parity test, Toast store.

## Out of scope

Real screens/data (M1+), auth (M0-04), fonts download (use system font), dark mode, NativeWind/Tailwind.

## Verify

`pnpm lint && pnpm typecheck && pnpm test` from the repo root; `expo export --platform web` and
`--platform ios` still succeed. Do **not** commit. Report files, the Intl finding, and what I should
look at (the `/dev/ui` gallery at 390×844 on web and in the iOS simulator).
