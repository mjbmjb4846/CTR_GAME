// Deck JSON loader, preset switcher (new vs old), validator, and statistics calculator
import { calcMedian } from "./utils.js";

const CUSTOM_DECK_KEY = "cata_iv_custom_deck_v1";
const DECK_ID_KEY = "cata_iv_deck_id_v1";

export const DECK_PRESETS = [
  { id: "catr4", label: "catr4", path: "./data/deck-new.json" },
  { id: "test", label: "test", path: "./data/deck.json" }
];
export const DEFAULT_DECK_ID = "catr4";

const LEGACY_PRESET_ALIASES = {
  new: "catr4",
  old: "test"
};

export function getDeckPreset(presetId) {
  const mapped = LEGACY_PRESET_ALIASES[presetId] || presetId;
  return DECK_PRESETS.find((p) => p.id === mapped) || null;
}

export const DEFAULT_LINKS = {
  mapLabel: "Transit Map",
  mapUrl: "https://www.google.com/maps/d/u/0/edit?mid=1RqZTcANF7asoCyPEEGfoDNo4dzUlwbs&usp=sharing",
  sheetLabel: "Point Entry Sheet",
  sheetUrl: "https://docs.google.com/spreadsheets/d/1TZPkwHZyD7IcFhGFimMWdp5Os4CHynUl6zUyhJ50RA4/edit?usp=sharing",
  rulebookLabel: "Rulebook",
  rulebookUrl: "https://docs.google.com/document/d/1gxYKt3bV2SRMrq7hrlPcpbA03J3hFknDqIn7N1I8nQk/edit?usp=sharing"
};

export const DEFAULT_RULES = {
  baseHandLimit: 5,
  defaultDrawCount: 3,
  defaultPickCount: 1,
  multiplierStackMode: "multiply",
  applyMultiplierToDiscardClaims: false,
  requireAllCardsFlipped: true,
  roundPointsTo: 0.25,
  roadblockAutoDiscard: true,
  allowDrawWithEmptyHand: true,
  saveCodeDefaultIncludeHistory: true,
  maxHistoryInSaveCode: 64,
  useCategorySvgTemplates: false,
  allowPenaltyPayoff: false,
  allowTakeNegativePoints: true,
  cursePayoffMultiplier: 5,
  cursePayoffMinCost: 25,
  allowPayoffNegativePoints: false
};

export function validateDeck(raw) {
  if (!raw || typeof raw !== "object") {
    throw new Error("Deck JSON must be an object.");
  }
  if (!raw.categories || typeof raw.categories !== "object") {
    throw new Error("Deck JSON is missing a valid `categories` object.");
  }
  if (!Array.isArray(raw.cards) || raw.cards.length === 0) {
    throw new Error("Deck JSON must include a non-empty `cards` array.");
  }

  const ids = new Set();
  const codes = new Set();
  for (const c of raw.cards) {
    if (!c || typeof c !== "object") throw new Error("Invalid card entry.");
    if (!c.id || typeof c.id !== "string") throw new Error("Every card requires a string `id`.");
    if (ids.has(c.id)) throw new Error(`Duplicate card id: ${c.id}`);
    ids.add(c.id);

    if (!Number.isInteger(c.code) || c.code < 0 || c.code > 254) {
      throw new Error(`Card ${c.id} requires integer \`code\` in 0..254.`);
    }
    if (codes.has(c.code)) throw new Error(`Duplicate card code: ${c.code}`);
    codes.add(c.code);

    if (!raw.categories[c.category]) {
      throw new Error(`Card ${c.id} references unknown category "${c.category}".`);
    }
    if (!Number.isFinite(c.points)) {
      throw new Error(`Card ${c.id} requires numeric \`points\`.`);
    }
    if (!Number.isInteger(c.count) || c.count < 0) {
      throw new Error(`Card ${c.id} requires non-negative integer \`count\`.`);
    }
    if (!c.effect || typeof c.effect !== "object" || !c.effect.type) {
      c.effect = { type: "none" };
    }
  }

  return {
    schemaVersion: raw.schemaVersion ?? 1,
    meta: raw.meta ?? { name: "Custom Deck", deckId: "custom" },
    rules: { ...DEFAULT_RULES, ...(raw.rules || {}) },
    links: { ...DEFAULT_LINKS, ...(raw.links || {}) },
    categories: raw.categories,
    cards: raw.cards
  };
}

export function getSelectedDeckPresetId() {
  const saved = localStorage.getItem(DECK_ID_KEY);
  const resolved = LEGACY_PRESET_ALIASES[saved] || saved;
  return DECK_PRESETS.some((p) => p.id === resolved) ? resolved : DEFAULT_DECK_ID;
}

export async function fetchDeckPreset(presetId) {
  const preset = getDeckPreset(presetId) || DECK_PRESETS[0];
  const res = await fetch(preset.path, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Failed to load ${preset.path} (HTTP ${res.status})`);
  }
  const deck = validateDeck(await res.json());
  localStorage.setItem(DECK_ID_KEY, preset.id);
  localStorage.removeItem(CUSTOM_DECK_KEY);
  return { deck, presetId: preset.id, isCustom: false };
}

export async function loadDeckConfig() {
  const customRaw = localStorage.getItem(CUSTOM_DECK_KEY);
  const presetId = getSelectedDeckPresetId();
  if (customRaw) {
    try {
      const parsed = validateDeck(JSON.parse(customRaw));
      return { deck: parsed, presetId: "custom", isCustom: true };
    } catch (err) {
      console.warn("Saved custom deck invalid, falling back to preset:", err);
      localStorage.removeItem(CUSTOM_DECK_KEY);
    }
  }
  return fetchDeckPreset(presetId);
}

export function saveCustomDeck(rawJsonText) {
  const parsed = validateDeck(JSON.parse(rawJsonText));
  localStorage.setItem(CUSTOM_DECK_KEY, JSON.stringify(parsed));
  return parsed;
}

export function clearCustomDeck() {
  localStorage.removeItem(CUSTOM_DECK_KEY);
}

export function buildCardMaps(deck) {
  const byId = new Map();
  const byCode = new Map();
  for (const c of deck.cards) {
    byId.set(c.id, c);
    byCode.set(c.code, c);
  }
  return { byId, byCode };
}

export function buildShoePool(deck) {
  const pool = [];
  for (const c of deck.cards) {
    for (let i = 0; i < c.count; i++) pool.push(c.id);
  }
  return pool;
}

export function computeDeckStats(deck) {
  const pts = [];
  const byCat = {};
  for (const key of Object.keys(deck.categories)) {
    byCat[key] = 0;
  }
  for (const c of deck.cards) {
    byCat[c.category] = (byCat[c.category] || 0) + c.count;
    for (let i = 0; i < c.count; i++) pts.push(c.points);
  }
  const total = pts.length;
  const median = calcMedian(pts);
  const mean = total ? pts.reduce((a, b) => a + b, 0) / total : 0;
  return { total, median, mean, byCat };
}
