// Persistent active-effect engine (timers, charges, multipliers, hand limits, draw/pick modifiers)
import { uid, fmtPoints, fmtDuration, roundPoints } from "./utils.js";

// Numeric effect codes for compact binary save codes (0..255)
export const EFFECT_TYPE_CODES = {
  point_mult_time: 1,
  point_mult_cards: 2,
  draw_bonus_time: 3,
  pick_bonus_time: 4,
  pick_unlimited_time: 5,
  draw_pick_penalty_challenges: 6,
  hand_slot_time: 7,
  no_add_time: 8,
  no_play_time: 9
};

export const CODE_TO_EFFECT_TYPE = Object.fromEntries(
  Object.entries(EFFECT_TYPE_CODES).map(([k, v]) => [v, k])
);

export function pruneExpiredEffects(state, now = Date.now()) {
  const kept = [];
  const expired = [];
  for (const eff of state.effects) {
    const timeExpired = eff.expiresAt != null && eff.expiresAt <= now;
    const chargesEmpty = eff.charges != null && eff.charges <= 0;
    if (timeExpired || chargesEmpty) {
      expired.push(eff);
    } else {
      kept.push(eff);
    }
  }
  if (expired.length > 0) {
    state.effects = kept;
  }
  return expired;
}

export function isNegativeEffect(eff) {
  if (eff.polarity) return eff.polarity === "bad";
  if (eff.type === "point_mult_time" || eff.type === "point_mult_cards") return (eff.value ?? 1) < 1;
  if (eff.type === "hand_slot_time") return (eff.value ?? 0) < 0;
  if (eff.type === "draw_pick_penalty_challenges" || eff.type === "no_add_time" || eff.type === "no_play_time") {
    return true;
  }
  return false;
}

export function createEffectRecord(card, now = Date.now()) {
  const ef = card.effect || {};
  const base = {
    id: uid("ef"),
    sourceCardId: card.id,
    name: card.name,
    type: ef.type,
    createdAt: now,
    expiresAt: null,
    charges: null,
    value: null,
    secondaryValue: null,
    polarity: card.category === "roadblock" || card.category === "curse" ? "bad" : "good"
  };

  switch (ef.type) {
    case "point_mult_time":
      base.expiresAt = now + ef.minutes * 60000;
      base.value = ef.multiplier;
      return base;
    case "point_mult_cards":
      base.charges = ef.charges;
      base.value = ef.multiplier;
      return base;
    case "draw_bonus_time":
      base.expiresAt = now + ef.minutes * 60000;
      base.value = ef.drawDelta;
      return base;
    case "pick_bonus_time":
      base.expiresAt = now + ef.minutes * 60000;
      base.value = ef.pickDelta;
      return base;
    case "pick_unlimited_time":
      base.expiresAt = now + ef.minutes * 60000;
      base.value = 1;
      return base;
    case "draw_pick_penalty_challenges":
      base.charges = ef.charges;
      base.value = ef.drawDelta ?? -1;
      base.secondaryValue = ef.pickDelta ?? -1;
      return base;
    case "hand_slot_time":
      base.expiresAt = now + ef.minutes * 60000;
      base.value = ef.delta;
      return base;
    case "no_add_time":
    case "no_play_time":
      base.expiresAt = now + ef.minutes * 60000;
      base.value = 1;
      return base;
    default:
      return null;
  }
}

export function getEffectiveHandLimit(state, deck, now = Date.now()) {
  const base = deck.rules.baseHandLimit ?? 5;
  const perm = state.permHandBonus ?? 0;
  let temp = 0;
  for (const eff of state.effects) {
    if (eff.type === "hand_slot_time" && (eff.expiresAt == null || eff.expiresAt > now)) {
      temp += eff.value ?? 0;
    }
  }
  return Math.max(0, base + perm + temp);
}

export function getPointMultiplierInfo(state, deck, now = Date.now()) {
  const active = state.effects.filter(
    (e) =>
      (e.type === "point_mult_time" && e.expiresAt > now) ||
      (e.type === "point_mult_cards" && e.charges > 0)
  );
  if (!active.length) {
    return { factor: 1, active: [], label: "1×" };
  }

  const mode = deck.rules.multiplierStackMode || "multiply";
  let factor = 1;
  if (mode === "highest") {
    const maxBoost = Math.max(1, ...active.map((e) => e.value));
    const minPenalty = Math.min(1, ...active.map((e) => e.value));
    factor = maxBoost * minPenalty;
  } else {
    for (const e of active) factor *= e.value;
  }
  factor = Math.round(factor * 1000) / 1000;
  return {
    factor,
    active,
    label: `${fmtPoints(factor)}×`
  };
}

export function consumePointCardCharges(state) {
  let consumed = 0;
  const next = [];
  for (const eff of state.effects) {
    if (eff.type === "point_mult_cards" && eff.charges > 0) {
      eff.charges -= 1;
      consumed += 1;
      if (eff.charges > 0) next.push(eff);
    } else {
      next.push(eff);
    }
  }
  state.effects = next;
  return consumed;
}

export function getDrawPickModifiers(state, isChallenge, now = Date.now()) {
  let drawDelta = 0;
  let pickDelta = 0;
  let pickUnlimited = false;
  let noAdd = false;
  let noPlay = false;

  for (const eff of state.effects) {
    const alive = eff.expiresAt == null || eff.expiresAt > now;
    if (!alive) continue;
    if (eff.type === "no_add_time") noAdd = true;
    if (eff.type === "no_play_time") noPlay = true;
    if (eff.type === "pick_unlimited_time") pickUnlimited = true;
    if (isChallenge) {
      if (eff.type === "draw_bonus_time") drawDelta += eff.value ?? 0;
      if (eff.type === "pick_bonus_time") pickDelta += eff.value ?? 0;
      if (eff.type === "draw_pick_penalty_challenges" && eff.charges > 0) {
        drawDelta += eff.value ?? -1;
        pickDelta += eff.secondaryValue ?? -1;
      }
    }
  }

  return { drawDelta, pickDelta, pickUnlimited, noAdd, noPlay };
}

export function consumeChallengePenaltyCharges(state) {
  let consumed = 0;
  const next = [];
  for (const eff of state.effects) {
    if (eff.type === "draw_pick_penalty_challenges" && eff.charges > 0) {
      eff.charges -= 1;
      consumed += 1;
      if (eff.charges > 0) next.push(eff);
    } else {
      next.push(eff);
    }
  }
  state.effects = next;
  return consumed;
}

export function isNoPlayActive(state, now = Date.now()) {
  return state.effects.some((e) => e.type === "no_play_time" && e.expiresAt > now);
}

export function isNoAddActive(state, now = Date.now()) {
  return state.effects.some((e) => e.type === "no_add_time" && e.expiresAt > now);
}

export function describeEffect(eff, now = Date.now()) {
  switch (eff.type) {
    case "point_mult_time":
      return `${fmtPoints(eff.value)}× point card value`;
    case "point_mult_cards":
      return `${fmtPoints(eff.value)}× point card value (${eff.charges} card${eff.charges === 1 ? "" : "s"} left)`;
    case "draw_bonus_time":
      return `+${eff.value} drawn cards on challenges`;
    case "pick_bonus_time":
      return `+${eff.value} picked card on challenges`;
    case "pick_unlimited_time":
      return `Add any drawn cards (hand limit applies)`;
    case "draw_pick_penalty_challenges":
      return `${eff.value} draw / ${eff.secondaryValue} pick (${eff.charges} challenge${eff.charges === 1 ? "" : "s"} left)`;
    case "hand_slot_time":
      return eff.value > 0 ? `+${eff.value} hand slot` : `${eff.value} hand slot`;
    case "no_add_time":
      return `Cannot add cards to hand`;
    case "no_play_time":
      return `Cannot play cards from hand`;
    default:
      return eff.name;
  }
}

export function formatEffectBadge(eff, now = Date.now()) {
  if (eff.expiresAt != null) return fmtDuration(eff.expiresAt - now);
  if (eff.charges != null) return `${eff.charges}×`;
  return "ACTIVE";
}

export function soonestTimerMs(state, now = Date.now()) {
  let min = Infinity;
  for (const e of state.effects) {
    if (e.expiresAt != null && e.expiresAt > now) {
      min = Math.min(min, e.expiresAt - now);
    }
  }
  return Number.isFinite(min) ? min : null;
}

export function getEffectPayoffCost(eff, cardMaps, deck) {
  const card = cardMaps?.byId?.get(eff?.sourceCardId);
  if (Number.isFinite(card?.payoffCost)) {
    return Math.max(0, card.payoffCost);
  }
  const rules = deck?.rules || {};
  const mult = Number.isFinite(rules.cursePayoffMultiplier) ? rules.cursePayoffMultiplier : 5;
  const minCost = Number.isFinite(rules.cursePayoffMinCost) ? rules.cursePayoffMinCost : 25;
  const step = rules.roundPointsTo ?? 0.25;
  const basePts = Number.isFinite(card?.points) ? card.points : 5;
  return Math.max(minCost, roundPoints(basePts * mult, step));
}
