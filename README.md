# CATA Roulette IV

Static HTML/CSS/JS web app built for GitHub Pages (zero build step, zero external dependencies).

## Deploying to GitHub Pages

1. Extract this folder into the root of your GitHub repository (keep `.nojekyll`).
2. In **Settings → Pages**, set the source branch (e.g., `main` / `/ (root)`).
3. For local testing, run `python3 -m http.server 8000` inside this directory (do not open `index.html` directly over `file://`, because `fetch("./data/deck.json")` and SVG loading require HTTP).

## Directory Layout

- `index.html` — App shell (Hand, Effects, History, Menu tabs + Draw overlay + Modal sheet)
- `manifest.json` — Optional mobile home-screen web manifest
- `css/theme.css` — Light/dark orange & purple tokens + per-category accent colors
- `css/styles.css` — Mobile-first layout, bottom nav, controls, sheets
- `css/carousel.css` — Peek carousel, 3D portrait flip (`5:7`), animated edge shimmer
- `data/deck.json` — Full game rules, category definitions, and 120-card deck
- `assets/card-front.svg` — Inkscape-editable portrait card front template (`250×350`)
- `assets/card-back.svg` — Inkscape-editable portrait card back (`250×350`)
- `js/config.js` — `deck.json` loader, validator, custom deck upload/stats
- `js/effects.js` — Timers, charge counters, multipliers, draw/pick & hand-limit engine
- `js/cards.js` — SVG loader, unique-ID scoping, `<tspan>` word wrapper, Discord formatter
- `js/savecode.js` — Crockford Base32 + CRC-16 case-insensitive binary save codec
- `js/storage.js` — `localStorage` persistence (isolated for future backend swap)
- `js/ui-carousel.js` — Reusable touch/mouse/keyboard peek carousel
- `js/app.js` — State machine, UI rendering, draw flow, modals

## Inkscape SVG Card Specification

Both `assets/card-front.svg` and `assets/card-back.svg` use a **standard portrait playing card aspect ratio (2.5 : 3.5 / 5 : 7)** with `viewBox="0 0 250 350"`.

### Required / Supported Object IDs (`card-front.svg`)

Set these in Inkscape via **Object → Object Properties → ID** (or XML Editor). Avoid Inkscape *Flowed Text* (`<flowRoot>` / `shape-inside`); use regular `<text>` elements (**Text → Convert to Text**).

| Element ID | Element Type | Purpose |
| --- | --- | --- |
| `card-category` | `<text>` | Category label (e.g. `BOOST`, `CURSE`) |
| `card-title` | `<text>` | Card name; supports `data-max-chars` and `data-line-height` |
| `card-points` | `<text>` | Numeric point value (e.g. `5`) |
| `card-effect` | `<text>` | Effect body text; auto-wrapped into `<tspan>` lines using `data-max-chars` and `data-line-height` |
| `card-badge` | `<text>` | Short role tag (e.g. `INSTANT SELF`, `OPPONENT`) |
| `card-footer` | `<text>` | Subtle footer rule note (left-aligned) |
| `card-number` | `<text>` | Card ID (`#004`), rendered softly on top of `#card-bg` |
| `card-number-box` | `<rect>` | Optional subtle tonal backing pill behind `#card-number` |
| `card-accent` | shape / `<path>` | Fill dynamically tinted to the card's category color |
| `card-accent-stroke` | shape / `<rect>` | Stroke dynamically tinted to the card's category color |
| `card-icon-slot` | `<g>` | Optional empty group where the app injects a minimal geometric category emblem |

Optional dark-mode recoloring applies automatically to `#card-bg`, `#card-divider`, `#card-emblem-bg`, `#card-points-box`, `#card-number-box`, and default text elements. Add `data-lock-colors="true"` on the root `<svg>` element if your custom Inkscape artwork should never be recolored in dark mode.

### Per-Category Front Templates (Optional)

To supply separate Inkscape SVGs per category (e.g., `assets/card-front-curse.svg`), set `"useCategorySvgTemplates": true` under `"rules"` in `data/deck.json`. Any category without a dedicated file automatically falls back to `assets/card-front.svg`.

## Deck Configuration (`data/deck.json`)

- Adjust `rules` (`baseHandLimit`, `defaultDrawCount`, `defaultPickCount`, `multiplierStackMode`, `applyMultiplierToDiscardClaims`, `requireAllCardsFlipped`, `roundPointsTo`, `roadblockAutoDiscard`, `cursePayoffMultiplier`, `cursePayoffMinCost`, `allowPayoffNegativePoints`).
- Optional per-card `"payoffCost"` overrides the global curse/roadblock payoff formula, and `"number"` overrides the displayed `#004` card number without changing the save-code `"code"`.
- Set default `links.mapUrl` and `links.sheetUrl` in `data/deck.json` (or per-device under **Menu → Links → Edit Link URLs**).
- Adjust each card's `count`, `points`, `name`, `text`, or `effect` parameters.
- **Keep each card's integer `code` (`0–254`) stable** so previously generated save codes continue decoding to the same card.
- A bonus configurable category (`gambit`) is included (`6` cards / `5%` of deck). Set its cards' `count` to `0` to run strictly with the original 5 categories.
- You can test alternate decks straight from **Menu → Deck JSON & Stats → Upload JSON** without redeploying.

## Save Code Format

Uses **Crockford Base32** (`0–9`, `A–Z` excluding `I/L/O/U`), **100% case-insensitive**, grouped in 4-character blocks with hyphens (ignored on load; `O→0` and `I/L→1` typos tolerated). Protected with a **CRC-16/CCITT** checksum.

- Compact snapshot (points, hand, active effects, challenges, permanent hand size): ~40–65 chars.
- Full snapshot (adds up to 64 recent history entries + manual modification reasons): typically ~100–350 chars.

## Future Expansion Notes

- **Backend sync:** Replace `loadState`/`saveState` in `js/storage.js` with REST/WebSocket calls.
- **In-app challenges:** Add a `js/challenges.js` module and a bottom nav tab.
- **Custom effects:** Add a new `effect.type` entry in `js/effects.js` and `applyImmediateEffect` / `playHandCard` in `js/app.js`.
