// Persistent active-effect & pending-action engine with strict chronological stacking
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
  no_play_time: 9,
  draw_bonus_perm: 10,
  draw_pick_bonus_time: 11,
  block_next_curse: 12,
  block_curses_time: 13,
  ignore_nearby_once: 14,
  location_off_time: 15,
  split_team_time: 16,
  perm_curse_bonus_pts: 17,
  perm_tag_bonus: 18,
  perm_new_route_bonus: 19,
  perm_challenge_bonus: 20,
  no_disembark_zone_time: 21,
  curse_jacks_or_lose: 22,
  next_card_blank: 23,
  even_buses_only_time: 24,
  odd_buses_only_time: 25,
  curse_task_before_challenge: 26,
  bus_min_stops: 27,
  pending_action: 28
};

export const CODE_TO_EFFECT_TYPE = Object.fromEntries(
  Object.entries(EFFECT_TYPE_CODES).map(([k, v]) => [v, k])
);

const PERSISTENT_TYPES = new Set(Object.keys(EFFECT_TYPE_CODES));

export function isPersistentEffectType(type) {
  return type !== "pending_action" && PERSISTENT_TYPES.has(type);
}

export function sortEffectsChronologically(effects) {
  return (effects || []).sort((a, b) => {
    const dt = (a.createdAt ?? 0) - (b.createdAt ?? 0);
    if (dt !== 0) return dt;
    return (a.seq ?? 0) - (b.seq ?? 0);
  });
}

export function pushEffectChronological(state, eff) {
  state.effectSeq = (state.effectSeq || 0) + 1;
  eff.seq = state.effectSeq;
  if (eff.createdAt == null) eff.createdAt = Date.now();
  state.effects.push(eff);
  sortEffectsChronologically(state.effects);
  return eff;
}

export function isPendingEffect(eff) {
  return eff?.type === "pending_action" || eff?.polarity === "pending";
}

export function isNegativeEffect(eff) {
  if (!eff || isPendingEffect(eff)) return false;
  if (eff.polarity) return eff.polarity === "bad";
  if (eff.type === "point_mult_time" || eff.type === "point_mult_cards") return (eff.value ?? 1) < 1;
  if (eff.type === "hand_slot_time") return (eff.value ?? 0) < 0;
  if (
    eff.type === "draw_pick_penalty_challenges" ||
    eff.type === "no_add_time" ||
    eff.type === "no_play_time" ||
    eff.type === "curse_jacks_or_lose" ||
    eff.type === "next_card_blank" ||
    eff.type === "even_buses_only_time" ||
    eff.type === "odd_buses_only_time" ||
    eff.type === "curse_task_before_challenge" ||
    eff.type === "bus_min_stops"
  ) {
    return true;
  }
  return false;
}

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
  sortEffectsChronologically(state.effects);
  return expired;
}

export function createEffectRecord(card, now = Date.now(), overrides = null) {
  const ef = card.effect || {};
  const base = {
    id: uid("ef"),
    sourceCardId: card.id,
    name: card.name,
    type: ef.type,
    createdAt: now,
    seq: 0,
    expiresAt: null,
    charges: null,
    value: null,
    secondaryValue: null,
    note: "",
    polarity: card.category === "roadblock" || card.category === "curse" ? "bad" : "good"
  };

  const mins = overrides?.minutes != null && Number.isFinite(overrides.minutes) && overrides.minutes > 0
    ? overrides.minutes
    : ef.minutes;
  const chg = overrides?.charges != null && Number.isFinite(overrides.charges) && overrides.charges > 0
    ? Math.round(overrides.charges)
    : ef.charges;

  switch (ef.type) {
    case "point_mult_time":
      base.expiresAt = now + (mins || 15) * 60000;
      base.value = ef.multiplier;
      return base;
    case "point_mult_cards":
      base.charges = chg || 1;
      base.value = ef.multiplier;
      return base;
    case "draw_bonus_time":
      base.expiresAt = now + (mins || 15) * 60000;
      base.value = ef.drawDelta ?? 1;
      return base;
    case "draw_bonus_perm":
      base.value = ef.drawDelta ?? 1;
      return base;
    case "pick_bonus_time":
      base.expiresAt = now + (mins || 20) * 60000;
      base.value = ef.pickDelta ?? 1;
      return base;
    case "draw_pick_bonus_time":
      base.expiresAt = now + (mins || 60) * 60000;
      base.value = ef.drawDelta ?? 2;
      base.secondaryValue = ef.pickDelta ?? 1;
      return base;
    case "pick_unlimited_time":
      base.expiresAt = now + (mins || 20) * 60000;
      base.value = 1;
      return base;
    case "draw_pick_penalty_challenges":
      base.charges = chg || 1;
      base.value = ef.drawDelta ?? -1;
      base.secondaryValue = ef.pickDelta ?? -1;
      return base;
    case "hand_slot_time":
      base.expiresAt = now + (mins || 60) * 60000;
      base.value = ef.delta ?? 1;
      return base;
    case "no_add_time":
    case "no_play_time":
    case "block_curses_time":
    case "location_off_time":
    case "split_team_time":
    case "no_disembark_zone_time":
    case "even_buses_only_time":
    case "odd_buses_only_time":
      base.expiresAt = now + (mins || 30) * 60000;
      base.value = 1;
      return base;
    case "block_next_curse":
    case "ignore_nearby_once":
    case "next_card_blank":
      base.charges = chg || 1;
      base.value = 1;
      return base;
    case "perm_curse_bonus_pts":
    case "perm_new_route_bonus":
    case "perm_challenge_bonus":
      base.value = ef.bonusPoints ?? 1;
      return base;
    case "perm_tag_bonus":
      base.value = ef.tagPoints ?? 25;
      return base;
    case "curse_jacks_or_lose":
      base.expiresAt = now + (mins || 10) * 60000;
      base.value = ef.losePoints ?? 3;
      return base;
    case "curse_task_before_challenge":
      base.charges = chg || 1;
      base.value = 1;
      base.note = ef.task || card.text;
      return base;
    case "bus_min_stops":
      base.charges = chg || 1;
      base.value = ef.stops ?? 5;
      return base;
    default:
      return null;
  }
}

export function createPendingActionRecord(card, pendingKind, opts = {}, now = Date.now()) {
  const payload = {
    pendingKind,
    draw: opts.draw ?? 0,
    pick: opts.pick ?? 0,
    ignoreRoadblocks: Boolean(opts.ignoreRoadblocks),
    bonusPoints: opts.bonusPoints ?? 0,
    isTag: Boolean(opts.isTag),
    requireDiscordProof: Boolean(opts.requireDiscordProof),
    condition: opts.condition || card.text,
    sentCardName: opts.sentCardName || "",
    mode: opts.mode || ""
  };
  return {
    id: uid("pd"),
    sourceCardId: card.id,
    name: opts.name || card.name,
    type: "pending_action",
    createdAt: now,
    seq: 0,
    expiresAt: opts.minutes ? now + opts.minutes * 60000 : null,
    charges: null,
    value: payload.draw || 0,
    secondaryValue: payload.pick || 0,
    note: JSON.stringify(payload),
    polarity: "pending"
  };
}

export function parsePendingPayload(eff) {
  if (!eff || eff.type !== "pending_action") return null;
  try {
    return JSON.parse(eff.note || "{}");
  } catch (_) {
    return { pendingKind: "generic", condition: eff.name };
  }
}

export function getEffectiveHandLimit(state, deck, now = Date.now()) {
  const base = deck.rules.baseHandLimit ?? 5;
  const perm = state.permHandBonus ?? 0;
  let limit = Math.max(0, base + perm);
  const ordered = sortEffectsChronologically(state.effects.slice());
  for (const eff of ordered) {
    if (eff.type === "hand_slot_time" && (eff.expiresAt == null || eff.expiresAt > now)) {
      limit = Math.max(0, limit + (eff.value ?? 0));
    }
  }
  return limit;
}

export function getPointMultiplierInfo(state, deck, now = Date.now()) {
  const ordered = sortEffectsChronologically(state.effects.slice());
  const active = ordered.filter(
    (e) =>
      (e.type === "point_mult_time" && e.expiresAt > now) ||
      (e.type === "point_mult_cards" && e.charges > 0)
  );
  if (!active.length) {
    return { factor: 1, active: [], label: "1×", chain: "" };
  }

  const mode = deck.rules.multiplierStackMode || "multiply";
  let factor = 1;
  const parts = [];
  if (mode === "highest") {
    const maxBoost = Math.max(1, ...active.map((e) => e.value));
    const minPenalty = Math.min(1, ...active.map((e) => e.value));
    factor = maxBoost * minPenalty;
    for (const e of active) parts.push(`${fmtPoints(e.value)}×`);
  } else {
    for (const e of active) {
      factor *= e.value;
      parts.push(`${fmtPoints(e.value)}×`);
    }
  }
  factor = Math.round(factor * 1000) / 1000;
  const label = `${fmtPoints(factor)}×`;
  const chain = active.length > 1 ? `${parts.join(" → ")} = ${label}` : "";
  return { factor, active, label, chain };
}

export function consumePointCardCharges(state) {
  let consumed = 0;
  const next = [];
  const ordered = sortEffectsChronologically(state.effects.slice());
  for (const eff of ordered) {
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

  const ordered = sortEffectsChronologically(state.effects.slice());
  for (const eff of ordered) {
    const alive = eff.expiresAt == null || eff.expiresAt > now;
    if (!alive) continue;
    if (eff.type === "no_add_time") noAdd = true;
    if (eff.type === "no_play_time") noPlay = true;
    if (eff.type === "pick_unlimited_time") pickUnlimited = true;
    if (isChallenge) {
      if (eff.type === "draw_bonus_perm") drawDelta += eff.value ?? 1;
      if (eff.type === "draw_bonus_time") drawDelta += eff.value ?? 0;
      if (eff.type === "pick_bonus_time") pickDelta += eff.value ?? 0;
      if (eff.type === "draw_pick_bonus_time") {
        drawDelta += eff.value ?? 2;
        pickDelta += eff.secondaryValue ?? 1;
      }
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
  const ordered = sortEffectsChronologically(state.effects.slice());
  for (const eff of ordered) {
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

export function computeEffectiveDrawPick(baseDraw, basePick, state, isChallenge, now = Date.now()) {
  // Apply draw/pick modifiers strictly in chronological order so intermediate floors behave predictably
  let draw = Math.max(0, baseDraw);
  let pick = Math.max(0, basePick);
  let pickUnlimited = false;
  let noAdd = false;
  let noPlay = false;
  let drawDelta = 0;
  let pickDelta = 0;

  const ordered = sortEffectsChronologically(state.effects.slice());
  for (const eff of ordered) {
    const alive = eff.expiresAt == null || eff.expiresAt > now;
    if (!alive) continue;
    if (eff.type === "no_add_time") noAdd = true;
    if (eff.type === "no_play_time") noPlay = true;
    if (eff.type === "pick_unlimited_time") pickUnlimited = true;
    if (isChallenge) {
      if (eff.type === "draw_bonus_perm") {
        const d = eff.value ?? 1;
        draw = Math.max(0, draw + d);
        drawDelta += d;
      } else if (eff.type === "draw_bonus_time") {
        const d = eff.value ?? 0;
        draw = Math.max(0, draw + d);
        drawDelta += d;
      } else if (eff.type === "pick_bonus_time") {
        const p = eff.value ?? 0;
        pick = Math.max(0, pick + p);
        pickDelta += p;
      } else if (eff.type === "draw_pick_bonus_time") {
        const d = eff.value ?? 2;
        const p = eff.secondaryValue ?? 1;
        draw = Math.max(0, draw + d);
        pick = Math.max(0, pick + p);
        drawDelta += d;
        pickDelta += p;
      } else if (eff.type === "draw_pick_penalty_challenges" && eff.charges > 0) {
        const d = eff.value ?? -1;
        const p = eff.secondaryValue ?? -1;
        draw = Math.max(0, draw + d);
        pick = Math.max(0, pick + p);
        drawDelta += d;
        pickDelta += p;
      }
    }
  }

  return {
    effDraw: draw,
    effPick: pickUnlimited ? Infinity : pick,
    drawDelta,
    pickDelta,
    pickUnlimited,
    noAdd,
    noPlay
  };
}

export function isNoPlayActive(state, now = Date.now()) {
  return state.effects.some((e) => e.type === "no_play_time" && e.expiresAt > now);
}

export function isNoAddActive(state, now = Date.now()) {
  return state.effects.some((e) => e.type === "no_add_time" && e.expiresAt > now);
}

export function findCurseShield(state, now = Date.now()) {
  const ordered = sortEffectsChronologically(state.effects.slice());
  return ordered.find(
    (e) =>
      (e.type === "block_curses_time" && e.expiresAt > now) ||
      (e.type === "block_next_curse" && e.charges > 0)
  ) || null;
}

export function getCurseBonusPoints(state) {
  return state.effects
    .filter((e) => e.type === "perm_curse_bonus_pts")
    .reduce((sum, e) => sum + (e.value ?? 0), 0);
}

export function getChallengeBonusPoints(state) {
  return state.effects
    .filter((e) => e.type === "perm_challenge_bonus")
    .reduce((sum, e) => sum + (e.value ?? 0), 0);
}

export function getTagRewardPoints(state, defaultTag = 15) {
  const upgrades = state.effects.filter((e) => e.type === "perm_tag_bonus");
  if (!upgrades.length) return defaultTag;
  return Math.max(defaultTag, ...upgrades.map((e) => e.value ?? defaultTag));
}

export function findFirstBlankNextCard(state) {
  const ordered = sortEffectsChronologically(state.effects.slice());
  return ordered.find((e) => e.type === "next_card_blank" && e.charges > 0) || null;
}

export function describeEffect(eff, now = Date.now()) {
  if (eff.type === "pending_action") {
    const p = parsePendingPayload(eff);
    if (p?.pendingKind === "steal_random") return "Awaiting random card from opponent";
    if (p?.pendingKind === "steal_choice") return "Awaiting chosen card from opponent";
    if (p?.pendingKind === "swap_random") return `Awaiting swap card (sent ${p.sentCardName || "card"})`;
    if (p?.pendingKind === "conditional_draw") {
      return `${p.condition || "Complete task"} → Draw ${p.draw}, keep ${p.pick}${p.ignoreRoadblocks ? " (no roadblocks)" : ""}`;
    }
    return p?.condition || eff.name;
  }

  switch (eff.type) {
    case "point_mult_time":
      return `${fmtPoints(eff.value)}× redeemed card value`;
    case "point_mult_cards":
      return `${fmtPoints(eff.value)}× point card value (${eff.charges} card${eff.charges === 1 ? "" : "s"} left)`;
    case "draw_bonus_time":
      return `+${eff.value} drawn cards on challenges`;
    case "draw_bonus_perm":
      return `+${eff.value} drawn card on all challenges (permanent)`;
    case "pick_bonus_time":
      return `+${eff.value} picked card on challenges`;
    case "draw_pick_bonus_time":
      return `+${eff.value} draw / +${eff.secondaryValue} pick on challenges`;
    case "pick_unlimited_time":
      return "Add any drawn cards (hand limit applies)";
    case "draw_pick_penalty_challenges":
      return `${eff.value} draw / ${eff.secondaryValue} pick (${eff.charges} challenge${eff.charges === 1 ? "" : "s"} left)`;
    case "hand_slot_time":
      return eff.value > 0 ? `+${eff.value} hand slot` : `${eff.value} hand slot`;
    case "no_add_time":
      return "Cannot add cards to hand";
    case "no_play_time":
      return "Cannot play cards from hand";
    case "block_curses_time":
      return "Blocks all incoming curses";
    case "block_next_curse":
      return `Blocks next incoming curse (${eff.charges} left)`;
    case "ignore_nearby_once":
      return "Ignore nearby challenges rule once";
    case "location_off_time":
      return "Location sharing may stay off";
    case "split_team_time":
      return "Team may split up (voice chat allowed)";
    case "perm_curse_bonus_pts":
      return `Gain +${fmtPoints(eff.value)} pts when cursed`;
    case "perm_tag_bonus":
      return `Tags award ${fmtPoints(eff.value)} pts instead of 15`;
    case "perm_new_route_bonus":
      return `Gain +${fmtPoints(eff.value)} pt per new bus route`;
    case "perm_challenge_bonus":
      return `Gain +${fmtPoints(eff.value)} pt per challenge completed`;
    case "no_disembark_zone_time":
      return "No teams may disembark within 1 mile";
    case "curse_jacks_or_lose":
      return `Do 5 jumping jacks or lose ${fmtPoints(eff.value)} pts`;
    case "next_card_blank":
      return "Next card played has no effect";
    case "even_buses_only_time":
      return "Even-numbered buses only (if both parities nearby)";
    case "odd_buses_only_time":
      return "Odd-numbered buses only (if both parities nearby)";
    case "curse_task_before_challenge":
      return eff.note ? `Before next challenge: ${eff.note}` : "Complete task before next challenge";
    case "bus_min_stops":
      return `Ride next bus at least ${eff.value} stops`;
    default:
      return eff.name;
  }
}

export function formatEffectBadge(eff, now = Date.now()) {
  if (eff.expiresAt != null) return fmtDuration(eff.expiresAt - now);
  if (eff.charges != null) return `${eff.charges}×`;
  if (isPendingEffect(eff)) return "WAIT";
  return "PERM";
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

export function getTakePenaltyPoints(card) {
  if (!card) return 0;
  if (Number.isFinite(card.takeNegativePoints)) {
    return card.takeNegativePoints <= 0 ? card.takeNegativePoints : -card.takeNegativePoints;
  }
  return -Math.abs(Number(card.points) || 0);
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
  const basePts = Math.abs(Number.isFinite(card?.points) ? card.points : 5);
  return Math.max(minCost, roundPoints(basePts * mult, step));
}
