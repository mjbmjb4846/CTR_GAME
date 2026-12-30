// LocalStorage persistence layer (isolated so a future backend API can drop in cleanly)
import { shuffle } from "./utils.js";
import { buildShoePool } from "./config.js";

const STATE_KEY = "cata_iv_state_v1";
const PREFS_KEY = "cata_iv_prefs_v1";

export function createInitialState(deck) {
  return {
    schemaVersion: 2,
    points: 0,
    permHandBonus: 0,
    challengesCompleted: 0,
    effectSeq: 0,
    lastPlayedCard: null, // { cardId, name, points }
    hand: [],             // [{ instanceId, cardId, addedAt }]
    effects: [],          // chronologically ordered active & pending effects
    history: [],          // newest first
    shoe: shuffle(buildShoePool(deck))
  };
}

export function loadState(deck) {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (!raw) return createInitialState(deck);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return createInitialState(deck);
    const effs = Array.isArray(parsed.effects) ? parsed.effects : [];
    const maxSeq = effs.reduce((m, e) => Math.max(m, Number(e?.seq) || 0), Number(parsed.effectSeq) || 0);
    return {
      schemaVersion: 2,
      points: Number.isFinite(parsed.points) ? parsed.points : 0,
      permHandBonus: Number.isInteger(parsed.permHandBonus) ? parsed.permHandBonus : 0,
      challengesCompleted: Number.isInteger(parsed.challengesCompleted) ? parsed.challengesCompleted : 0,
      effectSeq: maxSeq,
      lastPlayedCard: parsed.lastPlayedCard && typeof parsed.lastPlayedCard === "object"
        ? {
            cardId: String(parsed.lastPlayedCard.cardId || ""),
            name: String(parsed.lastPlayedCard.name || ""),
            points: Number.isFinite(parsed.lastPlayedCard.points) ? parsed.lastPlayedCard.points : 0
          }
        : null,
      hand: Array.isArray(parsed.hand) ? parsed.hand : [],
      effects: effs,
      history: Array.isArray(parsed.history) ? parsed.history : [],
      shoe: Array.isArray(parsed.shoe) && parsed.shoe.length ? parsed.shoe : shuffle(buildShoePool(deck))
    };
  } catch (_) {
    return createInitialState(deck);
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn("Could not persist state:", err);
  }
}

export function loadPrefs() {
  const defaults = { theme: "system", reduceMotion: false, mapUrl: "", sheetUrl: "", rulebookUrl: "", cardFrontArt: "default", cardBackArt: "default", categoryColors: {} };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return defaults;
    return { ...defaults, ...JSON.parse(raw) };
  } catch (_) {
    return defaults;
  }
}

export function savePrefs(prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch (_) {
    // ignore
  }
}
